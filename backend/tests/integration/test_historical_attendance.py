import csv
from datetime import UTC, datetime, timedelta
from io import BytesIO, StringIO

from openpyxl import load_workbook
from sqlalchemy import delete, select, text
from sqlalchemy.orm import Session

from app.api.routes import live
from app.models import QuizCollaborator, QuizCollaboratorEvent, Result, SessionParticipant
from app.schemas.quiz import QuizCollaboratorCreate
from app.services.quizzes import add_quiz_collaborator, revoke_quiz_collaborator
from tests.integration.approval_support import approval_class  # noqa: F401
from tests.integration.live_approval_support import (
    answer_question,
    connected,
    create_session,
    end_session,
    join_session,
    open_question,
)


def question(prompt: str) -> dict:
    return {
        "question_text": prompt,
        "choices": [
            {"choice_text": "Yes", "is_correct": True},
            {"choice_text": "No", "is_correct": False},
        ],
    }


def complete_one_question(course, session, player: str, *, correct: bool) -> None:
    join_session(course, player, session)
    with (
        connected(course, "organizer", session) as (host, _),
        connected(course, player, session) as (socket, _),
    ):
        opened = open_question(host, socket, 1)
        answer_question(host, socket, opened, choice_index=0 if correct else 1)
        end_session(host, socket, session["session_id"])


def test_saved_revision_preserves_live_snapshot_search_and_gradebook(
    approval_class, monkeypatch
) -> None:
    course = approval_class
    monkeypatch.setattr(live, "IDLE_TIMEOUT_SECONDS", 15)
    original = {
        "title": "Original review quiz",
        "questions": [question("Original first?"), question("Original second?")],
    }
    updated = {
        "title": "Updated review quiz",
        "questions": [question("Updated first?"), question("Updated second?")],
    }
    approved = course.approve_quiz("owner", original)
    quiz_path = f"{course.path}/quizzes/{approved['quiz_id']}"
    hosted = create_session(course, "owner", approved)
    original_version = approved["version"]
    assert hosted["quiz_version_id"] == original_version["quiz_version_id"]
    join_session(course, "editor", hosted)

    with (
        connected(course, "owner", hosted) as (host, _),
        connected(course, "editor", hosted) as (player, _),
    ):
        first = open_question(host, player, 1)
        assert first["question_text"] == "Original first?"
        answer_question(host, player, first, choice_index=0)

        saved = course.request(
            "owner", "PUT", quiz_path,
            json={**updated, "expected_revision": approved["revision"]},
        ).json()
        publication = course.publish("owner", saved)
        assert publication["version"]["quiz_version_id"] != hosted["quiz_version_id"]
        course.approve(course.submit("owner", publication))

        # The second question is opened only after the new version exists.
        second = open_question(host, player, 2)
        assert second["question_text"] == "Original second?"
        assert [choice["choice_id"] for choice in second["choices"]] == [
            choice["choice_id"] for choice in original_version["questions"][1]["choices"]
        ]
        answer_question(host, player, second, choice_index=0)
        end_session(host, player, hosted["session_id"])

    played = create_session(course, "organizer", publication)
    assert played["quiz_version_id"] == publication["version"]["quiz_version_id"]
    complete_one_question(course, played, "owner", correct=False)
    other = course.approve_quiz("organizer", {
        "title": "Another review quiz", "questions": [question("Another question?")],
    })
    missed = create_session(course, "organizer", other)
    complete_one_question(course, missed, "editor", correct=True)

    hosted_id = hosted["session_id"]
    saved_session = course.request("owner", "GET", f"/sessions/{hosted_id}").json()
    assert saved_session["quiz_version_id"] == original_version["quiz_version_id"]
    assert saved_session["quiz_title"] == original["title"]
    report = course.request(
        "organizer", "GET", f"{course.path}/sessions/{hosted_id}/results"
    ).json()
    assert report["quiz_title"] == original["title"]
    assert [row["text"] for row in report["questions"]] == ["Original first?", "Original second?"]
    assert [row["question_id"] for row in report["questions"]] == [
        row["question_id"] for row in original_version["questions"]
    ]

    history = f"{course.path}/sessions"
    matches = course.request(
        "owner", "GET", history, params={"q": "  ORIGINAL REVIEW  ", "page_size": 1}
    ).json()
    assert matches["pagination"]["total_items"] == 1
    [row] = matches["items"]
    assert (row["session_id"], row["quiz_title"], row["is_host"]) == (
        hosted_id, original["title"], True,
    )
    [new_match] = course.request(
        "owner", "GET", history, params={"q": "updated review"}
    ).json()["items"]
    assert new_match["session_id"] == played["session_id"]

    owner_id = course.accounts["owner"].account_id
    student_path = f"{course.path}/students/{owner_id}"
    student = course.request("organizer", "GET", f"{student_path}/results").json()
    assert (
        student["class_session_count"], student["session_count"],
        student["attendance_session_count"], student["attendance_rate"],
    ) == (3, 1, 2, 0.5)
    by_session = {row["session_id"]: row for row in student["sessions"]}
    assert {
        sid: (row["attendance_status"], row["points"], row["rank"])
        for sid, row in by_session.items()
    } == {
        hosted_id: ("HOSTED", None, None),
        played["session_id"]: ("PLAYED", 0, 1),
        missed["session_id"]: ("ABSENT", None, None),
    }

    csv_response = course.request("organizer", "GET", f"{course.path}/grades/export.csv")
    rows = csv.DictReader(StringIO(csv_response.content.decode("utf-8-sig")))
    owner = next(row for row in rows if row["Email"] == "owner@test.invalid")
    scores = {heading.split(" (")[0]: cell for heading, cell in owner.items() if " (" in heading}
    assert scores == {original["title"]: "Hosted", updated["title"]: "0", other["version"]["title"]: ""}
    assert (owner["Sessions played"], owner["Attendance %"]) == ("1", "50.0")

    xlsx = course.request("organizer", "GET", f"{student_path}/export.xlsx")
    workbook = load_workbook(BytesIO(xlsx.content))
    summary = dict(workbook["Summary"].values)
    assert (summary["Sessions played"], summary["Attendance sessions"], summary["Attendance %"]) == (
        1, 2, 50,
    )
    headers, *exported = workbook["Sessions"].values
    sheets_by_id = {
        row["Session ID"]: row for row in (dict(zip(headers, values, strict=True)) for values in exported)
    }
    assert {
        sid: (row["Attendance"], row["Points"], row["Rank"])
        for sid, row in sheets_by_id.items()
    } == {
        hosted_id: ("Hosted", None, None),
        played["session_id"]: ("Played", 0, 1),
        missed["session_id"]: ("Absent", None, None),
    }


