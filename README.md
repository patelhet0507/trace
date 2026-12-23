# TRACE

**Record once. Replay anywhere.**

TRACE records real browser interactions into portable workflows, replays them,
and shares them securely with other people.

This repository contains the shared workflow schema, the real browser recording
and replay engines, the secure sharing backend, the extension import handshake,
the FastAPI/PostgreSQL API, and the React web dashboard plus public share preview.

## Repository layout

| Path | Purpose |
| --- | --- |
| `apps/extension` | Chrome Manifest V3 extension (import handshake, approval UI, local workflow store) |
| `apps/web` | React + Vite dashboard and public share preview |
| `backend` | FastAPI + SQLAlchemy + Alembic API (PostgreSQL in production) |
| `packages/workflow-schema` | Strict, versioned workflow and share-package schema |
| `packages/shared-types` | Extension⇄web handshake protocol and share DTOs |
| `packages/validation` | URL, origin and secret-key validation primitives |
| `docs` | Architecture, sharing flow and security model |

## Quick start

```bash
# Node workspaces (extension, web, packages)
npm install
npm test
npm run typecheck

# Backend
cd backend
python -m venv .venv
.venv\Scripts\activate          # Windows
pip install -e ".[dev]"
pytest
uvicorn app.main:app --reload
```

The backend defaults to SQLite for local development and tests. Set
`DATABASE_URL=postgresql+psycopg://...` for PostgreSQL, then run
`alembic upgrade head`.

## Status

This is an implementation slice, not the full product. See `docs/STATUS.md`
for exactly what works, what is tested, and what remains.
