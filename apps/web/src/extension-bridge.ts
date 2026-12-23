import {
  TRACE_MESSAGES,
  TRACE_PROTOCOL_VERSION,
  type ImportStatusResult,
  type ImportWorkflowResponse,
  type PingResponse,
} from "@trace/shared-types";

/** Minimal surface of chrome.runtime used by the handshake. */
export interface ChromeRuntimeLike {
  sendMessage(extensionId: string, message: unknown): Promise<unknown>;
}

export interface BridgeOptions {
  extensionId?: string;
  runtime?: ChromeRuntimeLike;
  timeoutMs?: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function runtimeFromGlobal(): ChromeRuntimeLike | undefined {
  const chromeApi = (
    globalThis as {
      chrome?: { runtime?: Partial<ChromeRuntimeLike> };
    }
  ).chrome;
  const runtime = chromeApi?.runtime;
  return runtime && typeof runtime.sendMessage === "function"
    ? (runtime as ChromeRuntimeLike)
    : undefined;
}

function configuredExtensionId(): string {
  return (import.meta.env.VITE_TRACE_EXTENSION_ID ?? "").trim();
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("TRACE extension did not respond")),
      timeoutMs,
    );
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

async function send(
  message: unknown,
  options: BridgeOptions,
): Promise<unknown | null> {
  const runtime = options.runtime ?? runtimeFromGlobal();
  const extensionId = options.extensionId ?? configuredExtensionId();
  if (!runtime || !extensionId) return null;
  try {
    return await withTimeout(
      runtime.sendMessage(extensionId, message),
      options.timeoutMs ?? 3000,
    );
  } catch {
    // Not installed, wrong id, or the service worker did not answer.
    return null;
  }
}

function isPingResponse(value: unknown): value is PingResponse {
  return (
    isRecord(value) &&
    value.ok === true &&
    value.protocolVersion === TRACE_PROTOCOL_VERSION &&
    typeof value.nonce === "string" &&
    typeof value.extensionVersion === "string"
  );
}

export async function detectExtension(
  options: BridgeOptions = {},
): Promise<PingResponse | null> {
  const response = await send(
    { type: TRACE_MESSAGES.ping, protocolVersion: TRACE_PROTOCOL_VERSION },
    options,
  );
  return isPingResponse(response) ? response : null;
}

export async function requestWorkflowImport(
  nonce: string,
  workflowPackage: unknown,
  options: BridgeOptions = {},
): Promise<ImportWorkflowResponse | null> {
  const response = await send(
    { type: TRACE_MESSAGES.importWorkflow, nonce, package: workflowPackage },
    options,
  );
  if (!isRecord(response) || typeof response.ok !== "boolean") return null;
  return response as unknown as ImportWorkflowResponse;
}

export async function getImportStatus(
  importId: string,
  options: BridgeOptions = {},
): Promise<ImportStatusResult | null> {
  const response = await send(
    { type: TRACE_MESSAGES.importStatus, importId },
    options,
  );
  if (!isRecord(response) || typeof response.ok !== "boolean") return null;
  return response as unknown as ImportStatusResult;
}
