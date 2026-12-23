# Implementation status

## Delivered so far

### Recording engine

- Content-script recorder (`apps/extension/src/content/`) capturing trusted
  clicks, double-clicks, scrolling, form submissions, text inputs, selects,
  checkboxes, radios and approved Enter/Escape/Tab keys on editable targets.
- Element fingerprints with accessible names, ARIA/implicit roles, stable
  attributes, DOM path, open-shadow-root path, parent and neighbour context.
- Semantic locator candidates validated for uniqueness at capture time
  (test id → id → role/name → attributes → text/parent → CSS path → visual).
- Sensitive-field detection (password, OTP, card, token, hidden, file…) that
  never reads values. Ordinary values stay in memory and require per-field
  approval; only approved values are persisted.
- Incremental IndexedDB persistence (v2 schema): recording sessions and
  actions in separate stores, atomic append with server-assigned sequences,
  action-count updates in the same transaction.
- Background orchestration: durable state in `chrome.storage.session`,
  navigation and SPA-route classification, reinjection after navigation,
  pause/resume with elapsed-time accounting, flush-before-stop, crash recovery,
  and finalization into a workflow with `requiresReplayConfirmation: true`.
- Floating shadow-DOM toolbar with status, elapsed time, action count,
  pause/resume/stop and the pending-value review panel.
- Extension popup recording controls, active tab detection, optional host
  permission request, recovered-session save/discard.

### Replay engine

- Element resolver with multi-strategy candidate generation, fingerprint and
  parent/neighbour context scoring, live uniqueness validation, visibility and
  enabled checks. Ambiguous, hidden, disabled and low-confidence targets are
  refused; coordinate-only matches can never auto-click.
- Content executor with DOM waiting, target highlighting, click/double-click,
  approved input/select, checkbox/radio, element scroll, form submit, key
  presses, wait conditions and same-document SPA routes. Rich contenteditable
  composers are filled through the browser editing pipeline. Sensitive or
  unapproved inputs pause for manual entry.
- Persisted background controller with start/pause/resume/next-step/skip/retry/
  restart/stop/speed, step-by-step mode, bounded automatic retries, step
  timeouts, navigation waits, content-script reinjection, epoch-based stale
  result rejection and structured failure reports. SPA route steps are replayed
  as reliable document navigation, same-origin redirects recover instead of
  timing out, and reports include the failing page URL.
- Popup replay panel with progress, candidate reports and all controls.
- Real-Chrome replay tests drive recorded actions against live pages,
  including ambiguity refusal, context disambiguation, visibility/disabled
  checks, a multi-step form workflow and password-field pausing.
- Cross-device hardening: replay refuses to start outside the workflow's
  recorded origin and refuses each step if the tab has left that step's origin.
  Element resolution tolerates viewport changes and lost ids/test ids by falling
  back to role/name, text and DOM context; hidden responsive duplicates are
  excluded. Replay reports record the recipient viewport, strategy, confidence,
  attempts, timing and sanitized candidates, and are persisted in IndexedDB so
  they survive popup closure, worker suspension and browser restart. Sensitive
  values remain manual-entry only. An end-to-end test covers the full chain:
  handshake → recipient approval → separate installation database → replay
  with drifted selectors, a different viewport and the recipient's own local
  session.

### Local workflow management

- Workflow library in the popup: search across names, origins, action types and
  accessible names; filter by Recorded/Imported source.
- Inline rename, independent duplicate, two-step delete, per-workflow export and
  file import.
- Versioned `trace-workflow-export` JSON format validated with the shared strict
  workflow schema plus credential-key scanning. Imported files always get a new
  local id.
- Expandable action timeline per workflow showing step type, origin, timestamp,
  a safe description and privacy badges. Captured values are never rendered.
- Local-first operation: library management, recording and replay use only
  IndexedDB/`chrome.storage`; no backend is required or contacted.
- Recovery: recording state and actions survive service-worker suspension;
  recording sessions are marked recovered after a browser restart; a stale
  running replay is paused for intervention when the worker restarts; saved
  workflows persist in IndexedDB across restarts.

### Web dashboard

- React + Vite + Tailwind SPA with login/registration, protected routes and a
  responsive sidebar shell.
