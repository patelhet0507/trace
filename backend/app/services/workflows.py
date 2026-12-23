import uuid
from typing import Any

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.context import RequestContext
from app.core.errors import ApiError
from app.core.time import utcnow
from app.models import User, Workflow, WorkflowStep, WorkflowVersion
from app.schemas.workflow import (
    WorkflowCreateRequest,
    WorkflowDetailOut,
    WorkflowListResponse,
    WorkflowStepOut,
    WorkflowSummaryOut,
    WorkflowUpdateRequest,
    WorkflowVersionCreateRequest,
    WorkflowVersionDetailOut,
    WorkflowVersionOut,
)
from app.services.audit import record_audit
from app.services.workflow_validation import validate_actions, validate_website_origin

SORT_OPTIONS = {
    "updated_desc": (Workflow.updated_at.desc(),),
    "created_desc": (Workflow.created_at.desc(),),
    "name_asc": (Workflow.name.asc(),),
    "name_desc": (Workflow.name.desc(),),
}


def get_owned_workflow(db: Session, workflow_id: uuid.UUID, owner_id: uuid.UUID) -> Workflow:
    workflow = db.scalar(
        select(Workflow).where(Workflow.id == workflow_id, Workflow.owner_id == owner_id)
    )
    if workflow is None:
        raise ApiError(404, "not_found", "Workflow not found")
    return workflow


def get_latest_version(db: Session, workflow_id: uuid.UUID) -> WorkflowVersion | None:
    return db.scalar(
        select(WorkflowVersion)
        .where(WorkflowVersion.workflow_id == workflow_id)
        .order_by(WorkflowVersion.version_number.desc())
        .limit(1)
    )


def get_version(
    db: Session, workflow_id: uuid.UUID, version_id: uuid.UUID
) -> WorkflowVersion:
    version = db.scalar(
        select(WorkflowVersion).where(
            WorkflowVersion.id == version_id,
            WorkflowVersion.workflow_id == workflow_id,
        )
    )
    if version is None:
        raise ApiError(404, "not_found", "Workflow version not found")
    return version


def _clean_name(name: str) -> str:
    cleaned = name.strip()
    if not cleaned:
        raise ApiError(422, "invalid_name", "Workflow name must not be blank")
    return cleaned


def _create_version(
    db: Session,
    workflow: Workflow,
    user_id: uuid.UUID,
    actions: list[dict[str, Any]],
    change_note: str | None,
) -> WorkflowVersion:
    latest_number = (
        db.scalar(
            select(func.max(WorkflowVersion.version_number)).where(
                WorkflowVersion.workflow_id == workflow.id
            )
        )
        or 0
    )
    version = WorkflowVersion(
        workflow_id=workflow.id,
        created_by_id=user_id,
        version_number=latest_number + 1,
        schema_version="1.0",
        name_snapshot=workflow.name,
        description_snapshot=workflow.description,
        website_origin=workflow.website_origin,
        action_count=len(actions),
        change_note=change_note,
        created_at=utcnow(),
    )
    db.add(version)
    db.flush()
    workflow.updated_at = utcnow()
    steps = [
        WorkflowStep(
            version_id=version.id,
            action_id=action["id"],
            sequence=action["sequence"],
            action_type=action["type"],
            action=action,
            element_fingerprint=action.get("element"),
            expected_condition=action.get("expectedPostCondition"),
        )
        for action in actions
    ]
    db.add_all(steps)
    db.flush()
    return version


def _step_out(step: WorkflowStep) -> WorkflowStepOut:
    return WorkflowStepOut(
        id=step.id,
        action_id=step.action_id,
        sequence=step.sequence,
        action_type=step.action_type,
        action=step.action,
        element_fingerprint=step.element_fingerprint,
        expected_condition=step.expected_condition,
    )


def _version_out(version: WorkflowVersion) -> WorkflowVersionOut:
    return WorkflowVersionOut(
        id=version.id,
        version_number=version.version_number,
        schema_version=version.schema_version,
        name_snapshot=version.name_snapshot,
        description_snapshot=version.description_snapshot,
        website_origin=version.website_origin,
        action_count=version.action_count,
        change_note=version.change_note,
        created_by_id=version.created_by_id,
        created_at=version.created_at,
    )


def _summary(workflow: Workflow, version: WorkflowVersion) -> WorkflowSummaryOut:
    return WorkflowSummaryOut(
        id=workflow.id,
        name=workflow.name,
        description=workflow.description,
        website_origin=workflow.website_origin,
        is_favorite=workflow.is_favorite,
        action_count=version.action_count,
        latest_version_id=version.id,
        latest_version_number=version.version_number,
        created_at=workflow.created_at,
        updated_at=workflow.updated_at,
    )


def workflow_detail(db: Session, workflow: Workflow) -> WorkflowDetailOut:
    versions = db.scalars(
        select(WorkflowVersion)
        .where(WorkflowVersion.workflow_id == workflow.id)
        .order_by(WorkflowVersion.version_number.desc())
    ).all()
    if not versions:
        raise ApiError(409, "workflow_without_version", "Workflow has no versions")
    latest = versions[0]
    steps = db.scalars(
        select(WorkflowStep)
        .where(WorkflowStep.version_id == latest.id)
        .order_by(WorkflowStep.sequence)
    ).all()
    base = _summary(workflow, latest)
    return WorkflowDetailOut(
        **base.model_dump(),
        versions=[_version_out(version) for version in versions],
        latest_steps=[_step_out(step) for step in steps],
    )


