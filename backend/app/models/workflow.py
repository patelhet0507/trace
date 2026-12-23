import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import (
    Boolean,
    DateTime,
    ForeignKey,
    Integer,
    String,
    Text,
    UniqueConstraint,
    Uuid,
    event,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base
from app.db.types import json_type
from app.models.mixins import TimestampMixin, UUIDPrimaryKeyMixin


class Workflow(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    __tablename__ = "workflows"

    owner_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    website_origin: Mapped[str] = mapped_column(String(255), nullable=False)
    is_favorite: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)


class WorkflowVersion(UUIDPrimaryKeyMixin, Base):
    """Immutable snapshot of a workflow. Rows are never updated."""

    __tablename__ = "workflow_versions"
    __table_args__ = (
        UniqueConstraint(
            "workflow_id", "version_number", name="uq_workflow_versions_workflow_version"
        ),
    )

    workflow_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("workflows.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    created_by_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    version_number: Mapped[int] = mapped_column(Integer, nullable=False)
    schema_version: Mapped[str] = mapped_column(String(20), default="1.0", nullable=False)
    name_snapshot: Mapped[str] = mapped_column(String(120), nullable=False)
    description_snapshot: Mapped[str | None] = mapped_column(Text, nullable=True)
    website_origin: Mapped[str] = mapped_column(String(255), nullable=False)
    action_count: Mapped[int] = mapped_column(Integer, nullable=False)
    change_note: Mapped[str | None] = mapped_column(String(500), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False
    )


class WorkflowStep(UUIDPrimaryKeyMixin, Base):
    """One recorded action inside an immutable workflow version."""

    __tablename__ = "workflow_steps"
    __table_args__ = (
        UniqueConstraint("version_id", "sequence", name="uq_workflow_steps_version_sequence"),
        UniqueConstraint("version_id", "action_id", name="uq_workflow_steps_version_action"),
    )

    version_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("workflow_versions.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    action_id: Mapped[str] = mapped_column(String(64), nullable=False)
    sequence: Mapped[int] = mapped_column(Integer, nullable=False)
    action_type: Mapped[str] = mapped_column(String(40), nullable=False)
    action: Mapped[dict[str, Any]] = mapped_column(json_type(), nullable=False)
    element_fingerprint: Mapped[dict[str, Any] | None] = mapped_column(
        json_type(), nullable=True
    )
    expected_condition: Mapped[dict[str, Any] | None] = mapped_column(
        json_type(), nullable=True
    )


def _reject_mutation(mapper, connection, target) -> None:  # noqa: ANN001, ARG001
    raise RuntimeError(f"{type(target).__name__} rows are immutable once written")


event.listen(WorkflowVersion, "before_update", _reject_mutation)
event.listen(WorkflowStep, "before_update", _reject_mutation)