def test_author_credit_matches_history_roster_report_and_exports(
    approval_class, monkeypatch
) -> None:
    course = approval_class
    monkeypatch.setattr(live, "IDLE_TIMEOUT_SECONDS", 15)
    quiz = course.approve_quiz("owner", {
        "title": "Group presentation",
        "questions": [question("Ready?")],
    })
    membership = f"{course.path}/quizzes/{quiz['quiz_id']}/collaborators"
    editor = course.accounts["editor"].account_id
    report_path = f"{course.path}/students/{editor}"
    history_path = f"{course.path}/sessions"

    def share(name):
        course.request(
            "owner", "POST", membership, json={"email": f"{name}@test.invalid"}, status=201
        )

    def complete(player):
        session = create_session(course, "organizer", quiz)
        complete_one_question(course, session, player, correct=False)
        return session["session_id"]

    share("editor")
    hosted = complete("member")
    course.request("owner", "DELETE", f"{membership}/{editor}", status=204)
    absent = complete("member")
    share("editor")
    played = complete("editor")
    unscored = complete("editor")
    # Model a completed session with a join record and a missing result.
    with course.client.app.state.database.session_factory.begin() as db:
        participant_id = db.scalar(select(SessionParticipant.session_participant_id).where(
            SessionParticipant.session_id == unscored,
            SessionParticipant.account_id == editor,
        ))
        removed = db.execute(delete(Result).where(
            Result.session_participant_id == participant_id
        ))
        assert removed.rowcount == 1

    history = course.request("editor", "GET", history_path).json()["items"]
    assert {
        row["session_id"]: (row["attendance_status"], row["is_host"], row["my_score"])
        for row in history
    } == {
        hosted: ("HOSTED", False, None),
        absent: ("ABSENT", False, None),
        played: ("PLAYED", False, 0),
        unscored: ("ABSENT", False, None),
    }
    owner_history = course.request("owner", "GET", history_path).json()["items"]
    assert len(owner_history) == 4
    assert all(
        (row["attendance_status"], row["is_host"], row["my_score"]) == ("HOSTED", False, None)
        for row in owner_history
    )
    course.request(
        "editor", "GET", f"{history_path}/{hosted}/results", status=403
    )

    report = course.request("organizer", "GET", f"{report_path}/results").json()
    assert (report["session_count"], report["attendance_session_count"], report["attendance_rate"]) == (
        1, 3, 0.333,
    )
    assert {
        row["session_id"]: (row["attendance_status"], row["points"])
        for row in report["sessions"]
    } == {
        hosted: ("HOSTED", None),
        absent: ("ABSENT", None),
        played: ("PLAYED", 0),
        unscored: ("ABSENT", None),
    }

    roster = course.request("organizer", "GET", f"{course.path}/students").json()["items"]
    student = next(row for row in roster if row["account_id"] == editor)
    assert student["attendance_rate"] == 0.333
    assert student["recent_attendance_statuses"] == ["ABSENT", "PLAYED", "ABSENT", "HOSTED"]
    assert student["recent_scores"] == [None, 0, None, None]

    grades = course.request("organizer", "GET", f"{course.path}/grades/export.csv")
    entries = csv.reader(StringIO(grades.content.decode("utf-8-sig")))
    exported = next(row for row in entries if row[1] == "editor@test.invalid")
    assert exported[2:8] == ["Hosted", "", "0", "", "1", "33.3"]

    xlsx = course.request("organizer", "GET", f"{report_path}/export.xlsx")
    workbook = load_workbook(BytesIO(xlsx.content))
    headers, *rows = workbook["Sessions"].values
    exported_statuses = {
        row[headers.index("Session ID")]: row[headers.index("Attendance")] for row in rows
    }
    assert exported_statuses == {
        hosted: "Hosted", absent: "Absent", played: "Played", unscored: "Absent",
    }


