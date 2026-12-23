import { IDBFactory } from "fake-indexeddb";
import { describe, expect, it, vi } from "vitest";
import type { WorkflowAction } from "@trace/workflow-schema";
import {
  RECORDER_STATE_KEY,
  RecordingService,
  type RecorderState,
} from "../src/background/recording";
import { IndexedDbRecordingStore, IndexedDbWorkflowStore } from "../src/lib/db";
import { INTERNAL_MESSAGES } from "../src/messaging";
import { MemoryStorageArea } from "./support/memory-storage";
import { clickAction, inputAction } from "./support/workflow-fixture";

const SESSION_ID = "123e4567-e89b-42d3-a456-426614174000";

function setup() {
  let now = Date.parse("2026-01-01T12:00:00.000Z");
  const factory = new IDBFactory();
  const storage = new MemoryStorageArea();
  const ids = [SESSION_ID];
  const sendToTab = vi.fn(async (_tabId: number, _message: unknown) => ({ ok: true }));
  const injectContentScript = vi.fn(async (_tabId: number) => undefined);
  const recordingStore = new IndexedDbRecordingStore(factory, () => new Date(now));
  const workflowStore = new IndexedDbWorkflowStore(factory);
  const createService = () =>
    new RecordingService({
      sessionStorage: storage,
      recordingStore,
      workflowStore,
      sendToTab,
      injectContentScript,
      now: () => now,
      makeId: () => ids.shift() ?? crypto.randomUUID(),
      flushTimeoutMs: 50,
    });
  const service = createService();
  const tab = { id: 1, url: "https://example.com/login", title: "Login" };
  return {
    service,
    createService,
    storage,
    recordingStore,
    workflowStore,
    sendToTab,
    injectContentScript,
    tab,
    advance: (ms: number) => {
      now += ms;
    },
    readState: async (): Promise<RecorderState | undefined> => {
      const stored = await storage.get(RECORDER_STATE_KEY);
      return stored[RECORDER_STATE_KEY] as RecorderState | undefined;
    },
  };
}

function sensitiveInput(): WorkflowAction {
  const action = structuredClone(inputAction(2)) as Record<string, any>;
  action.sensitive = true;
  action.valueIncluded = false;
  action.userApproved = false;
  action.redacted = true;
  delete action.value;
  return action as WorkflowAction;
}

