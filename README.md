# TRACE

**Record once. Replay anywhere.**

TRACE is a local-first browser automation platform. It records real DOM-level
interactions into portable workflows, intelligently replays them, and lets you
share workflows securely across devices through a Chrome extension and a web
dashboard.

The extension does the recording and replaying on your machine. The web app and
FastAPI backend provide accounts, workflow storage, sharing and replay history.
Nothing in a workflow transfers your cookies, passwords or login session.

## Highlights

- **DOM-level recording, not screen coordinates.** Every action captures
  accessible names, ARIA/implicit roles, stable attributes, semantic locator
  candidates, parent/neighbour context, a CSS path, open-shadow-root paths,
  viewport and original click point.
- **Sensitive data is excluded by design.** Password, OTP, card, CVV, token,
  hidden and file fields are never read. Ordinary input values stay in memory
  and require explicit per-field approval before they are saved.
- **Intelligent replay.** Elements are resolved by uniqueness and confidence
  across multiple strategies, with visibility and enabled-state checks, DOM
  waiting, navigation waits, bounded retries, pause-on-ambiguity and detailed
  reports. A coordinate-only match can never be clicked.
- **Cross-device safe replay.** Replay refuses to start outside the workflow's
  origin and re-checks each step's origin. It adapts to different viewport sizes
  and drifted selectors while using the recipient's own website session.
- **Secure sharing.** Share links use 256-bit capabilities; only HMAC-SHA256
  token hashes are stored. Links can expire, be revoked, be invited-only, or be
  view-only. Imports are validated, quarantined and require recipient approval.
- **Local-first.** Recording, replay and workflow management work offline in
  the extension. Cloud sync is an additional feature, not a requirement.

## Repository layout

```
trace/
  apps/
    extension/          Chrome Manifest V3 extension
    web/                React + Vite + Tailwind dashboard
  backend/              FastAPI + SQLAlchemy + Alembic API
  packages/
    workflow-schema/    Versioned workflow/share-package schema (zod)
    shared-types/       Web ⇄ extension handshake protocol
    validation/         URL, origin and secret-key validation
  docs/                 Architecture, sharing security model, status
```

| Path | Purpose |
| --- | --- |
| `apps/extension` | Recording, replay, local workflow library, import approval |
| `apps/web` | Auth, overview, workflow library/details, shared-with-me, replay history, settings, public share preview |
| `backend` | Users, workflows, immutable versions/steps, shares, replay runs, audit logs |
| `packages/workflow-schema` | Strict, versioned action/workflow contract shared by both clients |
| `docs` | [Architecture](docs/ARCHITECTURE.md), [sharing model](docs/SHARING.md), [status](docs/STATUS.md) |

## How it fits together

```
┌──────────────────────────── Chrome extension (MV3) ────────────────────────────┐
│  content script                          background service worker             │
│  • DOM recorder / fingerprinting          • durable session state               │
│  • replay resolver + executor            • navigation / SPA coordination        │
│  • shadow-DOM toolbar                    • import handshake                     │
│                                          • IndexedDB workflow + report stores   │
└───────────────────────────────┬─────────────────────────────────────────────────┘
                                │ externally_connectable
┌───────────────────────────────▼───────────────────┐
│  React dashboard (Vite)                            │
│  auth · overview · workflows · shares · replays     │
└───────────────────────────────┬───────────────────┘
                                │ REST + JWT
┌───────────────────────────────▼───────────────────┐
│  FastAPI · SQLAlchemy · Alembic · Pydantic          │
│  PostgreSQL (production) / SQLite (local + tests)   │
└────────────────────────────────────────────────────┘
```

## Tech stack

| Layer | Technology |
| --- | --- |
| Extension | Chrome Manifest V3, TypeScript, React, IndexedDB, `chrome.storage` |
| Shared contracts | TypeScript, zod, JSONB-ready action payloads |
| Dashboard | React 19, TypeScript, Vite, Tailwind CSS, React Router |
| Backend | Python, FastAPI, SQLAlchemy 2, Alembic, Pydantic v2, PostgreSQL |
| Auth | JWT bearer access tokens, scrypt password hashing |
| Sharing | 256-bit share tokens stored only as HMAC-SHA256 hashes |
| Tests | Vitest, Testing Library, jsdom, fake-indexeddb, Playwright-core (real Chrome), pytest, TestClient |

