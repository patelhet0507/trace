import { IDBFactory } from "fake-indexeddb";
import { describe, expect, it, vi } from "vitest";
import type { WorkflowAction } from "@trace/workflow-schema";
import {
  IndexedDbWorkflowStore,
  type ReplayReportStore,
  type StoredWorkflow,
} from "../src/lib/db";
import { ReplayService, REPLAY_STATE_KEY } from "../src/replay/service";
import type { ReplayState } from "../src/replay/types";
import { MemoryStorageArea } from "./support/memory-storage";
import { clickAction, inputAction } from "./support/workflow-fixture";

const WORKFLOW_ID = "123e4567-e89b-42d3-a456-426614174010";

function storedWorkflow(actions: WorkflowAction[]): StoredWorkflow {
  return {
    id: WORKFLOW_ID,
    name: "Replay fixture",
    websiteOrigin: "https://example.com",
    schemaVersion: "1.0",
    createdAt: "2026-01-01T12:00:00.000Z",
    updatedAt: "2026-01-01T12:00:00.000Z",
    requiresReplayConfirmation: true,
    actions,
  };
}

function navigationAction(sequence: number, toUrl: string): WorkflowAction {
  return {
    ...clickAction(sequence),
    id: `act_nav_${String(sequence).padStart(4, "0")}`,
    type: "navigation",
    toUrl,
    locators: [],
  } as WorkflowAction;
}

function spaRouteAction(sequence: number, toUrl: string): WorkflowAction {
  return {
    ...clickAction(sequence),
    id: `act_spa_${String(sequence).padStart(4, "0")}`,
    type: "spa_route",
    toUrl,
    locators: [],
  } as WorkflowAction;
}

async function until(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error("condition was not met");
}