- Overview driven by `GET /api/v1/overview` (real database counts): workflows,
  replay runs, success rate, active replays, shares created, shared with me,
  recent workflows and recent replays.
- Workflow library with backend search, sorting, favorites-only filter,
  pagination and a working favorite toggle.
- Shared-with-me inbox for invited shares, with authenticated package retrieval
  and the same extension handoff/approval flow.
- Workflow details: latest or historical version action timeline, metadata
  editing, favorite, duplicate, JSON export, delete, share creation/revocation,
  per-workflow replay history and send-to-extension with client-side schema
  validation.
- Replay history with workflow filtering, pagination, per-run status and
  per-step results.
- Settings: profile update, password change, extension connection check and
  sign out.
- Public share preview remains available at `/r/:token`.
- All data comes from the FastAPI backend; there are no hardcoded analytics or
  placeholder controls.

### Secure workflow sharing

- Strict versioned workflow schema (`packages/workflow-schema`) with action
  allowlist, URL/origin validation, credential-key rejection, size limits, and
  structural guarantees that sensitive input values cannot be included.
- Handshake protocol types (`packages/shared-types`) and validation primitives
  (`packages/validation`).
- FastAPI backend with users, workflows, immutable versions/steps, shares,
  replays and audit logs; UUID keys; JSONB on PostgreSQL; JWT auth; ownership
  checks; scrypt password hashing; HMAC-hashed share tokens; expiry,
  revocation, invited-only audience, view/duplicate permissions; rate limiting;
  unified error envelopes; Alembic initial migration.
- Chrome MV3 extension with exact-origin external messaging, nonce handshake,
  strict package validation, quarantine, popup review, explicit approval, and
  IndexedDB storage. No protocol message can start a replay.
- Web share preview `/r/:token` with extension detection, import flow,
  approval polling, view-only state, invited-only messaging, and a security
  panel.
- Documentation: `docs/ARCHITECTURE.md`, `docs/SHARING.md`.

## Tests executed

| Suite | Command | Result |
| --- | --- | --- |
| Backend (pytest; PostgreSQL) | `TRACE_TEST_DATABASE_URL=… TRACE_POSTGRES_TEST_DATABASE_URL=… pytest` | 51 passed |
| Backend (pytest; SQLite default) | `pytest` | 50 passed, 1 skipped |
| Extension (Vitest, includes 18 real-Chrome tests) | `npm run test -w @trace/extension` | 179 passed |
| Web (Vitest + Testing Library) | `npm run test -w @trace/web` | 25 passed |
| Shared packages (Vitest) | `npm run test -w @trace/workflow-schema -w @trace/shared-types -w @trace/validation` | 21 passed |
| Dashboard full-stack E2E (real Chrome + API) | `node apps/web/scripts/dashboard-e2e.mjs` | Passed |
| TypeScript | `npm run typecheck` | Passed |
| Python lint | `ruff check app tests` | Passed |
| Extension build | `npm run build -w @trace/extension` | Passed |
| Web build | `npm run build -w @trace/web` | Passed |
| Alembic migration | `alembic upgrade head` / `downgrade base` on SQLite | Passed |

Total: **276 automated tests** (51 Python, 225 TypeScript), all passing. The
extension suite includes 18 real-browser tests that drive installed Chrome with
Playwright-core and assert on actual DOM interactions (7 recording, 10 replay,
1 popup layout).
The PostgreSQL-only migration test is skipped when no PostgreSQL test database
is configured. The dashboard E2E is a separate full-stack smoke test that
requires the API and web dev server; it registered an account, created a
workflow, opened its timeline, renamed it and visited replay history/settings in
real Chrome.

## Known limitations

- **No full-extension browser E2E yet.** The content recorder and replay
  executor are tested in real Chrome, but loading the unpacked extension and
  exercising popup → background → navigation/SPA orchestration in a real browser
  is not automated. Background orchestration is covered with mocked Chrome APIs.
  Manual test plans are below.
- **PostgreSQL is verified but not provisioned in CI.** The API suite and the
  Alembic migration were executed against an isolated PostgreSQL 18 cluster in
  this environment. CI still needs a PostgreSQL service and the two test
  database URLs documented in `backend/README.md`. The default local run uses
  SQLite and skips the PostgreSQL-only migration test.
