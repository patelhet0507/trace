import uuid
from typing import Annotated

from fastapi import APIRouter, Query, Request, Response, status

from app.api.deps import CurrentUser, DbSession, SettingsDep
from app.core.context import request_context
from app.schemas.workflow import (
    WorkflowCreateRequest,
    WorkflowDetailOut,
    WorkflowListResponse,
    WorkflowUpdateRequest,
    WorkflowVersionCreateRequest,
    WorkflowVersionDetailOut,
)
from app.services.workflows import (
    add_workflow_version,
    create_workflow,
    delete_workflow,
    get_version_detail,
    get_workflow,
    list_workflows,
    update_workflow,
)

router = APIRouter(prefix="/workflows", tags=["workflows"])


@router.post("", response_model=WorkflowDetailOut, status_code=status.HTTP_201_CREATED)
def create(
    payload: WorkflowCreateRequest,
    request: Request,
    user: CurrentUser,
    db: DbSession,
    settings: SettingsDep,
) -> WorkflowDetailOut:
    return create_workflow(db, user, payload, settings, request_context(request))


@router.get("", response_model=WorkflowListResponse)
def list_all(
    user: CurrentUser,
    db: DbSession,
    search: Annotated[str | None, Query(max_length=200)] = None,
    sort: Annotated[
        str, Query(pattern="^(updated_desc|created_desc|name_asc|name_desc)$")
    ] = "updated_desc",
    favorite: bool | None = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 20,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> WorkflowListResponse:
    return list_workflows(
        db,
        user.id,
        search=search,
        sort=sort,
        favorite=favorite,
        limit=limit,
        offset=offset,
    )


@router.get("/{workflow_id}", response_model=WorkflowDetailOut)
def get_one(workflow_id: uuid.UUID, user: CurrentUser, db: DbSession) -> WorkflowDetailOut:
    return get_workflow(db, user.id, workflow_id)


@router.patch("/{workflow_id}", response_model=WorkflowDetailOut)
def patch(
    workflow_id: uuid.UUID,
    payload: WorkflowUpdateRequest,
    request: Request,
    user: CurrentUser,
    db: DbSession,
) -> WorkflowDetailOut:
    return update_workflow(db, user, workflow_id, payload, request_context(request))


@router.delete("/{workflow_id}", status_code=status.HTTP_204_NO_CONTENT)
def remove(
    workflow_id: uuid.UUID,
    request: Request,
    user: CurrentUser,
    db: DbSession,
) -> Response:
    delete_workflow(db, user, workflow_id, request_context(request))
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post(
    "/{workflow_id}/versions",
    response_model=WorkflowDetailOut,
    status_code=status.HTTP_201_CREATED,
)
def create_version(
    workflow_id: uuid.UUID,
    payload: WorkflowVersionCreateRequest,
    request: Request,
    user: CurrentUser,
    db: DbSession,
    settings: SettingsDep,
) -> WorkflowDetailOut:
    return add_workflow_version(
        db, user, workflow_id, payload, settings, request_context(request)
    )


@router.get(
    "/{workflow_id}/versions/{version_id}",
    response_model=WorkflowVersionDetailOut,
)
def get_version(
    workflow_id: uuid.UUID,
    version_id: uuid.UUID,
    user: CurrentUser,
    db: DbSession,
) -> WorkflowVersionDetailOut:
    return get_version_detail(db, user.id, workflow_id, version_id)
