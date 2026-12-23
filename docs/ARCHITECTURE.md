# TRACE architecture

TRACE records real browser interactions into portable workflows, replays them,
and shares them securely. This repository currently implements the **recording
engine** and the **secure sharing** slice: the shared workflow schema, the
content-script recorder, the background recording orchestrator, the sharing
backend, the extension import handshake and approval UI, and the public share
preview. Replay is the next milestone.

## Monorepo

```
trace/
  apps/
    extension/        Chrome MV3 extension (background handshake, popup review, IndexedDB)
    web/              React + Vite + Tailwind share preview (/r/:token)
  backend/            FastAPI + SQLAlchemy + Alembic + Pydantic
  packages/
    workflow-schema/  Strict, versioned workflow and share-package schema (zod)
    shared-types/     Web ⇄ extension handshake protocol and share DTOs
    validation/       URL/origin/forbidden-key validation primitives
  docs/               Architecture, sharing security model, status
```

No microservices. One API process, one web app, one extension.

## Components

### Web app (`apps/web`)

- React 19 + Vite + Tailwind SPA. Routes: `/login`, `/register`, `/app`
  (overview, workflow library, workflow details, shared with me, replay history,
  settings), `/r` paste-a-link, `/r/:token` public share preview.
- `AuthProvider` validates the stored bearer token with `GET /auth/me`;
  `ProtectedRoute`/`PublicOnlyRoute` guard the dashboard. The token lives in the
  tab's session storage.
- The typed API client (`src/api/`) is the single fetch layer and normalizes
  backend error envelopes. Dashboard pages use real endpoints only.
- Overview uses the `/overview` aggregation; the library uses backend
  search/sort/favorites/pagination; details use workflow, version, share and
  replay endpoints; shared-with-me uses the invited-share inbox; settings uses
  profile and password endpoints.
- Extension import is shared by the preview and dashboard: detect, ping nonce,
  validate the package client-side (workflow details) or use the
  server-sanitized inbox package, then send and poll for approval.
- Never starts a replay and never receives browser credentials.

### Extension (`apps/extension`)

- MV3 background service worker wires `chrome.runtime.onMessageExternal`, the
  internal recording message protocol and tab lifecycle events.
- `externally_connectable` lists only the trusted TRACE web origin
  (`https://trace.app` in production; `http://localhost:5173` is added by the
  dev manifest/build).
- Handshake logic (`src/handshake/`) is pure and unit tested without Chrome:
  nonce store, quarantine store, strict validation, warnings.
- Popup (`src/popup/`) is the recipient review UI (workflow summary, every step
  described without values, warnings, Import / Decline) and the recording
  control centre (start/pause/resume/stop, active tab, recovered sessions).
- Approved workflows go to IndexedDB (`trace-local`), with
  `requiresReplayConfirmation: true`.

### Recording engine (extension)

Three layers, each independently testable:

1. **Content recorder** (`src/content/recorder.ts`): listens in the capture
   phase for trusted clicks, double-clicks, inputs, changes, submits, approved
   Enter/Escape/Tab keys and scroll. Clicks are delayed ~350 ms so a
   double-click replaces them; pending inputs are debounced and flushed in
   interaction order; on stop/pagehide everything is flushed. It never prevents
   defaults or changes page behaviour.
2. **Fingerprinting** (`src/content/fingerprint.ts`,
   `src/content/sensitive.ts`): accessible name (aria-labelledby, aria-label,
   labels, alt/title/text), explicit or implicit role, stable attributes (never
   input values, never URL query strings), CSS path, open-shadow-root path,
   parent/neighbour context. Locator candidates are ordered by stability
   (test id → id → role/name → attribute → text/parent → CSS path → visual) and
   carry a static score plus a uniqueness check performed against the live DOM.
   Sensitive-field classification is conservative: password/OTP/card/token/
   hidden/file fields are never read into memory.
3. **Background orchestrator** (`src/background/recording.ts`): owns the
   session state machine. Active state is in `chrome.storage.session`; actions
   are appended to IndexedDB one by one with atomically assigned sequence
   numbers and session counts. It classifies `tabs.onUpdated` URL changes:
   `status=loading` is a document navigation (reinject at `complete`);
   a URL change without loading is an SPA route action. Content readiness
   records cross-document navigation once per URL with the real viewport and
   title. Stop sends a flush request to the content script, waits for its
   in-flight writes, validates the assembled workflow with the shared schema,
   and saves it under the recording UUID (idempotent finalization). On browser
   startup, leftover sessions are marked recovered and can be saved or
   discarded from the popup.

The floating toolbar lives in an open shadow root, shows status/elapsed
time/action count, and exposes pause/resume/stop plus per-value Include/Hide
review. Toolbar events are excluded from recording and stopped from reaching
the page.

