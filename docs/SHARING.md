# Secure workflow sharing

## Goals

- A share link is a **capability**: whoever holds the token can resolve it,
  subject to audience/expiry/revocation.
- A database leak must not reveal usable share tokens.
- A shared workflow is untrusted input and can never execute code or carry
  browser credentials.
- Importing is a two-party action: the web page proposes, the recipient
  explicitly approves inside the extension.
- No message can start a replay.

## Token lifecycle

1. Creation: `secrets.token_urlsafe(32)` → 256 bits of entropy, shown once in
   the create response together with `https://<web>/r/<token>`.
2. Storage: only `HMAC-SHA256(pepper, token)` (hex, 64 chars) is stored in
   `workflow_shares.token_hash`; the pepper is a server secret.
3. Resolution: shape check → HMAC → lookup by hash. Expired, revoked and unknown
   tokens all produce the same `404 share_unavailable` response.
4. Expiry: default 168 h, maximum 720 h, always set by the server.
5. Revocation: `DELETE /api/v1/shares/{id}` by the workflow owner sets
   `revoked_at`; resolution immediately fails. Revocation is idempotent and
   returns `404` for non-owners.
6. Logs: the plaintext token exists only in the URL. Deployment must redact
   `/r/{token}` and `/api/v1/shares/{token}` from access logs and analytics.

## Permissions and audience

| Share | Preview | Import package | Replay |
| --- | --- | --- | --- |
| `permission=view`, anyone | Yes | No (`403 import_not_allowed`) | No |
| `permission=duplicate`, anyone | Yes | Yes | Only after recipient approval |
| `permission=*`, `audience=invited` | Only for the invited signed-in email | Same rules | Same rules |

Invited-only resolution:

- no bearer token → `401 authentication_required`;
- signed in but not invited → indistinguishable `404`;
- invited account → normal preview/package rules.

The share token itself is the capability; invited audience adds an identity
check on top. Tokens are never placed in cookies.

## Web ⇄ extension handshake

Messages (protocol version 1):

```
web  → ext  TRACE_PING             {protocolVersion: 1}
ext  → web  {ok, extensionVersion, protocolVersion, nonce, expiresAt, capabilities}
web  → ext  TRACE_IMPORT_WORKFLOW  {nonce, package}
ext  → web  {ok, importId, status: "pending_approval", requiresApproval: true}
web  → ext  TRACE_IMPORT_STATUS    {importId}
ext  → web  {ok, importId, status, workflowName, decidedAt?}
```

Enforcement in the extension:

- `externally_connectable` is limited to the TRACE web origin. The dev manifest
  adds `http://localhost:5173`; production does not.
- The handler also checks `sender.id === chrome.runtime.id` and an **exact**
  origin allowlist (no suffix matching).
- The nonce is 32 random bytes, origin-bound, single-use, expires after 120 s
  and is burned *before* the payload is validated. At most 40 outstanding
  nonces; the store refuses new ones rather than evicting active handshakes.
- The package is validated by `packages/workflow-schema`: strict objects,
  action allowlist, http(s)-only URLs, no embedded credentials, no
  credential-like keys, size and depth limits, sensitive values structurally
  forbidden, and explicit approval required for any included ordinary value.
- View-only packages, expired shares and malformed packages are rejected.
- Accepted packages are quarantined (max 3, 24 h) in `chrome.storage.local`.
  Decided imports drop the payload immediately.
- Approval in the popup is the only way into the local IndexedDB library.
  Imported records carry `requiresReplayConfirmation: true`.
- There is no "start replay" message in the protocol.

## What is transferred

Only workflow structure: action types, element fingerprints/locators,
navigation URLs, timestamps, viewport, redacted input metadata, and approved
ordinary values (if the recorder included them).

Never transferred: cookies, `Authorization` headers, sessions, passwords,
OTPs, card data, browser storage, or anything from the recipient's browser.
The recipient replays with their own login session.

## Threat model

| Threat | Mitigation | Residual risk |
| --- | --- | --- |
| Token guessed | 256-bit random capability | Negligible |
| Database leak reveals links | Only HMAC hashes + server pepper | Pepper must also be protected |
| Link leaks via referrer/logs | `Referrer-Policy: no-referrer`, no external assets, deployment log redaction required | Browser history and network intermediaries still see the URL |
| Expired/revoked link still works | Checked on every resolution; tests | Clock skew, cached pages |
| Enumeration of valid links | Uniform 404 envelope; rate limiting | Timing differences are not fully equalized |
| Unauthorized import | Audience check, exact-origin sender check | A compromised trusted web origin can propose imports; user approval remains |
| Replayed handshake | Origin-bound single-use nonce, burned before validation | Service-worker storage must be trusted |
| Malicious workflow | Strict schema, action allowlist, no code execution, quarantine, review | Social engineering: user may approve a destructive workflow |
| Sensitive data in workflow | Schema forbids sensitive values, backend forbidden-key scan, redaction warnings | Visible text captured from a page could contain personal data; review before sharing |
| Brute-force share resolution | Per-IP fixed-window rate limit (60/min default) | In-process limiter is per worker; use Redis with multiple workers |
| Cross-tenant access | Owner-scoped queries, 404 for non-owners, tests | None known in scope |
| CSRF | Bearer tokens, no cookie auth | XSS in the web origin could steal tokens |
| Replay of destructive actions | No replay engine in this slice; imported records require confirmation | Must be enforced again when the replay engine lands |

## Deployment hardening

- Set strong, unique `TRACE_JWT_SECRET` and `TRACE_SHARE_TOKEN_PEPPER` (the app
  refuses dev defaults in production).
- Terminate TLS in front of the API and web app; never serve share links over
  plain HTTP.
- Set `TRACE_PUBLIC_WEB_ORIGIN` to the exact production origin; CORS allows only
  that origin with credentials disabled.
- Do not trust `X-Forwarded-For` unless the reverse proxy is configured to
  overwrite it; the rate limiter keys on the socket peer by default.
- Redact share tokens from access logs, APM, and error reports.
- Use a Redis-backed limiter when running more than one API worker.
- Rotate the pepper only with a migration plan: existing links become invalid.
- Restrict the extension's `externally_connectable` to the production origin.
- Invited emails are stored in clear text (needed for matching) and should be
  covered by your data-retention policy.

## Deliberate browser limits

- The extension cannot inject into browser-protected pages (`chrome://`,
  Web Store, PDF viewer internals).
- Closed shadow DOM is inaccessible; only open shadow roots can be recorded.
- Cross-origin iframes require their own content script and are not part of
  this slice.
- Replay cannot bypass CAPTCHA, MFA, payment dialogs or trusted user-activation
  requirements.
