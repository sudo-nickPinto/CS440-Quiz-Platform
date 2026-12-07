"""Locked quiz results: players see only their score.

An organizer of the quiz's own class can lock its results. While locked, a player's
reports for every session of that quiz leave out the questions, answer
choices, explanations, answer corrections and per-question results; the
score, correct count and rank stay. The host and the organizers (of the
quiz's class or the session's class) keep the full report.

The lock belongs to the quiz's class, the one that can edit and host it.
New sessions are always in that class; only older data (a quiz with no
class, or one moved by hand) can differ, and then the session's class
organizers see the report but can't change the lock.
"""

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.auth import CurrentAccount
from app.errors import APIError
from app.models import Quiz
from app.services.class_authorization import require_class_organizer


def set_results_locked(
    db: Session,
    account: CurrentAccount,
    class_id: int,
    quiz_id: int,
    locked: bool,
) -> dict:
    require_class_organizer(db, account, class_id)
    # A quiz in the trash still counts: its finished sessions stay in the
    # class history, so its organizers must be able to unlock them.
    quiz = db.scalar(
        select(Quiz)
        .where(Quiz.quiz_id == quiz_id, Quiz.class_id == class_id)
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
    """Whether the caller passes require_class_organizer for this class (so
    the lock route won't refuse them), including the class-exists check."""
    if class_id is None:
        return False
    try:
        require_class_organizer(db, account, class_id)
    except APIError:
        return False
    return True


def quiz_lock_state(db: Session, quiz_id: int) -> tuple[bool, int | None]:
    """(results_locked, the quiz's class_id). Trashed quizzes count."""
    row = db.execute(
        select(Quiz.results_locked, Quiz.class_id).where(Quiz.quiz_id == quiz_id)
    ).one_or_none()
    if row is None:
        return False, None
    return bool(row.results_locked), row.class_id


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
