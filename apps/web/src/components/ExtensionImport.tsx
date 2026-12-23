import { useCallback, useEffect, useState } from "react";
import type { ImportStatus, PingResponse } from "@trace/shared-types";
import {
  detectExtension,
  getImportStatus,
  requestWorkflowImport,
} from "../extension-bridge";
import { ApiError } from "../api/client";
import { Button, Spinner } from "./ui";

type ExtensionState = "checking" | "installed" | "missing";

type Phase =
  | { kind: "idle" }
  | { kind: "sending" }
  | { kind: "awaiting"; importId: string; status: ImportStatus }
  | { kind: "error"; message: string };

const HANDSHAKE_MESSAGES: Record<string, string> = {
  invalid_origin: "The extension refused this page. Open TRACE from its official origin.",
  invalid_request: "The extension could not understand the request. Reload and try again.",
  unsupported_protocol: "Your TRACE extension is out of date. Update it and try again.",
  expired_nonce: "The handshake expired. Try again.",
  nonce_reused: "The handshake was already used. Try again.",
  invalid_workflow: "The extension rejected this workflow as unsafe or view-only.",
  rate_limited: "Review pending imports in the extension first.",
  unknown_import: "The extension lost track of this import. Send it again.",
  internal_error: "The extension hit an unexpected error. Try again.",
};

export function ExtensionImport({
  getPackage,
  label = "Send to TRACE extension",
}: {
  getPackage: () => Promise<unknown>;
  label?: string;
}) {
  const [extension, setExtension] = useState<ExtensionState>("checking");
  const [ping, setPing] = useState<PingResponse | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });

  const check = useCallback(async () => {
    setExtension("checking");
    const response = await detectExtension();
    setPing(response);
    setExtension(response ? "installed" : "missing");
  }, []);

  useEffect(() => {
    void check();
  }, [check]);

  const importId = phase.kind === "awaiting" ? phase.importId : null;
  const status = phase.kind === "awaiting" ? phase.status : null;

  useEffect(() => {
    if (!importId || status !== "pending_approval") return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      const result = await getImportStatus(importId);
      if (cancelled) return;
      if (result && result.ok) {
        setPhase({ kind: "awaiting", importId, status: result.status });
        if (result.status === "pending_approval") {
          timer = setTimeout(() => void poll(), 2500);
        }
      } else if (result && !result.ok) {
        setPhase({
          kind: "error",
          message: HANDSHAKE_MESSAGES[result.error] ?? "The import failed.",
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
  }, [importId, status]);

  const send = async () => {
    setPhase({ kind: "sending" });
    try {
      const fresh = await detectExtension();
      if (!fresh) {
        setExtension("missing");
        setPing(null);
        setPhase({ kind: "error", message: "Install the TRACE extension first." });
        return;
      }
      setPing(fresh);
      setExtension("installed");
      const workflowPackage = await getPackage();
      const response = await requestWorkflowImport(fresh.nonce, workflowPackage);
      if (!response) {
        setPhase({ kind: "error", message: "TRACE could not be reached. Reload and try again." });
        return;
      }
      if (response.ok) {
        setPhase({
          kind: "awaiting",
          importId: response.importId,
          status: "pending_approval",
        });
      } else {
        setPhase({
          kind: "error",
          message: HANDSHAKE_MESSAGES[response.error] ?? "The import failed.",
        });
      }
    } catch (error) {
      setPhase({
        kind: "error",
        message:
          error instanceof ApiError
            ? error.message
            : error instanceof Error
              ? error.message
              : "The workflow could not be sent.",
      });
    }
  };

  const busy = phase.kind === "sending";
  const awaiting = phase.kind === "awaiting";

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2 text-[11px] text-slate-400">
        <span
          aria-hidden="true"
          className={
            extension === "installed"
              ? "h-1.5 w-1.5 rounded-full bg-emerald-400"
              : extension === "checking"
                ? "h-1.5 w-1.5 animate-pulse rounded-full bg-amber-400"
                : "h-1.5 w-1.5 rounded-full bg-slate-500"
          }
        />
        {extension === "installed"
          ? `TRACE extension detected${ping ? ` v${ping.extensionVersion}` : ""}`
          : extension === "checking"
            ? "Checking for the TRACE extension…"
            : "TRACE extension not detected"}
      </div>

      {extension === "missing" ? (
        <Button variant="secondary" size="sm" onClick={() => void check()}>
          Retry detection
        </Button>
      ) : awaiting ? (
        <div className="rounded-xl border border-brand/25 bg-brand/[0.07] px-3 py-2.5 text-[11px] leading-5 text-slate-300">
          {phase.status === "pending_approval" ? (
            <span className="flex items-center gap-2 font-medium text-[#d7d0ff]">
              <Spinner className="h-3 w-3" />
              Waiting for approval in the TRACE extension
            </span>
          ) : phase.status === "approved" ? (
            <span className="font-medium text-emerald-300">
              Imported. Review it in the extension before replaying.
            </span>
          ) : (
            <span className="font-medium text-amber-200">
              Import {phase.status}. You can send it again.
            </span>
          )}
        </div>
      ) : (
        <Button
          size="sm"
          onClick={() => void send()}
          loading={busy}
          disabled={extension === "checking"}
        >
          {label}
        </Button>
      )}

      {phase.kind === "error" ? (
        <p role="alert" className="text-[11px] leading-5 text-rose-300">
          {phase.message}
        </p>
      ) : null}
    </div>
  );
}
