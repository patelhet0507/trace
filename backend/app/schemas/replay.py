import uuid
from datetime import datetime
from typing import Any, Literal

from pydantic import Field

from app.schemas.common import APIModel

ReplayStatus = Literal["pending", "running", "completed", "failed", "cancelled"]
StepStatus = Literal["pending", "running", "succeeded", "failed", "skipped"]


class ReplayCreateRequest(APIModel):
    workflow_id: uuid.UUID
    version_id: uuid.UUID | None = None
    metadata: dict[str, Any] = Field(default_factory=dict)


class ReplayStepCreateRequest(APIModel):
    sequence: int = Field(ge=0)
    action_type: str = Field(min_length=1, max_length=40)
    status: StepStatus
    error_message: str | None = Field(default=None, max_length=1000)
    metadata: dict[str, Any] = Field(default_factory=dict)


class ReplayUpdateRequest(APIModel):
    status: Literal["running", "completed", "failed", "cancelled"]
    error_message: str | None = Field(default=None, max_length=1000)


class ReplayStepOut(APIModel):
    id: uuid.UUID
    sequence: int
    action_type: str
    status: StepStatus
    started_at: datetime | None
    finished_at: datetime | None
    error_message: str | None
    metadata: dict[str, Any]


class ReplayRunOut(APIModel):
    id: uuid.UUID
    workflow_id: uuid.UUID
    version_id: uuid.UUID
    status: ReplayStatus
    started_at: datetime | None
    finished_at: datetime | None
    error_message: str | None
    metadata: dict[str, Any]
    created_at: datetime
    steps: list[ReplayStepOut]


class ReplayListResponse(APIModel):
    items: list[ReplayRunOut]
    total: int
    limit: int
    offset: int
