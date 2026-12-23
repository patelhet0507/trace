import { describe, expect, it, vi } from "vitest";
import {
  detectExtension,
  getImportStatus,
  requestWorkflowImport,
  type ChromeRuntimeLike,
} from "../src/extension-bridge";

const PING = {
  ok: true,
  extensionVersion: "0.1.0",
  protocolVersion: 1,
  nonce: "nonce_1234567890abcdef",
  expiresAt: "2026-01-01T12:02:00.000Z",
  capabilities: ["workflow-import-v1"],
};

function runtimeReturning(value: unknown): ChromeRuntimeLike {
  return { sendMessage: vi.fn(async () => value) };
}

describe("extension bridge", () => {
  it("detects the extension from a valid ping", async () => {
    const runtime = runtimeReturning(PING);
    const ping = await detectExtension({ extensionId: "ext-id", runtime });
    expect(ping).toMatchObject({ nonce: PING.nonce, protocolVersion: 1 });
    expect(runtime.sendMessage).toHaveBeenCalledWith("ext-id", {
      type: "TRACE_PING",
      protocolVersion: 1,
    });
  });

  it("returns null when the extension is not installed", async () => {
    const runtime: ChromeRuntimeLike = {
      sendMessage: vi.fn(async () => {
        throw new Error("Could not establish connection");
      }),
    };
    expect(await detectExtension({ extensionId: "ext-id", runtime })).toBeNull();
  });

  it("returns null without a runtime or extension id", async () => {
    expect(await detectExtension({ extensionId: "ext-id" })).toBeNull();
    expect(
      await detectExtension({ extensionId: "ext-id", runtime: runtimeReturning(null) }),
    ).toBeNull();
  });

  it("sends the exact workflow package for import", async () => {
    const runtime = runtimeReturning({
      ok: true,
      importId: "import-1",
      status: "pending_approval",
      requiresApproval: true,
    });
    const workflowPackage = { packageVersion: 1, workflow: { name: "Test" } };
    const response = await requestWorkflowImport("nonce-1", workflowPackage, {
      extensionId: "ext-id",
      runtime,
    });
    expect(response).toMatchObject({ ok: true, status: "pending_approval" });
    expect(runtime.sendMessage).toHaveBeenCalledWith("ext-id", {
      type: "TRACE_IMPORT_WORKFLOW",
      nonce: "nonce-1",
      package: workflowPackage,
    });
  });

  it("polls import status by id", async () => {
    const runtime = runtimeReturning({
      ok: true,
      importId: "import-1",
      status: "approved",
    });
    const status = await getImportStatus("import-1", {
      extensionId: "ext-id",
      runtime,
    });
    expect(status).toMatchObject({ ok: true, status: "approved" });
    expect(runtime.sendMessage).toHaveBeenCalledWith("ext-id", {
      type: "TRACE_IMPORT_STATUS",
      importId: "import-1",
    });
  });
});
