import uuid
from dataclasses import dataclass
from datetime import timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.context import RequestContext
from app.core.errors import ApiError, share_unavailable
from app.core.security import (
    generate_share_token,
    hash_share_token,
    looks_like_share_token,
)
from app.core.time import as_utc, iso, iso_required, utcnow
from app.models import User, Workflow, WorkflowShare, WorkflowStep, WorkflowVersion
from app.schemas.share import ShareCreateRequest, ShareOut, SharePreviewOut
from app.services.audit import record_audit
from app.services.workflow_validation import validate_actions
from app.services.workflows import get_latest_version, get_owned_workflow


@dataclass(frozen=True)
class ResolvedShare:
    share: WorkflowShare
    workflow: Workflow
    version: WorkflowVersion
    creator: User | None
    steps: list[WorkflowStep]


def _share_is_active(share: WorkflowShare) -> bool:
    if share.revoked_at is not None:
        return False
    expires_at = as_utc(share.expires_at)
    return expires_at is None or expires_at > utcnow()


def _share_invites(share: WorkflowShare, user: User) -> bool:
    email = user.email.lower()
    return email in {invited.lower() for invited in share.invited_emails}


def _resolved_from_share(db: Session, share: WorkflowShare) -> ResolvedShare | None:
    workflow = db.get(Workflow, share.workflow_id)
    version = db.get(WorkflowVersion, share.version_id)
    if workflow is None or version is None:
        return None
    creator = db.get(User, share.created_by_id)
    steps = list(
        db.scalars(
            select(WorkflowStep)
            .where(WorkflowStep.version_id == version.id)
            .order_by(WorkflowStep.sequence)
        ).all()
    )
    return ResolvedShare(
        share=share, workflow=workflow, version=version, creator=creator, steps=steps
    )


def active_invited_shares(db: Session, email: str, limit: int = 100) -> list[WorkflowShare]:
    normalized = email.lower()
    shares = db.scalars(
        select(WorkflowShare)
        .where(
            WorkflowShare.audience == "invited",
            WorkflowShare.revoked_at.is_(None),
        )
        .order_by(WorkflowShare.created_at.desc())
        .limit(limit)
    ).all()
    return [
        share
        for share in shares
        if _share_is_active(share)
        and normalized in {invited.lower() for invited in share.invited_emails}
    ]


def share_out(share: WorkflowShare) -> ShareOut:
    return ShareOut(
        id=share.id,
        workflow_id=share.workflow_id,
        version_id=share.version_id,
        permission=share.permission,
        audience=share.audience,
        invited_emails=list(share.invited_emails),
        expires_at=share.expires_at,
        revoked_at=share.revoked_at,
        access_count=share.access_count,
        last_accessed_at=share.last_accessed_at,
        created_at=share.created_at,
    )


def create_share(
    db: Session,
    owner: User,
    workflow_id: uuid.UUID,
    payload: ShareCreateRequest,
    settings: Settings,
    context: RequestContext,
) -> tuple[WorkflowShare, str, str]:
    workflow = get_owned_workflow(db, workflow_id, owner.id)

    if payload.version_id is not None:
        version = db.scalar(
            select(WorkflowVersion).where(
                WorkflowVersion.id == payload.version_id,
                WorkflowVersion.workflow_id == workflow.id,
            )
        )
        if version is None:
            raise ApiError(404, "not_found", "Workflow version not found")
    else:
        version = get_latest_version(db, workflow.id)
        if version is None:
            raise ApiError(409, "workflow_without_version", "Workflow has no versions")

    ttl_hours = payload.expires_in_hours or settings.share_default_ttl_hours
    if ttl_hours > settings.share_max_ttl_hours:
        raise ApiError(
            422,
            "invalid_expiry",
            f"expires_in_hours must be at most {settings.share_max_ttl_hours}",
        )
    expires_at = utcnow() + timedelta(hours=ttl_hours)

    invited: list[str] = []
    for email in payload.invited_emails:
        normalized = str(email).strip().lower()
        if normalized not in invited:
            invited.append(normalized)

    token = generate_share_token()
    share = WorkflowShare(
        workflow_id=workflow.id,
        version_id=version.id,
        created_by_id=owner.id,
        token_hash=hash_share_token(token, settings.share_token_pepper),
        permission=payload.permission,
        audience=payload.audience,
        invited_emails=invited,
        expires_at=expires_at,
        metadata_json={"version_number": version.version_number},
    )
    db.add(share)
    db.flush()
    record_audit(
        db,
        action="share.created",
        resource_type="workflow_share",
        resource_id=share.id,
        actor_user_id=owner.id,
        context=context,
        metadata={
            "workflow_id": str(workflow.id),
            "version_id": str(version.id),
            "permission": share.permission,
            "audience": share.audience,
        },
    )
    db.commit()
    db.refresh(share)
    share_url = f"{settings.public_web_origin.rstrip('/')}/r/{token}"
    return share, token, share_url


