import { useCallback, useEffect, useState, type FormEvent } from "react";
import type {
  HandshakeError,
  ImportStatus,
  PingResponse,
} from "@trace/shared-types";
import type { SharePreview } from "../api/types";
import { publicShareApi } from "../api/endpoints";
import { ApiError } from "../api/client";
import {
  detectExtension,
  getImportStatus,
  requestWorkflowImport,
} from "../extension-bridge";
import { Brand } from "../components/Brand";

const ACTION_LABELS: Record<string, string> = {
  click: "Click",
  dblclick: "Double-click",
  input: "Text input",
  select: "Select",
  checkbox: "Checkbox",
  radio: "Radio",
  scroll: "Scroll",
  navigation: "Navigate",
  spa_route: "Route change",
  key: "Key press",
  submit: "Submit",
  wait: "Wait",
};

const HANDSHAKE_MESSAGES: Record<HandshakeError["error"], string> = {
  invalid_origin:
    "The TRACE extension refused this page. Open the share from the official TRACE web app.",
  invalid_request:
    "The extension could not understand the request. Reload the page and try again.",
  unsupported_protocol:
    "Your TRACE extension is out of date. Update it and try again.",
  expired_nonce: "The handshake expired. Try importing again.",
  nonce_reused: "The handshake was already used. Try importing again.",
  invalid_workflow:
    "The extension rejected this workflow. It may be view-only, expired or contain unsafe data.",
  rate_limited:
    "Too many imports are waiting for review. Open the TRACE extension and review them first.",
  unknown_import: "The extension lost track of this import. Send it again.",
  internal_error: "The extension hit an unexpected error. Try again.",
};

function handshakeMessage(error: HandshakeError): string {
  return HANDSHAKE_MESSAGES[error.error];
}

function formatDate(value: string | null | undefined, withTime = false): string {
  if (!value) return "Never";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Unknown";
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    ...(withTime ? { hour: "2-digit", minute: "2-digit" } : {}),
  });
}

type PreviewState =
  | { kind: "loading" }
  | { kind: "error"; message: string; code?: string }
  | { kind: "ready"; preview: SharePreview };

type ExtensionState =
  | { kind: "checking" }
  | { kind: "missing" }
  | { kind: "installed"; ping: PingResponse };

type ImportPhase =
  | { kind: "idle" }
  | { kind: "loading_package" }
  | { kind: "sending" }
  | { kind: "awaiting_approval"; importId: string; status: ImportStatus }
  | { kind: "error"; message: string };

