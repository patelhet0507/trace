import json
import uuid

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.context import RequestContext
from app.core.errors import ApiError
from app.core.time import utcnow
from app.models import ReplayRun, ReplayStepRun, Workflow, WorkflowStep, WorkflowVersion
from app.schemas.replay import (
    ReplayCreateRequest,
    ReplayListResponse,
    ReplayRunOut,
    ReplayStepCreateRequest,
    ReplayStepOut,
    ReplayUpdateRequest,
)
from app.services.audit import record_audit
from app.services.workflows import get_latest_version, get_owned_workflow

TERMINAL_REPLAY_STATUSES = {"completed", "failed", "cancelled"}
MAX_STEP_METADATA_BYTES = 20_000


def _get_owned_replay(db: Session, user_id: uuid.UUID, replay_id: uuid.UUID) -> ReplayRun:
    run = db.scalar(
        select(ReplayRun).where(ReplayRun.id == replay_id, ReplayRun.user_id == user_id)
    )
    if run is None:
        raise ApiError(404, "not_found", "Replay not found")
    return run


def _step_out(step: ReplayStepRun) -> ReplayStepOut:
    return ReplayStepOut(
        id=step.id,
        sequence=step.sequence,
        action_type=step.action_type,
        status=step.status,  # type: ignore[arg-type]
        started_at=step.started_at,
        finished_at=step.finished_at,
        error_message=step.error_message,
        metadata=step.metadata_json,
    )


def replay_out(db: Session, run: ReplayRun) -> ReplayRunOut:
    steps = db.scalars(
        select(ReplayStepRun)
        .where(ReplayStepRun.replay_run_id == run.id)
        .order_by(ReplayStepRun.sequence)
    ).all()
    return ReplayRunOut(
        id=run.id,
        workflow_id=run.workflow_id,
        version_id=run.version_id,
        status=run.status,  # type: ignore[arg-type]
        started_at=run.started_at,
        finished_at=run.finished_at,
        error_message=run.error_message,
        metadata=run.metadata_json,
        created_at=run.created_at,
        steps=[_step_out(step) for step in steps],
    )


def create_replay(
    db: Session,
    user_id: uuid.UUID,
    payload: ReplayCreateRequest,
    context: RequestContext,
) -> ReplayRunOut:
    workflow: Workflow = get_owned_workflow(db, payload.workflow_id, user_id)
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

    run = ReplayRun(
        workflow_id=workflow.id,
        version_id=version.id,
        user_id=user_id,
        status="pending",
        metadata_json=payload.metadata,
    )
    db.add(run)
    db.flush()
    record_audit(
        db,
        action="replay.created",
        resource_type="replay_run",
        resource_id=run.id,
        actor_user_id=user_id,
        context=context,
        metadata={"workflow_id": str(workflow.id), "version_id": str(version.id)},
    )
    db.commit()
    db.refresh(run)
    return replay_out(db, run)


def append_replay_step(
    db: Session,
    user_id: uuid.UUID,
    replay_id: uuid.UUID,
    payload: ReplayStepCreateRequest,
    context: RequestContext,
) -> ReplayRunOut:
    run = _get_owned_replay(db, user_id, replay_id)
    if run.status in TERMINAL_REPLAY_STATUSES:
        raise ApiError(409, "replay_finished", "Cannot add steps to a finished replay")

    try:
        metadata_size = len(json.dumps(payload.metadata).encode("utf-8"))
    except (TypeError, ValueError):
        raise ApiError(422, "invalid_metadata", "metadata must be JSON serializable") from None
    if metadata_size > MAX_STEP_METADATA_BYTES:
        raise ApiError(422, "invalid_metadata", "metadata is too large")

    existing = db.scalar(
        select(ReplayStepRun).where(
            ReplayStepRun.replay_run_id == run.id,
            ReplayStepRun.sequence == payload.sequence,
        )
    )
    if existing is not None:
        raise ApiError(409, "step_already_recorded", "This step was already recorded")

    workflow_step = db.scalar(
        select(WorkflowStep).where(
            WorkflowStep.version_id == run.version_id,
            WorkflowStep.sequence == payload.sequence,
        )
    )
    if workflow_step is None:
        raise ApiError(
            422, "unknown_step", "sequence does not match any step in the executed version"
        )
    if workflow_step.action_type != payload.action_type:
        raise ApiError(422, "step_mismatch", "action_type does not match the recorded step")

    now = utcnow()
    terminal = payload.status in {"succeeded", "failed", "skipped"}
    step = ReplayStepRun(
        replay_run_id=run.id,
        sequence=payload.sequence,
        action_type=workflow_step.action_type,
        status=payload.status,
        started_at=now,
        finished_at=now if terminal else None,
        error_message=payload.error_message,
        metadata_json=payload.metadata,
    )
    db.add(step)
    if run.status == "pending":
        run.status = "running"
        run.started_at = now
    record_audit(
        db,
        action="replay.step_recorded",
        resource_type="replay_run",
        resource_id=run.id,
        actor_user_id=user_id,
        context=context,
        metadata={"sequence": payload.sequence, "status": payload.status},
    )
    db.commit()
    db.refresh(run)
    return replay_out(db, run)


def update_replay(
    db: Session,
    user_id: uuid.UUID,
    replay_id: uuid.UUID,
    payload: ReplayUpdateRequest,
    context: RequestContext,
) -> ReplayRunOut:
    run = _get_owned_replay(db, user_id, replay_id)
    allowed = {
        ("pending", "running"),
        ("pending", "completed"),
        ("pending", "failed"),
        ("pending", "cancelled"),
        ("running", "completed"),
        ("running", "failed"),
        ("running", "cancelled"),
    }
    if (run.status, payload.status) not in allowed:
        raise ApiError(
            409,
            "invalid_status_transition",
            f"Cannot change replay status from {run.status} to {payload.status}",
        )
    now = utcnow()
    run.status = payload.status
    if payload.status == "running":
        run.started_at = run.started_at or now
    if payload.status in TERMINAL_REPLAY_STATUSES:
        run.finished_at = now
        if payload.error_message is not None:
            run.error_message = payload.error_message
    record_audit(
        db,
        action="replay.status_changed",
        resource_type="replay_run",
        resource_id=run.id,
        actor_user_id=user_id,
        context=context,
        metadata={"status": payload.status},
    )
    db.commit()
    db.refresh(run)
    return replay_out(db, run)


def get_replay(db: Session, user_id: uuid.UUID, replay_id: uuid.UUID) -> ReplayRunOut:
    run = _get_owned_replay(db, user_id, replay_id)
    return replay_out(db, run)


def list_replays(
    db: Session,
    user_id: uuid.UUID,
    *,
    workflow_id: uuid.UUID | None,
    limit: int,
    offset: int,
) -> ReplayListResponse:
    conditions = [ReplayRun.user_id == user_id]
    if workflow_id is not None:
        conditions.append(ReplayRun.workflow_id == workflow_id)
    runs = db.scalars(
        select(ReplayRun)
        .where(*conditions)
        .order_by(ReplayRun.created_at.desc())
        .limit(limit)
        .offset(offset)
    ).all()
    total = db.scalar(select(func.count()).select_from(ReplayRun).where(*conditions)) or 0
    return ReplayListResponse(
        items=[replay_out(db, run) for run in runs],
        total=total,
        limit=limit,
        offset=offset,
    )
