import uuid
from datetime import datetime
from typing import Any

from pydantic import Field

from app.schemas.common import APIModel


class WorkflowCreateRequest(APIModel):
    name: str = Field(min_length=1, max_length=120)
    description: str | None = Field(default=None, max_length=2000)
    website_origin: str = Field(min_length=8, max_length=255)
    actions: list[dict[str, Any]] = Field(min_length=1, max_length=5000)
    is_favorite: bool = False


class WorkflowUpdateRequest(APIModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    description: str | None = Field(default=None, max_length=2000)
    is_favorite: bool | None = None


class WorkflowVersionCreateRequest(APIModel):
    actions: list[dict[str, Any]] = Field(min_length=1, max_length=5000)
    change_note: str | None = Field(default=None, max_length=500)


class WorkflowStepOut(APIModel):
    id: uuid.UUID
    action_id: str
    sequence: int
    action_type: str
    action: dict[str, Any]
    element_fingerprint: dict[str, Any] | None
    expected_condition: dict[str, Any] | None


class WorkflowVersionOut(APIModel):
    id: uuid.UUID
    version_number: int
    schema_version: str
    name_snapshot: str
    description_snapshot: str | None
    website_origin: str
    action_count: int
    change_note: str | None
    created_by_id: uuid.UUID
    created_at: datetime


class WorkflowSummaryOut(APIModel):
    id: uuid.UUID
    name: str
    description: str | None
    website_origin: str
    is_favorite: bool
    action_count: int
    latest_version_id: uuid.UUID
    latest_version_number: int
    created_at: datetime
    updated_at: datetime


class WorkflowDetailOut(WorkflowSummaryOut):
    versions: list[WorkflowVersionOut]
    latest_steps: list[WorkflowStepOut]


class WorkflowVersionDetailOut(APIModel):
    version: WorkflowVersionOut
    steps: list[WorkflowStepOut]


class WorkflowListResponse(APIModel):
    items: list[WorkflowSummaryOut]
    total: int
    limit: int
    offset: int