export function SharePreviewPage({ token }: { token: string }) {
  const [previewState, setPreviewState] = useState<PreviewState>({ kind: "loading" });
  const [extension, setExtension] = useState<ExtensionState>({ kind: "checking" });
  const [phase, setPhase] = useState<ImportPhase>({ kind: "idle" });

  useEffect(() => {
    const controller = new AbortController();
    setPreviewState({ kind: "loading" });
    publicShareApi
      .preview(token, controller.signal)
      .then((preview) => setPreviewState({ kind: "ready", preview }))
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setPreviewState({
          kind: "error",
          message:
            error instanceof ApiError
              ? error.message
              : "Could not load this share link.",
          code: error instanceof ApiError ? error.code : undefined,
        });
      });
    return () => controller.abort();
  }, [token]);

  const checkExtension = useCallback(async () => {
    setExtension({ kind: "checking" });
    const ping = await detectExtension();
    setExtension(ping ? { kind: "installed", ping } : { kind: "missing" });
  }, []);

  useEffect(() => {
    void checkExtension();
  }, [checkExtension]);

  const preview = previewState.kind === "ready" ? previewState.preview : null;

  const startImport = async () => {
    if (!preview || preview.permission !== "duplicate") return;
    setPhase({ kind: "loading_package" });
    try {
      // Fresh ping: nonces are short lived and single use.
      const ping = await detectExtension();
      if (!ping) {
        setExtension({ kind: "missing" });
        setPhase({
          kind: "error",
          message: "Install the TRACE extension, then reload this page.",
        });
        return;
      }
      setExtension({ kind: "installed", ping });

      const workflowPackage = await publicShareApi.getPackage(token);
      setPhase({ kind: "sending" });
      const response = await requestWorkflowImport(ping.nonce, workflowPackage);
      if (!response) {
        setPhase({
          kind: "error",
          message: "TRACE could not be reached. Reload the page and try again.",
        });
        return;
      }
      if (response.ok) {
        setPhase({
          kind: "awaiting_approval",
          importId: response.importId,
          status: "pending_approval",
        });
      } else {
        setPhase({ kind: "error", message: handshakeMessage(response) });
      }
    } catch (error) {
      setPhase({
        kind: "error",
        message:
          error instanceof ApiError
            ? error.message
            : "The workflow could not be sent to TRACE.",
      });
    }
  };

  const awaitingImportId =
    phase.kind === "awaiting_approval" ? phase.importId : null;
  const awaitingStatus =
    phase.kind === "awaiting_approval" ? phase.status : null;

  useEffect(() => {
    if (!awaitingImportId || awaitingStatus !== "pending_approval") return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const poll = async () => {
      const result = await getImportStatus(awaitingImportId);
      if (cancelled) return;
      if (result && result.ok) {
        setPhase((current) =>
          current.kind === "awaiting_approval"
            ? { ...current, status: result.status }
            : current,
        );
        if (result.status === "pending_approval") {
          timer = setTimeout(() => void poll(), 2500);
        }
      } else if (result && !result.ok && result.error === "unknown_import") {
        setPhase({
          kind: "error",
          message: "This import request expired. Send it again.",
        });
      } else {
        timer = setTimeout(() => void poll(), 4000);
      }
    };

    void poll();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [awaitingImportId, awaitingStatus]);

  return (
    <div className="relative min-h-screen overflow-hidden bg-ink text-slate-100">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            "radial-gradient(900px 420px at 85% -10%, rgba(124,92,255,0.20), transparent 60%), radial-gradient(700px 360px at -10% 10%, rgba(78,168,255,0.12), transparent 60%)",
        }}
      />
      <div className="relative flex min-h-screen flex-col">
        <header className="mx-auto flex w-full max-w-5xl items-center justify-between px-5 py-6 sm:px-8">
          <Brand />
          <span className="hidden rounded-full border border-white/10 bg-white/[0.03] px-3 py-1 text-[10.5px] text-slate-400 sm:block">
            Secure workflow sharing
          </span>
        </header>

        <main className="mx-auto w-full max-w-4xl flex-1 px-5 pb-20 pt-4 sm:px-8">
          {previewState.kind === "loading" ? <LoadingCard /> : null}
          {previewState.kind === "error" ? (
            <ErrorCard message={previewState.message} code={previewState.code} />
          ) : null}
          {preview ? (
            <article className="animate-rise overflow-hidden rounded-3xl border border-white/10 bg-panel/80 shadow-[0_30px_80px_-20px_rgba(2,6,18,0.9)] backdrop-blur">
              <div className="grid md:grid-cols-[1fr_300px]">
                <div className="p-6 sm:p-8">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded-full border border-brand/30 bg-brand/10 px-2.5 py-1 text-[10px] font-bold uppercase tracking-[0.16em] text-[#cfc6ff]">
                      Shared workflow
                    </span>
                    <PermissionChip permission={preview.permission} />
                  </div>

                  <h1 className="mt-5 text-3xl font-semibold tracking-[-0.02em] text-white sm:text-[34px]">
                    {preview.workflow_name}
                  </h1>
                  {preview.description ? (
                    <p className="mt-3 max-w-xl text-sm leading-6 text-slate-400">
                      {preview.description}
                    </p>
                  ) : null}

                  <div className="mt-5 flex flex-wrap items-center gap-2 text-xs text-slate-400">
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.03] px-3 py-1.5">
                      <GlobeIcon className="h-3.5 w-3.5 text-slate-500" />
                      {preview.website_origin}
                    </span>
                    {preview.shared_by_display_name ? (
                      <span className="rounded-full border border-white/10 bg-white/[0.03] px-3 py-1.5">
                        Shared by {preview.shared_by_display_name}
                      </span>
                    ) : null}
                  </div>

                  <dl className="mt-7 grid grid-cols-2 gap-3 sm:grid-cols-3">
                    <Stat label="Actions" value={String(preview.action_count)} />
                    <Stat label="Link created" value={formatDate(preview.created_at)} />
                    <Stat
                      label="Link expires"
                      value={preview.expires_at ? formatDate(preview.expires_at, true) : "Never"}
                    />
                  </dl>

                  <div className="mt-7">
                    <h2 className="text-[10.5px] font-semibold uppercase tracking-[0.16em] text-slate-500">
                      What this workflow does
                    </h2>
                    <div className="mt-3 flex flex-wrap gap-1.5">
                      {Object.entries(preview.action_summary).map(([type, count]) => (
                        <span
                          key={type}
                          className="rounded-full border border-white/10 bg-panel-2/70 px-2.5 py-1 text-[10.5px] text-slate-300"
                        >
                          {ACTION_LABELS[type] ?? type}{" "}
                          <span className="text-slate-500">× {count}</span>
                        </span>
                      ))}
                    </div>
                    <p className="mt-3 text-[11.5px] leading-5 text-slate-500">
                      You review every step in the TRACE extension before anything
                      runs.
                    </p>
                  </div>
                </div>

                <aside className="border-t border-white/10 bg-white/[0.015] p-6 sm:p-7 md:border-l md:border-t-0">
                  <TransferPanel
                    preview={preview}
                    extension={extension}
                    phase={phase}
                    onImport={() => void startImport()}
                    onRetryDetection={() => void checkExtension()}
                  />
                </aside>
              </div>
            </article>
          ) : null}
        </main>

        <footer className="mx-auto flex w-full max-w-4xl items-center gap-2 px-5 pb-10 text-[11px] text-slate-500 sm:px-8">
          <LockIcon className="h-3.5 w-3.5" />
          Shared links are capabilities. Treat them like private invitations.
        </footer>
      </div>
    </div>
  );
}

