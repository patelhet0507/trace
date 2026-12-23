import { IDBFactory } from "fake-indexeddb";
import { describe, expect, it } from "vitest";
import { approveImport, declineImport } from "../src/handshake/approve";
import { PendingImportStore } from "../src/handshake/pending-imports";
import { IndexedDbWorkflowStore, type StoredWorkflow } from "../src/lib/db";
import { MemoryStorageArea } from "./support/memory-storage";
import { FIXTURE_NOW, packageFixture } from "./support/workflow-fixture";

function setup() {
  let counter = 0;
  const importStore = new PendingImportStore(
    new MemoryStorageArea(),
    () => Date.parse(FIXTURE_NOW),
    () => `import-${++counter}`,
  );
  const workflowStore = new IndexedDbWorkflowStore(new IDBFactory());
  return { importStore, workflowStore };
}

describe("recipient approval", () => {
  it("moves a quarantined workflow into the local library only after approval", async () => {
    const { importStore, workflowStore } = setup();
    const record = await importStore.create(
      "https://trace.app",
      packageFixture(),
      ["review this"],
    );

    // Quarantined: nothing in the local workflow library yet.
    expect(await workflowStore.list()).toHaveLength(0);

    const result = await approveImport(record.importId, {
      importStore,
      workflowStore,
      now: () => new Date(FIXTURE_NOW),
      newId: () => "local-workflow-1",
    });

    expect(result.alreadyImported).toBe(false);
    expect(result.workflow).toMatchObject({
      id: "local-workflow-1",
      name: "Example login flow",
      websiteOrigin: "https://example.com",
      sourceShareId: record.importId,
      sharedBy: "Alice",
      requiresReplayConfirmation: true,
    });
    expect(result.workflow.actions).toHaveLength(2);
    expect(await workflowStore.list()).toHaveLength(1);
    expect((await importStore.get(record.importId))?.status).toBe("approved");
  });

  it("does not duplicate an already approved import", async () => {
    const { importStore, workflowStore } = setup();
    const record = await importStore.create("https://trace.app", packageFixture(), []);
    const dependencies = {
      importStore,
      workflowStore,
      now: () => new Date(FIXTURE_NOW),
      newId: () => "local-workflow-1",
    };
    await approveImport(record.importId, dependencies);
    const second = await approveImport(record.importId, dependencies);
    expect(second.alreadyImported).toBe(true);
    expect(await workflowStore.list()).toHaveLength(1);
  });

  it("finishes an interrupted approval without duplicating the workflow", async () => {
    const { importStore, workflowStore } = setup();
    const record = await importStore.create("https://trace.app", packageFixture(), []);
    const orphan: StoredWorkflow = {
      id: "orphan-workflow",
      name: "Example login flow",
      websiteOrigin: "https://example.com",
      schemaVersion: "1.0",
      createdAt: FIXTURE_NOW,
      updatedAt: FIXTURE_NOW,
      sourceShareId: record.importId,
      requiresReplayConfirmation: true,
      actions: packageFixture().workflow.actions,
    };
    await workflowStore.save(orphan);

    const result = await approveImport(record.importId, { importStore, workflowStore });
    expect(result.alreadyImported).toBe(true);
    expect(result.workflow.id).toBe("orphan-workflow");
    expect(await workflowStore.list()).toHaveLength(1);
    expect((await importStore.get(record.importId))?.status).toBe("approved");
  });

  it("declining keeps the workflow out of the local library", async () => {
    const { importStore, workflowStore } = setup();
    const record = await importStore.create("https://trace.app", packageFixture(), []);
    await declineImport(record.importId, { importStore });
    expect((await importStore.get(record.importId))?.status).toBe("rejected");
    expect(await workflowStore.list()).toHaveLength(0);
    await expect(
      approveImport(record.importId, { importStore, workflowStore }),
    ).rejects.toThrow(/declined/);
  });

  it("rejects unknown imports", async () => {
    const { importStore, workflowStore } = setup();
    await expect(
      approveImport("missing-import", { importStore, workflowStore }),
    ).rejects.toThrow(/not found/);
  });

  it("imports into a separate installation without sender session data", async () => {
    // setup() uses a fresh IndexedDB factory and storage: a second Chrome
    // installation with no data from the sender.
    const { importStore, workflowStore } = setup();
    const record = await importStore.create(
      "https://trace.app",
      packageFixture(),
      ["This page may look different on your device."],
    );
    const result = await approveImport(record.importId, {
      importStore,
      workflowStore,
      newId: () => "device-b-workflow",
    });
    expect(result.alreadyImported).toBe(false);
    expect(result.workflow.actions).toHaveLength(2);
    expect(result.workflow.requiresReplayConfirmation).toBe(true);
    const serialized = JSON.stringify(result.workflow).toLowerCase();
    expect(serialized).not.toContain("cookie");
    expect(serialized).not.toContain("authorization");
    expect(serialized).not.toContain("session=");
    expect(await workflowStore.list()).toHaveLength(1);
  });
});
