"""PostgreSQL-specific schema verification.

Skipped unless TRACE_POSTGRES_TEST_DATABASE_URL points at a disposable
PostgreSQL database. It runs the real Alembic migration, checks PostgreSQL
types/constraints, then downgrades.
"""

import os
import subprocess
import sys
from pathlib import Path

import pytest
from sqlalchemy import create_engine, inspect, text

POSTGRES_URL = os.environ.get("TRACE_POSTGRES_TEST_DATABASE_URL")

pytestmark = pytest.mark.skipif(
    not POSTGRES_URL,
    reason="TRACE_POSTGRES_TEST_DATABASE_URL is not configured",
)

EXPECTED_TABLES = {
    "users",
    "workflows",
    "workflow_versions",
    "workflow_steps",
    "workflow_shares",
    "replay_runs",
    "replay_step_runs",
    "audit_logs",
}


def _alembic(database_url: str, *args: str) -> None:
    backend = Path(__file__).resolve().parents[1]
    environment = os.environ.copy()
    environment["TRACE_DATABASE_URL"] = database_url
    result = subprocess.run(
        [sys.executable, "-m", "alembic", *args],
        cwd=backend,
        env=environment,
        capture_output=True,
        text=True,
    )
    assert result.returncode == 0, f"alembic {' '.join(args)} failed:\n{result.stderr}"


def test_alembic_creates_postgresql_schema():
    assert POSTGRES_URL
    engine = create_engine(POSTGRES_URL)
    with engine.begin() as connection:
        connection.execute(text("DROP SCHEMA public CASCADE"))
        connection.execute(text("CREATE SCHEMA public"))

    _alembic(POSTGRES_URL, "upgrade", "head")

    inspector = inspect(engine)
    tables = set(inspector.get_table_names())
    assert EXPECTED_TABLES <= tables

    with engine.connect() as connection:
        jsonb_type = connection.execute(
            text(
                "SELECT data_type FROM information_schema.columns "
                "WHERE table_name='workflow_steps' AND column_name='action'"
            )
        ).scalar_one()
        assert jsonb_type == "jsonb"

        uuid_type = connection.execute(
            text(
                "SELECT data_type FROM information_schema.columns "
                "WHERE table_name='users' AND column_name='id'"
            )
        ).scalar_one()
        assert uuid_type == "uuid"

        cascade = connection.execute(
            text(
                "SELECT confdeltype FROM pg_constraint "
                "WHERE conname='fk_workflows_owner_id_users'"
            )
        ).scalar_one()
        assert cascade == "c"

        unique_token = connection.execute(
            text(
                "SELECT indexdef FROM pg_indexes "
                "WHERE tablename='workflow_shares' AND indexname='ix_workflow_shares_token_hash'"
            )
        ).scalar_one()
        assert "UNIQUE" in unique_token

    _alembic(POSTGRES_URL, "downgrade", "base")
    remaining = set(inspect(engine).get_table_names())
    assert EXPECTED_TABLES.isdisjoint(remaining)
    engine.dispose()
