"""Attendance credit for quiz authors on completed class presentations."""

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.models.quiz import (
    CollaboratorEventType,
    Quiz,
    QuizCollaborator,
    QuizCollaboratorEvent,
    QuizVersion,
)
from app.models.session import LiveSession, LiveSessionStatus, SessionParticipant


def quiz_author_credits(
    db: Session, class_id: int, *, account_id: int | None = None
) -> set[tuple[int, int]]:
    """Return (session ID, account ID) pairs for quiz authors who sat out."""
    cutoff = func.coalesce(LiveSession.ended_at, LiveSession.started_at, LiveSession.created_at)
    last_action = (
        select(QuizCollaboratorEvent.action)
        .where(
            QuizCollaboratorEvent.quiz_id == QuizCollaborator.quiz_id,
            QuizCollaboratorEvent.account_id == QuizCollaborator.account_id,
            QuizCollaboratorEvent.occurred_at <= cutoff,
        )
        .order_by(QuizCollaboratorEvent.occurred_at.desc(), QuizCollaboratorEvent.event_id.desc())
        .limit(1)
        .correlate(LiveSession, QuizCollaborator)
        .scalar_subquery()
    )
    # Migration 0009 preserved legacy grants without creating share events.
    legacy_grant = (QuizCollaborator.created_at <= cutoff) & or_(
        QuizCollaborator.revoked_at.is_(None), QuizCollaborator.revoked_at > cutoff
    )
    completed = (
        select(LiveSession.session_id)
        .join(QuizVersion, QuizVersion.quiz_version_id == LiveSession.quiz_version_id)
        .where(
            LiveSession.class_id == class_id,
            LiveSession.status == LiveSessionStatus.COMPLETED,
            LiveSession.deleted_at.is_(None),
        )
    )
    owners = completed.add_columns(Quiz.author_id.label("account_id")).join(
        Quiz, Quiz.quiz_id == QuizVersion.quiz_id
    )
    collaborators = (
        completed.add_columns(QuizCollaborator.account_id)
        .join(QuizCollaborator, QuizCollaborator.quiz_id == QuizVersion.quiz_id)
        .where(func.coalesce(last_action == CollaboratorEventType.SHARED, legacy_grant))
    )
    if account_id is not None:
        owners = owners.where(Quiz.author_id == account_id)
        collaborators = collaborators.where(QuizCollaborator.account_id == account_id)

    authors = owners.union_all(collaborators).subquery()
    joined = (
        select(SessionParticipant.session_participant_id)
        .where(
            SessionParticipant.session_id == authors.c.session_id,
            SessionParticipant.account_id == authors.c.account_id,
        )
        .exists()
    )
    statement = select(authors.c.session_id, authors.c.account_id).where(~joined)
    return {(row.session_id, row.account_id) for row in db.execute(statement)}
