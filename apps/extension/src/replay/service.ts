import type { WorkflowAction } from "@trace/workflow-schema";
import type { WorkflowStore, ReplayReportStore } from "../lib/db";
import type { StorageAreaLike } from "../lib/storage";
import { sanitizeRecordedUrl } from "../lib/url";
import { INTERNAL_MESSAGES } from "../messaging";
import type { ReplayErrorCode, ReplayStepResult } from "./executor";
import type {
  ReplayCandidate,
  ReplayFailureReport,
  ReplayPauseReason,
  ReplayRunStatus,
  ReplayState,
  ReplayStatusResponse,
  ReplayStepRecord,
} from "./types";
import { REPLAY_SPEEDS } from "./types";

export { REPLAY_SPEEDS } from "./types";

export const REPLAY_STATE_KEY = "trace_replay_state_v1";

export interface ReplayTabInfo {
  url?: string;
  status?: string;
  title?: string;
}

export interface NavigationTarget {
  url: string;
  title: string;
}

export interface ReplayServiceDeps {
  sessionStorage: StorageAreaLike;
  workflowStore: WorkflowStore;
  reportStore: ReplayReportStore;
  sendToTab: (tabId: number, message: unknown) => Promise<unknown>;
  injectContentScript: (tabId: number) => Promise<void>;
  getTab: (tabId: number) => Promise<ReplayTabInfo>;
  updateTab: (tabId: number, url: string) => Promise<void>;
  waitForNavigation: (
    tabId: number,
    expectedUrl: string | null,
    timeoutMs: number,
  ) => Promise<NavigationTarget>;
  delay: (ms: number) => Promise<void>;
  now?: () => number;
  makeId?: () => string;
  stepTimeoutMs?: number;
  navigationTimeoutMs?: number;
  navigationSettleMs?: number;
  baseStepDelayMs?: number;
  maxAutomaticAttempts?: number;
}

export interface StartReplayOptions {
  speed?: number;
  stepByStep?: boolean;
}

export class ReplayError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReplayError";
  }
}

class ReplayTimeoutError extends Error {}

const REPLAY_STATUSES = new Set<ReplayRunStatus>([
  "running",
  "paused",
  "completed",
  "failed",
  "stopped",
]);

const TERMINAL_STATUSES = new Set<ReplayRunStatus>([
  "completed",
  "failed",
  "stopped",
]);

const RETRYABLE_CODES = new Set<string>(["not_found", "not_visible", "timeout"]);

function normalizeSpeed(value: unknown): number {
  return typeof value === "number" && (REPLAY_SPEEDS as readonly number[]).includes(value)
    ? value
    : 1;
}

function isViewport(value: unknown): value is { width: number; height: number } {
  if (!value || typeof value !== "object") return false;
  const viewport = value as { width?: unknown; height?: unknown };
  return (
    typeof viewport.width === "number" &&
    typeof viewport.height === "number" &&
    Number.isInteger(viewport.width) &&
    Number.isInteger(viewport.height) &&
    viewport.width >= 1 &&
    viewport.width <= 20_000 &&
    viewport.height >= 1 &&
    viewport.height <= 20_000
  );
}

function originOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

interface StepRun {
  outcome: ReplayStepResult;
  attempts: number;
  startedAt: number;
  finishedAt: number;
}

function sanitizeCandidates(value: unknown): ReplayCandidate[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const candidates: ReplayCandidate[] = [];
  for (const item of value.slice(0, 6)) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    if (typeof record.strategy !== "string") continue;
    const strategy = record.strategy;
    if (
      ![
        "testid",
        "id",
        "role_name",
        "attribute",
        "text_parent",
        "css_path",
        "visual",
      ].includes(strategy)
    ) {
      continue;
    }
    candidates.push({
      strategy: strategy as ReplayCandidate["strategy"],
      descriptor:
        typeof record.descriptor === "string" ? record.descriptor.slice(0, 120) : "",
      matches: typeof record.matches === "number" ? Math.round(record.matches) : 0,
      score: typeof record.score === "number" ? Math.round(record.score) : 0,
      visible: record.visible === true,
      enabled: record.enabled === true,
    });
  }
  return candidates.length > 0 ? candidates : undefined;
}

