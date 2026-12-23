import uuid
from datetime import datetime

from app.schemas.common import APIModel


class RecentWorkflowOut(APIModel):
    id: uuid.UUID
    name: str
    website_origin: str
    action_count: int
    updated_at: datetime


class RecentReplayOut(APIModel):
    id: uuid.UUID
    workflow_id: uuid.UUID
    workflow_name: str
    status: str
    created_at: datetime


class OverviewStatsOut(APIModel):
    workflow_count: int
    replay_count: int
    replay_succeeded_count: int
    replay_failed_count: int
    replay_active_count: int
    share_count: int
    shared_with_me_count: int
    recent_workflows: list[RecentWorkflowOut]
    recent_replays: list[RecentReplayOut]
