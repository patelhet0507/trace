from sqlalchemy import JSON
from sqlalchemy.dialects.postgresql import JSONB


def json_type() -> JSON:
    """JSONB on PostgreSQL, JSON on SQLite (used by tests)."""
    return JSON().with_variant(JSONB(), "postgresql")
