"""Attendance credit for collaborators on completed class presentations."""

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.models.quiz import CollaboratorEventType, QuizCollaborator, QuizCollaboratorEvent, QuizVersion
from app.models.session import LiveSession, LiveSessionStatus


def collaborator_credits(
    db: Session, class_id: int, *, account_id: int | None = None
) -> set[tuple[int, int]]:
    """Return (session ID, account ID) pairs active at session completion."""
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
    statement = (
        select(LiveSession.session_id, QuizCollaborator.account_id)
        .join(QuizVersion, QuizVersion.quiz_version_id == LiveSession.quiz_version_id)
        .join(QuizCollaborator, QuizCollaborator.quiz_id == QuizVersion.quiz_id)
        .where(
            LiveSession.class_id == class_id,
            LiveSession.status == LiveSessionStatus.COMPLETED,
            LiveSession.deleted_at.is_(None),
            func.coalesce(last_action == CollaboratorEventType.SHARED, legacy_grant),
        )
    )
    if account_id is not None:
        statement = statement.where(QuizCollaborator.account_id == account_id)
    return {(row.session_id, row.account_id) for row in db.execute(statement)}