function setup(options: {
  actions?: WorkflowAction[];
  maxAutomaticAttempts?: number;
  stepTimeoutMs?: number;
} = {}) {
  let now = Date.parse("2026-01-01T12:00:00.000Z");
  let counter = 0;
  const factory = new IDBFactory();
  const storage = new MemoryStorageArea();
  const workflowStore = new IndexedDbWorkflowStore(factory);
  const sendToTab = vi.fn(
    async (_tabId: number, _message: unknown): Promise<unknown> => ({
      status: "succeeded",
      message: "ok",
      confidence: 90,
      strategy: "testid",
      viewport: { width: 900, height: 700 },
    }),
  );
  const injectContentScript = vi.fn(async (_tabId: number) => undefined);
  const getTab = vi.fn(
    async (
      _tabId: number,
    ): Promise<{ url?: string; status?: string; title?: string }> => ({
      url: "https://example.com/start",
      status: "complete",
      title: "Start",
    }),
  );
  const updateTab = vi.fn(async (_tabId: number, _url: string) => undefined);
  const waitForNavigation = vi.fn(
    async (_tabId: number, expectedUrl: string | null) => ({
      url: expectedUrl ?? "https://example.com/next",
      title: "Next",
    }),
  );
  const delay = vi.fn(async (_ms: number) => undefined);
  const reports = new Map<string, ReplayState>();
  const reportStore: ReplayReportStore = {
    save: async (report) => {
      reports.set(report.id, structuredClone(report));
    },
    get: async (id) => reports.get(id),
    list: async (limit = 20) =>
      [...reports.values()]
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, limit),
    delete: async (id) => {
      reports.delete(id);
    },
  };
  const service = new ReplayService({
    sessionStorage: storage,
    workflowStore,
    reportStore,
    sendToTab,
    injectContentScript,
    getTab,
    updateTab,
    waitForNavigation,
    delay,
    now: () => now,
    makeId: () => `replay-${++counter}`,
    stepTimeoutMs: options.stepTimeoutMs ?? 200,
    navigationTimeoutMs: 200,
    navigationSettleMs: 0,
    baseStepDelayMs: 0,
    maxAutomaticAttempts: options.maxAutomaticAttempts ?? 2,
  });
  const ready = workflowStore.save(
    storedWorkflow(options.actions ?? [clickAction(1), clickAction(2)]),
  );
  return {
    ready,
    service,
    storage,
    reports,
    workflowStore,
    sendToTab,
    injectContentScript,
    getTab,
    updateTab,
    waitForNavigation,
    delay,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe("ReplayService", () => {
  it("runs a workflow to completion", async () => {
    const env = setup();
    await env.ready;
    await env.service.start(WORKFLOW_ID, 1);
    await env.service.whenIdle();

    const state = (await env.service.getStatus()).replay;
    expect(state?.status).toBe("completed");
    expect(state?.results.map((result) => result.status)).toEqual([
      "succeeded",
      "succeeded",
    ]);
    expect(env.sendToTab).toHaveBeenCalledTimes(2);
    expect(env.injectContentScript).toHaveBeenCalledWith(1);
  });

  it("persists a detailed report with viewport, strategy and timing", async () => {
    const env = setup({ actions: [clickAction(1)] });
    await env.ready;
    await env.service.start(WORKFLOW_ID, 1);
    await env.service.whenIdle();

    const state = (await env.service.getStatus()).replay!;
    const report = env.reports.get(state.id)!;
    expect(report).toMatchObject({
      status: "completed",
      workflowOrigin: "https://example.com",
      recordedViewport: { width: 1280, height: 720 },
    });
    expect(report.results[0]).toMatchObject({
      status: "succeeded",
      strategy: "testid",
      confidence: 90,
      viewport: { width: 900, height: 700 },
    });
    expect(report.results[0]!.finishedAt).toBeGreaterThanOrEqual(
      report.results[0]!.startedAt,
    );
  });

  it("refuses to start outside the workflow's recorded domain", async () => {
    const env = setup();
    await env.ready;
    env.getTab.mockResolvedValue({
      url: "https://evil.example/",
      status: "complete",
    });
    await expect(env.service.start(WORKFLOW_ID, 1)).rejects.toThrow(/example\.com/);
    expect(env.sendToTab).not.toHaveBeenCalled();
    expect(env.injectContentScript).not.toHaveBeenCalled();
  });

  it("refuses a step after the tab leaves the recorded origin", async () => {
    const env = setup({ actions: [clickAction(1)] });
    await env.ready;
    env.getTab
      .mockResolvedValueOnce({
        url: "https://example.com/start",
        status: "complete",
      })
      .mockResolvedValue({ url: "https://evil.example/", status: "complete" });
    await env.service.start(WORKFLOW_ID, 1);
    await env.service.whenIdle();

    const state = (await env.service.getStatus()).replay;
    expect(state?.status).toBe("failed");
    expect(state?.lastError?.errorCode).toBe("origin_mismatch");
    expect(env.sendToTab).not.toHaveBeenCalled();
  });

  it("stops on an ambiguous target without clicking or retrying it", async () => {
    const env = setup({ actions: [clickAction(1)] });
    await env.ready;
    env.sendToTab.mockResolvedValue({
      status: "failed",
      errorCode: "ambiguous",
      message: "Multiple elements match with similar confidence.",
      confidence: 72,
      candidates: [
        {
          strategy: "role_name",
          descriptor: 'button "Delete"',
          matches: 2,
          score: 72,
          visible: true,
          enabled: true,
        },
      ],
    });
    await env.service.start(WORKFLOW_ID, 1);
    await env.service.whenIdle();

    const state = (await env.service.getStatus()).replay;
    expect(state?.status).toBe("failed");
    expect(state?.lastError).toMatchObject({
      errorCode: "ambiguous",
      confidence: 72,
    });
    expect(state?.lastError?.candidates?.[0]).toMatchObject({
      strategy: "role_name",
      matches: 2,
    });
    expect(env.sendToTab).toHaveBeenCalledTimes(1);
    const report = env.reports.get(state!.id)!;
    expect(report.status).toBe("failed");
    expect(report.lastError).toMatchObject({ errorCode: "ambiguous", attempts: 1 });
  });

  it("automatically retries transient not-found failures", async () => {
    const env = setup({ actions: [clickAction(1)] });
    await env.ready;
    env.sendToTab
      .mockResolvedValueOnce({
        status: "failed",
        errorCode: "not_found",
        message: "Element not found yet.",
      })
      .mockResolvedValueOnce({ status: "succeeded", message: "found" });
    await env.service.start(WORKFLOW_ID, 1);
    await env.service.whenIdle();

    const state = (await env.service.getStatus()).replay;
    expect(state?.status).toBe("completed");
    expect(state?.results[0]?.attempts).toBe(2);
    expect(env.sendToTab).toHaveBeenCalledTimes(2);
  });

  it("keeps the replay paused if the user pauses during a step", async () => {
    const env = setup({ actions: [clickAction(1), clickAction(2)] });
    await env.ready;
    let resolveStep!: (value: unknown) => void;
    env.sendToTab.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveStep = resolve;
        }),
    );
    await env.service.start(WORKFLOW_ID, 1);
    await until(() => env.sendToTab.mock.calls.length === 1);
    await env.service.pause();
    resolveStep({ status: "succeeded", message: "ok" });
    await env.service.whenIdle();

    const state = (await env.service.getStatus()).replay;
    expect(state?.status).toBe("paused");
    expect(state?.pauseReason).toBe("user");
    expect(state?.currentIndex).toBe(1);
    expect(state?.results[0]?.status).toBe("succeeded");
  });

  it("supports step-by-step execution, skip and restart", async () => {
    const env = setup({
      actions: [clickAction(1), clickAction(2), clickAction(3)],
    });
    await env.ready;
    await env.service.start(WORKFLOW_ID, 1, { stepByStep: true });
    await env.service.whenIdle();
    let state = (await env.service.getStatus()).replay;
    expect(state).toMatchObject({ status: "paused", pauseReason: "step_mode", currentIndex: 1 });

    await env.service.nextStep();
    await env.service.whenIdle();
    state = (await env.service.getStatus()).replay;
    expect(state?.currentIndex).toBe(2);

    await env.service.skip();
    state = (await env.service.getStatus()).replay;
    expect(state?.results[2]?.status).toBe("skipped");
    expect(state?.currentIndex).toBe(3);

    await env.service.restart();
    await env.service.whenIdle();
    state = (await env.service.getStatus()).replay;
    // Step mode is preserved, so restart executes one step and pauses again.
    expect(state?.status).toBe("paused");
    expect(state?.currentIndex).toBe(1);
    expect(state?.results[0]?.status).toBe("succeeded");
  });

  it("retries a failed step on demand", async () => {
    const env = setup({ actions: [clickAction(1)], maxAutomaticAttempts: 1 });
    await env.ready;
    env.sendToTab
      .mockResolvedValueOnce({
        status: "failed",
        errorCode: "ambiguous",
        message: "ambiguous",
      })
      .mockResolvedValueOnce({ status: "succeeded", message: "ok" });
    await env.service.start(WORKFLOW_ID, 1);
    await env.service.whenIdle();
    expect((await env.service.getStatus()).replay?.status).toBe("failed");

    await env.service.retry();
    await env.service.whenIdle();
    const state = (await env.service.getStatus()).replay;
    expect(state?.status).toBe("completed");
    expect(state?.results).toHaveLength(1);
    expect(state?.results[0]?.status).toBe("succeeded");
  });

  it("performs document navigation steps and reinjects the content script", async () => {
    const target = "https://example.com/target";
    const env = setup({
      actions: [navigationAction(1, target), clickAction(2)],
    });
    await env.ready;
    env.getTab
      .mockResolvedValueOnce({ url: "https://example.com/start", status: "complete" })
      .mockResolvedValueOnce({ url: "https://example.com/start", status: "complete" })
      .mockResolvedValueOnce({ url: "https://example.com/start", status: "complete" })
      .mockResolvedValue({ url: target, status: "complete" });
    await env.service.start(WORKFLOW_ID, 1);
    await env.service.whenIdle();

    const state = (await env.service.getStatus()).replay;
    expect(state?.status).toBe("completed");
    expect(env.updateTab).toHaveBeenCalledWith(1, target);
    expect(env.waitForNavigation).toHaveBeenCalledWith(1, target, 200);
    // Once at start, once after navigation.
    expect(env.injectContentScript).toHaveBeenCalledTimes(2);
  });

  it("treats a navigation step as a wait when already on the target URL", async () => {
    const target = "https://example.com/target";
    const env = setup({ actions: [navigationAction(1, target)] });
    await env.ready;
    env.getTab.mockResolvedValue({ url: target, status: "complete" });
    await env.service.start(WORKFLOW_ID, 1);
    await env.service.whenIdle();

    expect(env.updateTab).not.toHaveBeenCalled();
    expect((await env.service.getStatus()).replay?.status).toBe("completed");
  });

  it("replays SPA route steps as reliable document navigation", async () => {
    const target = "https://example.com/dashboard";
    const env = setup({ actions: [spaRouteAction(1, target)] });
    await env.ready;
    env.getTab
      .mockResolvedValueOnce({ url: "https://example.com/start", status: "complete" })
      .mockResolvedValueOnce({ url: "https://example.com/start", status: "complete" })
      .mockResolvedValueOnce({ url: "https://example.com/start", status: "complete" })
      .mockResolvedValue({ url: target, status: "complete" });
    await env.service.start(WORKFLOW_ID, 1);
    await env.service.whenIdle();

    expect(env.updateTab).toHaveBeenCalledWith(1, target);
    expect(env.waitForNavigation).toHaveBeenCalledWith(1, target, 200);
    expect((await env.service.getStatus()).replay?.status).toBe("completed");
  });

  it("recovers when navigation redirects within the same origin", async () => {
    const target = "https://example.com/recorded";
    const redirected = "https://example.com/redirected";
    const env = setup({ actions: [navigationAction(1, target)] });
    await env.ready;
    env.waitForNavigation.mockRejectedValueOnce(new Error("navigation_timeout"));
    env.getTab
      .mockResolvedValueOnce({ url: "https://example.com/start", status: "complete" })
      .mockResolvedValueOnce({ url: "https://example.com/start", status: "complete" })
      .mockResolvedValueOnce({ url: "https://example.com/start", status: "complete" })
      .mockResolvedValue({ url: redirected, status: "complete" });
    await env.service.start(WORKFLOW_ID, 1);
    await env.service.whenIdle();

    const state = (await env.service.getStatus()).replay;
    expect(state?.status).toBe("completed");
    expect(state?.results[0]?.message).toContain("redirect");
    expect(env.injectContentScript).toHaveBeenCalledTimes(2);
  });

  it("includes the failing page URL in the report", async () => {
    const env = setup({ actions: [clickAction(1)] });
    await env.ready;
    env.sendToTab.mockResolvedValue({
      status: "failed",
      errorCode: "ambiguous",
      message: "Multiple elements matched.",
    });
    env.getTab.mockResolvedValue({
      url: "https://example.com/checkout?step=2",
      status: "complete",
    });
    await env.service.start(WORKFLOW_ID, 1);
    await env.service.whenIdle();

    const state = (await env.service.getStatus()).replay;
    expect(state?.lastError).toMatchObject({
      errorCode: "ambiguous",
      pageUrl: "https://example.com/checkout?step=2",
    });
  });

  it("detects a click-triggered navigation and waits for load", async () => {
    const env = setup({ actions: [clickAction(1)] });
    await env.ready;
    env.getTab
      .mockResolvedValueOnce({ url: "https://example.com/start", status: "complete" })
      .mockResolvedValueOnce({ url: "https://example.com/start", status: "complete" })
      .mockResolvedValueOnce({ url: "https://example.com/start", status: "complete" })
      .mockResolvedValue({ url: "https://example.com/next", status: "complete" });
    await env.service.start(WORKFLOW_ID, 1);
    await env.service.whenIdle();

    expect(env.waitForNavigation).toHaveBeenCalled();
    const state = (await env.service.getStatus()).replay;
    expect(state?.status).toBe("completed");
    expect(state?.results[0]?.message).toContain("navigated");
  });

  it("reports step timeouts", async () => {
    const env = setup({
      actions: [clickAction(1)],
      stepTimeoutMs: 20,
      maxAutomaticAttempts: 1,
    });
    await env.ready;
    env.sendToTab.mockImplementation(() => new Promise(() => undefined));
    await env.service.start(WORKFLOW_ID, 1);
    await env.service.whenIdle();

    const state = (await env.service.getStatus()).replay;
    expect(state?.status).toBe("failed");
    expect(state?.lastError?.errorCode).toBe("timeout");
  });

  it("pauses for manual input and resumes by skipping the manual step", async () => {
    const env = setup({ actions: [inputAction(1)] });
    await env.ready;
    env.sendToTab.mockResolvedValue({
      status: "paused",
      errorCode: "needs_user_input",
      message: "Enter this value yourself.",
      confidence: 88,
    });
    await env.service.start(WORKFLOW_ID, 1);
    await env.service.whenIdle();
    let state = (await env.service.getStatus()).replay;
    expect(state).toMatchObject({
      status: "paused",
      pauseReason: "user_input",
      currentIndex: 0,
    });

    await env.service.resume();
    await env.service.whenIdle();
    state = (await env.service.getStatus()).replay;
    expect(state?.status).toBe("completed");
    expect(state?.results[0]?.status).toBe("skipped");
  });

  it("marks a stale running replay as paused after a worker restart", async () => {
    const env = setup({ actions: [clickAction(1)] });
    await env.ready;
    const startedAt = Date.parse("2026-01-01T12:00:00.000Z");
    await env.storage.set({
      [REPLAY_STATE_KEY]: {
        id: "stale-replay",
        tabId: 1,
        workflowId: WORKFLOW_ID,
        workflowName: "Replay fixture",
        status: "running",
        currentIndex: 0,
        totalSteps: 1,
        speed: 1,
        stepMode: false,
        startedAt,
        updatedAt: startedAt,
        epoch: 1,
        results: [],
        attempts: 0,
      },
    });

    await env.service.recoverInterrupted();
    const state = (await env.service.getStatus()).replay;
    expect(state).toMatchObject({
      status: "paused",
      pauseReason: "intervention",
      lastError: { errorCode: "interrupted" },
    });
  });

  it("persists speed changes and rejects unsupported speeds", async () => {
    const env = setup({ actions: [clickAction(1) ] });
    await env.ready;
    await env.service.start(WORKFLOW_ID, 1, { speed: 0.5 });
    await env.service.setSpeed(4);
    expect((await env.service.getStatus()).replay?.speed).toBe(4);
    await expect(env.service.setSpeed(3)).rejects.toThrow(/speed/);
    await env.service.whenIdle();
  });
});
