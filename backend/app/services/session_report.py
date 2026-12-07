import csv
from datetime import UTC
from io import StringIO

from sqlalchemy import func, select
from sqlalchemy.orm import Session, selectinload

from app.auth import CurrentAccount
from app.errors import APIError
from app.models import (
    Account,
    LiveSession,
    Question,
    QuizVersion,
    Response,
    SessionAnswerCorrection,
    SessionParticipant,
    SessionQuestion,
    SessionQuestionCorrectChoice,
    SessionQuestionStatus,
)
from app.schemas.results import FinalResults
from app.services.session_end import get_final_results
from app.services.session_corrections import can_correct_session
from app.services.results_lock import (
    can_lock_results,
    quiz_lock_state,
    scores_only,
)
from app.services.spreadsheet import safe_cell


def get_session_report(
    db: Session,
    account: CurrentAccount,
    session_id: int,
    *,
    personal: bool = False,
) -> dict:
    # Keep the existing session authorization and ended-session requirement.
    final, viewer_id = get_final_results(db, account, session_id)

    if personal:
        viewer_id = db.scalar(
            select(SessionParticipant.session_participant_id).where(
                SessionParticipant.session_id == session_id,
                SessionParticipant.account_id == account.account_id,
            )
        )

        if viewer_id is None:
            raise APIError(
                403,
                "participant_report_denied",
                "You did not participate in this session.",
            )

    session = db.get(LiveSession, session_id)
    quiz_id = db.scalar(
        select(QuizVersion.quiz_id).where(
            QuizVersion.quiz_version_id == session.quiz_version_id
        )
    )
    _, quiz_class_id = quiz_lock_state(db, quiz_id)
    can_lock = can_lock_results(db, account, quiz_class_id)
    # Organizers keep the full report on a locked quiz, also when they
    # played instead of hosting.
    organizer = can_lock or can_lock_results(db, account, session.class_id)
    report = build_session_report(
        db, session, final, viewer_id, full_when_locked=organizer
    )
    report["can_correct"] = can_correct_session(db, account, session)
    report["can_lock_results"] = can_lock
    return report


