import os

# Must be set before any app import: Settings is cached at startup.
TEST_DATABASE_URL = os.environ.get("TRACE_TEST_DATABASE_URL")
os.environ["TRACE_ENVIRONMENT"] = "test"
os.environ["TRACE_DATABASE_URL"] = TEST_DATABASE_URL or "sqlite://"
os.environ["TRACE_JWT_SECRET"] = "test-jwt-secret-that-is-long-enough-for-tests"
os.environ["TRACE_SHARE_TOKEN_PEPPER"] = "test-share-pepper-that-is-long-enough"
os.environ["TRACE_PUBLIC_WEB_ORIGIN"] = "http://localhost:5173"

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from sqlalchemy import create_engine, event  # noqa: E402
from sqlalchemy.orm import sessionmaker  # noqa: E402
from sqlalchemy.pool import StaticPool  # noqa: E402

import app.models  # noqa: F401, E402  (register all tables)
from app.db.base import Base  # noqa: E402
from app.db.session import get_db  # noqa: E402
from app.main import app  # noqa: E402
from app.services.rate_limit import FixedWindowRateLimiter, get_share_limiter  # noqa: E402

if TEST_DATABASE_URL:
    # Real PostgreSQL (or another configured database): validate the actual
    # dialect instead of the SQLite compatibility path.
    engine = create_engine(TEST_DATABASE_URL, pool_pre_ping=True)
else:
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )


if not TEST_DATABASE_URL:
    @event.listens_for(engine, "connect")
    def _foreign_keys(dbapi_connection, connection_record):  # noqa: ANN001, ARG001
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()


TestingSessionLocal = sessionmaker(
    bind=engine, autoflush=False, expire_on_commit=False
)


def override_get_db():
    session = TestingSessionLocal()
    try:
        yield session
    finally:
        session.close()


app.dependency_overrides[get_db] = override_get_db


@pytest.fixture(autouse=True)
def _database():
    Base.metadata.drop_all(bind=engine)
    Base.metadata.create_all(bind=engine)
    limiter = FixedWindowRateLimiter(1000, window_seconds=60)
    app.dependency_overrides[get_share_limiter] = lambda: limiter
    yield
    app.dependency_overrides.pop(get_share_limiter, None)


@pytest.fixture
def client():
    with TestClient(app) as test_client:
        yield test_client


@pytest.fixture
def db():
    session = TestingSessionLocal()
    try:
        yield session
    finally:
        session.close()
