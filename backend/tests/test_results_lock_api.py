"""Locked quiz results: organizers lock a quiz, players then see only their score.

Uses the class-report fixture: Week 1 was played twice in CS 440. Day 0:
Amy 900 (2 right), Zoe 300, Rex 100 (removed later). Day 1: Amy 500.
"""

from datetime import datetime

import pytest

from app.models import (
    Class,
    ClassMembership,
    ClassRole,
    MembershipStatus,
    Quiz,
    Result,
    SessionParticipant,
)
from app.services.results_lock import can_lock_results

from tests.test_class_reports_api import act_as, reports, session_url  # noqa: F401

# Text that only the quiz's content contains: question text and choices.
SECRETS = ("Question 1?", "Question 2?", "Right", "Wrong")


def lock_url(data, quiz_id=None) -> str:
    return f"/classes/{data['class_id']}/quizzes/{quiz_id or data['quiz_id']}/results-lock"


@pytest.fixture
def locked(reports):  # noqa: F811
    """The fixture's quiz moved into the class (it starts without one)."""
    client, identities, data = reports
    with client.app.state.database.session_factory() as db:
        db.get(Quiz, data["quiz_id"]).class_id = data["class_id"]
        db.commit()
    return client, identities, data


def set_lock(client, data, locked_value):
    response = client.put(lock_url(data), json={"locked": locked_value})
    assert response.status_code == 200, response.text
    return response.json()


def assert_scores_only(body, *, points, correct, rank):
    assert body["view"] == "participant"
    assert body["results_locked"] is True
    assert body["questions"] == []
    assert body["corrections"] == []
    [player] = body["players"]
    assert player["answers"] == []
    assert (player["points"], player["correct"], player["rank"]) == (
        points,
        correct,
        rank,
    )
    assert set(player) == {"id", "account_id", "name", "rank", "points", "correct", "answers"}


def assert_no_quiz_content(response):
    for secret in SECRETS:
        assert secret not in response.text


# Locking and unlocking


def test_organizer_locks_and_unlocks(locked) -> None:
    client, identities, data = locked
    act_as(client, identities["coorg"])

    assert set_lock(client, data, True) == {
        "quiz_id": data["quiz_id"],
        "class_id": data["class_id"],
        "results_locked": True,
    }
    detail = client.get(f"/quizzes/{data['quiz_id']}").json()
    assert detail["results_locked"] is True
    assert detail["can_lock_results"] is True

    assert set_lock(client, data, False)["results_locked"] is False
    assert client.get(f"/quizzes/{data['quiz_id']}").json()["results_locked"] is False


def test_locking_is_idempotent_and_keeps_the_quiz_revision(locked) -> None:
    client, identities, data = locked
    before = client.get(f"/quizzes/{data['quiz_id']}").json()["revision"]

    set_lock(client, data, True)
    set_lock(client, data, True)

    after = client.get(f"/quizzes/{data['quiz_id']}").json()
    assert after["revision"] == before
    assert after["results_locked"] is True


@pytest.mark.parametrize(
    ("who", "status", "code"),
    [
        ("amy", 403, "not_class_organizer"),
        ("member", 403, "not_class_organizer"),
        ("rex", 404, "class_not_found"),
        ("invited", 404, "class_not_found"),
        ("nonmember", 404, "class_not_found"),
        ("global", 404, "class_not_found"),
    ],
)
def test_only_organizers_can_lock(locked, who, status, code) -> None:
    client, identities, data = locked
    act_as(client, identities[who])

    response = client.put(lock_url(data), json={"locked": True})

    assert response.status_code == status
    assert response.json()["error"]["code"] == code
    act_as(client, identities["owner"])
    assert client.get(f"/quizzes/{data['quiz_id']}").json()["results_locked"] is False


def test_student_who_owns_a_quiz_cannot_unlock_it(locked) -> None:
    client, identities, data = locked
    with client.app.state.database.session_factory() as db:
        quiz = db.get(Quiz, data["quiz_id"])
        quiz.author_id = data["ids"]["amy"]
        quiz.results_locked = True
        db.commit()
    act_as(client, identities["amy"])

    assert client.get(f"/quizzes/{data['quiz_id']}").json()["can_lock_results"] is False
    response = client.put(lock_url(data), json={"locked": False})

    assert response.status_code == 403
    assert response.json()["error"]["code"] == "not_class_organizer"