- **Replay history is only partially synced.** The extension's replay engine
  keeps runs local (with durable local reports) and does not post them to the
  backend `replay_runs` API yet. The dashboard shows runs that were recorded
  through the API.
- Cross-device import is tested by opening a fresh extension database and by
  real-Chrome replay at a different viewport with removed selectors; it is not
  automated across two separate installed Chrome profiles.
- Viewport adaptation relies on semantic resolution and visibility checks, not
  visual comparison. A responsive layout that changes the accessible name or
  hides the target entirely will pause for intervention rather than guess.
- The dashboard E2E is a script requiring a running API and dev server; it is
  not part of `npm test` or CI.
- The dashboard edits workflow metadata but not individual actions. New
  workflow versions come from recording or the API.
- Access tokens are held in per-tab session storage (not a long-lived cookie or
  localStorage); a new tab requires signing in again.
- Password reset and email verification are not implemented.
- Replay controls live in the popup. The popup closes when the page is focused,
  but the replay state persists and can be controlled by reopening it. A page
  overlay for replay controls is a future improvement.
- Cross-origin iframes, closed shadow DOM and browser-protected pages are not
  recordable by design; replays cannot bypass CAPTCHAs, MFA, payment dialogs or
  trusted user-activation requirements.
- Pending debounced input or clicks can be lost if the page unloads before the
  short debounce/flush interval; actions already persisted are never lost.
- Rate limiting is in-process (single worker); use Redis for multi-instance.
- No email delivery for invited shares; invitations match an already-created
  account email.
- Extension detection in dev requires setting `VITE_TRACE_EXTENSION_ID` to the
  unpacked extension ID.
- The extension ID is not pinned with a manifest `key`; production packaging
  should pin it.
- The workflow export download path and file-picker import are exercised through
  their pure serialization/validation functions and component tests, not a real
  Chrome download dialog.

## Manual browser test plans (not yet automated)

### Full extension recording flow

1. `npm run build:dev -w @trace/extension`, load `apps/extension/dist` unpacked.
2. Open a supported website and click the TRACE action.
3. Click **Start recording** and grant site access.
4. Click, double-click, type, select, check a box, scroll and navigate to
   another page; verify the toolbar count increments and the toolbar itself is
   not recorded.
5. Pause, interact (nothing recorded), resume, then stop.
6. Verify the workflow appears under **Local workflows**, the session is gone,
   and reopening the popup still shows it. Restart Chrome mid-recording to
   verify the recovered session can be saved or discarded.

### Sharing flow

1. `npm run build:dev -w @trace/extension`, load `apps/extension/dist` unpacked.
2. Set `VITE_TRACE_EXTENSION_ID` in `apps/web/.env.local` to that extension ID.
3. Run the API and `npm run dev -w @trace/web`; register a user through the API.
4. Create a workflow (with approved ordinary actions only), then a
   `duplicate` share; open `http://localhost:5173/r/<token>`.
5. Confirm the preview shows the extension as detected; click Send.
6. Open the extension popup and confirm the review shows all steps without
   values; click Import.
7. Confirm the web page shows "Workflow imported" and the popup lists the
   workflow under Local workflows.
8. Repeat with a `view` share: the package endpoint must return 403 and the
   import button must not be offered.
9. Revoke the share and confirm the preview returns the uniform 404.

### Full extension replay flow

1. `npm run build:dev -w @trace/extension`, load `apps/extension/dist` unpacked.
2. Record a workflow containing a click, an approved text input, a select and a
   navigation.
3. Open the TRACE popup and press **Start replay** for that workflow.
4. Verify the target is highlighted, the action runs, navigation is awaited and
   the progress advances.
5. Use Pause, Resume, Next step, Skip, Retry, Restart, Stop and speed while the
   replay runs. Reopen the popup after it closes and confirm the state persists.
6. Trigger an ambiguous target (two identical buttons) and verify the replay
   stops without clicking, with a candidate report in the popup.
7. Reach a password field and verify the replay pauses, fills nothing, and
   resumes only after the user handles it.

## Next milestone

Automate the full-extension Chrome E2E (loaded unpacked extension, popup →
background → real navigation/SPA), sync extension replay runs and reports to the
backend, add PostgreSQL-backed CI, and implement password reset/email
verification.