Local storage (`trace-local`, version 2):

| Store | Purpose |
| --- | --- |
| `workflows` | Imported and finalized workflows |
| `recordings` | Active/recovered recording sessions and counts |
| `recordingActions` | One row per captured action, indexed by recording |

### API (`backend/`)

Layered FastAPI application:

```
api/routes/   HTTP surface, auth dependencies, status codes
services/     business rules: workflows, shares, replays, audit, rate limit
models/       SQLAlchemy entities (UUID PKs, JSONB on PostgreSQL)
schemas/      Pydantic request/response contracts
core/         settings, errors, password/JWT/share-token crypto, time
db/           engine, session, JSONB variant, declarative base
alembic/      initial migration
```

### Replay engine (extension)

- **Resolver** (`src/replay/resolve.ts`): expands every recorded locator
  candidate (test id, id, role/name, attribute, text/parent, CSS path, visual),
  validates uniqueness, and scores each element with fingerprint and parent/
  neighbour context bonuses. It hard-refuses hidden, disabled, low-confidence
  and ambiguous targets; a coordinate-only match can never pass the confidence
  threshold, so it is reported but never clicked.
- **Executor** (`src/replay/executor.ts`): resolves with DOM waiting, checks
  visibility and enabled state again, highlights the target, and performs
  click/double-click/input/select/checkbox/radio/scroll/submit/key/wait/
  SPA-route actions. Sensitive or unapproved inputs pause for manual entry and
  are never filled. Approved values are applied through native setters so
  framework listeners see ordinary input/change events; contenteditable targets
  use the browser editing pipeline (`execCommand("insertText")` with a safe
  fallback).
- **Controller** (`src/replay/service.ts`): a persisted state machine in
  `chrome.storage.session`. Supports start, pause, resume, next step,
  step-by-step mode, skip, retry, restart, stop and speed (0.5×–4×). Automatic
  retries are limited to transient `not_found`/`not_visible`/`timeout` results;
  ambiguity is never retried automatically. Each action is executed outside the
  mutation queue so controls stay responsive, with an epoch that discards
  results from superseded runs. Results include attempts, confidence, strategy
  and sanitized candidate reports.
- **Navigation waits**: document navigation steps update the tab and wait for
  the exact URL to finish loading; if the URL is already current the step acts
  as a wait. A same-origin redirect is accepted after the wait (the next step's
  origin guard still applies), while cross-origin results fail with the actual
  URL. Clicks/submits/keys that trigger a navigation are detected after a
  settle window and awaited before the next step. SPA-route steps are replayed
  as a real document load of the route URL for cross-device reliability.
  Content scripts are reinjected after navigation.
- **Cross-device safety**: a replay can only start when the tab origin equals
  the workflow's recorded website origin, and every step is checked against its
  own recorded action origin before anything is clicked (a navigation step may
  recover when the tab is already at its target URL). The resolver is semantic,
  not coordinate-driven, so a different viewport or missing test id/id falls
  back through role/name, text and DOM context; hidden responsive duplicates
  are filtered by visibility checks. Ambiguity still stops the run.
- **Durable reports**: replay state is mirrored from `chrome.storage.session`
  to the IndexedDB `replayReports` store (DB v3, capped at 100). Each step record
  has the recipient viewport, strategy, confidence, attempts, error code,
  sanitized candidates and real start/finish times. A worker restart pauses a
  stale running replay; the popup can retry, skip, restart, export or delete the
  report.
- **Popup** (`src/popup/ReplayPanel.tsx`): progress, failure report with
  candidates, speed, step mode and all run controls.

Replay is local only. Replay history is recorded by the backend API when a
client posts runs, but the extension does not yet sync its local runs.

### Local workflow management (extension)

- The popup library searches names, origins, action types and accessible names,
  filters by source (Recorded/Imported), and expands into an action timeline.
  Timeline descriptions and privacy badges never render captured values.
- Rename updates metadata in IndexedDB; duplicate creates a new UUID with a
  deep-cloned action list and drops import provenance; delete is two-step.
- Export is the versioned `trace-workflow-export` envelope:
  `{format, formatVersion: 1, exportedAt, workflow}` where `workflow` is the
  shared strict schema. Import runs the same zod validation plus credential-key
  scanning and size limits, then assigns a new local id.
- All of this is offline: the extension has no API client in these paths. The
  only networked product surface is the optional sharing web app.
- Recovery: active recording/replay state lives in `chrome.storage.session`
  (survives service-worker suspension); recording sessions and actions live in
  IndexedDB (survive browser restart). Startup marks leftover recording sessions
  recovered and pauses stale running replays. Saved workflows need no recovery.

## Data model