def test_lock_rejects_a_quiz_from_another_class(locked) -> None:
    client, identities, data = locked
    with client.app.state.database.session_factory() as db:
        other = db.query(Class).filter(Class.name == "Other").one()
        other_quiz = Quiz(author_id=data["ids"]["owner"], class_id=other.class_id)
        db.add(other_quiz)
        db.commit()
        other_quiz_id = other_quiz.quiz_id

    response = client.put(lock_url(data, other_quiz_id), json={"locked": True})
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "quiz_not_found"


@pytest.mark.parametrize("body", [{}, {"locked": "true"}, {"locked": 1}, {"locked": True, "x": 1}])
def test_lock_body_must_be_a_real_boolean(locked, body) -> None:
    client, _, data = locked

    response = client.put(lock_url(data), json=body)

    assert response.status_code == 422


# What players get while locked


def test_class_report_shows_a_player_only_their_score(locked) -> None:
    client, identities, data = locked
    set_lock(client, data, True)
    act_as(client, identities["amy"])

    response = client.get(session_url(data, "first"))

    assert response.status_code == 200
    assert_scores_only(response.json(), points=900, correct=2, rank=1)
    assert_no_quiz_content(response)


def test_session_report_shows_a_player_only_their_score(locked) -> None:
    client, identities, data = locked
    set_lock(client, data, True)
    act_as(client, identities["zoe"])

    for path in (
        f"/sessions/{data['first']}/report",
        f"/sessions/{data['first']}/report?personal=true",
    ):
        response = client.get(path)
        assert response.status_code == 200
        assert_scores_only(response.json(), points=300, correct=1, rank=2)
        assert_no_quiz_content(response)


def test_lock_covers_every_session_of_the_quiz(locked) -> None:
    client, identities, data = locked
    set_lock(client, data, True)
    act_as(client, identities["amy"])

    response = client.get(f"/sessions/{data['second']}/report")

    assert_scores_only(response.json(), points=500, correct=1, rank=1)
    assert_no_quiz_content(response)


def test_removed_player_gets_nothing_more_while_locked(locked) -> None:
    client, identities, data = locked
    set_lock(client, data, True)
    act_as(client, identities["rex"])

    response = client.get(f"/sessions/{data['first']}/report")

    assert response.status_code in (403, 404)
    assert_no_quiz_content(response)


def test_organizer_and_host_keep_the_full_report(locked) -> None:
    client, identities, data = locked
    set_lock(client, data, True)

    for who, path in (
        ("coorg", session_url(data, "first")),
        ("owner", f"/sessions/{data['first']}/report"),
    ):
        act_as(client, identities[who])
        body = client.get(path).json()
        assert body["view"] == "host"
        assert body["results_locked"] is True
        assert [q["text"] for q in body["questions"]] == ["Question 1?", "Question 2?"]
        assert all(len(p["answers"]) == 2 for p in body["players"])


def test_unlocking_gives_players_their_answers_back(locked) -> None:
    client, identities, data = locked
    set_lock(client, data, True)
    set_lock(client, data, False)
    act_as(client, identities["amy"])

    body = client.get(session_url(data, "first")).json()

    assert body["results_locked"] is False
    assert [q["text"] for q in body["questions"]] == ["Question 1?", "Question 2?"]
    assert body["questions"][0]["choices"][0]["correct"] is True
    assert [a["state"] for a in body["players"][0]["answers"]] == ["correct", "correct"]


def test_final_standings_still_show_scores_while_locked(locked) -> None:
    client, identities, data = locked
    set_lock(client, data, True)
    act_as(client, identities["zoe"])

    response = client.get(f"/sessions/{data['first']}/results")

    assert response.status_code == 200
    assert_no_quiz_content(response)


# Lists say which quizzes are locked


def test_lists_flag_locked_quizzes(locked) -> None:
    client, identities, data = locked
    set_lock(client, data, True)

    presented = client.get(f"/classes/{data['class_id']}/presented-quizzes").json()
    assert [q["results_locked"] for q in presented["items"]] == [True]

    act_as(client, identities["amy"])
    sessions = client.get(f"/classes/{data['class_id']}/sessions").json()["items"]
    assert sessions and all(s["results_locked"] is True for s in sessions)