function parseStepResult(raw: unknown): ReplayStepResult {
  if (!raw || typeof raw !== "object") {
    return {
      status: "failed",
      errorCode: "content_unresponsive",
      message: "The page returned an invalid replay response.",
    };
  }
  const record = raw as Record<string, unknown>;
  const status =
    record.status === "succeeded" || record.status === "paused"
      ? record.status
      : "failed";
  const message =
    typeof record.message === "string"
      ? record.message.slice(0, 500)
      : "The replay step failed.";
  const errorCode =
    typeof record.errorCode === "string"
      ? (record.errorCode.slice(0, 40) as ReplayErrorCode)
      : undefined;
  const confidence =
    typeof record.confidence === "number"
      ? Math.max(0, Math.min(100, record.confidence))
      : undefined;
  const strategy =
    typeof record.strategy === "string" ? record.strategy.slice(0, 40) : undefined;
  const candidates = sanitizeCandidates(record.candidates);
  const viewport = isViewport(record.viewport) ? record.viewport : undefined;
  return {
    status,
    message,
    ...(errorCode ? { errorCode } : {}),
    ...(confidence !== undefined ? { confidence } : {}),
    ...(strategy ? { strategy } : {}),
    ...(candidates ? { candidates } : {}),
    ...(viewport ? { viewport } : {}),
  };
}

/**
 * Persisted replay state machine.
 *
 * The service owns one replay at a time. It executes one step at a time outside
 * the mutation queue (so pause/skip/stop stay responsive), commits results back
 * under the queue, and uses an epoch to discard results from superseded runs.
 */
export class ReplayService {
  private readonly deps: ReplayServiceDeps;
  private readonly now: () => number;
  private readonly makeId: () => string;
  private queue: Promise<unknown> = Promise.resolve();
  private loopPromise: Promise<void> | null = null;
  private wakeRequested = false;
  private readonly actionCache = new Map<string, WorkflowAction[]>();

  constructor(deps: ReplayServiceDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
    this.makeId = deps.makeId ?? (() => crypto.randomUUID());
  }

