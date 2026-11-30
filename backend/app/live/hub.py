import asyncio
import logging
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any, TypeVar

from fastapi import FastAPI, WebSocket
from pydantic import BaseModel

from app.auth import CurrentAccount
from app.database import run_in_db_session
from app.errors import APIError
from app.models import LiveSession, LiveSessionStatus
from app.live.protocol import CloseCode, encode
from app.live.snapshot import (
    LiveRole,
    active_participant_count,
    host_results_view,
    open_question_deadlines,
    participant_results_view,
)
from app.schemas.live_question import QuestionClosedEvent
from app.schemas.results import FinalResults, participant_final_view
from app.services.live_questions import answer_progress, close_question_if_ready, open_question
from app.services.results import get_closed_question_results
from app.services.session_end import (
    ParticipantLeft,
    abandon_session,
    class_departure,
    live_class_session_ids,
    live_session_ids,
)

logger = logging.getLogger(__name__)

T = TypeVar("T")
DEADLINE_SLACK_SECONDS = 0.25


def _utc_now() -> datetime:
    return datetime.now(UTC).replace(tzinfo=None)


def _validate_countdown(db, account, session_id):
    session = db.get(LiveSession, session_id)
    if session is None or session.host_id != account.account_id:
        raise APIError(403, "session_host_denied", "Only this session's host can start it.")
    if session.status != LiveSessionStatus.LOBBY:
        raise APIError(409, "session_not_lobby", "The quiz has already started.")
    if active_participant_count(db, session_id) < 1:
        raise APIError(409, "no_participants", "Wait for a participant to join.")


@dataclass(eq=False)
class LiveConnection:
    websocket: WebSocket
    session_id: int
    account: CurrentAccount
    role: LiveRole
    session_participant_id: int | None
    send_lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    # False until session_state has been sent; nothing else goes out before it.
    ready: bool = False
    # True once the server closed it on purpose (session ended, or left).
    closed: bool = False


