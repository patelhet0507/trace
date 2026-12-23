import uuid
from typing import Any

from sqlalchemy.orm import Session

from app.core.context import RequestContext
from app.models import AuditLog


def record_audit(
    db: Session,
    *,
    action: str,
    resource_type: str,
    resource_id: str | uuid.UUID | None = None,
    actor_user_id: uuid.UUID | None = None,
    context: RequestContext | None = None,
    metadata: dict[str, Any] | None = None,
) -> AuditLog:
    """Queue an audit entry. Callers commit with the surrounding transaction.

    Never pass tokens, cookies, passwords or action values in metadata.
    """
    entry = AuditLog(
        actor_user_id=actor_user_id,
        action=action,
        resource_type=resource_type,
        resource_id=str(resource_id) if resource_id is not None else None,
        ip_address=context.ip_address if context else None,
        user_agent=context.user_agent if context else None,
        metadata_json=metadata or {},
    )
    db.add(entry)
    return entry