def build_session_report(
    db: Session,
    session: LiveSession,
    final: FinalResults,
    viewer_id: int | None,
    *,
    full_when_locked: bool = False,
) -> dict:
    """The report body, without access checks.

    viewer_id None means every player's rows (host view); otherwise only that
    session_participant_id's rows (participant view). A participant view of
    a locked quiz is cut down to the score unless full_when_locked (the
    caller is an organizer).
    """
    session_id = session.session_id
    version = db.get(QuizVersion, session.quiz_version_id)

    if version is None:
        raise APIError(
            500,
            "results_incomplete",
            "The quiz version is unavailable.",
        )

    results_locked, quiz_class_id = quiz_lock_state(db, version.quiz_id)

    host_name = db.scalar(
        select(Account.display_name).where(Account.account_id == session.host_id)
    )

    total = db.scalar(
        select(func.count())
        .select_from(SessionParticipant)
        .where(SessionParticipant.session_id == session_id)
    )

    ended_at = final.ended_at
    if ended_at is not None:
        ended_at = ended_at.replace(tzinfo=UTC) if ended_at.tzinfo is None else ended_at

    report = {
        "session_id": session_id,
        "class_id": session.class_id,
        "quiz_id": version.quiz_id,
        "view": "host" if viewer_id is None else "participant",
        "status": final.status,
        "quiz_title": version.title,
        "host_name": host_name,
        "ended_at": ended_at.isoformat() if ended_at else None,
        "total_participants": int(total or 0),
        "score_revision": session.score_revision,
        "rescored_at": (
            session.rescored_at.replace(tzinfo=UTC).isoformat()
            if session.rescored_at and session.rescored_at.tzinfo is None
            else session.rescored_at.isoformat() if session.rescored_at else None
        ),
        # Locked quizzes show players only their score (services/results_lock.py).
        "results_locked": results_locked,
        # The lock belongs to this class (null: the quiz has none).
        "quiz_class_id": quiz_class_id,
        "can_correct": False,
        "can_lock_results": False,
        "corrections": [],
        "played_count": 0,
        "questions": [],
        "players": [],
    }

    if final.status == "CANCELLED":
        return report

    questions = db.scalars(
        select(Question)
        .where(Question.quiz_version_id == session.quiz_version_id)
        .options(selectinload(Question.choices))
        .order_by(Question.question_order)
    ).all()

    played = {
        row.question_id: row
        for row in db.scalars(
            select(SessionQuestion).where(
                SessionQuestion.session_id == session_id,
                SessionQuestion.status == SessionQuestionStatus.CLOSED,
            )
        ).all()
    }

    corrected_choice_ids: dict[int, set[int]] = {}
    for session_question_id, choice_id in db.execute(
        select(
            SessionQuestionCorrectChoice.session_question_id,
            SessionQuestionCorrectChoice.choice_id,
        ).join(
            SessionQuestion,
            SessionQuestion.session_question_id
            == SessionQuestionCorrectChoice.session_question_id,
        ).where(SessionQuestion.session_id == session_id)
    ):
        corrected_choice_ids.setdefault(session_question_id, set()).add(choice_id)

    report["played_count"] = len(played)

    correction_rows = db.execute(
        select(SessionAnswerCorrection, Account.display_name)
        .join(Account, Account.account_id == SessionAnswerCorrection.corrected_by_id)
        .where(SessionAnswerCorrection.session_id == session_id)
        .order_by(SessionAnswerCorrection.score_revision)
    ).all()
    report["corrections"] = [
        {
            "correction_id": correction.correction_id,
            "session_question_id": correction.session_question_id,
            "correction_mode": correction.correction_mode.value,
            "selected_choice_id": correction.selected_choice_id,
            "previous_correct_choice_ids": correction.previous_correct_choice_ids,
            "corrected_choice_ids": correction.corrected_choice_ids,
            "corrected_by": display_name,
            "score_revision": correction.score_revision,
            "corrected_at": (
                correction.corrected_at.replace(tzinfo=UTC).isoformat()
                if correction.corrected_at.tzinfo is None
                else correction.corrected_at.isoformat()
            ),
        }
        for correction, display_name in correction_rows
    ]

    report["questions"] = []
    for q in questions:
        sq = played.get(q.question_id)
        effective_correct_choice_ids = (
            corrected_choice_ids.get(sq.session_question_id) if sq else None
        )
        report["questions"].append(
            {
                "question_id": q.question_id,
                "session_question_id": sq.session_question_id if sq else None,
                "order": q.question_order,
                "text": q.question_text,
                "explanation": q.explanation,
                "seconds": q.time_limit_seconds,
                "base_points": q.base_points,
                "played": sq is not None,
                "corrected": bool(effective_correct_choice_ids),
                "choices": [
                    {
                        "id": c.choice_id,
                        "text": c.choice_text,
                        "correct": (
                            c.choice_id in effective_correct_choice_ids
                            if effective_correct_choice_ids
                            else c.is_correct
                        ),
                    }
                    for c in q.choices
                ],
            }
        )

    # Participants receive only their own stored responses,
    # including after leaving the session.
    query = (
        select(Response)
        .join(
            SessionQuestion,
            SessionQuestion.session_question_id == Response.session_question_id,
        )
        .join(
            SessionParticipant,
            SessionParticipant.session_participant_id
            == Response.session_participant_id,
        )
        .where(
            SessionQuestion.session_id == session_id,
            SessionQuestion.status == SessionQuestionStatus.CLOSED,
            SessionParticipant.session_id == session_id,
        )
    )

    if viewer_id is not None:
        query = query.where(Response.session_participant_id == viewer_id)

    responses = {
        (r.session_participant_id, r.session_question_id): r
        for r in db.scalars(query).all()
    }

    standings = [
        row
        for row in final.standings
        if viewer_id is None or row.session_participant_id == viewer_id
    ]

    # Account ids let the class report link each name to the student's
    # report.
    account_ids = dict(
        db.execute(
            select(
                SessionParticipant.session_participant_id,
                SessionParticipant.account_id,
            ).where(SessionParticipant.session_id == session_id)
        ).all()
    )

    for row in standings:
        answers = []

        for q in questions:
            sq = played.get(q.question_id)

            response = (
                responses.get(
                    (
                        row.session_participant_id,
                        sq.session_question_id,
                    )
                )
                if sq
                else None
            )

            state = (
                "not_played"
                if sq is None
                else (
                    "missed"
                    if response is None
                    else "correct" if response.is_correct else "wrong"
                )
            )

            answers.append(
                {
                    "question_id": q.question_id,
                    "state": state,
                    "choice_id": response.choice_id if response else None,
                    "points": response.points_awarded if response else 0,
                    "time_ms": response.response_time_ms if response else None,
                }
            )

        report["players"].append(
            {
                "id": row.session_participant_id,
                "account_id": account_ids.get(row.session_participant_id),
                "name": row.display_name,
                "rank": row.final_rank,
                "points": row.total_score,
                "correct": row.correct_count,
                "answers": answers,
            }
        )

    if viewer_id is not None and results_locked and not full_when_locked:
        return scores_only(report)
    return report


def export_session_report(
    db: Session,
    account: CurrentAccount,
    session_id: int,
) -> str:
    report = get_session_report(db, account, session_id)

    if report["view"] != "host":
        raise APIError(
            403,
            "results_export_denied",
            "Only the host can export this session report.",
        )

    output = StringIO(newline="")
    writer = csv.writer(output)

    def write(row):
        writer.writerow([safe_cell(value) for value in row])

    write(["Quiz", report["quiz_title"], "Session", session_id])

    scores = [p["points"] for p in report["players"]]

    write(
        [
            "High points",
            max(scores, default=0),
            "Average points",
            round(sum(scores) / len(scores), 2) if scores else 0,
            "Low points",
            min(scores, default=0),
        ]
    )

    write([])
    write(["Rank", "Participant", "Total points", "Correct answers"])

    for p in report["players"]:
        write([p["rank"], p["name"], p["points"], p["correct"]])

    write([])
    write(
        [
            "Participant",
            "Question",
            "Question text",
            "State",
            "Selected answer",
            "Correct answer",
            "Time (seconds)",
            "Points",
        ]
    )

    for p in report["players"]:
        for q, answer in zip(
            report["questions"],
            p["answers"],
            strict=True,
        ):
            choices = {c["id"]: c["text"] for c in q["choices"]}

            correct = " / ".join(c["text"] for c in q["choices"] if c["correct"])

            write(
                [
                    p["name"],
                    q["order"],
                    q["text"],
                    answer["state"],
                    choices.get(answer["choice_id"], ""),
                    correct,
                    (answer["time_ms"] / 1000 if answer["time_ms"] is not None else ""),
                    answer["points"],
                ]
            )

    return output.getvalue()
