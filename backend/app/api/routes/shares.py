import uuid

from fastapi import APIRouter, Request, Response, status

from app.api.deps import (
    CurrentUser,
    DbSession,
    OptionalUser,
    SettingsDep,
    ShareRateLimit,
)
from app.core.context import request_context
from app.schemas.share import (
    ShareCreateRequest,
    ShareCreateResponse,
    ShareInboxResponse,
    ShareListResponse,
    SharePackageResponse,
    SharePreviewResponse,
)
from app.services.audit import record_audit
from app.services.shares import (
    build_share_package,
    create_share,
    get_inbox_package,
    list_inbox,
    list_workflow_shares,
    preview_from_resolved,
    resolve_share,
    revoke_share,
    share_out,
)

router = APIRouter(tags=["shares"])


@router.post(
    "/workflows/{workflow_id}/shares",
    response_model=ShareCreateResponse,
    status_code=status.HTTP_201_CREATED,
)
def create(
    workflow_id: uuid.UUID,
    payload: ShareCreateRequest,
    request: Request,
    user: CurrentUser,
    db: DbSession,
    settings: SettingsDep,
) -> ShareCreateResponse:
    share, token, share_url = create_share(
        db, user, workflow_id, payload, settings, request_context(request)
    )
    return ShareCreateResponse(share=share_out(share), token=token, share_url=share_url)


@router.get(
    "/workflows/{workflow_id}/shares",
    response_model=ShareListResponse,
)
def list_shares(
    workflow_id: uuid.UUID,
    user: CurrentUser,
    db: DbSession,
) -> ShareListResponse:
    return ShareListResponse(items=list_workflow_shares(db, user, workflow_id))


@router.get("/share-inbox", response_model=ShareInboxResponse)
def inbox(user: CurrentUser, db: DbSession) -> ShareInboxResponse:
    items = list_inbox(db, user)
    return ShareInboxResponse(items=items, total=len(items))


@router.get("/share-inbox/{share_id}/package", response_model=SharePackageResponse)
def inbox_package(
    share_id: uuid.UUID,
    request: Request,
    user: CurrentUser,
    db: DbSession,
    settings: SettingsDep,
) -> SharePackageResponse:
    package = get_inbox_package(
        db, user, share_id, settings, request_context(request)
    )
    return SharePackageResponse(package=package)


@router.get("/shares/{token}", response_model=SharePreviewResponse)
def preview(
    token: str,
    request: Request,
    db: DbSession,
    settings: SettingsDep,
    current_user: OptionalUser,
    _rate_limit: ShareRateLimit,
) -> SharePreviewResponse:
    resolved = resolve_share(
        db, token, current_user, settings, request_context(request)
    )
    return SharePreviewResponse(preview=preview_from_resolved(resolved))


@router.get("/shares/{token}/package", response_model=SharePackageResponse)
def import_package(
    token: str,
    request: Request,
    db: DbSession,
    settings: SettingsDep,
    current_user: OptionalUser,
    _rate_limit: ShareRateLimit,
) -> SharePackageResponse:
    context = request_context(request)
    resolved = resolve_share(db, token, current_user, settings, context)
    package = build_share_package(resolved, settings)
    record_audit(
        db,
        action="share.package_imported",
        resource_type="workflow_share",
        resource_id=resolved.share.id,
        actor_user_id=current_user.id if current_user else None,
        context=context,
        metadata={
            "workflow_id": str(resolved.workflow.id),
            "version_id": str(resolved.version.id),
        },
    )
    db.commit()
    return SharePackageResponse(package=package)


@router.delete("/shares/{share_id}", status_code=status.HTTP_204_NO_CONTENT)
def revoke(
    share_id: uuid.UUID,
    request: Request,
    user: CurrentUser,
    db: DbSession,
) -> Response:
    revoke_share(db, user, share_id, request_context(request))
    return Response(status_code=status.HTTP_204_NO_CONTENT)