def test_reports_say_who_may_lock(locked) -> None:
    client, identities, data = locked

    for who, path, expected in (
        ("owner", f"/sessions/{data['first']}/report", True),
        ("coorg", session_url(data, "first"), True),
        ("amy", session_url(data, "first"), False),
        ("amy", f"/sessions/{data['first']}/report", False),
    ):
        act_as(client, identities[who])
        assert client.get(path).json()["can_lock_results"] is expected


# Review fixes (PR #206)


def test_lock_belongs_to_the_quizs_own_class(locked) -> None:
    """A session hosted in CS 440 of a quiz now in Other: only Other's
    organizers may lock, and the report sends them there."""
    client, identities, data = locked
    with client.app.state.database.session_factory() as db:
        other = db.query(Class).filter(Class.name == "Other").one()
        db.add(
            ClassMembership(
                class_id=other.class_id,
                account_id=data["ids"]["owner"],
                role=ClassRole.ORGANIZER,
                status=MembershipStatus.ACTIVE,
            )
        )
        db.get(Quiz, data["quiz_id"]).class_id = other.class_id
        db.commit()
        other_id = other.class_id

    act_as(client, identities["coorg"])
    body = client.get(session_url(data, "first")).json()
    assert body["quiz_class_id"] == other_id
    assert body["can_lock_results"] is False

    act_as(client, identities["owner"])
    body = client.get(f"/sessions/{data['first']}/report").json()
    assert body["can_lock_results"] is True
    assert body["quiz_class_id"] == other_id
    moved = client.put(
        f"/classes/{other_id}/quizzes/{data['quiz_id']}/results-lock",
        json={"locked": True},
    )
    assert moved.status_code == 200
    assert client.put(lock_url(data), json={"locked": False}).status_code == 404


def test_quiz_without_a_class_offers_no_lock(reports) -> None:  # noqa: F811
    client, identities, data = reports
    body = client.get(f"/sessions/{data['first']}/report").json()
    assert body["quiz_class_id"] is None
    assert body["can_lock_results"] is False


def test_a_trashed_quiz_can_still_be_unlocked(locked) -> None:
    client, identities, data = locked
    set_lock(client, data, True)
    with client.app.state.database.session_factory() as db:
        db.get(Quiz, data["quiz_id"]).deleted_at = datetime(2026, 11, 1)
        db.commit()

    act_as(client, identities["amy"])
    assert client.get(session_url(data, "first")).json()["questions"] == []

    act_as(client, identities["coorg"])
    assert client.get(session_url(data, "first")).json()["can_lock_results"] is True
    assert set_lock(client, data, False)["results_locked"] is False

    act_as(client, identities["amy"])
    body = client.get(session_url(data, "first")).json()
    assert [q["text"] for q in body["questions"]] == ["Question 1?", "Question 2?"]


def test_trashed_class_offers_no_lock(locked) -> None:
    client, identities, data = locked
    with client.app.state.database.session_factory() as db:
        db.get(Class, data["class_id"]).deleted_at = datetime(2026, 11, 1)
        db.commit()
        assert can_lock_results(db, identities["owner"], data["class_id"]) is False
    assert client.put(lock_url(data), json={"locked": True}).status_code == 404


def test_organizer_who_played_keeps_the_full_report(locked) -> None:
    client, identities, data = locked
    with client.app.state.database.session_factory() as db:
        participant = SessionParticipant(
            session_id=data["first"], account_id=data["ids"]["coorg"]
        )
        db.add(participant)
        db.flush()
        db.add(
            Result(
                session_participant_id=participant.session_participant_id,
                total_score=0,
                correct_count=0,
                final_rank=4,
            )
        )
        db.commit()
    set_lock(client, data, True)
    act_as(client, identities["coorg"])

    body = client.get(f"/sessions/{data['first']}/report?personal=true").json()

    assert body["view"] == "participant"
    assert body["results_locked"] is True
    assert [q["text"] for q in body["questions"]] == ["Question 1?", "Question 2?"]
    assert len(body["players"][0]["answers"]) == 2
