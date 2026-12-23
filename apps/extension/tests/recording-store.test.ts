import { IDBFactory } from "fake-indexeddb";
import { describe, expect, it } from "vitest";
import {
  IndexedDbRecordingStore,
  type RecordingSession,
} from "../src/lib/db";
import { clickAction, inputAction } from "./support/workflow-fixture";

function session(id = "session-1"): RecordingSession {
  return {
    id,
    name: "Login recording",
    websiteOrigin: "https://example.com",
    startUrl: "https://example.com/login",
    startedAt: "2026-01-01T12:00:00.000Z",
    updatedAt: "2026-01-01T12:00:00.000Z",
    status: "recording",
    actionCount: 0,
  };
}

function setup() {
  const factory = new IDBFactory();
  const store = new IndexedDbRecordingStore(
    factory,
    () => new Date("2026-01-01T12:00:05.000Z"),
  );
  return { factory, store };
}

describe("IndexedDbRecordingStore", () => {
  it("appends actions incrementally with server-assigned sequences", async () => {
    const { store } = setup();
    await store.createSession(session());

    const first = await store.appendAction("session-1", clickAction(1));
    const second = await store.appendAction("session-1", clickAction(2));

    expect(first.sequence).toBe(1);
    expect(second.sequence).toBe(2);
    expect((await store.getSession("session-1"))?.actionCount).toBe(2);
    const actions = await store.listActions("session-1");
    expect(actions.map((action) => action.sequence)).toEqual([1, 2]);
  });

  it("serializes concurrent appends so counts cannot race", async () => {
    const { store } = setup();
    await store.createSession(session());
    await Promise.all([
      store.appendAction("session-1", clickAction(1)),
      store.appendAction("session-1", clickAction(2)),
    ]);
    expect((await store.getSession("session-1"))?.actionCount).toBe(2);
    expect((await store.listActions("session-1")).map((action) => action.sequence)).toEqual([
      1, 2,
    ]);
  });

  it("rejects duplicate action ids without corrupting the count", async () => {
    const { store } = setup();
    await store.createSession(session());
    await store.appendAction("session-1", clickAction(1));
    await expect(
      store.appendAction("session-1", clickAction(1)),
    ).rejects.toBeTruthy();
    expect((await store.getSession("session-1"))?.actionCount).toBe(1);
  });

  it("updates a recorded action in place for approved values", async () => {
    const { store } = setup();
    await store.createSession(session());
    const persisted = await store.appendAction("session-1", inputAction(1));
    await store.updateAction("session-1", persisted.id, (action) => {
      if (action.type !== "input") throw new Error("expected input");
      return {
        ...action,
        value: "alice@example.com",
        valueIncluded: true,
        userApproved: true,
        redacted: false,
      };
    });
    const [action] = await store.listActions("session-1");
    expect(action).toMatchObject({
      type: "input",
      value: "alice@example.com",
      valueIncluded: true,
      userApproved: true,
    });
  });

  it("rejects updates to actions from another recording", async () => {
    const { store } = setup();
    await store.createSession(session("a"));
    await store.createSession(session("b"));
    const persisted = await store.appendAction("a", clickAction(1));
    await expect(
      store.updateAction("b", persisted.id, (action) => action),
    ).rejects.toThrow(/not found/);
  });

  it("persists across store instances and isolates separate factories", async () => {
    const { factory, store } = setup();
    await store.createSession(session());
    await store.appendAction("session-1", clickAction(1));

    const reopened = new IndexedDbRecordingStore(factory);
    expect((await reopened.getSession("session-1"))?.actionCount).toBe(1);

    const other = new IndexedDbRecordingStore(new IDBFactory());
    expect(await other.getSession("session-1")).toBeUndefined();
  });

  it("deletes a session together with its actions", async () => {
    const { store } = setup();
    await store.createSession(session());
    await store.appendAction("session-1", clickAction(1));
    await store.deleteSession("session-1");
    expect(await store.getSession("session-1")).toBeUndefined();
    expect(await store.listActions("session-1")).toEqual([]);
  });

  it("updates session status and recovery metadata", async () => {
    const { store } = setup();
    await store.createSession(session());
    const updated = await store.setStatus("session-1", "paused", {
      recovered: true,
      lastError: "Browser restarted during recording",
    });
    expect(updated).toMatchObject({
      status: "paused",
      recovered: true,
      lastError: "Browser restarted during recording",
    });
  });
});
