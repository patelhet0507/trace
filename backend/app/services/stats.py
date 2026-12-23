from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models import ReplayRun, User, Workflow, WorkflowShare, WorkflowVersion
from app.schemas.stats import OverviewStatsOut, RecentReplayOut, RecentWorkflowOut
from app.services.shares import active_invited_shares


def overview_stats(db: Session, user: User) -> OverviewStatsOut:
    workflow_count = (
        db.scalar(
            select(func.count(Workflow.id)).where(Workflow.owner_id == user.id)
        )
        or 0
    )
    replay_count = (
        db.scalar(
            select(func.count(ReplayRun.id)).where(ReplayRun.user_id == user.id)
        )
        or 0
    )
    replay_succeeded = (
        db.scalar(
            select(func.count(ReplayRun.id)).where(
                ReplayRun.user_id == user.id, ReplayRun.status == "completed"
            )
        )
        or 0
    )
    replay_failed = (
        db.scalar(
            select(func.count(ReplayRun.id)).where(
                ReplayRun.user_id == user.id, ReplayRun.status == "failed"
            )
        )
        or 0
    )
    replay_active = (
        db.scalar(
            select(func.count(ReplayRun.id)).where(
                ReplayRun.user_id == user.id,
                ReplayRun.status.in_(["pending", "running"]),
            )
        )
        or 0
    )
    share_count = (
        db.scalar(
            select(func.count(WorkflowShare.id))
            .join(Workflow, WorkflowShare.workflow_id == Workflow.id)
            .where(Workflow.owner_id == user.id)
        )
        or 0
    )
    shared_with_me = len(active_invited_shares(db, user.email))

    recent_workflows: list[RecentWorkflowOut] = []
    workflow_rows = db.scalars(
        select(Workflow)
        .where(Workflow.owner_id == user.id)
        .order_by(Workflow.updated_at.desc())
        .limit(5)
    ).all()
    for workflow in workflow_rows:
        version = db.scalar(
            select(WorkflowVersion)
            .where(WorkflowVersion.workflow_id == workflow.id)
            .order_by(WorkflowVersion.version_number.desc())
            .limit(1)
        )
        recent_workflows.append(
            RecentWorkflowOut(
                id=workflow.id,
                name=workflow.name,
                website_origin=workflow.website_origin,
                action_count=version.action_count if version else 0,
                updated_at=workflow.updated_at,
            )
        )

    recent_replays: list[RecentReplayOut] = []
    replay_rows = db.execute(
        select(ReplayRun, Workflow.name)
        .join(Workflow, ReplayRun.workflow_id == Workflow.id)
        .where(ReplayRun.user_id == user.id)
        .order_by(ReplayRun.created_at.desc())
        .limit(5)
    ).all()
    for run, workflow_name in replay_rows:
        recent_replays.append(
            RecentReplayOut(
                id=run.id,
                workflow_id=run.workflow_id,
                workflow_name=workflow_name,
                status=run.status,
                created_at=run.created_at,
            )
        )

    return OverviewStatsOut(
        workflow_count=workflow_count,
        replay_count=replay_count,
        replay_succeeded_count=replay_succeeded,
        replay_failed_count=replay_failed,
        replay_active_count=replay_active,
        share_count=share_count,
        shared_with_me_count=shared_with_me,
        recent_workflows=recent_workflows,
        recent_replays=recent_replays,
    )