  // ---------------------------------------------------------------- plumbing

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.queue.then(operation, operation);
    this.queue = next.catch(() => undefined);
    return next;
  }

  private async readState(): Promise<ReplayState | null> {
    const stored = await this.deps.sessionStorage.get(REPLAY_STATE_KEY);
    const raw = stored[REPLAY_STATE_KEY];
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const record = raw as Partial<ReplayState>;
    if (
      typeof record.id !== "string" ||
      typeof record.tabId !== "number" ||
      typeof record.workflowId !== "string" ||
      !REPLAY_STATUSES.has(record.status as ReplayRunStatus) ||
      typeof record.currentIndex !== "number" ||
      typeof record.totalSteps !== "number"
    ) {
      return null;
    }
    return {
      id: record.id,
      tabId: record.tabId,
      workflowId: record.workflowId,
      workflowName:
        typeof record.workflowName === "string" ? record.workflowName : "Workflow",
      workflowOrigin:
        typeof record.workflowOrigin === "string" ? record.workflowOrigin : "",
      status: record.status as ReplayRunStatus,
      currentIndex: Math.max(0, record.currentIndex),
      totalSteps: Math.max(0, record.totalSteps),
      speed: normalizeSpeed(record.speed),
      stepMode: record.stepMode === true,
      startedAt: typeof record.startedAt === "number" ? record.startedAt : this.now(),
      updatedAt: typeof record.updatedAt === "number" ? record.updatedAt : this.now(),
      epoch: typeof record.epoch === "number" ? record.epoch : 1,
      ...(record.pauseReason ? { pauseReason: record.pauseReason as ReplayPauseReason } : {}),
      ...(record.lastError &&
      typeof record.lastError === "object" &&
      typeof (record.lastError as ReplayFailureReport).message === "string"
        ? { lastError: record.lastError as ReplayFailureReport }
        : {}),
      results: Array.isArray(record.results)
        ? (record.results as ReplayStepRecord[]).filter(
            (item) =>
              item &&
              typeof item.index === "number" &&
              (item.status === "succeeded" ||
                item.status === "failed" ||
                item.status === "skipped"),
          )
        : [],
      attempts: typeof record.attempts === "number" ? record.attempts : 0,
      ...(isViewport(record.recordedViewport)
        ? { recordedViewport: record.recordedViewport }
        : {}),
    };
  }

  private async writeState(state: ReplayState | null): Promise<void> {
    if (state) {
      await this.deps.sessionStorage.set({ [REPLAY_STATE_KEY]: state });
      try {
        // Durable report: survives popup close, worker suspension and restart.
        await this.deps.reportStore.save(structuredClone(state));
      } catch {
        // Reporting must never break the replay itself.
      }
    } else {
      await this.deps.sessionStorage.remove(REPLAY_STATE_KEY);
    }
  }

  private async loadActions(workflowId: string): Promise<WorkflowAction[]> {
    const cached = this.actionCache.get(workflowId);
    if (cached) return cached;
    const workflow = await this.deps.workflowStore.get(workflowId);
    if (!workflow) throw new ReplayError("Workflow not found");
    this.actionCache.set(workflowId, workflow.actions);
    return workflow.actions;
  }

  async getStatus(): Promise<ReplayStatusResponse> {
    return { replay: await this.readState() };
  }

  whenIdle(): Promise<void> {
    return (async () => {
      while (this.loopPromise) {
        await this.loopPromise;
        await Promise.resolve();
      }
    })();
  }

  /**
   * A running replay in persisted state but no in-memory loop means the
   * service worker was restarted. Never pretend it is still running: pause it
   * for explicit user action. Saved workflows are untouched.
   */
  recoverInterrupted(): Promise<void> {
    return this.serialize(async () => {
      const state = await this.readState();
      if (!state || state.status !== "running") return;
      state.status = "paused";
      state.pauseReason = "intervention";
      state.lastError = {
        index: state.currentIndex,
        actionId: "",
        actionType: "",
        errorCode: "interrupted",
        message:
          "TRACE restarted during this replay. Review the step, then retry, skip or restart.",
        attempts: state.attempts,
      };
      state.updatedAt = this.now();
      await this.writeState(state);
    });
  }

  // ---------------------------------------------------------------- controls

  start(
    workflowId: string,
    tabId: number,
    options: StartReplayOptions = {},
  ): Promise<ReplayStatusResponse> {
    return this.serialize(async () => {
      const existing = await this.readState();
      if (
        existing &&
        (existing.status === "running" || existing.status === "paused")
      ) {
        throw new ReplayError("A replay is already in progress");
      }
      const workflow = await this.deps.workflowStore.get(workflowId);
      if (!workflow) throw new ReplayError("Workflow not found");
      if (workflow.actions.length === 0) throw new ReplayError("Workflow has no actions");
      this.actionCache.set(workflowId, workflow.actions);

      const tab = await this.getTabSafe(tabId);
      const tabOrigin = originOf(tab?.url);
      if (!tabOrigin) throw new ReplayError("TRACE cannot access this tab");
      if (tabOrigin !== workflow.websiteOrigin) {
        throw new ReplayError(
          `Open ${workflow.websiteOrigin} in this tab before replaying this workflow`,
        );
      }

      const state: ReplayState = {
        id: this.makeId(),
        tabId,
        workflowId,
        workflowName: workflow.name,
        workflowOrigin: workflow.websiteOrigin,
        status: "running",
        currentIndex: 0,
        totalSteps: workflow.actions.length,
        speed: normalizeSpeed(options.speed),
        stepMode: options.stepByStep === true,
        startedAt: this.now(),
        updatedAt: this.now(),
        epoch: 1,
        results: [],
        attempts: 0,
        ...(isViewport(workflow.actions[0]?.viewport)
          ? { recordedViewport: workflow.actions[0]?.viewport }
          : {}),
      };
      await this.writeState(state);
      try {
        await this.deps.injectContentScript(tabId);
      } catch {
        await this.writeState(null);
        throw new ReplayError("TRACE cannot replay on this page");
      }
      this.kick();
      return { replay: state };
    });
  }

  pause(): Promise<ReplayStatusResponse> {
    return this.serialize(async () => {
      const state = await this.readState();
      if (!state) throw new ReplayError("No replay is in progress");
      if (state.status === "running") {
        state.status = "paused";
        state.pauseReason = "user";
        state.updatedAt = this.now();
        await this.writeState(state);
      }
      return { replay: state };
    });
  }

  resume(): Promise<ReplayStatusResponse> {
    return this.serialize(() => this.resumeInternal(false));
  }

  nextStep(): Promise<ReplayStatusResponse> {
    return this.serialize(() => this.resumeInternal(true));
  }

  private async resumeInternal(forceStepMode: boolean): Promise<ReplayStatusResponse> {
    const state = await this.readState();
    if (!state) throw new ReplayError("No replay is in progress");
    if (TERMINAL_STATUSES.has(state.status)) {
      throw new ReplayError("This replay has finished");
    }
    if (forceStepMode) state.stepMode = true;
    if (state.status === "paused") {
      if (state.pauseReason === "user_input") {
        this.recordSkipped(state, "Completed manually by the user");
        state.currentIndex += 1;
      }
      state.status = "running";
      delete state.pauseReason;
    } else if (state.status === "failed") {
      state.status = "running";
      delete state.pauseReason;
    }
    state.updatedAt = this.now();
    await this.writeState(state);
    this.kick();
    return { replay: state };
  }

  skip(): Promise<ReplayStatusResponse> {
    return this.serialize(async () => {
      const state = await this.readState();
      if (!state) throw new ReplayError("No replay is in progress");
      if (state.status === "running") {
        throw new ReplayError("Pause the replay before skipping a step");
      }
      if (TERMINAL_STATUSES.has(state.status)) {
        throw new ReplayError("This replay has finished");
      }
      this.recordSkipped(state, "Skipped by the user");
      state.currentIndex += 1;
      state.epoch += 1;
      delete state.lastError;
      state.attempts = 0;
      state.stepMode
        ? ((state.status = "paused"), (state.pauseReason = "step_mode"))
        : ((state.status = "running"), delete state.pauseReason);
      state.updatedAt = this.now();
      await this.writeState(state);
      if (state.status === "running") this.kick();
      return { replay: state };
    });
  }

  retry(): Promise<ReplayStatusResponse> {
    return this.serialize(async () => {
      const state = await this.readState();
      if (!state) throw new ReplayError("No replay is in progress");
      if (state.status !== "failed" && state.pauseReason !== "intervention") {
        throw new ReplayError("There is no failed step to retry");
      }
      state.status = "running";
      state.epoch += 1;
      delete state.pauseReason;
      delete state.lastError;
      state.attempts = 0;
      state.updatedAt = this.now();
      await this.writeState(state);
      this.kick();
      return { replay: state };
    });
  }

  restart(): Promise<ReplayStatusResponse> {
    return this.serialize(async () => {
      const state = await this.readState();
      if (!state) throw new ReplayError("No replay is in progress");
      state.status = "running";
      state.currentIndex = 0;
      state.results = [];
      state.attempts = 0;
      state.epoch += 1;
      state.startedAt = this.now();
      state.updatedAt = this.now();
      delete state.pauseReason;
      delete state.lastError;
      await this.deps.injectContentScript(state.tabId);
      await this.writeState(state);
      this.kick();
      return { replay: state };
    });
  }

  stop(): Promise<ReplayStatusResponse> {
    return this.serialize(async () => {
      const state = await this.readState();
      if (!state) throw new ReplayError("No replay is in progress");
      state.status = "stopped";
      state.updatedAt = this.now();
      delete state.pauseReason;
      await this.writeState(state);
      return { replay: state };
    });
  }

  setSpeed(speed: number): Promise<ReplayStatusResponse> {
    return this.serialize(async () => {
      const state = await this.readState();
      if (!state) throw new ReplayError("No replay is in progress");
      if (!(REPLAY_SPEEDS as readonly number[]).includes(speed)) {
        throw new ReplayError("Unsupported replay speed");
      }
      state.speed = speed;
      state.updatedAt = this.now();
      await this.writeState(state);
      return { replay: state };
    });
  }

  // ---------------------------------------------------------------- loop

  private kick(): void {
    if (this.loopPromise) {
      this.wakeRequested = true;
      return;
    }
    this.wakeRequested = false;
    this.loopPromise = this.loop()
      .catch(() => undefined)
      .finally(() => {
        this.loopPromise = null;
        if (this.wakeRequested) {
          this.wakeRequested = false;
          void this.restartLoopIfRunning();
        }
      });
  }

  private async restartLoopIfRunning(): Promise<void> {
    const state = await this.readState();
    if (state?.status === "running" && !this.loopPromise) this.kick();
  }

  private async loop(): Promise<void> {
    while (true) {
      const state = await this.readState();
      if (!state || state.status !== "running") return;

      let action: WorkflowAction | undefined;
      try {
        const actions = await this.loadActions(state.workflowId);
        action = actions[state.currentIndex];
      } catch {
        await this.failRun(state, "execution_error", "The workflow could not be loaded.");
        return;
      }
      if (!action) {
        await this.complete(state);
        return;
      }

      const epoch = state.epoch;
      const run = await this.runWithRetries(state, action);
      const committed = await this.commitOutcome(state, action, run, epoch);
      if (!committed) {
        const fresh = await this.readState();
        if (!fresh || fresh.status !== "running") return;
      }
      const delayMs = Math.round((this.deps.baseStepDelayMs ?? 350) / Math.max(state.speed, 0.5));
      if (delayMs > 0) await this.deps.delay(delayMs);
    }
  }

  private async runWithRetries(
    state: ReplayState,
    action: WorkflowAction,
  ): Promise<StepRun> {
    const startedAt = this.now();
    const maxAttempts = this.deps.maxAutomaticAttempts ?? 2;
    let attempts = 0;
    let outcome: ReplayStepResult = {
      status: "failed",
      errorCode: "execution_error",
      message: "The step did not run.",
    };
    while (attempts < maxAttempts) {
      attempts += 1;
      outcome = await this.executeOnce(state, action);
      const fresh = await this.readState();
      if (!fresh || fresh.id !== state.id || fresh.epoch !== state.epoch) {
        break;
      }
      if (fresh.status !== "running") break;
      const retryable =
        outcome.status === "failed" &&
        outcome.errorCode !== undefined &&
        RETRYABLE_CODES.has(outcome.errorCode);
      if (!retryable || attempts >= maxAttempts) break;
      await this.deps.delay(Math.round(400 / Math.max(state.speed, 0.5)));
    }
    if (outcome.status !== "succeeded") {
      const tab = await this.getTabSafe(state.tabId);
      if (tab?.url) outcome = { ...outcome, pageUrl: sanitizeRecordedUrl(tab.url) };
    }
    return { outcome, attempts, startedAt, finishedAt: this.now() };
  }

  private async checkActionOrigin(
    state: ReplayState,
    action: WorkflowAction,
  ): Promise<{ ok: true } | { ok: false; message: string }> {
    const tab = await this.getTabSafe(state.tabId);
    const currentOrigin = originOf(tab?.url);
    if (
      action.type === "navigation" &&
      tab?.url &&
      sanitizeRecordedUrl(tab.url) === sanitizeRecordedUrl(action.toUrl)
    ) {
      // Recovery: already on the target URL.
      return { ok: true };
    }
    if (!currentOrigin) {
      return { ok: false, message: "The current tab is unavailable." };
    }
    if (currentOrigin !== action.origin) {
      return {
        ok: false,
        message: `Expected ${action.origin}, but this tab is on ${currentOrigin}. Open the recorded site and retry.`,
      };
    }
    return { ok: true };
  }

  private async executeOnce(
    state: ReplayState,
    action: WorkflowAction,
  ): Promise<ReplayStepResult> {
    const originCheck = await this.checkActionOrigin(state, action);
    if (!originCheck.ok) {
      return {
        status: "failed",
        errorCode: "origin_mismatch",
        message: originCheck.message,
      };
    }

    if (action.type === "navigation" || action.type === "spa_route") {
      // Route steps are replayed as a real document load of the recorded URL:
      // it works across devices and app frameworks, unlike a synthetic
      // pushState that may not re-render the app.
      return this.executeNavigation(state, action.toUrl);
    }

    const before = await this.getTabSafe(state.tabId);
    const outcome = await this.sendStep(state, action);

    if (
      action.type === "click" ||
      action.type === "dblclick" ||
      action.type === "submit" ||
      action.type === "key"
    ) {
      const navigation = await this.settleNavigation(state, before?.url, action);
      if (navigation.error) {
        return {
          status: "failed",
          errorCode: "navigation_failed",
          message: navigation.error,
        };
      }
      if (navigation.navigated) {
        return outcome.status === "succeeded"
          ? { ...outcome, message: `${outcome.message} The page navigated.` }
          : { status: "succeeded", message: "The action navigated to a new page." };
      }
    }

    return outcome;
  }

  private async executeNavigation(
    state: ReplayState,
    toUrl: string,
  ): Promise<ReplayStepResult> {
    const target = sanitizeRecordedUrl(toUrl);
    const current = await this.getTabSafe(state.tabId);
    if (current?.url && sanitizeRecordedUrl(current.url) === target) {
      return { status: "succeeded", message: "Already at the target URL." };
    }
    try {
      await this.deps.updateTab(state.tabId, target);
      await this.deps.waitForNavigation(
        state.tabId,
        target,
        this.deps.navigationTimeoutMs ?? 30_000,
      );
      await this.deps.injectContentScript(state.tabId);
      return { status: "succeeded", message: "Navigated to the target URL." };
    } catch {
      const after = await this.getTabSafe(state.tabId);
      const afterUrl = after?.url ? sanitizeRecordedUrl(after.url) : undefined;
      const sameOrigin =
        afterUrl !== undefined && originOf(afterUrl) === originOf(target);
      if (sameOrigin) {
        try {
          await this.deps.injectContentScript(state.tabId);
          return {
            status: "succeeded",
            message: `Landed on ${afterUrl} after a redirect.`,
            ...(afterUrl ? { pageUrl: afterUrl } : {}),
          };
        } catch {
          return {
            status: "failed",
            errorCode: "navigation_failed",
            message: "The redirected page could not be prepared for replay.",
            ...(afterUrl ? { pageUrl: afterUrl } : {}),
          };
        }
      }
      return {
        status: "failed",
        errorCode: "navigation_failed",
        message: `The page did not reach ${target}.`,
        ...(afterUrl ? { pageUrl: afterUrl } : {}),
      };
    }
  }

  private async settleNavigation(
    state: ReplayState,
    beforeUrl: string | undefined,
    action: WorkflowAction,
  ): Promise<{ navigated: boolean; error?: string }> {
    const expected = action.expectedPostCondition?.url
      ? sanitizeRecordedUrl(action.expectedPostCondition.url)
      : undefined;
    await this.deps.delay(this.deps.navigationSettleMs ?? 400);
    const after = await this.getTabSafe(state.tabId);
    if (!after?.url) return { navigated: false };
    const afterUrl = sanitizeRecordedUrl(after.url);
    const before = beforeUrl ? sanitizeRecordedUrl(beforeUrl) : undefined;
    const changed = before !== undefined && afterUrl !== before;
    const reachedExpected =
      expected !== undefined && afterUrl === expected && afterUrl !== before;
    if (!changed && !reachedExpected) return { navigated: false };
    try {
      await this.deps.waitForNavigation(
        state.tabId,
        expected ?? null,
        this.deps.navigationTimeoutMs ?? 30_000,
      );
      await this.deps.injectContentScript(state.tabId);
      return { navigated: true };
    } catch {
      const current = await this.getTabSafe(state.tabId);
      const currentUrl = current?.url ? sanitizeRecordedUrl(current.url) : undefined;
      const changed =
        currentUrl !== undefined && (before === undefined || currentUrl !== before);
      if (changed && current?.status !== "loading") {
        try {
          await this.deps.injectContentScript(state.tabId);
          return { navigated: true };
        } catch {
          return { navigated: false, error: "The next page could not be prepared." };
        }
      }
      return {
        navigated: false,
        error: currentUrl
          ? `The page did not finish loading (currently ${currentUrl}).`
          : "The page did not finish loading.",
      };
    }
  }

  private async sendStep(
    state: ReplayState,
    action: WorkflowAction,
  ): Promise<ReplayStepResult> {
    const timeoutMs = this.deps.stepTimeoutMs ?? 30_000;
    try {
      const raw = await this.withTimeout(
        this.deps.sendToTab(state.tabId, {
          type: INTERNAL_MESSAGES.replayExecuteStep,
          action,
          timeoutMs,
        }),
        timeoutMs,
      );
      return parseStepResult(raw);
    } catch (error) {
      if (error instanceof ReplayTimeoutError) {
        return {
          status: "failed",
          errorCode: "timeout",
          message: "The step timed out.",
        };
      }
      return {
        status: "failed",
        errorCode: "content_unresponsive",
        message: "The page did not respond.",
      };
    }
  }

  private async getTabSafe(tabId: number): Promise<ReplayTabInfo | undefined> {
    try {
      return await this.deps.getTab(tabId);
    } catch {
      return undefined;
    }
  }

  private withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new ReplayTimeoutError()), timeoutMs);
      promise.then(
        (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        (error: unknown) => {
          clearTimeout(timer);
          reject(error);
        },
      );
    });
  }

  // ---------------------------------------------------------------- commits

  private async commitOutcome(
    state: ReplayState,
    action: WorkflowAction,
    run: StepRun,
    epoch: number,
  ): Promise<boolean> {
    return this.serialize(async () => {
      const fresh = await this.readState();
      if (!fresh || fresh.id !== state.id || fresh.epoch !== epoch) return false;
      if (fresh.status === "stopped" || fresh.status === "completed") return false;

      const outcome = run.outcome;
      const index = fresh.currentIndex;
      const now = this.now();
      const record: ReplayStepRecord = {
        index,
        actionId: action.id,
        actionType: action.type,
        status: outcome.status === "succeeded" ? "succeeded" : "failed",
        attempts: run.attempts,
        startedAt: run.startedAt,
        finishedAt: run.finishedAt,
        ...(outcome.errorCode ? { errorCode: outcome.errorCode } : {}),
        message: outcome.message.slice(0, 500),
        ...(outcome.confidence !== undefined ? { confidence: outcome.confidence } : {}),
        ...(outcome.strategy ? { strategy: outcome.strategy } : {}),
        ...(outcome.viewport ? { viewport: outcome.viewport } : {}),
        ...(outcome.candidates ? { candidates: outcome.candidates } : {}),
        ...(outcome.pageUrl ? { pageUrl: outcome.pageUrl } : {}),
      };
      fresh.results = [...fresh.results.filter((item) => item.index !== index), record].sort(
        (a, b) => a.index - b.index,
      );
      fresh.attempts = run.attempts;

      if (outcome.status === "succeeded") {
        fresh.currentIndex = index + 1;
        delete fresh.lastError;
        if (fresh.status === "paused" && fresh.pauseReason === "user") {
          fresh.updatedAt = now;
          await this.writeState(fresh);
          return true;
        }
        if (fresh.stepMode) {
          fresh.status = "paused";
          fresh.pauseReason = "step_mode";
        } else {
          fresh.status = "running";
          delete fresh.pauseReason;
        }
      } else if (outcome.status === "paused") {
        fresh.status = "paused";
        fresh.pauseReason = "user_input";
        fresh.lastError = this.failureReport(index, action, outcome, run.attempts);
      } else {
        fresh.status = "failed";
        fresh.pauseReason = "intervention";
        fresh.lastError = this.failureReport(index, action, outcome, run.attempts);
      }
      fresh.updatedAt = now;
      await this.writeState(fresh);
      return true;
    });
  }

  private failureReport(
    index: number,
    action: WorkflowAction,
    outcome: ReplayStepResult,
    attempts: number,
  ): ReplayFailureReport {
    return {
      index,
      actionId: action.id,
      actionType: action.type,
      errorCode: outcome.errorCode ?? "execution_error",
      message: outcome.message.slice(0, 500),
      ...(outcome.confidence !== undefined ? { confidence: outcome.confidence } : {}),
      ...(outcome.strategy ? { strategy: outcome.strategy } : {}),
      ...(outcome.candidates ? { candidates: outcome.candidates } : {}),
      ...(outcome.pageUrl ? { pageUrl: outcome.pageUrl } : {}),
      attempts,
    };
  }

  private recordSkipped(state: ReplayState, message: string): void {
    const now = this.now();
    const record: ReplayStepRecord = {
      index: state.currentIndex,
      actionId: "",
      actionType: "",
      status: "skipped",
      attempts: state.attempts,
      message,
      startedAt: now,
      finishedAt: now,
    };
    state.results = [
      ...state.results.filter((item) => item.index !== state.currentIndex),
      record,
    ].sort((a, b) => a.index - b.index);
  }

  private async complete(state: ReplayState): Promise<void> {
    await this.serialize(async () => {
      const fresh = await this.readState();
      if (!fresh || fresh.id !== state.id) return;
      if (
        fresh.status === "running" &&
        fresh.currentIndex >= fresh.totalSteps
      ) {
        fresh.status = "completed";
        fresh.updatedAt = this.now();
        await this.writeState(fresh);
      }
    });
  }

  private async failRun(
    state: ReplayState,
    errorCode: string,
    message: string,
  ): Promise<void> {
    await this.serialize(async () => {
      const fresh = await this.readState();
      if (!fresh || fresh.id !== state.id || fresh.status !== "running") return;
      fresh.status = "failed";
      fresh.pauseReason = "intervention";
      fresh.lastError = {
        index: fresh.currentIndex,
        actionId: "",
        actionType: "",
        errorCode,
        message,
        attempts: 0,
      };
      fresh.updatedAt = this.now();
      await this.writeState(fresh);
    });
  }
}
