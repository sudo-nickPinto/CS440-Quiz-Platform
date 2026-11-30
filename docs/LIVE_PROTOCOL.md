# Live session protocol

How a host and participants play a quiz in real time. This is the contract between the FastAPI WebSocket handler (not written yet) and the React live screens (not written yet). Both sides build against this file. If the code needs to differ, change this file in the same PR.

It builds on code already in `main`:

| Piece | Where | What it gives us |
|---|---|---|
| Create / join a session | `services/sessions.py` (#28) | `live_session` in `LOBBY`, six-digit code, `session_participant` rows |
| Open / close a question | `services/live_questions.py` (#35) | `open_question()`, `close_question_if_ready()`, `QuestionOpenedEvent`, `QuestionClosedEvent` |
| Submit and score an answer | `services/responses.py`, `services/scoring.py` (#27) | `submit_response()`, speed score, hidden until close |
| Results after a question | `services/results.py` (#34) | `get_closed_question_results()` → `ClosedQuestionResultsSnapshot` |

**The rule behind everything here: the database is the source of truth, and the WebSocket only carries news about it.** Every command runs a service function that commits to MySQL first. Only then does the server send events. A client that reconnects is sent a fresh snapshot built from the database, not a replay of messages it missed.

## 1. State machines

### Session (`live_session.status`)

```mermaid
stateDiagram-v2
    [*] --> LOBBY: POST /quizzes/{id}/sessions
    LOBBY --> ACTIVE: host opens question 1 (open_question)
    LOBBY --> CANCELLED: host cancels (cancel_session, NEW)
    ACTIVE --> COMPLETED: host ends (end_session, NEW)
    COMPLETED --> [*]
    CANCELLED --> [*]
```

- **Joining** (`POST /sessions/join`) works in `LOBBY` and `ACTIVE`. Someone who joins while a question is open waits for the next one, because they are not in that question's roster (§5).
- `active_join_code` is a generated column that becomes `NULL` once the session reaches `COMPLETED` or `CANCELLED`, so the code can be reused.
- `ended_at` is set on `COMPLETED` and on `CANCELLED`.

### Question (`session_question.status`)

```mermaid
stateDiagram-v2
    [*] --> OPEN: open_question(order = current + 1)
    OPEN --> CLOSED: everyone in roster answered (ALL_ANSWERED)
    OPEN --> CLOSED: now >= closes_at (DEADLINE)
    OPEN --> CLOSED: host skips (close_question_now, NEW, reason HOST)
    CLOSED --> [*]
```

- Questions open strictly in order. Only one can be open at a time, and a closed question never reopens. All of this is enforced by `open_question()`.
- The server sets `opened_at` and `closes_at`. The client's clock is only used to draw the countdown.
- The `PENDING` status exists in the schema but is unused: a row is created already `OPEN`.

## 2. Connection

```
ws(s)://<api-host>/ws/sessions/{session_id}
```

One endpoint for hosts and participants alike. The server works out the role from the database: `live_session.host_id` means host, and a `session_participant` row with `left_at IS NULL` means participant. Anyone else is refused. Admins get no live access in the MVP (§9, open question 2).

### Authentication: first message, not URL

Browsers can't set an `Authorization` header on a WebSocket. Putting the token in the URL would leak it into server and proxy logs. So:

1. The client connects and must send `{"type": "auth", "token": "<Auth0 access token>"}` as its **first message within 5 seconds**.
2. The server verifies it with the same code as HTTP (`current_user` → `get_or_create_account`), checks that `is_active` is true, and resolves the role.
3. On success, the server sends `session_state` (§4). On failure, it closes the socket with a code from §7.

**`session_state` is always the first server message after a successful `auth`.** The socket gets no broadcasts until its snapshot has been sent. Any event that happens while the snapshot is being built is queued and delivered after it. The snapshot is built from the database, so a queued event may repeat what the snapshot already shows, and clients must treat such repeats as harmless.

The access token's expiry is checked only at connect time. A connection that outlives the token stays open, and its next reconnect needs a fresh token, which `getAccessTokenSilently()` provides.

### Keep-alive

The client sends `{"type": "ping"}` every 25 s and the server answers `{"type": "pong"}`. After 60 s of silence the server drops the socket. Dropping a socket **does not** remove the participant from the session (§5).

## 3. Message format

Every message in either direction is one JSON object with a `type` field. Event payloads are **flat**, the same shape as the Pydantic models already in `schemas/live_question.py`, rather than wrapped in `{type, data}`.

A command may carry an optional `request_id` (any string the client chooses). The `ack` or `error` the server sends back includes the same `request_id`, so the client can match the reply to its button press.

Times are ISO-8601 UTC strings. The server's DB timestamps have no timezone, so the server appends `Z` when it serializes them.

## 4. Events

### Client → server

| `type` | Who | Fields | Server action |
|---|---|---|---|
| `auth` | anyone, first message | `token` | §2 |
| `ping` | anyone | — | reply `pong` |
| `open_question` | host | `question_order` | `open_question()` → broadcast `question_opened`, schedule the deadline check (§6) |
| `start_countdown` | host | none | In the lobby with at least one participant, broadcast 3, 2, 1 at one-second intervals, then open question 1 on the server. Duplicate starts do not restart it. |
| `cancel_countdown` | host | none | Return everyone to the lobby before question opening begins. |
| `close_question` | host | `session_question_id` | **NEW**: force-close now with reason `HOST`, then the same steps as an automatic close |
| `submit_answer` | participant | `session_question_id`, `choice_id` | `submit_response()` → `ack` to the sender only → `close_question_if_ready()` (§6) |
| `end_session` | host | — | **NEW** `end_session()`: closes any open question, writes `result` rows, sets `COMPLETED` → broadcast `session_ended` |
| `cancel_session` | host, `LOBBY` only | — | **NEW** `cancel_session()` → `CANCELLED` → broadcast `session_ended` with `reason: "CANCELLED"` |
| `leave` | participant | — | **NEW**: sets `left_at` and closes the socket |

`POST /sessions/{id}/questions/{qid}/responses` (`submit_response_route` in `api/routes/responses.py`) stays as it is. After `submit_response()` commits, it must run the same after-answer hook (`answer_progress` + `close_question_if_ready` + broadcast) as `submit_answer`, so it can't become a back door that never closes questions. The live UI uses `submit_answer`.

### Server → client

| `type` | To | Payload |
|---|---|---|
| `session_state` | the one client, on (re)connect | snapshot, see below |
| `countdown_tick` | host and participants | `number`: 3, 2, or 1. Render the same animated number; clients do not open the question themselves. |
| `countdown_cancelled` | host and participants | Return to the lobby. Also sent when the host disconnects, the last participant leaves, or starting fails. |
| `participant_joined` | host | `session_participant_id`, `display_name`, `avatar_key` (a preset such as `"owl.sky"`, or `null` for initials), `participant_count`. Joining happens over REST, not the socket, so `join_session_route` (`POST /sessions/join`) gets an after-commit hook into the WebSocket hub, the same pattern as the REST answer hook: once `join_session()` has committed, it broadcasts `participant_joined` to the host's socket(s) using the new `SessionParticipantResponse`. If the host isn't connected nothing is sent, and they see the count in their next `session_state` |
| `participant_left` | host | `session_participant_id`, `display_name`, `participant_count` (no avatar). Produced by **NEW** `leave` |
| `participant_count` | participants | `participant_count`. Sent with every `participant_joined` / `participant_left` so players' lobbies show the current count, without other players' names or ids. The count is read when the update is sent, one update at a time per session, so a delayed leave can't follow a newer join with an older count |
| `question_opened` | everyone | `QuestionOpenedEvent` (no correctness, just as today) |
| `answer_progress` | host | `session_question_id`, `answered_count`, `eligible_count` (sent after each answer) |
| `question_closed` | everyone | `QuestionClosedEvent` (`reason` ∈ `ALL_ANSWERED`, `DEADLINE`, `HOST`) |
| `question_results` | host | the full `ClosedQuestionResultsSnapshot` |
| `question_results` | each participant | **participant view**: `correct_choice_ids`, per-choice `response_count`, `me` (their own row: `selected_choice_id`, `is_correct`, `points_awarded`, `cumulative_score`, `rank`), and `leaderboard`: top 5 `{display_name, avatar_key, cumulative_score, rank}` (decided, §9). The host's `participants` rows carry `avatar_key` too |
| `host_status` | participants | `{"connected": bool}` |
| `session_ended` | everyone | `reason` ∈ `COMPLETED`, `CANCELLED`, plus the final top 5 (each row has `avatar_key`) |
| `ack` | the sender | `request_id`, plus `session_question_id` for `open_question` or `receipt` (a `ResponseReceipt`) for `submit_answer` |
| `error` | the sender | `request_id`, `code`, `message` (§7) |
| `pong` | the sender | — |

**`session_state` snapshot** (sent on every connect and reconnect):

The snapshot also includes `countdown` (3, 2, 1, or null), so reconnecting clients
resume the current beat. The countdown is transient state in the single-worker
hub: a server restart cancels it and leaves the session in the lobby. Question
timestamps are created only after the three seconds, preserving the full answer
time. Direct `open_question` commands are rejected while the countdown runs.

```json
{
  "type": "session_state",
  "role": "host | participant",
  "session": { "session_id": 12, "status": "ACTIVE", "join_code": "482913",
               "current_question_order": 3, "total_questions": 10 },
  "participant_count": 24,
  "host_connected": true,
  "current_question": null,
  "my_answer": null,
  "last_question": null,
  "last_results": null
}
```

- If a question is `OPEN`, `current_question` is its `question_opened` payload. For a participant, `my_answer` is `{choice_id, submitted_at}` if they already answered, so a refresh shows "answer submitted" instead of the choices again.
- If the latest question is `CLOSED`, `last_results` is that client's `question_results` view, and `last_question` is that question's `question_opened` payload (question text, choices with `choice_id`, `choice_order`, `choice_text`, timestamps). Results only hold IDs and counts, so the client needs `last_question` to draw the results screen after a reconnect.
- `join_code` is sent to the host only.

**Who sees what.** Correctness and points stay hidden until `question_closed` (rule from #27). After that, participants see only their own row plus the top-5 board, and the host gets every row. `results.py` returns everything, so **the WebSocket layer must cut the data down to the participant view before sending it.** The results service performs no permission check of its own.

## 5. Rosters, disconnects and reconnects

- **Roster = joined, not connected.** Eligibility for a question is "had an un-left `session_participant` row when it opened" (`answer_progress()` in #35). A dropped socket does **not** shrink the roster. If someone's Wi-Fi dies, the question waits for the deadline rather than closing early without them. Only an explicit `leave` sets `left_at`.
- **The roster is frozen for the whole question.** It is fixed when the question opens and does not change until the next one. Someone who joins mid-question is not in it. Someone who explicitly `leave`s the live session mid-question still counts for that question, but can no longer answer it, so it may wait until the deadline. `left_at` only affects eligibility from the next question onward. The exception is class membership: someone an organizer removes from the session's class drops out of the open question's roster right away (their `left_at` is set in the same transaction). The host gets `participant_left` and `answer_progress`, and the question closes as `ALL_ANSWERED` if everyone left in the roster has answered.
- **Reconnect** means connect + `auth` again. The server replies with `session_state`, and the client renders from that snapshot alone. Duplicate answers are still rejected (`response_already_submitted`), so a client that retries after reconnecting is safe.
- **Host disconnects:** the session is not ended. Open questions keep their server timers and still close on schedule. Participants get `host_status {connected:false}` and see a "waiting for host" state. When the host reconnects they get `session_state` and carry on. If no host socket comes back for **15 minutes** (`LIVE_ABANDON_AFTER_SECONDS`, default 900; 0 turns it off), the server ends the session itself. A `LOBBY` is `CANCELLED`. An `ACTIVE` session is ended exactly as the host's `end_session` would: any open question closes (`question_closed` + results), result rows are written, and it becomes `COMPLETED`. Everyone still connected then gets the usual `session_ended` and a 1000 close, so clients need no special case. The check runs every `LIVE_ABANDON_CHECK_SECONDS` (default 60). After a restart, the clock for a host-less session starts at the first check.
- **Same account, two tabs:** the newest socket replaces the older one, which is closed with `4409`.

## 6. Closing a question exactly once

```mermaid
sequenceDiagram
    autonumber
    participant H as Host socket
    participant S as FastAPI WS handler
    participant DB as MySQL
    participant P as Participant sockets
    H->>S: open_question {question_order: 1}
    S->>DB: open_question() commits OPEN, opened_at, closes_at
    S-->>P: question_opened (everyone)
    S->>S: schedule deadline check at closes_at
    P->>S: submit_answer
    S->>DB: submit_response() commits scored row
    S-->>P: ack (sender only)
    S-->>H: answer_progress
    S->>DB: close_question_if_ready()
    alt this caller won the UPDATE ... WHERE status='OPEN'
        DB-->>S: QuestionClosedEvent
        S-->>P: question_closed (everyone)
        S->>DB: get_closed_question_results()
        S-->>H: question_results (full)
        S-->>P: question_results (each participant's view)
    else someone else already closed it, or not ready
        DB-->>S: None, so do nothing
    end
```

Three paths can close a question: the last answer, the deadline timer, and the host. All three call the same function. `close_question_if_ready()` (#35) flips `OPEN → CLOSED` with a single conditional `UPDATE`, so exactly one caller gets the event back. **Only the caller that gets a non-`None` event broadcasts.** That rule is what stops duplicate `question_closed` messages.

- **Deadline timer:** an `asyncio` task sleeps until `closes_at` (+250 ms of slack), then calls `close_question_if_ready()`. If the server restarts, the timers are lost. To cover that, a sweep runs at startup and on each connect, closing every `OPEN` question whose `closes_at` has passed.
- **Host force-close:** this needs a small addition to #35's service, a `close_question_now()` that uses the same conditional `UPDATE` with reason `HOST`.

## 7. Errors and close codes

Command errors are sent as `{"type":"error","request_id","code","message"}`, using the **same `code` strings as the HTTP API**. Examples: `session_host_denied`, `question_order_invalid`, `previous_question_not_closed`, `question_already_open`, `session_has_no_participants`, `question_not_open`, `response_deadline_passed`, `response_already_submitted`, `choice_not_for_question`. An error leaves the socket open.

Problems with the connection itself close the socket:

| Close code | Meaning | Client should |
|---|---|---|
| `1000` | Session ended normally | Show final screen |
| `4400` | Malformed message / first message wasn't `auth` | Bug: log it |
| `4401` | Missing, invalid or expired token; auth timeout | Get a new token, reconnect once, then send to login |
| `4403` | Not the host or a participant of this session, account inactive, or no longer an active member of the session's class (`not_class_member`). Applies to the host too. Also sent to an open socket when an organizer removes its account from the class. | Send to dashboard |
| `4404` | Session not found | Send to dashboard |
| `4409` | Replaced by a newer connection from the same account | Show "opened in another tab" |
| `4410` | Session is `COMPLETED` / `CANCELLED` | Show final screen |
| `1011` | Server error | Reconnect with backoff (1 s, 2 s, 4 s … max 30 s) |

## 8. Implementation rules

1. **One DB session per command.** Open a fresh `Session` from `app.state.database.session_factory` for each incoming message and close it straight after. Never hold one for the life of the socket. `open_question()` takes a row lock (`SELECT … FOR UPDATE`), and a long-lived session that errors would keep that lock until it closes.
2. **Commit, then broadcast.** Never send news about something that wasn't committed.
3. **One process.** The connection registry (`session_id → sockets`) lives in memory, so the MVP runs **one uvicorn worker**. Running several workers would need Redis pub/sub, which is out of scope.
4. **Validate every incoming message with a Pydantic model using `extra="forbid"`**, the same pattern as `ResponseSubmit`. Participants only ever send IDs and never scores or times.
5. **Tests:** use Starlette's `TestClient.websocket_connect`, overriding the auth dependency the same way the HTTP tests do. The PoC must have a test with one host and two participants: open a question, both answer, exactly one `question_closed` arrives, a reconnecting client gets `session_state`.

## 9. Open questions (decide at the next meeting)

**Decided:** participants see the top 5 plus their own rank (`leaderboard` + `me` in the participant `question_results`, §4). The final top 5 in `session_ended` follows the same rule.

**Decided:** abandoned sessions are cancelled or ended after 15 minutes without a host (§5).

1. ~~**Abandoned sessions**~~: decided above.
2. **Admin access to live sessions:** watch-only, or none? Proposal: none in the MVP. Admins see results afterwards (Sprint 4).
3. **Host as player:** the schema forbids the host being a participant (`host_cannot_join`). Keep it that way.

## 10. Work this unlocks (in order)

1. **WebSocket PoC** (Nick): the `/ws/sessions/{id}` endpoint, `auth`, the connection registry, `session_state`, `open_question` → `question_opened`, `submit_answer` → `ack`, the after-answer close hook, the deadline timer, plus the two-participant test.
2. **REST hooks:** the after-commit hooks on `join_session_route` (`participant_joined`) and `submit_response_route` (after-answer close, §4).
3. **Missing services:** `end_session()` (writes `result` rows using `RANK()`, as `0003` requires), `cancel_session()`, `leave_session()`, `close_question_now()`.
4. **Participant-view filter** for `question_results` (§4).
5. **Frontend:** a `useLiveSession(sessionId)` hook that owns the socket, reconnects with backoff and keeps the latest `session_state`; the screens render from it.

## 11. Notification socket

```
ws(s)://<api-host>/ws/notifications
```

One socket a signed-in user keeps open anywhere in the app, so the server can push small events to specific accounts (`backend/app/notifications/hub.py`, route `api/routes/notifications_live.py`). It is not tied to a session or quiz. An account may hold several at once (tabs, devices); a new one never replaces an older one, so there is no `4409` here.

- **Auth:** same as §2. The first message must be `{"type": "auth", "token": "<Auth0 access token>"}` within 5 seconds, verified by the same `authenticate_token()`.
- **Ready:** on success the server sends `{"type": "notifications_ready"}` before anything else.
- **Keep-alive:** `{"type": "ping"}` → `{"type": "pong"}`; 120 s of silence closes with `1001` `idle_timeout`. The client pings every 25 s; the long limit leaves room for hidden tabs, whose timers browsers throttle. Each ping also rechecks that the account is still active. Any other client message closes with `4400`.
- **Close codes** (§7): `4400` first message wasn't `auth` / bad JSON / unknown message; `4401` missing, invalid or expired token, or auth timeout; `4403` inactive or unknown account; `1001` idle timeout, server shutdown, or an event the socket could not take in time (`send_failed`) (reconnect); `1011` server error (reconnect with backoff).
- **Events are hints, not data.** The server sends one after the change commits; the client refetches over HTTP. Missed events are not replayed, so a client refetches what it shows after every (re)connect.
- **Delivery:** routes schedule events with FastAPI `BackgroundTasks`, so they go out after the HTTP response and never slow it down. All recipient sockets are sent to at once, each with a 5 s limit; a socket that errors or times out is dropped and closed with `1001` `send_failed`, and its client reconnects and refetches.
- **One process:** the registry is in memory, so only sockets on the same uvicorn worker are reached (§8.3).

### Event types (server → client)

Built in `backend/app/notifications/events.py`. Payloads carry ids, titles and status only, nothing the recipient can't already fetch over HTTP. The actor is never left out: their other tabs update too, and `actor_account_id` lets a client skip the toast for its own action.

| `type` | Sent when | Fields | Who receives it |
|---|---|---|---|
| `submission_changed` | A quiz submission is created, approved, rejected or withdrawn (`routes/quiz_submissions.py`) | `action` (`submitted` \| `approved` \| `rejected` \| `withdrawn`), `submission_id`, `class_id`, `quiz_id`, `quiz_title` (the submitted version's title), `class_name`, `status` (the submission's status after the change: `PENDING`, `APPROVED`, `REJECTED`, `WITHDRAWN`), `actor_account_id` | Every action: the class's organizers and the submitter (so the submitter's other tabs update). `approved`, `rejected` also reach the quiz's author. The submitter and author only get it while they are still active members of the class. "Organizers" means the people who may decide submissions: an `ACTIVE` `ORGANIZER` membership held by an active faculty account. |
| `session_live` | A host opens a lobby (`POST /classes/{class_id}/quizzes/{quiz_id}/sessions`) | `session_id`, `class_id`, `class_name`, `quiz_title`, `host_name`, `join_code`, `role` | Every active account with an `ACTIVE` membership in the session's class, except the host. A session with no class sends nothing. `role` is the recipient's role in the class: `ORGANIZER` for the class's other organizers (same rule as above), `MEMBER` for everyone else. The app shows its "A quiz is live" popup only for `MEMBER`; organizers just get their Live button refreshed. Join the same way the class page's Live button does: `POST /sessions/{session_id}/join`, then open `/app/play/{session_id}`. `join_code` is the code members already see in `GET /classes/{class_id}/active-sessions`. |

Example:

```json
{"type": "submission_changed", "action": "approved", "submission_id": 12, "class_id": 3, "quiz_id": 7, "quiz_title": "Week 4", "class_name": "CS 440", "status": "APPROVED", "actor_account_id": 2}
```

### Sending a notification from a new action

Do the database work and commit first, then schedule the matching `notify_*` function from `app/notifications/events.py` with the route's `BackgroundTasks`, so it runs after the response is sent. It resolves recipients in its own DB session and never raises, so a failed push can't fail the request. For example, a route that withdraws a submission as a side effect:

```python
from fastapi import BackgroundTasks

from app.notifications.events import notify_submission_changed

# in the route: request: Request, background_tasks: BackgroundTasks
hub = request.app.state.notification_hub
await hub.run_db(some_service_that_withdraws_and_commits, account, class_id, quiz_id)
background_tasks.add_task(
    notify_submission_changed,
    hub,
    submission_id=withdrawn_submission_id,
    action="withdrawn",
    actor_account_id=account.account_id,
)
```

Known gap: only the three submission routes and lobby creation send events today, so the planned automatic withdrawal of a pending submission when its quiz is edited sends no notification until its route makes this call. Until then the class dashboard's slow refresh (below) picks the change up. A new event type gets a resolver plus a `notify_*` entry point in the same file, and a row in the table above.

### Client

`NotificationsProvider` (frontend `src/authenticated-demo/`) owns the one socket and the app's one focus/visibility listener. Pages subscribe through `useNotifications`, `useNotificationsReconnect` and `useCatchUp`. Catch-up runs when the socket reconnects, and when the tab comes back, at most once per 10 s across the whole app.

- Class pages refresh on matching events and on catch-up. The class dashboard (counts, the Approvals badge) also refreshes every 60 s while the tab is visible, because some of its changes send no event (sessions ending, members joining or leaving, attendance and grades). Hidden tabs skip it and catch up when they come back.
- No event says a lobby closed, so the "A quiz is live" popup rechecks `GET /classes/{class_id}/active-sessions` on catch-up and closes quietly if the session is no longer listed. A Join that fails with `session_not_joinable` or `session_not_found` also just closes it.