function PermissionChip({ permission }: { permission: SharePreview["permission"] }) {
  return (
    <span
      className={
        permission === "duplicate"
          ? "rounded-full border border-emerald-400/25 bg-emerald-400/10 px-2.5 py-1 text-[10px] font-semibold text-emerald-300"
          : "rounded-full border border-white/10 bg-white/[0.03] px-2.5 py-1 text-[10px] font-semibold text-slate-400"
      }
    >
      {permission === "duplicate" ? "Can import" : "View only"}
    </span>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-2xl border border-white/10 bg-white/[0.02] px-3.5 py-3">
      <dt className="text-[9.5px] font-semibold uppercase tracking-[0.14em] text-slate-500">
        {label}
      </dt>
      <dd className="mt-1 text-[12.5px] font-medium text-slate-200">{value}</dd>
    </div>
  );
}

interface TransferPanelProps {
  preview: SharePreview;
  extension: ExtensionState;
  phase: ImportPhase;
  onImport: () => void;
  onRetryDetection: () => void;
}

function TransferPanel({
  preview,
  extension,
  phase,
  onImport,
  onRetryDetection,
}: TransferPanelProps) {
  const canImport = preview.permission === "duplicate";
  const installUrl = import.meta.env.VITE_EXTENSION_INSTALL_URL;
  const busy = phase.kind === "loading_package" || phase.kind === "sending";

  return (
    <div className="flex h-full flex-col">
      <h2 className="text-sm font-semibold text-white">Import to TRACE</h2>
      <p className="mt-1.5 text-[11.5px] leading-5 text-slate-500">
        Send a sanitized copy of this workflow to the extension. You approve it
        there.
      </p>

      <div className="mt-5 flex items-center gap-2 text-[11.5px] text-slate-300">
        <ExtensionDot state={extension} />
        {extension.kind === "checking"
          ? "Checking for TRACE extension…"
          : extension.kind === "installed"
            ? "TRACE extension detected"
            : "Extension not detected"}
      </div>

      <div className="mt-4 space-y-2.5">
        {!canImport ? (
          <button
            type="button"
            disabled
            className="w-full cursor-not-allowed rounded-xl border border-white/10 bg-white/[0.03] px-4 py-2.5 text-[12px] font-semibold text-slate-500"
          >
            View only
          </button>
        ) : phase.kind === "awaiting_approval" ? null : extension.kind ===
          "installed" ? (
          <button
            type="button"
            onClick={onImport}
            disabled={busy}
            className="w-full rounded-xl bg-gradient-to-r from-brand to-brand-2 px-4 py-2.5 text-[12px] font-semibold text-white shadow-[0_8px_24px_rgba(124,92,255,0.28)] transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {phase.kind === "loading_package"
              ? "Preparing…"
              : phase.kind === "sending"
                ? "Sending…"
                : "Send workflow to TRACE"}
          </button>
        ) : extension.kind === "checking" ? (
          <button
            type="button"
            disabled
            className="w-full rounded-xl border border-white/10 bg-white/[0.03] px-4 py-2.5 text-[12px] font-semibold text-slate-500"
          >
            Checking extension…
          </button>
        ) : (
          <>
            <button
              type="button"
              onClick={onRetryDetection}
              className="w-full rounded-xl border border-white/15 bg-white/[0.04] px-4 py-2.5 text-[12px] font-semibold text-slate-200 transition hover:bg-white/[0.07]"
            >
              Retry detection
            </button>
            {installUrl ? (
              <a
                href={installUrl}
                target="_blank"
                rel="noreferrer"
                className="block text-center text-[11px] font-medium text-brand-2 hover:underline"
              >
                Install the TRACE extension
              </a>
            ) : (
              <p className="text-center text-[10.5px] leading-5 text-slate-500">
                Install the TRACE Chrome extension, then retry detection.
              </p>
            )}
          </>
        )}
      </div>

      {!canImport ? (
        <p className="mt-3 text-[11px] leading-5 text-slate-500">
          The owner shared this workflow for viewing only. Ask them for an
          importable link if you need to replay it.
        </p>
      ) : null}

      <PhaseNotice phase={phase} onImport={onImport} />

      <div className="mt-auto pt-6">
        <div className="rounded-xl border border-white/10 bg-white/[0.02] p-3">
          <div className="flex items-center gap-1.5 text-[10.5px] font-semibold text-slate-300">
            <LockIcon className="h-3.5 w-3.5 text-emerald-400" />
            Your session stays yours
          </div>
          <p className="mt-1.5 text-[10.5px] leading-[1.6] text-slate-500">
            Cookies, passwords and login sessions are never transferred. You
            replay with your own signed-in session.
          </p>
        </div>
      </div>
    </div>
  );
}

