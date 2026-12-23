import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    Integer,
    String,
    Uuid,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base
from app.db.types import json_type
from app.models.mixins import TimestampMixin, UUIDPrimaryKeyMixin


class WorkflowShare(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    """A capability link. Only the HMAC of the bearer token is stored."""

    __tablename__ = "workflow_shares"
    __table_args__ = (
        CheckConstraint("permission IN ('view', 'duplicate')", name="permission_allowed"),
        CheckConstraint("audience IN ('anyone', 'invited')", name="audience_allowed"),
    )

    workflow_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("workflows.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    version_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("workflow_versions.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    created_by_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    token_hash: Mapped[str] = mapped_column(
        String(64), unique=True, index=True, nullable=False
    )
    permission: Mapped[str] = mapped_column(String(16), default="view", nullable=False)
    audience: Mapped[str] = mapped_column(String(16), default="anyone", nullable=False)
    invited_emails: Mapped[list[str]] = mapped_column(json_type(), default=list, nullable=False)
    expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    last_accessed_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    access_count: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    metadata_json: Mapped[dict[str, Any]] = mapped_column(
        "metadata", json_type(), default=dict, nullable=False
    )