def test_resharing_preserves_credit_for_legacy_grant(approval_class, monkeypatch) -> None:
    course = approval_class
    monkeypatch.setattr(live, "IDLE_TIMEOUT_SECONDS", 15)
    quiz = course.approve_quiz("owner", {
        "title": "Legacy group presentation",
        "questions": [question("Ready?")],
    })
    quiz_id = quiz["quiz_id"]
    editor_id = course.accounts["editor"].account_id
    # Before migration 0009, sharing created the collaborator row only.
    with course.client.app.state.database.session_factory.begin() as db:
        db.add(QuizCollaborator(
            quiz_id=quiz_id,
            account_id=editor_id,
            shared_by_id=course.accounts["owner"].account_id,
            created_at=datetime.now(UTC).replace(tzinfo=None) - timedelta(days=1),
        ))

    credited = create_session(course, "organizer", quiz)
    complete_one_question(course, credited, "member", correct=True)
    collaborators = f"{course.path}/quizzes/{quiz_id}/collaborators"
    course.request("owner", "DELETE", f"{collaborators}/{editor_id}", status=204)
    revoked = create_session(course, "organizer", quiz)
    complete_one_question(course, revoked, "member", correct=True)
    course.request(
        "owner", "POST", collaborators, json={"email": "editor@test.invalid"}, status=201
    )

    history = course.request("editor", "GET", f"{course.path}/sessions").json()["items"]
    assert {row["session_id"]: row["attendance_status"] for row in history} == {
        credited["session_id"]: "HOSTED",
        revoked["session_id"]: "ABSENT",
    }


def test_collaborator_timestamps_use_utc_on_non_utc_mysql_connections(approval_class) -> None:
    course = approval_class
    quiz = course.create_quiz("owner", {"title": "Shared quiz", "questions": [question("Ready?")]})
    quiz_id = quiz["quiz_id"]
    owner = course.accounts["owner"]
    editor_id = course.accounts["editor"].account_id
    engine = course.client.app.state.database.engine

    with engine.connect() as connection:
        timezone = connection.exec_driver_sql("SELECT @@session.time_zone").scalar_one()
        connection.exec_driver_sql("SET SESSION time_zone = '+08:00'")
        connection.commit()
        try:
            with Session(bind=connection, autoflush=False, expire_on_commit=False) as db:
                earliest = datetime.now(UTC).replace(tzinfo=None) - timedelta(seconds=1)
                grant = add_quiz_collaborator(
                    db, owner, course.class_id, quiz_id,
                    QuizCollaboratorCreate(email="editor@test.invalid"),
                )
                revoke_quiz_collaborator(db, owner, course.class_id, quiz_id, editor_id)
                latest = datetime.now(UTC).replace(tzinfo=None) + timedelta(seconds=1)
                collaborator = db.get(QuizCollaborator, (quiz_id, editor_id))
                shared, revoked = db.scalars(
                    select(QuizCollaboratorEvent)
                    .where(
                        QuizCollaboratorEvent.quiz_id == quiz_id,
                        QuizCollaboratorEvent.account_id == editor_id,
                    )
                    .order_by(QuizCollaboratorEvent.event_id)
                ).all()
                assert earliest <= grant.created_at == shared.occurred_at <= latest
                assert earliest <= collaborator.revoked_at == revoked.occurred_at <= latest
        finally:
            connection.execute(text("SET SESSION time_zone = :timezone"), {"timezone": timezone})
            connection.commit()