def get_version_detail(
    db: Session,
    owner_id: uuid.UUID,
    workflow_id: uuid.UUID,
    version_id: uuid.UUID,
) -> WorkflowVersionDetailOut:
    get_owned_workflow(db, workflow_id, owner_id)
    version = get_version(db, workflow_id, version_id)
    steps = db.scalars(
        select(WorkflowStep)
        .where(WorkflowStep.version_id == version.id)
        .order_by(WorkflowStep.sequence)
    ).all()
    return WorkflowVersionDetailOut(
        version=_version_out(version),
        steps=[_step_out(step) for step in steps],
    )


def create_workflow(
    db: Session,
    owner: User,
    payload: WorkflowCreateRequest,
    settings: Settings,
    context: RequestContext,
) -> WorkflowDetailOut:
    origin = validate_website_origin(payload.website_origin)
    actions = validate_actions(payload.actions, settings)
    workflow = Workflow(
        owner_id=owner.id,
        name=_clean_name(payload.name),
        description=payload.description.strip() if payload.description else None,
        website_origin=origin,
        is_favorite=payload.is_favorite,
    )
    db.add(workflow)
    db.flush()
    version = _create_version(db, workflow, owner.id, actions, None)
    record_audit(
        db,
        action="workflow.created",
        resource_type="workflow",
        resource_id=workflow.id,
        actor_user_id=owner.id,
        context=context,
        metadata={"version_number": version.version_number, "action_count": version.action_count},
    )
    db.commit()
    db.refresh(workflow)
    return workflow_detail(db, workflow)


def add_workflow_version(
    db: Session,
    owner: User,
    workflow_id: uuid.UUID,
    payload: WorkflowVersionCreateRequest,
    settings: Settings,
    context: RequestContext,
) -> WorkflowDetailOut:
    workflow = db.scalar(
        select(Workflow)
        .where(Workflow.id == workflow_id, Workflow.owner_id == owner.id)
        .with_for_update()
    )
    if workflow is None:
        raise ApiError(404, "not_found", "Workflow not found")
    actions = validate_actions(payload.actions, settings)
    version = _create_version(db, workflow, owner.id, actions, payload.change_note)
    record_audit(
        db,
        action="workflow.version_created",
        resource_type="workflow",
        resource_id=workflow.id,
        actor_user_id=owner.id,
        context=context,
        metadata={"version_number": version.version_number, "action_count": version.action_count},
    )
    db.commit()
    db.refresh(workflow)
    return workflow_detail(db, workflow)


def list_workflows(
    db: Session,
    owner_id: uuid.UUID,
    *,
    search: str | None,
    sort: str,
    favorite: bool | None,
    limit: int,
    offset: int,
) -> WorkflowListResponse:
    conditions = [Workflow.owner_id == owner_id]
    if search:
        pattern = f"%{search.strip()}%"
        conditions.append(
            or_(Workflow.name.ilike(pattern), Workflow.website_origin.ilike(pattern))
        )
    if favorite is not None:
        conditions.append(Workflow.is_favorite.is_(favorite))
    order_by = SORT_OPTIONS.get(sort, SORT_OPTIONS["updated_desc"])
    workflows = db.scalars(
        select(Workflow).where(*conditions).order_by(*order_by).limit(limit).offset(offset)
    ).all()
    total = (
        db.scalar(select(func.count()).select_from(Workflow).where(*conditions)) or 0
    )

    items: list[WorkflowSummaryOut] = []
    if workflows:
        versions = db.scalars(
            select(WorkflowVersion).where(
                WorkflowVersion.workflow_id.in_([workflow.id for workflow in workflows])
            )
        ).all()
        latest: dict[uuid.UUID, WorkflowVersion] = {}
        for version in versions:
            current = latest.get(version.workflow_id)
            if current is None or version.version_number > current.version_number:
                latest[version.workflow_id] = version
        for workflow in workflows:
            version = latest.get(workflow.id)
            if version is not None:
                items.append(_summary(workflow, version))
    return WorkflowListResponse(items=items, total=total, limit=limit, offset=offset)


def get_workflow(
    db: Session, owner_id: uuid.UUID, workflow_id: uuid.UUID
) -> WorkflowDetailOut:
    workflow = get_owned_workflow(db, workflow_id, owner_id)
    return workflow_detail(db, workflow)


def update_workflow(
    db: Session,
    owner: User,
    workflow_id: uuid.UUID,
    payload: WorkflowUpdateRequest,
    context: RequestContext,
) -> WorkflowDetailOut:
    workflow = get_owned_workflow(db, workflow_id, owner.id)
    changes = payload.model_dump(exclude_unset=True)
    if "name" in changes and changes["name"] is not None:
        changes["name"] = _clean_name(changes["name"])
    if "description" in changes and changes["description"] is not None:
        changes["description"] = changes["description"].strip() or None
    for field, value in changes.items():
        setattr(workflow, field, value)
    record_audit(
        db,
        action="workflow.updated",
        resource_type="workflow",
        resource_id=workflow.id,
        actor_user_id=owner.id,
        context=context,
        metadata={"fields": sorted(changes.keys())},
    )
    db.commit()
    db.refresh(workflow)
    return workflow_detail(db, workflow)


def delete_workflow(
    db: Session, owner: User, workflow_id: uuid.UUID, context: RequestContext
) -> None:
    workflow = get_owned_workflow(db, workflow_id, owner.id)
    record_audit(
        db,
        action="workflow.deleted",
        resource_type="workflow",
        resource_id=workflow.id,
        actor_user_id=owner.id,
        context=context,
    )
    db.delete(workflow)
    db.commit()
