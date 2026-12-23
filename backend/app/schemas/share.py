import uuid
from datetime import datetime
from typing import Any, Literal

from pydantic import EmailStr, Field, model_validator

from app.schemas.common import APIModel

SharePermission = Literal["view", "duplicate"]
ShareAudience = Literal["anyone", "invited"]


class ShareCreateRequest(APIModel):
    permission: SharePermission = "view"
    audience: ShareAudience = "anyone"
    invited_emails: list[EmailStr] = Field(default_factory=list, max_length=20)
    expires_in_hours: int | None = Field(default=None, ge=1)
    version_id: uuid.UUID | None = None

    @model_validator(mode="after")
    def validate_audience(self) -> "ShareCreateRequest":
        if self.audience == "invited" and not self.invited_emails:
            raise ValueError("invited shares require at least one invited email")
        if self.audience == "anyone" and self.invited_emails:
            raise ValueError("invited_emails is only valid for invited shares")
        return self


class ShareOut(APIModel):
    id: uuid.UUID
    workflow_id: uuid.UUID
    version_id: uuid.UUID
    permission: SharePermission
    audience: ShareAudience
    invited_emails: list[str]
    expires_at: datetime | None
    revoked_at: datetime | None
    access_count: int
    last_accessed_at: datetime | None
    created_at: datetime


class ShareCreateResponse(APIModel):
    share: ShareOut
    token: str
    share_url: str


class ShareListResponse(APIModel):
    items: list[ShareOut]


class SharePreviewOut(APIModel):
    share_id: uuid.UUID
    workflow_name: str
    description: str | None
    website_origin: str
    action_count: int
    action_summary: dict[str, int]
    permission: SharePermission
    expires_at: datetime | None
    created_at: datetime
    shared_by_display_name: str | None


class SharePreviewResponse(APIModel):
    preview: SharePreviewOut


class ShareInboxResponse(APIModel):
    items: list[SharePreviewOut]
    total: int


class SharePackageResponse(APIModel):
    package: dict[str, Any]