def resolve_share(
    db: Session,
    token: str,
    current_user: User | None,
    settings: Settings,
    context: RequestContext,
    *,
    access_action: str = "share.accessed",
) -> ResolvedShare:
    """Resolve a capability token. Unknown, expired and revoked are indistinguishable."""
    if not looks_like_share_token(token):
        raise share_unavailable()
    token_hash = hash_share_token(token, settings.share_token_pepper)
    share = db.scalar(select(WorkflowShare).where(WorkflowShare.token_hash == token_hash))
    if share is None:
        raise share_unavailable()
    if share.revoked_at is not None:
        raise share_unavailable()
    expires_at = as_utc(share.expires_at)
    if expires_at is not None and expires_at <= utcnow():
        raise share_unavailable()

    if share.audience == "invited":
        if current_user is None:
            raise ApiError(
                401,
                "authentication_required",
                "This share link is limited to invited users. Sign in to continue.",
            )
        if not _share_invites(share, current_user):
            raise share_unavailable()

    resolved = _resolved_from_share(db, share)
    if resolved is None:
        raise share_unavailable()

    share.access_count += 1
    share.last_accessed_at = utcnow()
    record_audit(
        db,
        action=access_action,
        resource_type="workflow_share",
        resource_id=share.id,
        actor_user_id=current_user.id if current_user else None,
        context=context,
        metadata={
            "workflow_id": str(resolved.workflow.id),
            "version_id": str(resolved.version.id),
            "permission": share.permission,
        },
    )
    db.commit()
    return resolved


def preview_from_resolved(resolved: ResolvedShare) -> SharePreviewOut:
    summary: dict[str, int] = {}
    for step in resolved.steps:
        summary[step.action_type] = summary.get(step.action_type, 0) + 1
    return SharePreviewOut(
        share_id=resolved.share.id,
        workflow_name=resolved.version.name_snapshot,
        description=resolved.version.description_snapshot,
        website_origin=resolved.version.website_origin,
        action_count=resolved.version.action_count,
        action_summary=summary,
        permission=resolved.share.permission,  # type: ignore[arg-type]
        expires_at=resolved.share.expires_at,
        created_at=resolved.share.created_at,
        shared_by_display_name=(
            resolved.creator.display_name if resolved.creator else None
        ),
    )


def build_share_package(
    resolved: ResolvedShare, settings: Settings
) -> dict[str, Any]:
    """Build the sanitized transfer package. View-only shares cannot import."""
    share = resolved.share
    if share.permission != "duplicate":
        raise ApiError(
            403,
            "import_not_allowed",
            "This share is view-only and cannot be imported for replay",
        )
    actions = [step.action for step in resolved.steps]
    # Re-run the security validator over stored data before handing it out.
    validate_actions(actions, settings)
    return {
        "packageVersion": 1,
        "share": {
            "permission": share.permission,
            "expiresAt": iso(share.expires_at),
            "sharedAt": iso_required(share.created_at),
            "sharedBy": resolved.creator.display_name if resolved.creator else "TRACE user",
        },
        "workflow": {
            "schemaVersion": resolved.version.schema_version,
            "id": str(resolved.workflow.id),
            "name": resolved.version.name_snapshot,
            "description": resolved.version.description_snapshot,
            "website": {"origin": resolved.version.website_origin},
            "createdAt": iso_required(resolved.workflow.created_at),
            "sourceVersionId": str(resolved.version.id),
            "actions": actions,
        },
    }


def list_workflow_shares(
    db: Session, owner: User, workflow_id: uuid.UUID
) -> list[ShareOut]:
    workflow = get_owned_workflow(db, workflow_id, owner.id)
    shares = db.scalars(
        select(WorkflowShare)
        .where(WorkflowShare.workflow_id == workflow.id)
        .order_by(WorkflowShare.created_at.desc())
    ).all()
    return [share_out(share) for share in shares]


def revoke_share(
    db: Session, owner: User, share_id: uuid.UUID, context: RequestContext
) -> None:
    share = db.get(WorkflowShare, share_id)
    if share is None:
        raise ApiError(404, "not_found", "Share not found")
    workflow = db.get(Workflow, share.workflow_id)
    if workflow is None or workflow.owner_id != owner.id:
        raise ApiError(404, "not_found", "Share not found")
    if share.revoked_at is None:
        share.revoked_at = utcnow()
    record_audit(
        db,
        action="share.revoked",
        resource_type="workflow_share",
        resource_id=share.id,
        actor_user_id=owner.id,
        context=context,
        metadata={"workflow_id": str(workflow.id)},
    )
    db.commit()


def list_inbox(db: Session, user: User) -> list[SharePreviewOut]:
    items: list[SharePreviewOut] = []
    for share in active_invited_shares(db, user.email):
        resolved = _resolved_from_share(db, share)
        if resolved is not None:
            items.append(preview_from_resolved(resolved))
    return items


def get_inbox_package(
    db: Session,
    user: User,
    share_id: uuid.UUID,
    settings: Settings,
    context: RequestContext,
) -> dict[str, Any]:
    share = db.get(WorkflowShare, share_id)
    if (
        share is None
        or share.audience != "invited"
        or not _share_is_active(share)
        or not _share_invites(share, user)
    ):
        raise ApiError(404, "not_found", "Share not found")
    resolved = _resolved_from_share(db, share)
    if resolved is None:
        raise ApiError(404, "not_found", "Share not found")
    package = build_share_package(resolved, settings)
    record_audit(
        db,
        action="share.inbox_package_accessed",
        resource_type="workflow_share",
        resource_id=share.id,
        actor_user_id=user.id,
        context=context,
        metadata={
            "workflow_id": str(resolved.workflow.id),
            "version_id": str(resolved.version.id),
        },
    )
    db.commit()
    return package
