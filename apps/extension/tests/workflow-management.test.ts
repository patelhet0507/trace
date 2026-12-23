import { describe, expect, it } from "vitest";
import { IDBFactory } from "fake-indexeddb";
import { IndexedDbWorkflowStore } from "../src/lib/db";
import {
  duplicateWorkflow,
  exportFilename,
  filterWorkflows,
  renameWorkflow,
  workflowFromExport,
  workflowSource,
} from "../src/lib/workflow-management";
import {
  createWorkflowExport,
  parseWorkflowExport,
  serializeWorkflowExport,
} from "../src/lib/workflow-export";
import { storedWorkflow } from "./support/workflow-store-fixture";

describe("workflow filtering", () => {
  const recorded = storedWorkflow({
    id: "recorded",
    name: "Checkout flow",
    sourceRecordingId: "rec-1",
    websiteOrigin: "https://shop.example",
  });
  const imported = storedWorkflow({
    id: "imported",
    name: "Shared login",
    sourceShareId: "share-1",
    websiteOrigin: "https://auth.example",
  });
  const local = storedWorkflow({ id: "local", name: "Draft notes" });
  const all = [recorded, imported, local];

  it("classifies workflow sources", () => {
    expect(workflowSource(recorded)).toBe("recorded");
    expect(workflowSource(imported)).toBe("imported");
    expect(workflowSource(local)).toBe("local");
  });

  it("searches names, origins, action types and accessible names", () => {
    expect(filterWorkflows(all, "checkout").map((item) => item.id)).toEqual(["recorded"]);
    expect(filterWorkflows(all, "auth.example").map((item) => item.id)).toEqual([
      "imported",
    ]);
    expect(filterWorkflows(all, "sign in").map((item) => item.id)).toContain(
      "recorded",
    );
    expect(filterWorkflows(all, "no-such-thing")).toEqual([]);
  });

  it("filters by source", () => {
    expect(filterWorkflows(all, "", "recorded").map((item) => item.id)).toEqual([
      "recorded",
    ]);
    expect(filterWorkflows(all, "", "imported").map((item) => item.id)).toEqual([
      "imported",
    ]);
  });

  it("never searches captured input values", () => {
    const withValue = storedWorkflow({
      actions: [
        {
          ...storedWorkflow().actions[1]!,
          type: "input",
          sensitive: false,
          valueIncluded: true,
          userApproved: true,
          value: "super-secret-value",
          redacted: false,
        } as never,
      ],
    });
    expect(filterWorkflows([withValue], "super-secret-value")).toEqual([]);
  });
});

describe("workflow rename and duplicate", () => {
  it("renames with validation and a new timestamp", () => {
    const workflow = storedWorkflow();
    const renamed = renameWorkflow(workflow, "  New name  ", "2026-02-01T00:00:00.000Z");
    expect(renamed.name).toBe("New name");
    expect(renamed.updatedAt).toBe("2026-02-01T00:00:00.000Z");
    expect(() => renameWorkflow(workflow, "   ")).toThrow(/empty/);
    expect(() => renameWorkflow(workflow, "x".repeat(121))).toThrow(/long/);
  });

  it("duplicates as an independent workflow without import provenance", () => {
    const original = storedWorkflow({
      sourceShareId: "share-1",
      sourceVersionId: "version-1",
      sharedBy: "Alice",
      importedAt: "2026-01-01T12:00:00.000Z",
    });
    const copy = duplicateWorkflow(original, "copy-id", "2026-02-01T00:00:00.000Z");
    expect(copy.id).toBe("copy-id");
    expect(copy.name).toBe("Example login flow (copy)");
    expect(copy.sourceShareId).toBeUndefined();
    expect(copy.sharedBy).toBeUndefined();
    expect(copy.importedAt).toBeUndefined();
    expect(copy.actions).toHaveLength(original.actions.length);
    expect(copy.actions).not.toBe(original.actions);

    (copy.actions[0] as { pageTitle: string }).pageTitle = "mutated";
    expect(original.actions[0]?.pageTitle).not.toBe("mutated");
  });
});

describe("workflow export/import", () => {
  it("round-trips a workflow through the versioned export format", () => {
    const workflow = storedWorkflow();
    const exported = createWorkflowExport(workflow, "2026-02-01T00:00:00.000Z");
    expect(exported).toMatchObject({
      format: "trace-workflow-export",
      formatVersion: 1,
      exportedAt: "2026-02-01T00:00:00.000Z",
      workflow: { id: workflow.id, name: workflow.name },
    });

    const text = serializeWorkflowExport(exported);
    const parsed = parseWorkflowExport(JSON.parse(text));
    expect(parsed.ok).toBe(true);

    if (parsed.ok) {
      const imported = workflowFromExport(parsed.data, {
        newId: "new-id",
        now: "2026-03-01T00:00:00.000Z",
      });
      expect(imported).toMatchObject({
        id: "new-id",
        name: workflow.name,
        websiteOrigin: workflow.websiteOrigin,
        importedAt: "2026-03-01T00:00:00.000Z",
        requiresReplayConfirmation: true,
      });
      expect(imported.actions).toHaveLength(workflow.actions.length);
    }
  });

  it("rejects unknown fields and wrong formats", () => {
    const exported = createWorkflowExport(storedWorkflow());
    expect(parseWorkflowExport({ ...exported, extra: true }).ok).toBe(false);
    expect(parseWorkflowExport({ ...exported, format: "something-else" }).ok).toBe(false);
    expect(parseWorkflowExport(null).ok).toBe(false);
  });

  it("rejects credential-like keys and unsafe actions", () => {
    const exported = createWorkflowExport(storedWorkflow());
    expect(parseWorkflowExport({ ...exported, cookies: "session=1" }).ok).toBe(false);

    const tampered = structuredClone(exported) as Record<string, any>;
    tampered.workflow.actions[0].type = "eval_js";
    expect(parseWorkflowExport(tampered).ok).toBe(false);

    const scriptUrl = structuredClone(exported) as Record<string, any>;
    scriptUrl.workflow.actions[0].url = "javascript:alert(1)";
    expect(parseWorkflowExport(scriptUrl).ok).toBe(false);
  });

  it("generates safe export filenames", () => {
    expect(exportFilename("Checkout / login: flow")).toBe("Checkout-login-flow.trace.json");
    expect(exportFilename("***")).toBe("trace-workflow.trace.json");
  });
});

describe("local persistence (browser restart)", () => {
  it("keeps renamed and duplicated workflows after reopening the database", async () => {
    const factory = new IDBFactory();
    const store = new IndexedDbWorkflowStore(factory);
    const original = storedWorkflow();
    await store.save(original);
    await store.save(renameWorkflow(original, "Renamed workflow"));
    await store.save(duplicateWorkflow(original, "copy-id"));

    // A new store instance is what a restarted browser gets.
    const reopened = new IndexedDbWorkflowStore(factory);
    const names = (await reopened.list()).map((workflow) => workflow.name).sort();
    expect(names).toEqual(["Example login flow (copy)", "Renamed workflow"]);
  });
});
