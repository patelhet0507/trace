import { IDBFactory } from "fake-indexeddb";
import { describe, expect, it } from "vitest";
import { IndexedDbReplayReportStore } from "../src/lib/db";
import type { ReplayState } from "../src/replay/types";

function report(
  id: string,
  updatedAt: number,
  status: ReplayState["status"] = "completed",
): ReplayState {
  return {
    id,
    tabId: 1,
    workflowId: "wf-1",
    workflowName: `Workflow ${id}`,
    workflowOrigin: "https://example.com",
    status,
    currentIndex: 1,
    totalSteps: 2,
    speed: 1,
    stepMode: false,
    startedAt: updatedAt - 1000,
    updatedAt,
    epoch: 1,
    results: [],
    attempts: 0,
    recordedViewport: { width: 1280, height: 720 },
  };
}

describe("IndexedDbReplayReportStore", () => {
  it("persists reports across store instances", async () => {
    const factory = new IDBFactory();
    const store = new IndexedDbReplayReportStore(factory);
    await store.save(report("a", 1));
    await store.save(report("b", 2));

    const reopened = new IndexedDbReplayReportStore(factory);
    expect((await reopened.list()).map((item) => item.id)).toEqual(["b", "a"]);
    expect(await reopened.get("a")).toMatchObject({ workflowName: "Workflow a" });

    await reopened.delete("a");
    expect((await store.list()).map((item) => item.id)).toEqual(["b"]);

    const other = new IndexedDbReplayReportStore(new IDBFactory());
    expect(await other.list()).toEqual([]);
  });

  it("keeps failure details in the durable report", async () => {
    const factory = new IDBFactory();
    const store = new IndexedDbReplayReportStore(factory);
    const failed = report("failed", 3, "failed");
    failed.lastError = {
      index: 0,
      actionId: "act_1",
      actionType: "click",
      errorCode: "ambiguous",
      message: "Multiple elements matched",
      confidence: 70,
      strategy: "role_name",
      attempts: 1,
    };
    await store.save(failed);
    expect((await store.get("failed"))?.lastError).toMatchObject({
      errorCode: "ambiguous",
      confidence: 70,
    });
  });
});