## Getting started

### Prerequisites

- Node.js 20+ and npm
- Python 3.12+
- Google Chrome (for extension and real-browser tests)
- PostgreSQL 14+ for the production database path (SQLite works locally)

### 1. Install the Node workspaces

```bash
npm install
```

### 2. Build and load the extension

```bash
npm run build:dev -w @trace/extension
```

1. Open `chrome://extensions`
2. Enable **Developer mode**
3. Choose **Load unpacked**
4. Select `apps/extension/dist`
5. Copy the extension ID for the dashboard environment

Use `npm run build -w @trace/extension` for a production build (trusts only
`https://trace.app`); the dev build also trusts `http://localhost:5173`.

### 3. Run the dashboard

```bash
cp apps/web/.env.example apps/web/.env.local   # Windows: Copy-Item
npm run dev -w @trace/web
```

Set these in `apps/web/.env.local`:

```env
VITE_API_BASE_URL=http://localhost:8000
VITE_TRACE_EXTENSION_ID=<extension id from chrome://extensions>
VITE_EXTENSION_INSTALL_URL=          # optional Chrome Web Store URL
```

### 4. Run the backend

```bash
cd backend
python -m venv .venv
# Windows: .venv\Scripts\activate
# macOS/Linux: source .venv/bin/activate
pip install -e ".[dev]"
cp .env.example .env
alembic upgrade head
uvicorn app.main:app --reload
```

The API runs at `http://localhost:8000` (interactive docs at `/docs`). The
default local database is SQLite. For PostgreSQL:

```env
TRACE_DATABASE_URL=postgresql+psycopg://user:password@localhost:5432/trace
```

Then run `alembic upgrade head` against that database.

## Testing

### JavaScript / TypeScript

```bash
npm test
npm run typecheck
```

The extension suite includes real-Chrome tests (Playwright-core) for recording,
replay and popup layout. Set `CHROME_PATH` if Chrome is not in a standard
location; browser tests skip when no Chrome binary is found.

### Backend

```bash
cd backend
pytest
ruff check app tests
```

Run against PostgreSQL when available:

```bash
TRACE_TEST_DATABASE_URL=postgresql+psycopg://user@localhost:5432/trace_test \
TRACE_POSTGRES_TEST_DATABASE_URL=postgresql+psycopg://user@localhost:5432/trace_migration \
pytest
```

Both PostgreSQL databases must be disposable: the tests drop and recreate
their schema.

### Dashboard full-stack smoke test

With the API and web dev server running:

```bash
node apps/web/scripts/dashboard-e2e.mjs
```

It registers an account in real Chrome, creates a workflow, opens its timeline,
renames it and visits replay history and settings.

See [docs/STATUS.md](docs/STATUS.md) for the latest verified test counts.

## Security and privacy

- Workflow packages contain structure only: never cookies, headers,
  authentication sessions or browser storage.
- Sensitive field values are never captured; ordinary values require explicit
  approval.
- Share tokens are returned once and stored only as salted-key HMAC hashes.
- Imported workflows are untrusted data: strict schema validation, action
  allowlists, URL/origin checks, credential-key scanning, size limits and
  quarantine before user approval.
- Every private API resource is owner-scoped. Share resolution returns the same
  404 for unknown, expired and revoked links.
- Replay validates the page origin at start and before every step.
- See [docs/SHARING.md](docs/SHARING.md) for the threat model and residual risks.

## Status

Implemented: browser recording, intelligent replay, cross-device safe replay,
local workflow management, secure sharing, FastAPI/PostgreSQL backend and the
React dashboard.

Not yet implemented: automated full-extension Chrome E2E, syncing extension
replay runs to the backend, PostgreSQL-backed CI, and password reset/email
verification. Details and known limitations are in [docs/STATUS.md](docs/STATUS.md).

## License

[MIT](LICENSE) © 2026 Het Patel
