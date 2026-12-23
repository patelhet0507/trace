import { describe, expect, it } from "vitest";
import type {
  HandshakeError,
  ImportStatusResponse,
  ImportWorkflowAccepted,
  PingResponse,
} from "@trace/shared-types";
import {
  handleExternalMessage,
  type ExternalSender,
  type HandshakeDeps,
} from "../src/handshake/handshake";
import { NonceStore } from "../src/handshake/nonce-store";
import { PendingImportStore } from "../src/handshake/pending-imports";
import type { SharedWorkflowPackage } from "@trace/workflow-schema";
import { MemoryStorageArea } from "./support/memory-storage";
import { packageFixture } from "./support/workflow-fixture";

function setup() {
  let now = Date.parse("2026-01-01T12:00:00.000Z");
  let nonceCounter = 0;
  let importCounter = 0;
  const nonceStore = new NonceStore(
    new MemoryStorageArea(),
    () => now,
    () => `nonce_${++nonceCounter}_${"a".repeat(24)}`,
  );
  const importStore = new PendingImportStore(
    new MemoryStorageArea(),
    () => now,
    () => `import-${++importCounter}`,
  );
  const deps: HandshakeDeps = {
    extensionId: "extension-id",
    extensionVersion: "0.1.0",
    trustedOrigins: ["https://trace.app", "http://localhost:5173"],
    nonceStore,
    importStore,
    clock: () => now,
  };
  const sender: ExternalSender = {
    id: "extension-id",
    origin: "https://trace.app",
    url: "https://trace.app/r/token",
  };
  return {
    deps,
    sender,
    nonceStore,
    importStore,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

async function ping(sender: ExternalSender, deps: HandshakeDeps): Promise<string> {
  const response = await handleExternalMessage(
    { type: "TRACE_PING", protocolVersion: 1 },
    sender,
    deps,
  );
  expect(response).toMatchObject({ ok: true, protocolVersion: 1 });
  return (response as PingResponse).nonce;
}

async function importWorkflow(
  sender: ExternalSender,
  deps: HandshakeDeps,
  workflowPackage: SharedWorkflowPackage | unknown,
  nonce?: string,
) {
  const handshakeNonce = nonce ?? (await ping(sender, deps));
  return handleExternalMessage(
    { type: "TRACE_IMPORT_WORKFLOW", nonce: handshakeNonce, package: workflowPackage },
    sender,
    deps,
  );
}

describe("extension handshake", () => {
  it("issues a nonce, accepts a validated workflow, and reports approval status", async () => {
    const { deps, sender, importStore } = setup();
    const response = await importWorkflow(sender, deps, packageFixture());
    expect(response).toMatchObject({
      ok: true,
      status: "pending_approval",
      requiresApproval: true,
    });
    const importId = (response as ImportWorkflowAccepted).importId;

    const status = await handleExternalMessage(
      { type: "TRACE_IMPORT_STATUS", importId },
      sender,
      deps,
    );
    expect(status).toMatchObject({
      ok: true,
      importId,
      status: "pending_approval",
      workflowName: "Example login flow",
    });
    expect((status as ImportStatusResponse).status).toBe("pending_approval");
    expect(await importStore.listPending()).toHaveLength(1);
  });

  it("refuses to reuse a handshake nonce", async () => {
    const { deps, sender } = setup();
    const nonce = await ping(sender, deps);
    expect(await importWorkflow(sender, deps, packageFixture(), nonce)).toMatchObject({
      ok: true,
    });
    expect(await importWorkflow(sender, deps, packageFixture(), nonce)).toMatchObject({
      ok: false,
      error: "nonce_reused",
    });
  });

  it("rejects an expired nonce", async () => {
    const { deps, sender, advance } = setup();
    const nonce = await ping(sender, deps);
    advance(120_001);
    expect(await importWorkflow(sender, deps, packageFixture(), nonce)).toMatchObject({
      ok: false,
      error: "expired_nonce",
    });
  });

  it("binds the nonce to its origin", async () => {
    const { deps, sender } = setup();
    const nonce = await ping(sender, deps);
    const otherOrigin: ExternalSender = {
      ...sender,
      origin: "http://localhost:5173",
      url: "http://localhost:5173/r/token",
    };
    expect(
      await importWorkflow(otherOrigin, deps, packageFixture(), nonce),
    ).toMatchObject({ ok: false, error: "invalid_origin" });
    // The legitimate origin can still use it.
    expect(await importWorkflow(sender, deps, packageFixture(), nonce)).toMatchObject({
      ok: true,
    });
  });

  it("rejects untrusted origins", async () => {
    const { deps, sender } = setup();
    const response = await handleExternalMessage(
      { type: "TRACE_PING", protocolVersion: 1 },
      { ...sender, origin: "https://evil.example" },
      deps,
    );
    expect(response).toMatchObject({ ok: false, error: "invalid_origin" });
  });

  it("ignores messages addressed to another extension", async () => {
    const { deps, sender } = setup();
    const response = await handleExternalMessage(
      { type: "TRACE_PING", protocolVersion: 1 },
      { ...sender, id: "some-other-extension" },
      deps,
    );
    expect(response).toBeUndefined();
  });

  it("accepts a web-page sender that has no extension id", async () => {
    const { deps, sender } = setup();
    const response = await handleExternalMessage(
      { type: "TRACE_PING", protocolVersion: 1 },
      { ...sender, id: undefined },
      deps,
    );
    expect(response).toMatchObject({ ok: true, protocolVersion: 1 });
  });

  it("rejects unsupported protocol versions", async () => {
    const { deps, sender } = setup();
    const response = await handleExternalMessage(
      { type: "TRACE_PING", protocolVersion: 99 },
      sender,
      deps,
    );
    expect(response).toMatchObject({ ok: false, error: "unsupported_protocol" });
  });

  it("rejects tampered packages before storing them", async () => {
    const { deps, sender, importStore } = setup();
    const tampered = structuredClone(packageFixture()) as Record<string, any>;
    tampered.workflow.actions[0].type = "eval_js";
    const response = await importWorkflow(sender, deps, tampered);
    expect(response).toMatchObject({ ok: false, error: "invalid_workflow" });
    expect(await importStore.list()).toHaveLength(0);
  });

  it("rejects view-only packages", async () => {
    const { deps, sender } = setup();
    const response = await importWorkflow(
      sender,
      deps,
      packageFixture({ share: { permission: "view" } }),
    );
    expect(response).toMatchObject({ ok: false, error: "invalid_workflow" });
  });

  it("rejects packages whose share already expired", async () => {
    const { deps, sender } = setup();
    const response = await importWorkflow(
      sender,
      deps,
      packageFixture({ share: { expiresAt: "2025-12-31T00:00:00.000Z" } }),
    );
    expect(response).toMatchObject({ ok: false, error: "invalid_workflow" });
  });

  it("rejects packages containing credential-like data", async () => {
    const { deps, sender } = setup();
    const smuggled = structuredClone(packageFixture()) as Record<string, any>;
    smuggled.workflow.cookies = "session=abc";
    const response = await importWorkflow(sender, deps, smuggled);
    expect(response).toMatchObject({ ok: false, error: "invalid_workflow" });
  });

  it("does not reveal an import id to another trusted origin", async () => {
    const { deps, sender } = setup();
    const accepted = (await importWorkflow(
      sender,
      deps,
      packageFixture(),
    )) as ImportWorkflowAccepted;
    const response = await handleExternalMessage(
      { type: "TRACE_IMPORT_STATUS", importId: accepted.importId },
      { ...sender, origin: "http://localhost:5173" },
      deps,
    );
    expect(response).toMatchObject({ ok: false, error: "unknown_import" });
  });

  it("has no message that starts a replay", async () => {
    const { deps, sender } = setup();
    const response = await handleExternalMessage(
      { type: "TRACE_START_REPLAY", workflowId: "x" },
      sender,
      deps,
    );
    expect(response).toMatchObject({ ok: false, error: "invalid_request" });
    expect((response as HandshakeError).ok).toBe(false);
  });

  it("limits pending imports", async () => {
    const { deps, sender } = setup();
    for (let index = 0; index < 3; index += 1) {
      expect(await importWorkflow(sender, deps, packageFixture())).toMatchObject({
        ok: true,
      });
    }
    expect(await importWorkflow(sender, deps, packageFixture())).toMatchObject({
      ok: false,
      error: "rate_limited",
    });
  });

  it("rejects malformed messages", async () => {
    const { deps, sender } = setup();
    expect(await handleExternalMessage("hello", sender, deps)).toMatchObject({
      ok: false,
      error: "invalid_request",
    });
    expect(await handleExternalMessage({ type: "TRACE_UNKNOWN" }, sender, deps)).toMatchObject(
      { ok: false, error: "invalid_request" },
    );
  });
});
