import { IDBFactory } from "fake-indexeddb";
import { describe, expect, it } from "vitest";
import { IndexedDbWorkflowStore, type StoredWorkflow } from "../src/lib/db";
import { FIXTURE_NOW, packageFixture } from "./support/workflow-fixture";

function workflow(id: string, overrides: Partial<StoredWorkflow> = {}): StoredWorkflow {
  return {
    id,
    name: `Workflow ${id}`,
    websiteOrigin: "https://example.com",
    schemaVersion: "1.0",
    createdAt: FIXTURE_NOW,
    updatedAt: FIXTURE_NOW,
    requiresReplayConfirmation: true,
    actions: packageFixture().workflow.actions,
    ...overrides,
  };
}

describe("IndexedDbWorkflowStore", () => {
  it("saves, reads and deletes workflows", async () => {
    const store = new IndexedDbWorkflowStore(new IDBFactory());
    await store.save(workflow("a"));
    expect(await store.get("a")).toMatchObject({ id: "a", name: "Workflow a" });
    await store.delete("a");
    expect(await store.get("a")).toBeUndefined();
  });

  it("lists workflows newest first", async () => {
    const store = new IndexedDbWorkflowStore(new IDBFactory());
    await store.save(workflow("old", { updatedAt: "2026-01-01T00:00:00.000Z" }));
    await store.save(workflow("new", { updatedAt: "2026-02-01T00:00:00.000Z" }));
    expect((await store.list()).map((item) => item.id)).toEqual(["new", "old"]);
  });

  it("finds an imported workflow by its share id", async () => {
    const store = new IndexedDbWorkflowStore(new IDBFactory());
    await store.save(workflow("a", { sourceShareId: "import-1" }));
    await store.save(workflow("b", { sourceShareId: "import-2" }));
    expect((await store.findBySourceShare("import-2"))?.id).toBe("b");
    expect(await store.findBySourceShare("missing")).toBeUndefined();
  });
});
