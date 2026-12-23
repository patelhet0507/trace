import {
  TRACE_CAPABILITIES,
  TRACE_MESSAGES,
  TRACE_PROTOCOL_VERSION,
  type ExtensionToWebMessage,
  type HandshakeError,
  type HandshakeErrorCode,
} from "@trace/shared-types";
import { isExactTrustedOrigin } from "@trace/validation";
import { validateSharedWorkflowPackage } from "@trace/workflow-schema";
import { NonceCapacityError, type NonceStore } from "./nonce-store";
import { PendingImportLimitError, type PendingImportStore } from "./pending-imports";
import { reviewWarnings } from "./warnings";

export interface ExternalSender {
  id?: string;
  origin?: string;
  url?: string;
}

export interface HandshakeDeps {
  extensionId: string;
  extensionVersion: string;
  trustedOrigins: readonly string[];
  nonceStore: NonceStore;
  importStore: PendingImportStore;
  clock?: () => number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function fail(error: HandshakeErrorCode, message: string): HandshakeError {
  return { ok: false, error, message };
}

/**
 * Handles messages from web pages (chrome.runtime.onMessageExternal).
 *
 * Trust rules:
 * - the sender must be this extension's externally_connectable partner;
 * - the origin must match exactly (no suffix matching);
 * - a ping nonce is single-use, origin-bound and expires in two minutes;
 * - the workflow package is validated with the strict schema before storage;
 * - the result is only quarantined. Replay requires the user's approval in the
 *   extension UI, and no message can start a replay.
 */
export async function handleExternalMessage(
  message: unknown,
  sender: ExternalSender,
  deps: HandshakeDeps,
): Promise<ExtensionToWebMessage | undefined> {
  // Web pages have no extension id; if an extension did send this, it must be us.
  if (sender.id !== undefined && sender.id !== deps.extensionId) return undefined;

  if (!sender.origin || !isExactTrustedOrigin(sender.origin, deps.trustedOrigins)) {
    return fail("invalid_origin", "This page is not allowed to talk to TRACE.");
  }

  if (!isRecord(message) || typeof message.type !== "string") {
    return fail("invalid_request", "Invalid message.");
  }

  switch (message.type) {
    case TRACE_MESSAGES.ping: {
      if (message.protocolVersion !== TRACE_PROTOCOL_VERSION) {
        return fail(
          "unsupported_protocol",
          "This page uses an unsupported TRACE protocol version.",
        );
      }
      try {
        const { nonce, expiresAt } = await deps.nonceStore.issue(sender.origin);
        return {
          ok: true,
          extensionVersion: deps.extensionVersion,
          protocolVersion: TRACE_PROTOCOL_VERSION,
          nonce,
          expiresAt,
          capabilities: [...TRACE_CAPABILITIES],
        };
      } catch (error) {
        if (error instanceof NonceCapacityError) {
          return fail("rate_limited", "Too many handshakes in progress. Try again shortly.");
        }
        throw error;
      }
    }

    case TRACE_MESSAGES.importWorkflow: {
      if (
        typeof message.nonce !== "string" ||
        message.nonce.length < 16 ||
        message.nonce.length > 128
      ) {
        return fail("invalid_request", "Missing handshake nonce.");
      }

      // Burn the nonce before trusting any part of the payload.
      const consumed = await deps.nonceStore.consume(message.nonce, sender.origin);
      if (consumed === "reused") {
        return fail("nonce_reused", "This handshake was already used.");
      }
      if (consumed === "origin_mismatch") {
        return fail("invalid_origin", "This handshake belongs to another origin.");
      }
      if (consumed !== "ok") {
        return fail("expired_nonce", "This handshake expired. Reload the page and try again.");
      }

      const validated = validateSharedWorkflowPackage(message.package);
      if (!validated.ok) {
        return fail("invalid_workflow", "This workflow failed TRACE security validation.");
      }
      const workflowPackage = validated.data;
      if (workflowPackage.share.permission !== "duplicate") {
        return fail("invalid_workflow", "This share is view-only and cannot be imported.");
      }
      if (workflowPackage.share.expiresAt) {
        const expiresAt = Date.parse(workflowPackage.share.expiresAt);
        const now = deps.clock ? deps.clock() : Date.now();
        if (!Number.isFinite(expiresAt) || expiresAt <= now) {
          return fail("invalid_workflow", "This share link has expired.");
        }
      }

      try {
        const record = await deps.importStore.create(
          sender.origin,
          workflowPackage,
          reviewWarnings(workflowPackage),
        );
        return {
          ok: true,
          importId: record.importId,
          status: "pending_approval",
          requiresApproval: true,
        };
      } catch (error) {
        if (error instanceof PendingImportLimitError) {
          return fail(
            "rate_limited",
            "Too many pending imports. Review them in TRACE first.",
          );
        }
        throw error;
      }
    }

    case TRACE_MESSAGES.importStatus: {
      if (
        typeof message.importId !== "string" ||
        !/^[A-Za-z0-9-]{8,64}$/.test(message.importId)
      ) {
        return fail("invalid_request", "Invalid import id.");
      }
      const record = await deps.importStore.get(message.importId);
      if (!record || record.senderOrigin !== sender.origin) {
        return fail("unknown_import", "No import was found for this id.");
      }
      return {
        ok: true,
        importId: record.importId,
        status: record.status,
        workflowName: record.workflowName,
        ...(record.decidedAt ? { decidedAt: record.decidedAt } : {}),
      };
    }

    default:
      return fail("invalid_request", "Unknown message type.");
  }
}