function ExtensionDot({ state }: { state: ExtensionState }) {
  const className =
    state.kind === "installed"
      ? "bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.7)]"
      : state.kind === "checking"
        ? "animate-pulse-dot bg-amber-400"
        : "bg-slate-500";
  return <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${className}`} />;
}

function PhaseNotice({
  phase,
  onImport,
}: {
  phase: ImportPhase;
  onImport: () => void;
}) {
  if (phase.kind === "idle") return null;
  if (phase.kind === "loading_package" || phase.kind === "sending") {
    return (
      <p className="mt-4 text-[11px] leading-5 text-slate-500">
        {phase.kind === "loading_package"
          ? "Fetching the sanitized workflow…"
          : "Sending it to the extension…"}
      </p>
    );
  }
  if (phase.kind === "error") {
    return (
      <div
        role="alert"
        className="mt-4 rounded-xl border border-rose-400/25 bg-rose-400/[0.07] p-3 text-[11px] leading-5 text-rose-200"
      >
        {phase.message}
      </div>
    );
  }

  if (phase.status === "pending_approval") {
    return (
      <div className="mt-4 rounded-xl border border-brand/25 bg-brand/[0.07] p-3">
        <div className="flex items-center gap-2 text-[11.5px] font-semibold text-[#d7d0ff]">
          <span className="h-1.5 w-1.5 animate-pulse-dot rounded-full bg-brand" />
          Waiting for approval
        </div>
        <p className="mt-1.5 text-[11px] leading-5 text-slate-400">
          Open the TRACE extension and approve this import. Nothing runs
          automatically.
        </p>
      </div>
    );
  }

  if (phase.status === "approved") {
    return (
      <div className="mt-4 rounded-xl border border-emerald-400/25 bg-emerald-400/[0.07] p-3">
        <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-emerald-300">
          <CheckIcon className="h-3.5 w-3.5" />
          Workflow imported
        </div>
        <p className="mt-1.5 text-[11px] leading-5 text-slate-400">
          Review it in the extension before starting a replay.
        </p>
      </div>
    );
  }

  return (
    <div className="mt-4 rounded-xl border border-amber-400/25 bg-amber-400/[0.06] p-3">
      <div className="text-[11.5px] font-semibold text-amber-200">
        {phase.status === "rejected" ? "Import declined" : "Request expired"}
      </div>
      <p className="mt-1.5 text-[11px] leading-5 text-slate-400">
        {phase.status === "rejected"
          ? "The workflow was not added to the extension."
          : "Send the workflow again to get a fresh handshake."}
      </p>
      <button
        type="button"
        onClick={onImport}
        className="mt-2 text-[11px] font-semibold text-amber-200 underline-offset-2 hover:underline"
      >
        Send again
      </button>
    </div>
  );
}

function LoadingCard() {
  return (
    <div
      aria-label="Loading shared workflow"
      className="mx-auto mt-10 max-w-4xl animate-pulse rounded-3xl border border-white/10 bg-panel/70 p-8"
    >
      <div className="h-4 w-32 rounded-full bg-white/10" />
      <div className="mt-6 h-8 w-2/3 rounded-lg bg-white/10" />
      <div className="mt-4 h-4 w-1/2 rounded bg-white/[0.07]" />
      <div className="mt-8 grid grid-cols-3 gap-3">
        <div className="h-16 rounded-2xl bg-white/[0.05]" />
        <div className="h-16 rounded-2xl bg-white/[0.05]" />
        <div className="h-16 rounded-2xl bg-white/[0.05]" />
      </div>
    </div>
  );
}

function ErrorCard({
  message,
  code,
}: {
  message: string;
  code?: string;
}) {
  return (
    <div
      role="alert"
      className="animate-rise mx-auto mt-10 max-w-lg rounded-3xl border border-white/10 bg-panel/80 p-8 text-center"
    >
      <span className="mx-auto grid h-11 w-11 place-items-center rounded-2xl border border-amber-400/25 bg-amber-400/10 text-amber-300">
        <AlertIcon className="h-5 w-5" />
      </span>
      <h1 className="mt-4 text-xl font-semibold text-white">
        This link can’t be opened
      </h1>
      <p className="mt-2 text-sm leading-6 text-slate-400">{message}</p>
      {code === "authentication_required" ? (
        <p className="mt-3 text-xs leading-5 text-slate-500">
          This share was limited to invited users. Sign in with the invited
          account, then reopen the link.
        </p>
      ) : null}
      {code === "share_unavailable" ? (
        <p className="mt-3 text-xs leading-5 text-slate-500">
          Ask the sender for a new link. Expired and revoked links intentionally
          look the same.
        </p>
      ) : null}
    </div>
  );
}

export function ShareLinkLanding() {
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);

  const open = (event: FormEvent) => {
    event.preventDefault();
    const match = value.trim().match(/(?:\/r\/|^)([A-Za-z0-9_-]{16,256})\/?$/);
    const token = match?.[1];
    if (!token) {
      setError("Paste a valid TRACE share link.");
      return;
    }
    window.location.assign(`/r/${encodeURIComponent(token)}`);
  };

  return (
    <div className="relative min-h-screen overflow-hidden bg-ink text-slate-100">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            "radial-gradient(800px 400px at 70% -10%, rgba(124,92,255,0.2), transparent 60%), radial-gradient(600px 320px at 0% 20%, rgba(78,168,255,0.1), transparent 60%)",
        }}
      />
      <div className="relative flex min-h-screen flex-col">
        <header className="mx-auto w-full max-w-5xl px-5 py-6 sm:px-8">
          <Brand />
        </header>
        <main className="mx-auto flex w-full max-w-lg flex-1 items-start justify-center px-5 pt-16 sm:px-8">
          <div className="w-full rounded-3xl border border-white/10 bg-panel/80 p-7 shadow-[0_30px_80px_-20px_rgba(2,6,18,0.9)]">
            <h1 className="text-2xl font-semibold tracking-[-0.01em] text-white">
              Open a shared workflow
            </h1>
            <p className="mt-2 text-sm leading-6 text-slate-400">
              Paste a TRACE share link to preview it before importing.
            </p>
            <form onSubmit={open} className="mt-6 flex flex-col gap-2.5">
              <label htmlFor="share-link" className="sr-only">
                Shared workflow link
              </label>
              <input
                id="share-link"
                value={value}
                onChange={(event) => {
                  setValue(event.target.value);
                  setError(null);
                }}
                placeholder="https://trace.app/r/…"
                spellCheck={false}
                autoComplete="off"
                className="w-full rounded-xl border border-white/10 bg-white/[0.03] px-3.5 py-2.5 text-sm text-slate-200 placeholder:text-slate-600 focus:border-brand/50 focus:outline-none"
              />
              <button
                type="submit"
                className="rounded-xl bg-gradient-to-r from-brand to-brand-2 px-4 py-2.5 text-sm font-semibold text-white shadow-[0_8px_24px_rgba(124,92,255,0.28)] transition hover:brightness-110"
              >
                Open workflow
              </button>
            </form>
            {error ? (
              <p role="alert" className="mt-3 text-xs text-rose-300">
                {error}
              </p>
            ) : null}
          </div>
        </main>
        <footer className="mx-auto w-full max-w-5xl px-5 pb-10 text-[11px] text-slate-500 sm:px-8">
          TRACE never asks for your cookies, passwords or session.
        </footer>
      </div>
    </div>
  );
}

type IconProps = { className?: string };

function GlobeIcon({ className }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" className={className} aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18M12 3c2.5 2.4 3.8 5.4 3.8 9s-1.3 6.6-3.8 9c-2.5-2.4-3.8-5.4-3.8-9S9.5 5.4 12 3Z" />
    </svg>
  );
}

function LockIcon({ className }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" className={className} aria-hidden="true">
      <rect x="5" y="10" width="14" height="10" rx="2.5" />
      <path d="M8 10V7.5a4 4 0 0 1 8 0V10" />
    </svg>
  );
}

function CheckIcon({ className }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className={className} aria-hidden="true">
      <path d="m5 12.5 4.5 4.5L19 7.5" />
    </svg>
  );
}

function AlertIcon({ className }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" className={className} aria-hidden="true">
      <path d="M12 4 3.5 19.5h17L12 4Z" />
      <path d="M12 10v4.5M12 17.2v.3" />
    </svg>
  );
}
