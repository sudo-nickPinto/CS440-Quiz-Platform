"""get_account_record ends its transaction before the route runs (#189).

Every authenticated request goes through it, so a connection left checked
out here is what starved the pool when a whole class joined at once.
"""

from types import SimpleNamespace

import pytest
from fastapi.security import HTTPAuthorizationCredentials

from app import auth


class RecordingSession:
    def __init__(self) -> None:
        self.calls: list[str] = []

    def commit(self) -> None:
        self.calls.append("commit")

    def rollback(self) -> None:
        self.calls.append("rollback")


@pytest.fixture(autouse=True)
def stub_auth0(monkeypatch) -> None:
    # On the demo branch get_account_record validates the Auth0 token itself
    # (after checking for a guest token), so stub that step instead of
    # passing claims in.
    def fake_current_user(request, creds):
        if creds is None:
            raise auth.APIError(401, "missing_token", "Missing bearer token")
        return {"sub": "auth0|someone"}

    monkeypatch.setattr(auth, "current_user", fake_current_user)


def call(db: RecordingSession):
    request = SimpleNamespace(
        app=SimpleNamespace(
            state=SimpleNamespace(settings=SimpleNamespace(auth0_domain="tenant"))
        )
    )
    creds = HTTPAuthorizationCredentials(scheme="Bearer", credentials="token")
    return auth.get_account_record(request, creds, db)


def test_commits_once_the_account_is_loaded(monkeypatch) -> None:
    record = {"account_id": 7}
    monkeypatch.setattr(auth, "get_or_create_account", lambda *args: record)
    db = RecordingSession()

    assert call(db) is record
    assert db.calls == ["commit"]


def test_rolls_back_and_reraises_when_loading_fails(monkeypatch) -> None:
    def broken(*args):
        raise RuntimeError("database went away")

    monkeypatch.setattr(auth, "get_or_create_account", broken)
    db = RecordingSession()

    with pytest.raises(RuntimeError, match="database went away"):
        call(db)
    assert db.calls == ["rollback"]


def test_missing_token_touches_nothing() -> None:
    db = RecordingSession()
    request = SimpleNamespace()

    with pytest.raises(auth.APIError) as error:
        auth.get_account_record(request, None, db)
    assert error.value.status_code == 401
    assert db.calls == []
