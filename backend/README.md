# TRACE API

FastAPI + SQLAlchemy + Alembic + Pydantic. PostgreSQL in production, SQLite for
local development and tests.

## Run

```bash
cd backend
python -m venv .venv
.venv\Scripts\activate        # Windows; source .venv/bin/activate elsewhere
pip install -e ".[dev]"
copy .env.example .env
uvicorn app.main:app --reload
```

Interactive docs: http://localhost:8000/docs

## Database

Development defaults to SQLite. For PostgreSQL:

```bash
set TRACE_DATABASE_URL=postgresql+psycopg://user:password@localhost:5432/trace
alembic upgrade head
```

## Tests

```bash
pytest
ruff check app tests
```

The test suite uses in-memory SQLite by default. To run it against PostgreSQL,
point it at a disposable database:

```bash
set TRACE_TEST_DATABASE_URL=postgresql+psycopg://user@localhost:5432/trace_test
set TRACE_POSTGRES_TEST_DATABASE_URL=postgresql+psycopg://user@localhost:5432/trace_migration
pytest
```

`TRACE_TEST_DATABASE_URL` runs the API tests on PostgreSQL. The second variable
enables the PostgreSQL migration test, which runs `alembic upgrade head`,
asserts UUID/JSONB/cascade/unique-token-hash schema details, then downgrades to
base. Both databases must be disposable: the tests drop and recreate their
tables/schema.
