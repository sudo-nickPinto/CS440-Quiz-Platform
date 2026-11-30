from fastapi import APIRouter, BackgroundTasks, Depends, Request, status
from sqlalchemy.orm import Session

from fastapi import Response as HTTPResponse

from app.services.session_report import (
    export_session_report,
    get_session_report,
)

from app.auth import CurrentAccount, get_active_account
from app.database import get_db
from app.notifications.events import notify_session_live
from app.schemas.results import (
    FinalResults,
    ParticipantFinalResults,
    participant_final_view,
)
from app.schemas.session import (
    ClassActiveSessionResponse,
    SessionJoinRequest,
    SessionJoinResponse,
    SessionParticipantResponse,
    SessionResponse,
)
from app.schemas.session_correction import (
    CorrectSessionAnswerRequest,
    SessionAnswerCorrectionResult,
)
from app.services.session_corrections import correct_session_answer
from app.services.session_end import get_final_results
from app.services.sessions import (
    create_session,
    get_session,
    join_session,
    join_session_by_id,
    list_class_active_sessions,
    list_session_participants,
)

router = APIRouter(tags=["sessions"])


@router.post(
    "/classes/{class_id}/quizzes/{quiz_id}/sessions",
    response_model=SessionResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_session_route(
    class_id: int,
    quiz_id: int,
    request: Request,
    background_tasks: BackgroundTasks,
    account: CurrentAccount = Depends(get_active_account),
) -> SessionResponse:
    # Every session belongs to a class; there are no open sessions.
    hub = request.app.state.notification_hub
    result = await hub.run_db(create_session, account, class_id, quiz_id)
    # Runs after the response is sent; failures are logged, never raised.
    background_tasks.add_task(
        notify_session_live,
        hub,
        session_id=result.session_id,
        actor_account_id=account.account_id,
    )
    return result


@router.post(
    "/sessions/join",
    response_model=SessionJoinResponse,
    status_code=status.HTTP_201_CREATED,
)
def join_session_route(
    payload: SessionJoinRequest,
    request: Request,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    account: CurrentAccount = Depends(get_active_account),
) -> SessionJoinResponse:
    joined = join_session(db, account, payload.join_code)
    db.commit()  # release the connection before the announcement; see _announce_join
    _announce_join(request, background_tasks, joined)
    return joined


@router.post(
    "/sessions/{session_id}/join",
    response_model=SessionJoinResponse,
    status_code=status.HTTP_201_CREATED,
)
def join_session_by_id_route(
    session_id: int,
    request: Request,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    account: CurrentAccount = Depends(get_active_account),
) -> SessionJoinResponse:
    """Join from the class page's Live button; same rules as joining by code."""
    joined = join_session_by_id(db, account, session_id)
    db.commit()  # release the connection before the announcement; see _announce_join
    _announce_join(request, background_tasks, joined)
    return joined


def _announce_join(
    request: Request,
    background_tasks: BackgroundTasks,
    joined: SessionJoinResponse,
) -> None:
    # Joining happens over REST, so tell the live host after the commit.
    # The route ends its transaction first: FastAPI closes the request's
    # session only after background tasks finish, and this one needs a
    # worker thread and a connection of its own (the host's roster), so a
    # burst of joins could otherwise hold every connection while waiting for
    # a thread (frontend/loadtest).
    background_tasks.add_task(
        request.app.state.live_hub.participant_joined,
        joined.session.session_id,
        joined.participant.session_participant_id,
        joined.participant.display_name,
        joined.participant.avatar_key,
    )


@router.get(
    "/classes/{class_id}/active-sessions",
    response_model=list[ClassActiveSessionResponse],
)
def list_class_active_sessions_route(
    class_id: int,
    db: Session = Depends(get_db),
    account: CurrentAccount = Depends(get_active_account),
) -> list[ClassActiveSessionResponse]:
    return list_class_active_sessions(db, account, class_id)


@router.get("/sessions/{session_id}", response_model=SessionResponse)
def get_session_route(
    session_id: int,
    db: Session = Depends(get_db),
    account: CurrentAccount = Depends(get_active_account),
) -> SessionResponse:
    return get_session(db, account, session_id)


@router.get(
    "/sessions/{session_id}/participants",
    response_model=list[SessionParticipantResponse],
)
def list_session_participants_route(
    session_id: int,
    db: Session = Depends(get_db),
    account: CurrentAccount = Depends(get_active_account),
) -> list[SessionParticipantResponse]:
    return list_session_participants(db, account, session_id)


@router.get(
    "/sessions/{session_id}/results",
    response_model=FinalResults | ParticipantFinalResults,
)
def get_final_results_route(
    session_id: int,
    db: Session = Depends(get_db),
    account: CurrentAccount = Depends(get_active_account),
) -> FinalResults | ParticipantFinalResults:
    """Final standings after a session ends, e.g. when the results page reloads.

    The host gets every row; a participant gets their own row plus
    the top 5, the same cut as the live session_ended event.
    """
    results, viewer_participant_id = get_final_results(db, account, session_id)
    db.commit()  # release the connection before the response; see sessions._announce_join
    if viewer_participant_id is None:
        return results
    return participant_final_view(results, viewer_participant_id)


@router.get("/sessions/{session_id}/report")
def session_report_route(
    session_id: int,
    response: HTTPResponse,
    personal: bool = False,
    db: Session = Depends(get_db),
    account: CurrentAccount = Depends(get_active_account),
) -> dict:
    response.headers["Cache-Control"] = "no-store"

    report = get_session_report(
        db,
        account,
        session_id,
        personal=personal,
    )
    db.commit()  # release the connection before the response; see sessions._announce_join
    return report


@router.post(
    "/sessions/{session_id}/questions/{session_question_id}/correct-answer",
    response_model=SessionAnswerCorrectionResult,
)
def correct_session_answer_route(
    session_id: int,
    session_question_id: int,
    payload: CorrectSessionAnswerRequest,
    db: Session = Depends(get_db),
    account: CurrentAccount = Depends(get_active_account),
) -> SessionAnswerCorrectionResult:
    return correct_session_answer(
        db,
        account,
        session_id,
        session_question_id,
        payload.choice_id,
        payload.mode,
        payload.expected_score_revision,
    )


@router.get("/sessions/{session_id}/results/export.csv")
def session_results_export_route(
    session_id: int,
    db: Session = Depends(get_db),
    account: CurrentAccount = Depends(get_active_account),
) -> HTTPResponse:
    content = export_session_report(db, account, session_id)

    return HTTPResponse(
        content="\ufeff" + content,
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": (
                f'attachment; filename="session-{session_id}-results.csv"'
            ),
            "Cache-Control": "no-store",
        },
    )