| Entity | Purpose |
| --- | --- |
| `users` | Account, email, scrypt password hash, display name |
| `workflows` | Owned workflow metadata (name, site origin, favorite) |
| `workflow_versions` | Immutable snapshots; unique `(workflow_id, version_number)` |
| `workflow_steps` | One recorded action per row, JSONB action/fingerprint |
| `workflow_shares` | Capability links: HMAC token hash, permission, audience, expiry, revocation |
| `replay_runs` | A replay attempt tied to the **exact** `version_id` |
| `replay_step_runs` | Per-step result, unique `(replay_run_id, sequence)` |
| `audit_logs` | Security-relevant events with actor, IP, user agent, metadata |

Workflow versions and steps are immutable: a SQLAlchemy `before_update` guard
raises, and the service never exposes an update path. New edits create a new
version. Deleting a workflow cascades at the database level.

## Versioning

- Schema version: `1.0` (`packages/workflow-schema`).
- Workflow package version: `1`.
- Handshake protocol version: `1`.
- Backend workflow versions: monotonically increasing integers per workflow.
- Every replay run stores the `version_id` that was executed, so replay records
  can never silently drift with later edits.

## Request flows

### Share resolution

1. The token is checked for shape and hashed with HMAC-SHA256 (server pepper).
2. The API looks up `token_hash`; the plaintext token is never stored.
3. Revoked/expired links and unknown tokens all return the same `404
   share_unavailable` envelope.
4. Invited-only shares additionally require a valid bearer token whose account
   email is invited.
5. The API returns a preview (name, description, origin, action counts,
   permission, expiry, sharer display name) and records an audit entry.

### Extension import handshake

1. Web sends `TRACE_PING` → extension returns `{nonce, expiresAt, version,
   capabilities}`; the nonce is origin-bound, single-use and expires in 2 min.
2. Web fetches the sanitized package for a `duplicate` share.
3. Web sends `TRACE_IMPORT_WORKFLOW` with the nonce and package.
4. Extension checks sender id, exact origin, burns the nonce, validates the
   package with the strict schema, rejects expired/view-only packages, and puts
   it in quarantine.
5. Extension returns `pending_approval`.
6. The user opens the popup, reviews, and clicks Import or Decline.
7. On Import the workflow is written to IndexedDB with new local identity and
   provenance; the quarantine payload is dropped.

## API surface (v1)

```
POST   /api/v1/auth/register
POST   /api/v1/auth/login
GET    /api/v1/auth/me
PATCH  /api/v1/auth/me
POST   /api/v1/auth/change-password
POST   /api/v1/workflows
GET    /api/v1/workflows
GET    /api/v1/workflows/{id}
PATCH  /api/v1/workflows/{id}
DELETE /api/v1/workflows/{id}
POST   /api/v1/workflows/{id}/versions
GET    /api/v1/workflows/{id}/versions/{version_id}
POST   /api/v1/workflows/{id}/shares
GET    /api/v1/workflows/{id}/shares
GET    /api/v1/shares/{token}
GET    /api/v1/shares/{token}/package
DELETE /api/v1/shares/{id}
GET    /api/v1/share-inbox
GET    /api/v1/share-inbox/{share_id}/package
GET    /api/v1/overview
POST   /api/v1/replays
GET    /api/v1/replays
POST   /api/v1/replays/{id}/steps
PATCH  /api/v1/replays/{id}
GET    /api/v1/replays/{id}
```

All private resources are owner-scoped; non-owners get `404` so resource
existence is not leaked.

## Testing strategy

- `packages/*`: schema and validation unit tests (Vitest).
- `apps/extension`: nonce/origin/replay defenses, quarantine limits, approval
  gate, IndexedDB persistence, step review without values, fingerprinting,
  sensitive-field exclusion, recorder ordering, pause/persistence, recording
  orchestration and recovery, replay resolution/execution/controls, replay
  domain guards, durable replay reports, cross-viewport/selector-loss replay,
  workflow library search/rename/duplicate/export/import and timeline privacy
  (Vitest + jsdom + fake-indexeddb), plus real-Chrome Playwright-core tests that
  drive the actual recorder and replay engine in installed Chrome.
- `apps/web`: extension bridge, preview interaction, view-only, missing
  extension, invited-only and unavailable links (Vitest + Testing Library).
- `backend`: auth, ownership isolation, schema/privacy rejection, token hashing,
  expiry/revocation indistinguishability, invited access, package permission,
  audit logs, rate limiting, replay lifecycle (pytest + TestClient) on SQLite or
  PostgreSQL, plus a PostgreSQL-only migration test that verifies UUID, JSONB,
  cascade foreign keys and the unique share-token index.
- Alembic migration exercised up/down on SQLite and PostgreSQL.