describe("RecordingService", () => {
  it("starts a recording session and injects the content script", async () => {
    const { service, tab, injectContentScript, recordingStore } = setup();
    const state = await service.start(tab);
    expect(state).toMatchObject({
      active: true,
      tabId: 1,
      status: "recording",
      actionCount: 0,
    });
    expect(injectContentScript).toHaveBeenCalledWith(1);
    const sessions = await recordingStore.listSessions();
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({
      id: SESSION_ID,
      websiteOrigin: "https://example.com",
      status: "recording",
    });
  });

  it("continues from persisted state after a service-worker restart", async () => {
    const env = setup();
    await env.service.start(env.tab);
    await env.service.handleContentAction(1, clickAction(1));

    // A fresh service instance is what a restarted worker gets.
    const restarted = env.createService();
    expect(await restarted.getStatus()).toMatchObject({
      active: true,
      actionCount: 1,
    });
    expect(await restarted.handleContentAction(1, inputAction(2))).toEqual({
      ok: true,
      actionCount: 2,
    });
  });

  it("rejects unsupported pages and double starts", async () => {
    const { service, tab } = setup();
    await expect(
      service.start({ id: 2, url: "chrome://settings", title: "Settings" }),
    ).rejects.toThrow(/http/);
    await service.start(tab);
    await expect(service.start(tab)).rejects.toThrow(/already in progress/);
  });

  it("persists content actions incrementally with increasing sequences", async () => {
    const { service, tab, recordingStore } = setup();
    await service.start(tab);
    expect(await service.handleContentAction(1, clickAction(1))).toEqual({
      ok: true,
      actionCount: 1,
    });
    expect(await service.handleContentAction(1, inputAction(2))).toEqual({
      ok: true,
      actionCount: 2,
    });
    const actions = await recordingStore.listActions(SESSION_ID);
    expect(actions.map((action) => action.sequence)).toEqual([1, 2]);
    expect((await recordingStore.getSession(SESSION_ID))?.actionCount).toBe(2);
  });

  it("rejects invalid actions and actions from the wrong tab", async () => {
    const { service, tab, recordingStore } = setup();
    await service.start(tab);
    const invalid = { ...clickAction(1), type: "eval_js" } as unknown as WorkflowAction;
    const rejected = await service.handleContentAction(1, invalid);
    expect(rejected).toEqual({
      ok: false,
      error: "This action could not be recorded",
    });
    expect(await recordingStore.listActions(SESSION_ID)).toEqual([]);

    const wrongTab = await service.handleContentAction(2, clickAction(1));
    expect(wrongTab).toMatchObject({ ok: false });
  });

  it("tracks pause and resume time", async () => {
    const { service, tab, advance } = setup();
    await service.start(tab);
    advance(3000);
    const paused = await service.pause();
    expect(paused.status).toBe("paused");
    expect(paused.elapsedMs).toBe(3000);
    advance(5000);
    expect((await service.getStatus()).elapsedMs).toBe(3000);
    const resumed = await service.resume();
    expect(resumed.status).toBe("recording");
    advance(2000);
    expect((await service.getStatus()).elapsedMs).toBe(5000);
  });

  it("blocks actions while paused", async () => {
    const { service, tab } = setup();
    await service.start(tab);
    await service.pause();
    expect(await service.handleContentAction(1, clickAction(1))).toEqual({
      ok: false,
      error: "Recording is paused",
    });
    await service.resume();
    expect(await service.handleContentAction(1, clickAction(1))).toMatchObject({
      ok: true,
      actionCount: 1,
    });
  });

  it("stops, flushes pending content, and saves a workflow", async () => {
    const { service, tab, sendToTab, workflowStore, recordingStore } = setup();
    await service.start(tab);
    await service.handleContentAction(1, clickAction(1));
    await service.handleContentAction(1, inputAction(2));

    const result = await service.stop();
    expect(sendToTab).toHaveBeenCalledWith(1, {
      type: INTERNAL_MESSAGES.flushRecorder,
    });
    expect(result.saved).toBe(true);
    expect(result.workflow).toMatchObject({
      id: SESSION_ID,
      requiresReplayConfirmation: true,
      sourceRecordingId: SESSION_ID,
    });
    expect(result.workflow?.actions.map((action) => action.sequence)).toEqual([1, 2]);
    expect(await workflowStore.list()).toHaveLength(1);
    expect(await recordingStore.listSessions()).toHaveLength(0);
    expect(await service.getStatus()).toMatchObject({ active: false });
  });

  it("processes flushed content actions while stopping (no deadlock)", async () => {
    const env = setup();
    const { service, tab, sendToTab } = env;
    await service.start(tab);
    sendToTab.mockImplementation(async (_tabId, message) => {
      if ((message as { type?: string }).type === INTERNAL_MESSAGES.flushRecorder) {
        // The content script's flushed action must be accepted while stop waits.
        await service.handleContentAction(1, clickAction(3));
      }
      return { ok: true };
    });

    const result = await service.stop();
    expect(result.saved).toBe(true);
    expect(result.workflow?.actions).toHaveLength(1);
  });

  it("stops an empty recording without creating a workflow", async () => {
    const { service, tab, workflowStore, recordingStore } = setup();
    await service.start(tab);
    const result = await service.stop();
    expect(result).toEqual({ saved: false, workflow: null });
    expect(await workflowStore.list()).toEqual([]);
    expect(await recordingStore.listSessions()).toEqual([]);
  });

  it("records a navigation once per new URL", async () => {
    const { service, tab, recordingStore } = setup();
    await service.start(tab);
    const ready = {
      url: "https://example.com/next",
      title: "Next page",
      viewport: { width: 1280, height: 720 },
    };
    await service.handleContentReady(1, ready);
    await service.handleContentReady(1, ready);
    const actions = await recordingStore.listActions(SESSION_ID);
    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({
      type: "navigation",
      toUrl: "https://example.com/next",
      origin: "https://example.com",
      viewport: { width: 1280, height: 720 },
    });
  });

  it("redacts credential-like URL parameters in recorded navigation", async () => {
    const { service, tab, recordingStore } = setup();
    await service.start(tab);
    await service.handleContentReady(1, {
      url: "https://example.com/callback?token=super-secret&page=2",
      title: "Callback",
      viewport: { width: 1280, height: 720 },
    });
    const [action] = await recordingStore.listActions(SESSION_ID);
    expect(action).toMatchObject({ type: "navigation" });
    expect(JSON.stringify(action)).not.toContain("super-secret");
    expect((action as { toUrl?: string }).toUrl).toContain("page=2");
    expect((await service.getStatus()).url).not.toContain("super-secret");
  });

  it("records SPA route changes from tab URL updates without duplicates", async () => {    const { service, tab, recordingStore } = setup();
    await service.start(tab);
    await service.handleContentReady(1, {
      url: tab.url!,
      title: tab.title!,
      viewport: { width: 1280, height: 720 },
    });
    const spaUrl = "https://example.com/app/dashboard";
    await service.handleTabUpdated(
      1,
      { url: spaUrl, title: "Dashboard" },
      { id: 1, url: spaUrl, title: "Dashboard" },
    );
    await service.handleTabUpdated(
      1,
      { url: spaUrl, title: "Dashboard" },
      { id: 1, url: spaUrl, title: "Dashboard" },
    );
    const actions = await recordingStore.listActions(SESSION_ID);
    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({ type: "spa_route", toUrl: spaUrl });
  });

  it("does not retro-record navigation that happened while paused", async () => {
    const { service, tab, recordingStore } = setup();
    await service.start(tab);
    await service.pause();
    const nextUrl = "https://example.com/paused-next";
    await service.handleTabUpdated(
      1,
      { url: nextUrl },
      { id: 1, url: nextUrl, title: "Paused" },
    );
    await service.resume();
    await service.handleContentReady(1, {
      url: nextUrl,
      title: "Paused",
      viewport: { width: 1280, height: 720 },
    });
    expect(await recordingStore.listActions(SESSION_ID)).toEqual([]);
  });

  it("applies an approved ordinary value and refuses sensitive ones", async () => {
    const { service, tab, recordingStore } = setup();
    await service.start(tab);
    await service.handleContentAction(1, inputAction(1));
    const [input] = await recordingStore.listActions(SESSION_ID);
    expect(input).toBeDefined();
    const approved = await service.handleValueDecision(
      1,
      input!.id,
      true,
      "alice@example.com",
    );
    expect(approved).toMatchObject({ ok: true });
    expect((await recordingStore.listActions(SESSION_ID))[0]).toMatchObject({
      value: "alice@example.com",
      valueIncluded: true,
      userApproved: true,
    });

    await service.handleContentAction(1, sensitiveInput());
    const sensitive = (await recordingStore.listActions(SESSION_ID)).find(
      (action) => action.type === "input" && action.sensitive,
    );
    expect(sensitive).toBeDefined();
    const refused = await service.handleValueDecision(
      1,
      sensitive!.id,
      true,
      "hunter2",
    );
    expect(refused).toEqual({
      ok: false,
      error: "The value could not be approved",
    });
    expect(JSON.stringify(await recordingStore.listActions(SESSION_ID))).not.toContain(
      "hunter2",
    );
  });

  it("pauses a recording when its tab closes", async () => {
    const { service, tab, recordingStore } = setup();
    await service.start(tab);
    await service.handleTabRemoved(1);
    const state = await service.getStatus();
    expect(state).toMatchObject({
      active: true,
      status: "paused",
      lastError: "The recording tab was closed",
    });
    expect((await recordingStore.listSessions())[0]?.status).toBe("paused");
  });

  it("recovers interrupted sessions after a browser restart", async () => {
    const { service, recordingStore, workflowStore } = setup();
    await recordingStore.createSession({
      id: SESSION_ID,
      name: "Interrupted",
      websiteOrigin: "https://example.com",
      startUrl: "https://example.com/login",
      startedAt: "2026-01-01T12:00:00.000Z",
      updatedAt: "2026-01-01T12:00:00.000Z",
      status: "recording",
      actionCount: 0,
    });
    await recordingStore.appendAction(SESSION_ID, clickAction(1));

    expect(await service.recoverInterrupted()).toBe(1);
    const [session] = await recordingStore.listSessions();
    expect(session).toMatchObject({ status: "paused", recovered: true });
    expect(session?.actionCount).toBe(1);

    const result = await service.finalizeSession(SESSION_ID);
    expect(result.saved).toBe(true);
    expect(await workflowStore.list()).toHaveLength(1);
    expect(await recordingStore.listSessions()).toEqual([]);
  });

  it("discards an active recording and its stored actions", async () => {
    const { service, tab, recordingStore } = setup();
    await service.start(tab);
    await service.handleContentAction(1, clickAction(1));
    const state = await service.getStatus();
    await service.discard(state.recordingId!);
    expect(await recordingStore.listSessions()).toEqual([]);
    expect(await service.getStatus()).toMatchObject({ active: false });
  });

  it("enforces the action limit from persisted session state", async () => {
    const { service, tab, storage, readState } = setup();
    await service.start(tab);
    const state = await readState();
    await storage.set({
      [RECORDER_STATE_KEY]: { ...state, actionCount: 500 },
    });
    expect(await service.handleContentAction(1, clickAction(1))).toEqual({
      ok: false,
      error: "This recording reached the 500 action limit",
    });
  });
});
