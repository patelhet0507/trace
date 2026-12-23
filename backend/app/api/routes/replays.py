import uuid
from typing import Annotated

from fastapi import APIRouter, Query, Request, status

from app.api.deps import CurrentUser, DbSession
from app.core.context import request_context
from app.schemas.replay import (
    ReplayCreateRequest,
    ReplayListResponse,
    ReplayRunOut,
    ReplayStepCreateRequest,
    ReplayUpdateRequest,
)
from app.services.replays import (
    append_replay_step,
    create_replay,
    get_replay,
    list_replays,
    update_replay,
)

router = APIRouter(prefix="/replays", tags=["replays"])


@router.post("", response_model=ReplayRunOut, status_code=status.HTTP_201_CREATED)
def create(
    payload: ReplayCreateRequest,
    request: Request,
    user: CurrentUser,
    db: DbSession,
) -> ReplayRunOut:
    return create_replay(db, user.id, payload, request_context(request))


@router.get("", response_model=ReplayListResponse)
def list_all(
    user: CurrentUser,
    db: DbSession,
    workflow_id: uuid.UUID | None = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 20,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> ReplayListResponse:
    return list_replays(
        db, user.id, workflow_id=workflow_id, limit=limit, offset=offset
    )


@router.get("/{replay_id}", response_model=ReplayRunOut)
def get_one(replay_id: uuid.UUID, user: CurrentUser, db: DbSession) -> ReplayRunOut:
    return get_replay(db, user.id, replay_id)


@router.post("/{replay_id}/steps", response_model=ReplayRunOut)
def add_step(
    replay_id: uuid.UUID,
    payload: ReplayStepCreateRequest,
    request: Request,
    user: CurrentUser,
    db: DbSession,
) -> ReplayRunOut:
    return append_replay_step(
        db, user.id, replay_id, payload, request_context(request)
    )


@router.patch("/{replay_id}", response_model=ReplayRunOut)
def patch(
    replay_id: uuid.UUID,
    payload: ReplayUpdateRequest,
    request: Request,
    user: CurrentUser,
    db: DbSession,
) -> ReplayRunOut:
    return update_replay(db, user.id, replay_id, payload, request_context(request))
