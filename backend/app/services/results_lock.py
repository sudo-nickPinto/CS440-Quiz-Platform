"""Locked quiz results: players see only their score.

A class organizer can lock a quiz's results. While locked, a player's
reports for every session of that quiz leave out the questions, answer
choices, explanations, answer corrections and per-question results; the
score, correct count and rank stay. The host and the class organizers keep
the full report.
"""

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.auth import CurrentAccount
from app.errors import APIError
from app.models import ClassRole, MembershipStatus, Quiz
from app.services.class_authorization import (
    get_class_membership,
    require_class_organizer,
)


def set_results_locked(
    db: Session,
    account: CurrentAccount,
    class_id: int,
    quiz_id: int,
    locked: bool,
) -> dict:
    require_class_organizer(db, account, class_id)
    quiz = db.scalar(
        select(Quiz)
        .where(
            Quiz.quiz_id == quiz_id,
            Quiz.class_id == class_id,
            Quiz.deleted_at.is_(None),
        )
        .with_for_update()
    )
    if quiz is None:
        raise APIError(404, "quiz_not_found", "Quiz not found.")
    # Not a content change, so the quiz's revision stays the same and an
    # editor's open draft isn't marked stale.
    quiz.results_locked = locked
    db.commit()
    return {"quiz_id": quiz.quiz_id, "class_id": class_id, "results_locked": locked}


def can_lock_results(db: Session, account: CurrentAccount, class_id: int | None) -> bool:
    """Whether the caller passes require_class_organizer for this class."""
    if class_id is None or not account.is_active or not account.is_admin:
        return False
    membership = get_class_membership(db, class_id, account.account_id)
    return (
        membership is not None
        and membership.status == MembershipStatus.ACTIVE
        and membership.role == ClassRole.ORGANIZER
    )


def quiz_results_locked(db: Session, quiz_id: int) -> bool:
    return bool(
        db.scalar(select(Quiz.results_locked).where(Quiz.quiz_id == quiz_id))
    )


def scores_only(report: dict) -> dict:
    """Strip a participant report down to the player's score.

    Keeps the score card (points, correct count, rank, played count) and
    removes everything that would show the quiz's content or which answers
    were right.
    """
    report["questions"] = []
    report["corrections"] = []
    report["players"] = [
        {
            "id": player["id"],
            "account_id": player["account_id"],
            "name": player["name"],
            "rank": player["rank"],
            "points": player["points"],
            "correct": player["correct"],
            "answers": [],
        }
        for player in report["players"]
    ]
    return report
