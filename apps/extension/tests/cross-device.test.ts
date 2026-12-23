// @vitest-environment jsdom
import { IDBFactory } from "fake-indexeddb";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createSharePackage,
  type SharedWorkflow,
  type WorkflowAction,
} from "@trace/workflow-schema";
import type { ImportWorkflowAccepted, PingResponse } from "@trace/shared-types";
import { approveImport } from "../src/handshake/approve";
import { handleExternalMessage } from "../src/handshake/handshake";
import { NonceStore } from "../src/handshake/nonce-store";
import { PendingImportStore } from "../src/handshake/pending-imports";
import {
  buildElementFingerprint,
  buildLocatorCandidates,
} from "../src/content/fingerprint";
import { IndexedDbWorkflowStore } from "../src/lib/db";
import { executeReplayStep } from "../src/replay/executor";
import { MemoryStorageArea } from "./support/memory-storage";

const NOW = Date.parse("2026-01-01T12:00:00.000Z");

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  document.body.innerHTML = "";
});

describe("cross-device import and replay", () => {
  it("imports on a second installation and replays with its own session, viewport and drifted selectors", async () => {
    // 1. Sender records a click on a button with an id and test id.
    document.body.innerHTML = `
      <section id="sender">
        <button id="sender-pay" data-testid="sender-pay">Pay now</button>
      </section>
    `;
    const senderElement = document.getElementById("sender-pay")!;
    const recordedAction: WorkflowAction = {
      id: "act_cross_0001",
      sequence: 1,
      timestamp: "2026-01-01T12:00:00.000Z",
      type: "click",
      url: `${location.origin}/checkout`,
      pageTitle: "Checkout",
      origin: location.origin,
      element: buildElementFingerprint(senderElement),
      locators: buildLocatorCandidates(senderElement),
      clickPoint: { x: 100, y: 100 },
      viewport: { width: 1200, height: 800 },
    };
    const senderWorkflow: SharedWorkflow = {
      schemaVersion: "1.0",
      id: "123e4567-e89b-42d3-a456-426614174000",
      name: "Cross-device checkout",
      description: "Recorded on the sender's machine",
      website: { origin: location.origin },
      createdAt: "2026-01-01T12:00:00.000Z",
      actions: [recordedAction],
    };
    const workflowPackage = createSharePackage(senderWorkflow, {
      permission: "duplicate",
      expiresAt: null,
      sharedAt: "2026-01-01T12:00:00.000Z",
      sharedBy: "Sender",
    });

    // 2. The recipient extension receives it through the real handshake.
    const nonceStore = new NonceStore(
      new MemoryStorageArea(),
      () => NOW,
      () => `nonce_cross_device_${"a".repeat(20)}`,
    );
    const importStore = new PendingImportStore(
      new MemoryStorageArea(),
      () => NOW,
      () => "import-cross-device",
    );
    const handshakeDeps = {
      extensionId: "extension-id",
      extensionVersion: "0.1.0",
      trustedOrigins: ["https://trace.app"],
      nonceStore,
      importStore,
      clock: () => NOW,
    };
    const webSender = { origin: "https://trace.app", url: "https://trace.app/r/token" };
    const ping = (await handleExternalMessage(
      { type: "TRACE_PING", protocolVersion: 1 },
      webSender,
      handshakeDeps,
    )) as PingResponse;
    const accepted = (await handleExternalMessage(
      {
        type: "TRACE_IMPORT_WORKFLOW",
        nonce: ping.nonce,
        package: workflowPackage,
      },
      webSender,
      handshakeDeps,
    )) as ImportWorkflowAccepted;
    expect(accepted).toMatchObject({ ok: true, requiresApproval: true });

    // 3. Recipient approves into an independent installation database.
    const recipientStore = new IndexedDbWorkflowStore(new IDBFactory());
    const imported = await approveImport(accepted.importId, {
      importStore,
      workflowStore: recipientStore,
      now: () => new Date(NOW),
      newId: () => "recipient-workflow",
    });
    expect(imported.workflow.actions).toHaveLength(1);
    expect(await recipientStore.list()).toHaveLength(1);

    // 4. The recipient page has a different layout: no id/test id, new viewport,
    //    and its own website session in local storage.
    document.body.innerHTML = `
      <main><button id="recipient-pay">Pay now</button><output id="recipient-output"></output></main>
    `;
    localStorage.setItem("trace_recipient_session", "recipient-session");
    document.getElementById("recipient-pay")!.addEventListener("click", () => {
      document.getElementById("recipient-output")!.textContent =
        localStorage.getItem("trace_recipient_session");
    });
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: 0,
      width: 120,
      height: 28,
      top: 0,
      left: 0,
      right: 120,
      bottom: 28,
      toJSON: () => ({}),
    } as DOMRect);

    const widthDescriptor = Object.getOwnPropertyDescriptor(window, "innerWidth");
    const heightDescriptor = Object.getOwnPropertyDescriptor(window, "innerHeight");
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 640 });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 480 });
    try {
      const result = await executeReplayStep(imported.workflow.actions[0]!, {
        document,
        window,
        timeoutMs: 1000,
        elementWaitMs: 100,
        pollIntervalMs: 10,
      });
      expect(result.status).toBe("succeeded");
      expect(result.strategy).not.toBe("testid");
      expect(result.strategy).not.toBe("id");
      expect(result.viewport).toEqual({ width: 640, height: 480 });
      expect(document.getElementById("recipient-output")!.textContent).toBe(
        "recipient-session",
      );
    } finally {
      if (widthDescriptor) {
        Object.defineProperty(window, "innerWidth", widthDescriptor);
      }
      if (heightDescriptor) {
        Object.defineProperty(window, "innerHeight", heightDescriptor);
      }
    }

    // Sender data never carried the recipient's session.
    expect(JSON.stringify(imported.workflow)).not.toContain("recipient-session");
    expect(JSON.stringify(workflowPackage)).not.toContain("recipient-session");
  });
});
