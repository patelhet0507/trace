# TRACE web dashboard

React + Vite + Tailwind SPA for the TRACE dashboard, plus the public share
preview at `/r/:token`.

## Routes

| Route | Purpose |
| --- | --- |
| `/login`, `/register` | Authentication |
| `/app` | Overview with real aggregated counts |
| `/app/workflows` | Workflow library (search, sort, favorites, pagination) |
| `/app/workflows/:id` | Details, action timelines, shares, replay history, extension handoff |
| `/app/shared` | Workflows invited to your account |
| `/app/replays` | Replay history with step results |
| `/app/settings` | Profile, password, extension check, sign out |
| `/r/:token` | Public shared-workflow preview |

## Environment

Copy `.env.example` to `.env.local`:

| Variable | Purpose |
| --- | --- |
| `VITE_API_BASE_URL` | TRACE API origin, e.g. `http://localhost:8000` |
| `VITE_TRACE_EXTENSION_ID` | Unpacked extension ID from `chrome://extensions` (needed for extension handoff) |
| `VITE_EXTENSION_INSTALL_URL` | Optional Chrome Web Store URL |

Access tokens are kept in the tab's session storage.

## Commands

```bash
npm run dev -w @trace/web
npm run build -w @trace/web
npm run test -w @trace/web
```

## Full-stack smoke test

With the API and dev server running:

```bash
node apps/web/scripts/dashboard-e2e.mjs
```

It registers an account in real Chrome, creates a workflow through the API,
opens the library and detail timeline, renames the workflow, and visits replay
history and settings.
