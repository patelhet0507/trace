# TRACE extension

Manifest V3 Chrome extension for receiving securely shared workflows.

## Build

```bash
npm run build -w @trace/extension       # production manifest (https://trace.app only)
npm run build:dev -w @trace/extension   # dev manifest (+ http://localhost:5173)
```

Load `apps/extension/dist` via `chrome://extensions` → Developer mode →
Load unpacked.

The unpacked extension's ID is shown on `chrome://extensions`. Put that ID in
`apps/web/.env.local` as `VITE_TRACE_EXTENSION_ID` so the web preview can talk to
it during development.

## What it does

- Records trusted browser interactions on http(s) pages: clicks,
  double-clicks, scrolling, form submissions, text inputs, selects,
  checkboxes and radios.
- Captures rich element fingerprints and semantic locator candidates, and
  validates their uniqueness against the live DOM.
- Never reads password/OTP/card/token values. Ordinary values are held in
  memory and included only after per-field approval in the toolbar.
- Persists every action incrementally to IndexedDB; browser restarts leave
  recoverable sessions.
- Replays saved workflows in the active tab: resolves targets by semantic
  locators and context, refuses ambiguous/hidden/disabled elements, waits for
  DOM and navigation, retries transient failures, and supports pause, resume,
  next step, skip, retry, restart, stop and speed controls.
- Cross-device safe replay: refuses to start outside the workflow's origin,
  re-checks every step's origin, adapts to different viewports and selector
  drift, and keeps durable per-step replay reports with viewport, confidence,
  attempts, timing and candidates.
- Manages the local workflow library: search, source filters, rename,
  duplicate, delete, export, import and an expandable action timeline.
- Works offline: recording, replay and library management use only local
  IndexedDB and `chrome.storage`.
- Receives workflow import requests from the TRACE web origin through
  `chrome.runtime.onMessageExternal`.
- Requires a short-lived, origin-bound, single-use nonce for every import.
- Validates the package with the strict shared schema, then quarantines it.
- Requires the recipient to approve it in the popup before it enters the local
  IndexedDB workflow library.
- Never receives or replays cookies, passwords, or login sessions.

## Permissions

- `storage`, `activeTab`, `scripting`
- optional host access to `http(s)` sites, requested when recording starts
- `externally_connectable` limited to the TRACE web origin

## Tests

```bash
npm run test -w @trace/extension
```

The suite includes real-Chrome tests (Playwright-core) that run the recorder
bundle against a local fixture page. They use the installed Chrome; set
`CHROME_PATH` if it is in a non-standard location. Browser tests are skipped
when no Chrome binary can be found.