class LiveHub:
    """In-memory registry of live sockets for one uvicorn worker (§8.3).

    The database stays the source of truth: every method that changes state
    commits through a service first, and only then sends news to sockets.
    """

    def __init__(self, app: FastAPI):
        self._app = app
        self._sessions: dict[int, dict[int, LiveConnection]] = {}
        self._timers: dict[int, asyncio.Task] = {}
        self._countdowns: dict[int, asyncio.Task] = {}
        self._countdown_numbers: dict[int, int] = {}
        # When each live session was last seen without a host socket (§5).
        self._host_away_since: dict[int, datetime] = {}
        self._reaper: asyncio.Task | None = None
        # Roster updates (_announce_roster) go out one at a time per session.
        # A session's lock lives while it has sockets or updates waiting for or
        # holding it (_roster_pending); see _drop_roster_lock_if_idle.
        self._roster_locks: dict[int, asyncio.Lock] = {}
        self._roster_pending: dict[int, int] = {}
        self._roster_tasks: set[asyncio.Task] = set()

    # Database -----------------------------------------------------------

    async def run_db(self, fn: Callable[..., T], *args: Any, **kwargs: Any) -> T:
        """Run a sync service call with its own short-lived DB session (§8.1)."""
        return await run_in_db_session(self._app, fn, *args, **kwargs)

    # Registry -----------------------------------------------------------

    def host_connected(self, session_id: int) -> bool:
        return any(
            conn.role == "host"
            for conn in self._sessions.get(session_id, {}).values()
        )

    async def connect(
        self,
        conn: LiveConnection,
        build_snapshot: Callable[[], Awaitable[BaseModel | dict]],
    ) -> None:
        """Register a socket and send its session_state before anything else.

        The socket's send lock is held from registration until the snapshot is
        on the wire. A broadcast that targets it meanwhile waits on that lock
        (asyncio locks are FIFO), so it is delivered after session_state, in
        order. Nothing called while the lock is held may send to this socket.
        """
        async with conn.send_lock:
            connections = self._sessions.setdefault(conn.session_id, {})
            previous = connections.get(conn.account.account_id)
            connections[conn.account.account_id] = conn
            if previous is not None:
                await self._close(previous, CloseCode.REPLACED, "replaced")
            state = await build_snapshot()
            if isinstance(state, BaseModel):
                state = state.model_dump()
            state["countdown"] = self._countdown_numbers.get(conn.session_id)
            await conn.websocket.send_text(encode(state))
            conn.ready = True
        if conn.role == "host":
            self._host_away_since.pop(conn.session_id, None)
            await self.broadcast(
                conn.session_id,
                {"type": "host_status", "connected": True},
                role="participant",
            )

    async def disconnect(self, conn: LiveConnection) -> None:
        connections = self._sessions.get(conn.session_id)
        if not connections or connections.get(conn.account.account_id) is not conn:
            return  # already replaced by a newer socket
        del connections[conn.account.account_id]
        if not connections:
            del self._sessions[conn.session_id]
            self._drop_roster_lock_if_idle(conn.session_id)
        if conn.role == "host" and not self.host_connected(conn.session_id):
            await self.cancel_countdown(conn.session_id)
            self._host_away_since[conn.session_id] = _utc_now()
        if conn.role == "host" and conn.ready:
            await self.broadcast(
                conn.session_id,
                {"type": "host_status", "connected": False},
                role="participant",
            )

    # Sending ------------------------------------------------------------

    async def send(self, conn: LiveConnection, payload: BaseModel | dict) -> None:
        try:
            async with conn.send_lock:
                if not conn.ready:
                    return  # snapshot never went out; the socket is closing
                await conn.websocket.send_text(encode(payload))
        except Exception:  # dead socket; its receive loop will clean it up
            logger.debug("Dropped message to a closed socket", exc_info=True)

    async def broadcast(
        self,
        session_id: int,
        payload: BaseModel | dict,
        *,
        role: LiveRole | None = None,
    ) -> None:
        targets = [
            conn
            for conn in list(self._sessions.get(session_id, {}).values())
            if role is None or conn.role == role
        ]
        await asyncio.gather(*(self.send(conn, payload) for conn in targets))

    async def _close(self, conn: LiveConnection, code: int, reason: str) -> None:
        try:
            await conn.websocket.close(code=code, reason=reason)
        except Exception:
            logger.debug("Socket was already closed", exc_info=True)

    # Question lifecycle -------------------------------------------------

    async def start_countdown(self, conn: LiveConnection) -> None:
        await self.run_db(_validate_countdown, conn.account, conn.session_id)
        sid = conn.session_id
        if self._sessions.get(sid, {}).get(conn.account.account_id) is not conn:
            raise APIError(409, "host_disconnected", "Reconnect before starting the quiz.")
        if sid in self._countdowns:
            return  # Duplicate clicks must not restart the clock.
        self._countdown_numbers[sid] = 3
        self._countdowns[sid] = asyncio.create_task(self._count_down(conn))

    async def cancel_countdown(self, session_id: int) -> None:
        task = self._countdowns.get(session_id)
        # Once opening begins, let the transaction and its broadcast finish.
        if task is not None and session_id in self._countdown_numbers:
            self._countdown_numbers.pop(session_id, None)
            self._countdowns.pop(session_id, None)
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
            await self.broadcast(session_id, {"type": "countdown_cancelled"})

    async def _count_down(self, conn: LiveConnection) -> None:
        sid = conn.session_id
        loop = asyncio.get_running_loop()
        started = loop.time()
        try:
            for number in (3, 2, 1):
                self._countdown_numbers[sid] = number
                await self.broadcast(sid, {"type": "countdown_tick", "number": number})
                await asyncio.sleep(max(0, started + (4 - number) - loop.time()))
            self._countdown_numbers.pop(sid, None)
            await self.run_db(_validate_countdown, conn.account, sid)
            event = await self.run_db(open_question, conn.account, sid, 1)
            await self.broadcast(sid, event)
            self.schedule_deadline(sid, event.session_question_id, event.closes_at)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            await self.broadcast(sid, {"type": "countdown_cancelled"})
            await self.send(conn, {"type": "error", "request_id": None,
                "code": exc.code if isinstance(exc, APIError) else "start_failed",
                "message": exc.message if isinstance(exc, APIError) else "Could not start the quiz. Please try again."})
            if not isinstance(exc, APIError):
                logger.exception("Countdown failed for session %s", sid)
        finally:
            if self._countdowns.get(sid) is asyncio.current_task():
                self._countdowns.pop(sid, None)
                self._countdown_numbers.pop(sid, None)

    def countdown_running(self, session_id: int) -> bool:
        return session_id in self._countdowns

    def schedule_deadline(
        self,
        session_id: int,
        session_question_id: int,
        closes_at: datetime,
    ) -> None:
        existing = self._timers.get(session_question_id)
        if existing is not None and not existing.done():
            return
        delay = (closes_at - _utc_now()).total_seconds() + DEADLINE_SLACK_SECONDS
        self._timers[session_question_id] = asyncio.create_task(
            self._deadline(session_id, session_question_id, max(delay, 0))
        )

    async def _deadline(
        self, session_id: int, session_question_id: int, delay: float
    ) -> None:
        try:
            await asyncio.sleep(delay)
            await self.try_close(session_id, session_question_id)
        except asyncio.CancelledError:
            raise
        except Exception:
            logger.exception(
                "Deadline close failed for session question %s", session_question_id
            )
        finally:
            if self._timers.get(session_question_id) is asyncio.current_task():
                del self._timers[session_question_id]

    async def participant_joined(
        self,
        session_id: int,
        session_participant_id: int,
        display_name: str,
        avatar_key: str | None = None,
    ) -> None:
        """Hook run after a committed REST join; tells the room (§4)."""
        try:
            await self._announce_roster(
                session_id,
                {
                    "type": "participant_joined",
                    "session_participant_id": session_participant_id,
                    "display_name": display_name,
                    "avatar_key": avatar_key,
                },
            )
        except Exception:
            logger.exception("Join hook failed for session %s", session_id)

    async def _announce_roster(self, session_id: int, event: dict) -> None:
        """Tell the room someone joined or left (§4).

        The host gets the roster event; players get only the new count
        (participant_count), never other players' names or ids. The count is
        read when the update is sent, one update at a time per session, so a
        slow update can't follow a newer one with an older count (a leave and
        a join overlapping).
        """
        lock = self._roster_locks.setdefault(session_id, asyncio.Lock())
        self._roster_pending[session_id] = self._roster_pending.get(session_id, 0) + 1
        try:
            async with lock:
                count = await self.run_db(active_participant_count, session_id)
                await self.broadcast(
                    session_id, {**event, "participant_count": count}, role="host"
                )
                await self.broadcast(
                    session_id,
                    {"type": "participant_count", "participant_count": count},
                    role="participant",
                )
        finally:
            remaining = self._roster_pending[session_id] - 1
            if remaining:
                self._roster_pending[session_id] = remaining
            else:
                del self._roster_pending[session_id]
                self._drop_roster_lock_if_idle(session_id)

    def _drop_roster_lock_if_idle(self, session_id: int) -> None:
        """Forget a session's roster lock once nothing can use it.

        Dropping it while an update still holds it would let the next update
        make a second lock and run alongside the first, so a stale count could
        land after a newer one (the last socket leaving mid-update, then a
        reconnect and a join).
        """
        if session_id not in self._sessions and session_id not in self._roster_pending:
            self._roster_locks.pop(session_id, None)

    async def after_answer(self, session_id: int, session_question_id: int) -> None:
        """Hook run after every committed answer, from WebSocket or REST."""
        try:
            progress = await self.run_db(
                answer_progress, session_id, session_question_id
            )
            await self.broadcast(
                session_id,
                {
                    "type": "answer_progress",
                    "session_question_id": session_question_id,
                    "answered_count": progress.answered_count,
                    "eligible_count": progress.eligible_count,
                },
                role="host",
            )
            await self.try_close(session_id, session_question_id)
        except Exception:
            logger.exception(
                "After-answer hook failed for session question %s",
                session_question_id,
            )

    async def try_close(self, session_id: int, session_question_id: int) -> bool:
        """Close if ready. Only the caller that wins the UPDATE broadcasts (§6)."""
        event = await self.run_db(
            close_question_if_ready, session_id, session_question_id
        )
        if event is None:
            return False
        await self.question_closed(session_id, event)
        return True

    async def question_closed(
        self, session_id: int, event: QuestionClosedEvent
    ) -> None:
        """Broadcast a committed close, then the results (§6).

        Only the caller that won the conditional UPDATE may call this.
        """
        timer = self._timers.pop(event.session_question_id, None)
        if timer is not None and timer is not asyncio.current_task():
            timer.cancel()
        await self.broadcast(session_id, event)
        await self.publish_results(session_id, event.session_question_id)

    async def session_ended(self, session_id: int, results: FinalResults) -> None:
        """Send everyone their final view, then close every socket with 1000."""
        await self.cancel_countdown(session_id)
        connections = self._sessions.pop(session_id, {})
        self._drop_roster_lock_if_idle(session_id)
        self._host_away_since.pop(session_id, None)
        await asyncio.gather(
            *(
                self._finish(
                    conn,
                    {
                        "type": "session_ended",
                        "reason": results.status,
                        **(
                            results.model_dump()
                            if conn.role == "host"
                            else participant_final_view(
                                results, conn.session_participant_id
                            ).model_dump()
                        ),
                    },
                    reason="session_ended",
                )
                for conn in connections.values()
            )
        )

    async def participant_left(self, conn: LiveConnection, left: ParticipantLeft) -> None:
        """Close the leaver's socket, then tell the room (§4)."""
        if left.participant_count == 0:
            await self.cancel_countdown(conn.session_id)
        connections = self._sessions.get(conn.session_id, {})
        if connections.get(conn.account.account_id) is conn:
            del connections[conn.account.account_id]
        await self._finish(conn, None, reason="left")
        # This runs in the leaver's socket handler, which is cancelled once
        # that socket closes; the room's update must not go down with it.
        task = asyncio.create_task(
            self._announce_roster(
                conn.session_id,
                {
                    "type": "participant_left",
                    "session_participant_id": left.session_participant_id,
                    "display_name": left.display_name,
                },
            )
        )
        self._roster_tasks.add(task)
        task.add_done_callback(self._roster_tasks.discard)
        await asyncio.shield(task)

    async def evict_class_member(
        self,
        class_id: int,
        account_id: int,
        left_sessions: Sequence[int] = (),
    ) -> None:
        """Close an account's live sockets in the class's sessions.

        Hook run after a committed removal or leave. Answers and reconnects
        already check membership; this also stops broadcasts to sockets that
        were open when the account stopped being an active member. A removed
        host loses control the same way. left_sessions are the sessions whose
        participant row the same transaction marked as left; their hosts get
        the new count, and an open question closes if everyone left has now
        answered.
        """
        try:
            session_ids = await self.run_db(live_class_session_ids, class_id)
        except Exception:
            logger.exception("Could not look up live sessions for class %s", class_id)
            return
        for session_id in session_ids:
            conn = self._sessions.get(session_id, {}).get(account_id)
            if conn is None:
                continue
            # Unregister first, so no broadcast reaches it from here on.
            await self.disconnect(conn)
            await self._finish(
                conn, None, reason="not_class_member", code=CloseCode.FORBIDDEN
            )
        for session_id in left_sessions:
            try:
                departure = await self.run_db(class_departure, session_id, account_id)
                if departure is None:
                    continue
                left, open_question_id = departure
                if left.participant_count == 0:
                    await self.cancel_countdown(session_id)
                await self._announce_roster(
                    session_id,
                    {
                        "type": "participant_left",
                        "session_participant_id": left.session_participant_id,
                        "display_name": left.display_name,
                    },
                )
                if open_question_id is not None:
                    # Same as after an answer: new progress, maybe close now.
                    await self.after_answer(session_id, open_question_id)
            except Exception:
                logger.exception(
                    "Could not update session %s after a class departure", session_id
                )

    async def _finish(
        self,
        conn: LiveConnection,
        payload: BaseModel | dict | None,
        *,
        reason: str,
        code: int = CloseCode.NORMAL,
    ) -> None:
        """Send a last message (if any) and close normally, in that order."""
        async with conn.send_lock:
            try:
                if payload is not None and conn.ready:
                    await conn.websocket.send_text(encode(payload))
            except Exception:
                logger.debug("Dropped final message to a closed socket", exc_info=True)
            conn.ready = False
            conn.closed = True
            await self._close(conn, code, reason)

    async def publish_results(self, session_id: int, session_question_id: int) -> None:
        snapshot = await self.run_db(
            get_closed_question_results, session_id, session_question_id
        )
        connections = list(self._sessions.get(session_id, {}).values())
        await asyncio.gather(
            *(
                self.send(
                    conn,
                    host_results_view(snapshot)
                    if conn.role == "host"
                    else participant_results_view(
                        snapshot, conn.session_participant_id
                    ),
                )
                for conn in connections
            )
        )

    async def sweep(self, session_id: int | None = None) -> None:
        """Close overdue OPEN questions and re-arm timers lost on restart (§6)."""
        now = _utc_now()
        for sid, sqid, closes_at in await self.run_db(
            open_question_deadlines, session_id
        ):
            if closes_at is None:
                continue
            if closes_at <= now:
                await self.try_close(sid, sqid)
            else:
                self.schedule_deadline(sid, sqid, closes_at)

    # Abandoned sessions -------------------------------------------------

    async def reap_abandoned(self, abandon_after_seconds: float) -> None:
        """End every LOBBY/ACTIVE session whose host has been away too long.

        The clock starts when the host socket leaves, or, for a session never
        seen with a host since this process started, at the first pass that
        finds it host-less. A host who reconnects resets it (§5).
        """
        now = _utc_now()
        live = set(await self.run_db(live_session_ids))
        for session_id in list(self._host_away_since):
            if session_id not in live:
                del self._host_away_since[session_id]
        for session_id in live:
            if self.host_connected(session_id):
                continue
            away_since = self._host_away_since.setdefault(session_id, now)
            if (now - away_since).total_seconds() < abandon_after_seconds:
                continue
            try:
                ended = await self.run_db(abandon_session, session_id)
                if ended is None:
                    continue
                logger.info("Ended abandoned session %s", session_id)
                if ended.closed_question is not None:
                    await self.question_closed(session_id, ended.closed_question)
                await self.session_ended(session_id, ended.results)
            except Exception:
                logger.exception("Could not end abandoned session %s", session_id)

    def start_reaper(
        self, abandon_after_seconds: float, check_every_seconds: float
    ) -> None:
        async def loop() -> None:
            while True:
                await asyncio.sleep(check_every_seconds)
                try:
                    await self.reap_abandoned(abandon_after_seconds)
                except Exception:
                    logger.exception("Abandoned-session check failed")

        self._reaper = asyncio.create_task(loop())

    async def shutdown(self) -> None:
        if self._reaper is not None:
            self._reaper.cancel()
            await asyncio.gather(self._reaper, return_exceptions=True)
            self._reaper = None
        timers = list(self._timers.values()) + list(self._countdowns.values())
        self._countdowns.clear()
        self._countdown_numbers.clear()
        self._timers.clear()
        for timer in timers:
            timer.cancel()
        await asyncio.gather(*timers, return_exceptions=True)
