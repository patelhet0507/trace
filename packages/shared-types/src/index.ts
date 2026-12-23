/**
 * Types shared by the TRACE web app and the TRACE Chrome extension.
 * Nothing in this file is secret: it describes the handshake protocol and the
 * public DTOs that cross the web ⇄ extension boundary.
 */

/** Protocol version for the web ⇄ extension handshake. */
export const TRACE_PROTOCOL_VERSION = 1 as const;

export const TRACE_MESSAGES = {
  ping: "TRACE_PING",
  importWorkflow: "TRACE_IMPORT_WORKFLOW",
  importStatus: "TRACE_IMPORT_STATUS",
} as const;

export const TRACE_CAPABILITIES = ["workflow-import-v1"] as const;
export type TraceCapability = (typeof TRACE_CAPABILITIES)[number];

export const IMPORT_STATUSES = [
  "pending_approval",
  "approved",
  "rejected",
  "expired",
] as const;
export type ImportStatus = (typeof IMPORT_STATUSES)[number];

export type HandshakeErrorCode =
  | "invalid_origin"
  | "invalid_request"
  | "unsupported_protocol"
  | "expired_nonce"
  | "nonce_reused"
  | "invalid_workflow"
  | "rate_limited"
  | "unknown_import"
  | "internal_error";

/** Sent by the web page to discover the extension. */
export interface PingRequest {
  type: typeof TRACE_MESSAGES.ping;
  protocolVersion: number;
}

/** The nonce is single-use, short lived and bound to the trusted web origin. */
export interface PingResponse {
  ok: true;
  extensionVersion: string;
  protocolVersion: typeof TRACE_PROTOCOL_VERSION;
  nonce: string;
  expiresAt: string;
  capabilities: TraceCapability[];
}

/**
 * Sent by the web page with the previewed workflow package. `package` is
 * unknown on purpose: the extension validates it with the strict workflow
 * schema before trusting any field.
 */
export interface ImportWorkflowRequest {
  type: typeof TRACE_MESSAGES.importWorkflow;
  nonce: string;
  package: unknown;
}

export interface ImportWorkflowAccepted {
  ok: true;
  importId: string;
  status: "pending_approval";
  requiresApproval: true;
}

export interface HandshakeError {
  ok: false;
  error: HandshakeErrorCode;
  message: string;
}

export type ImportWorkflowResponse = ImportWorkflowAccepted | HandshakeError;

export interface ImportStatusRequest {
  type: typeof TRACE_MESSAGES.importStatus;
  importId: string;
}

export interface ImportStatusResponse {
  ok: true;
  importId: string;
  status: ImportStatus;
  workflowName?: string;
  decidedAt?: string;
}

export type ImportStatusResult = ImportStatusResponse | HandshakeError;

export type WebToExtensionMessage =
  | PingRequest
  | ImportWorkflowRequest
  | ImportStatusRequest;

export type ExtensionToWebMessage =
  | PingResponse
  | ImportWorkflowResponse
  | ImportStatusResult;

/** Permission attached to a share link. */
export type SharePermission = "view" | "duplicate";

/** Public, non-secret preview of a shared workflow. */
export interface SharePreview {
  shareId: string;
  workflowName: string;
  description: string | null;
  websiteOrigin: string;
  actionCount: number;
  actionSummary: Record<string, number>;
  permission: SharePermission;
  expiresAt: string | null;
  createdAt: string;
  sharedByDisplayName: string | null;
}

export interface SharePreviewResponse {
  preview: SharePreview;
}

export interface SharePackageResponse {
  package: unknown;
}

export function isHandshakeError(value: unknown): value is HandshakeError {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    record.ok === false &&
    typeof record.error === "string" &&
    typeof record.message === "string"
  );
}
