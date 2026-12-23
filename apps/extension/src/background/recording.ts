import {
  sharedWorkflowSchema,
  workflowActionSchema,
  type WorkflowAction,
} from "@trace/workflow-schema";
import type {
  RecordingSession,
  RecordingStore,
  StoredWorkflow,
  WorkflowStore,
} from "../lib/db";
import type { StorageAreaLike } from "../lib/storage";
import { sanitizeRecordedUrl } from "../lib/url";
import { INTERNAL_MESSAGES, type RecorderStateView } from "../messaging";

export const RECORDER_STATE_KEY = "trace_recorder_state_v1";
const MAX_ACTIONS = 500;

export class RecordingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RecordingError";
  }
}

export interface RecorderState {
  recordingId: string;
  tabId: number;
  status: "recording" | "paused";
  startedAt: number;
  pausedAt: number | null;
  totalPausedMs: number;
  actionCount: number;
  url: string;
  title: string;
  viewport: { width: number; height: number } | null;
  lastRecordedUrl: string | null;
  lastInjectedUrl: string | null;
  lastError?: string;
}

export interface RecordingTabInfo {
  id?: number;
  url?: string;
  title?: string;
}

export interface RecordingServiceDeps {
  sessionStorage: StorageAreaLike;
  recordingStore: RecordingStore;
  workflowStore: WorkflowStore;
  sendToTab: (tabId: number, message: unknown) => Promise<unknown>;
  injectContentScript: (tabId: number) => Promise<void>;
  now?: () => number;
  makeId?: () => string;
  flushTimeoutMs?: number;
}

export interface StopResult {
  saved: boolean;
  workflow: StoredWorkflow | null;
}

export function elapsedMs(state: RecorderState, now: number): number {
  const end = state.status === "paused" && state.pausedAt !== null ? state.pausedAt : now;
  return Math.max(0, end - state.startedAt - state.totalPausedMs);
}

function isHttpUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > 2048) return false;
  try {
    const url = new URL(value);
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      url.username === "" &&
      url.password === ""
    );
  } catch {
    return false;
  }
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

function defaultMakeId(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Owns the recording session state machine. All durable state lives in
 * chrome.storage.session + IndexedDB, so a suspended service worker loses
 * nothing. Operations are serialized within the worker instance.
 */
export class RecordingService {
  private readonly deps: RecordingServiceDeps;
  private readonly now: () => number;
  private readonly makeId: () => string;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(deps: RecordingServiceDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
    this.makeId = deps.makeId ?? defaultMakeId;
  }

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.queue.then(operation, operation);
    this.queue = next.catch(() => undefined);
    return next;
  }

  // ---------------------------------------------------------------- state io

  private async readState(): Promise<RecorderState | undefined> {
    const stored = await this.deps.sessionStorage.get(RECORDER_STATE_KEY);
    const raw = stored[RECORDER_STATE_KEY];
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
    const record = raw as Partial<RecorderState>;
    if (
      typeof record.recordingId !== "string" ||
      typeof record.tabId !== "number" ||
      (record.status !== "recording" && record.status !== "paused") ||
      typeof record.startedAt !== "number"
    ) {
      return undefined;
    }
    return {
      recordingId: record.recordingId,
      tabId: record.tabId,
      status: record.status,
      startedAt: record.startedAt,
      pausedAt: typeof record.pausedAt === "number" ? record.pausedAt : null,
      totalPausedMs:
        typeof record.totalPausedMs === "number" ? record.totalPausedMs : 0,
      actionCount: typeof record.actionCount === "number" ? record.actionCount : 0,
      url: typeof record.url === "string" ? record.url : "",
      title: typeof record.title === "string" ? record.title : "",
      viewport: isViewport(record.viewport) ? record.viewport : null,
      lastRecordedUrl:
        typeof record.lastRecordedUrl === "string" ? record.lastRecordedUrl : null,
      lastInjectedUrl:
        typeof record.lastInjectedUrl === "string" ? record.lastInjectedUrl : null,
      ...(typeof record.lastError === "string" ? { lastError: record.lastError } : {}),
    };
  }

  private async writeState(state?: RecorderState): Promise<void> {
    if (state) {
      await this.deps.sessionStorage.set({ [RECORDER_STATE_KEY]: state });
    } else {
      await this.deps.sessionStorage.remove(RECORDER_STATE_KEY);
    }
  }

  private view(state: RecorderState): RecorderStateView {
    return {
      active: true,
      recordingId: state.recordingId,
      tabId: state.tabId,
      status: state.status,
      startedAt: state.startedAt,
      elapsedMs: elapsedMs(state, this.now()),
      actionCount: state.actionCount,
      url: state.url,
      title: state.title,
      ...(state.viewport ? { viewport: state.viewport } : {}),
      ...(state.lastError ? { lastError: state.lastError } : {}),
    };
  }

  private async notifyContent(state: RecorderState): Promise<void> {
    try {
      await this.deps.sendToTab(state.tabId, {
        type: INTERNAL_MESSAGES.recorderState,
        state: this.view(state),
      });
    } catch {
      // Tab may have navigated away or closed.
    }
  }

  private async notifyStopped(tabId: number): Promise<void> {
    try {
      await this.deps.sendToTab(tabId, { type: INTERNAL_MESSAGES.recorderStopped });
    } catch {
      // Ignore.
    }
  }

  private async flushContent(state: RecorderState): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        this.deps
          .sendToTab(state.tabId, { type: INTERNAL_MESSAGES.flushRecorder })
          .catch(() => undefined),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, this.deps.flushTimeoutMs ?? 1500);
        }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  // ---------------------------------------------------------------- queries

  async getStatus(): Promise<RecorderStateView> {
    const state = await this.readState();
    if (!state) return { active: false, elapsedMs: 0, actionCount: 0 };
    return this.view(state);
  }

  async listSessions(): Promise<RecordingSession[]> {
    return this.deps.recordingStore.listSessions();
  }

  // ---------------------------------------------------------------- control

  start(tab: RecordingTabInfo): Promise<RecorderStateView> {
    return this.serialize(() => this.startInternal(tab));
  }

  private async startInternal(tab: RecordingTabInfo): Promise<RecorderStateView> {
    if (typeof tab.id !== "number") throw new RecordingError("No active tab to record");
    if (!isHttpUrl(tab.url)) {
      throw new RecordingError("TRACE can only record http(s) pages");
    }
    const existing = await this.readState();
    if (existing) throw new RecordingError("A recording is already in progress");

    const tabId = tab.id;
    const startUrl = tab.url;
    const now = this.now();
    const recordingId = this.makeId();
    const title = (tab.title ?? "").trim();
    const name = (title || `Recording on ${new URL(startUrl).hostname}`).slice(0, 120);
    const session: RecordingSession = {
      id: recordingId,
      name,
      websiteOrigin: new URL(startUrl).origin,
      startUrl,
      startedAt: new Date(now).toISOString(),
      updatedAt: new Date(now).toISOString(),
      status: "recording",
      actionCount: 0,
    };
    await this.deps.recordingStore.createSession(session);
    const state: RecorderState = {
      recordingId,
      tabId,
      status: "recording",
      startedAt: now,
      pausedAt: null,
      totalPausedMs: 0,
      actionCount: 0,
      url: sanitizeRecordedUrl(startUrl),
      title,
      viewport: null,
      lastRecordedUrl: sanitizeRecordedUrl(startUrl),
      lastInjectedUrl: startUrl,
    };
    await this.writeState(state);
    try {
      await this.deps.injectContentScript(tabId);
    } catch {
      await this.deps.recordingStore.deleteSession(recordingId);
      await this.writeState();
      throw new RecordingError("TRACE cannot record this page");
    }
    return this.view(state);
  }

  pause(tabId?: number, reason?: string): Promise<RecorderStateView> {
    return (async () => {
      const state = await this.readState();
      if (
        state &&
        state.status === "recording" &&
        (tabId === undefined || tabId === state.tabId)
      ) {
        // Flush outside the serialized section: flushed actions are
        // themselves processed through the queue.
        await this.flushContent(state);
      }
      return this.serialize(() => this.pauseInternal(tabId, reason));
    })();
  }

  private async pauseInternal(
    tabId: number | undefined,
    reason: string | undefined,
  ): Promise<RecorderStateView> {
    const state = await this.requireState();
    if (tabId !== undefined && tabId !== state.tabId) {
      throw new RecordingError("No active recording for this tab");
    }
    if (state.status === "paused") return this.view(state);
    state.status = "paused";
    state.pausedAt = this.now();
    if (reason) state.lastError = reason;
    try {
      await this.deps.recordingStore.setStatus(state.recordingId, "paused", {
        ...(reason ? { lastError: reason } : {}),
      });
    } catch {
      // Session may already be gone; state is still authoritative for the UI.
    }
    await this.writeState(state);
    await this.notifyContent(state);
    return this.view(state);
  }

  resume(tabId?: number): Promise<RecorderStateView> {
    return this.serialize(async () => {
      const state = await this.requireState();
      if (tabId !== undefined && tabId !== state.tabId) {
        throw new RecordingError("No active recording for this tab");
      }
      if (state.status === "recording") return this.view(state);
      const now = this.now();
      state.totalPausedMs += now - (state.pausedAt ?? now);
      state.pausedAt = null;
      state.status = "recording";
      delete state.lastError;
      try {
        await this.deps.recordingStore.setStatus(state.recordingId, "recording");
      } catch {
        // Ignore a missing session; state remains usable.
      }
      await this.writeState(state);
      await this.notifyContent(state);
      return this.view(state);
    });
  }

  stop(): Promise<StopResult> {
    return (async () => {
      const state = await this.readState();
      if (state) {
        // Flush before taking the queue so content actions can be processed.
        await this.flushContent(state);
      }
      return this.serialize(() => this.stopInternal());
    })();
  }

  private async stopInternal(): Promise<StopResult> {
    const state = await this.requireState();
    const workflow = await this.materialize(state);
    await this.writeState();
    await this.notifyStopped(state.tabId);
    return workflow;
  }

  private async materialize(state: RecorderState): Promise<StopResult> {
    const session = await this.deps.recordingStore.getSession(state.recordingId);
    if (!session) {
      await this.deps.recordingStore.deleteSession(state.recordingId);
      return { saved: false, workflow: null };
    }
    const actions = await this.deps.recordingStore.listActions(state.recordingId);
    if (actions.length === 0) {
      await this.deps.recordingStore.deleteSession(state.recordingId);
      return { saved: false, workflow: null };
    }
    const workflow = this.buildWorkflow(session, actions);
    await this.deps.workflowStore.save(workflow);
    await this.deps.recordingStore.deleteSession(state.recordingId);
    return { saved: true, workflow };
  }

  private buildWorkflow(
    session: RecordingSession,
    actions: WorkflowAction[],
  ): StoredWorkflow {
    const candidate = {
      schemaVersion: "1.0" as const,
      id: session.id,
      name: session.name,
      description: `Recorded on ${session.websiteOrigin}`,
      website: { origin: session.websiteOrigin },
      createdAt: session.startedAt,
      actions,
    };
    const parsed = sharedWorkflowSchema.safeParse(candidate);
    if (!parsed.success) {
      throw new RecordingError("The recorded workflow failed validation");
    }
    const now = new Date(this.now()).toISOString();
    return {
      id: session.id,
      name: parsed.data.name,
      description: parsed.data.description,
      websiteOrigin: parsed.data.website.origin,
      schemaVersion: parsed.data.schemaVersion,
      createdAt: parsed.data.createdAt,
      updatedAt: now,
      sourceRecordingId: session.id,
      requiresReplayConfirmation: true,
      actions: parsed.data.actions,
    };
  }

  async finalizeSession(recordingId: string): Promise<StopResult> {
    const state = await this.readState();
    if (state?.recordingId === recordingId) return this.stop();
    return this.serialize(async () => {
      const session = await this.deps.recordingStore.getSession(recordingId);
      if (!session) throw new RecordingError("Recording session not found");
      const actions = await this.deps.recordingStore.listActions(recordingId);
      if (actions.length === 0) {
        await this.deps.recordingStore.deleteSession(recordingId);
        return { saved: false, workflow: null };
      }
      const workflow = this.buildWorkflow(session, actions);
      await this.deps.workflowStore.save(workflow);
      await this.deps.recordingStore.deleteSession(recordingId);
      return { saved: true, workflow };
    });
  }

  discard(recordingId: string): Promise<void> {
    return this.serialize(async () => {
      const state = await this.readState();
      if (state?.recordingId === recordingId) {
        await this.writeState();
        await this.notifyStopped(state.tabId);
      }
      await this.deps.recordingStore.deleteSession(recordingId);
    });
  }

  /** Called on browser startup: anything left recording was interrupted. */
  recoverInterrupted(): Promise<number> {
    return this.serialize(async () => {
      const state = await this.readState();
      const sessions = await this.deps.recordingStore.listSessions();
      let recovered = 0;
      for (const session of sessions) {
        if (state?.recordingId === session.id) continue;
        if (session.status === "recording" || session.status === "paused") {
          await this.deps.recordingStore.setStatus(session.id, "paused", {
            recovered: true,
            lastError: "Browser restarted during recording",
          });
          recovered += 1;
        }
      }
      return recovered;
    });
  }

  // ---------------------------------------------------------------- content

  handleContentReady(
    tabId: number,
    payload: { url: string; title: string; viewport: { width: number; height: number } },
  ): Promise<{ ok: true; actionCount: number } | { ok: false; error: string }> {
    return this.serialize(async () => {
      const state = await this.readState();
      if (!state || state.tabId !== tabId) {
        return { ok: false, error: "No active recording for this tab" };
      }
      const safeUrl = isHttpUrl(payload.url) ? sanitizeRecordedUrl(payload.url) : null;
      if (safeUrl) state.url = safeUrl;
      state.title = payload.title.slice(0, 300);
      if (isViewport(payload.viewport)) state.viewport = payload.viewport;

      if (state.status === "recording") {
        if (safeUrl && safeUrl !== state.lastRecordedUrl) {
          const action = this.navigationAction(
            state,
            safeUrl,
            payload.title,
            "navigation",
          );
          if (action) {
            await this.persistAction(state, action);
            state.lastRecordedUrl = safeUrl;
          }
        }
      } else if (safeUrl) {
        // A navigation while paused should not be retro-recorded on resume.
        state.lastRecordedUrl = safeUrl;
      }
      await this.writeState(state);
      await this.notifyContent(state);
      return { ok: true, actionCount: state.actionCount };
    });
  }

  handleContentAction(
    tabId: number,
    action: WorkflowAction,
  ): Promise<{ ok: true; actionCount: number } | { ok: false; error: string }> {
    return this.serialize(async () => {
      const state = await this.readState();
      if (!state || state.tabId !== tabId) {
        return { ok: false, error: "No active recording for this tab" };
      }
      if (state.status !== "recording") {
        return { ok: false, error: "Recording is paused" };
      }
      if (state.actionCount >= MAX_ACTIONS) {
        return { ok: false, error: "This recording reached the 500 action limit" };
      }
      try {
        await this.persistAction(state, action);
      } catch {
        return { ok: false, error: "This action could not be recorded" };
      }
      await this.writeState(state);
      return { ok: true, actionCount: state.actionCount };
    });
  }

  handleValueDecision(
    tabId: number,
    actionId: string,
    approved: boolean,
    value?: string,
  ): Promise<{ ok: true; actionCount: number } | { ok: false; error: string }> {
    return this.serialize(async () => {
      const state = await this.readState();
      if (!state || state.tabId !== tabId) {
        return { ok: false, error: "No active recording for this tab" };
      }
      if (!approved) return { ok: true, actionCount: state.actionCount };
      if (typeof value !== "string" || value.length > 5000) {
        return { ok: false, error: "Invalid approved value" };
      }
      try {
        await this.deps.recordingStore.updateAction(
          state.recordingId,
          actionId,
          (action) => {
            if (action.type !== "input" && action.type !== "select") {
              throw new Error("Only input values can be approved");
            }
            if (action.sensitive) {
              throw new Error("Sensitive values cannot be included");
            }
            const parsed = workflowActionSchema.safeParse({
              ...action,
              value,
              valueIncluded: true,
              userApproved: true,
              redacted: false,
            });
            if (!parsed.success) throw new Error("Invalid approved value");
            return parsed.data;
          },
        );
      } catch {
        return { ok: false, error: "The value could not be approved" };
      }
      return { ok: true, actionCount: state.actionCount };
    });
  }

  private async persistAction(
    state: RecorderState,
    action: WorkflowAction,
  ): Promise<void> {
    const parsed = workflowActionSchema.safeParse(action);
    if (!parsed.success) throw new RecordingError("Invalid recorded action");
    const persisted = await this.deps.recordingStore.appendAction(
      state.recordingId,
      parsed.data,
    );
    state.actionCount = persisted.sequence;
  }

  private navigationAction(
    state: RecorderState,
    toUrl: string,
    title: string,
    type: "navigation" | "spa_route",
  ): WorkflowAction | null {
    if (!state.viewport) return null;
    const safeUrl = sanitizeRecordedUrl(toUrl);
    if (!isHttpUrl(safeUrl) || safeUrl.length > 2048) return null;
    const shared = {
      id: this.makeId().slice(0, 64),
      sequence: 0,
      timestamp: new Date(this.now()).toISOString(),
      url: safeUrl,
      pageTitle: title.slice(0, 300),
      origin: new URL(safeUrl).origin,
      viewport: state.viewport,
      locators: [],
    };
    return type === "navigation"
      ? { ...shared, type: "navigation", toUrl: safeUrl }
      : { ...shared, type: "spa_route", toUrl: safeUrl };
  }

  // ---------------------------------------------------------------- tabs

  handleTabUpdated(
    tabId: number,
    changeInfo: { url?: string; status?: string; title?: string },
    tab: RecordingTabInfo,
  ): Promise<void> {
    return this.serialize(async () => {
      const state = await this.readState();
      if (!state || state.tabId !== tabId) return;
      let changed = false;

      if (typeof changeInfo.title === "string" && changeInfo.title !== state.title) {
        state.title = changeInfo.title.slice(0, 300);
        changed = true;
      }

      if (typeof changeInfo.url === "string") {
        const url = changeInfo.url;
        const safeUrl = sanitizeRecordedUrl(url);
        if (changeInfo.status === "loading") {
          state.lastInjectedUrl = null;
        } else if (state.status === "recording") {
          if (
            isHttpUrl(url) &&
            safeUrl !== state.lastRecordedUrl &&
            state.viewport
          ) {
            const action = this.navigationAction(state, safeUrl, state.title, "spa_route");
            if (action) {
              try {
                await this.persistAction(state, action);
                state.lastRecordedUrl = safeUrl;
              } catch {
                // Keep recording even if this route could not be stored.
              }
            }
          } else if (safeUrl !== state.lastRecordedUrl) {
            state.lastRecordedUrl = safeUrl;
          }
        } else {
          state.lastRecordedUrl = safeUrl;
        }
        state.url = safeUrl.slice(0, 2048);
        changed = true;
      }

      if (
        changeInfo.status === "complete" &&
        isHttpUrl(tab.url) &&
        state.lastInjectedUrl !== tab.url
      ) {
        const url = tab.url;
        state.lastInjectedUrl = url;
        state.url = sanitizeRecordedUrl(url);
        if (typeof tab.title === "string") state.title = tab.title.slice(0, 300);
        changed = true;
        try {
          await this.deps.injectContentScript(tabId);
        } catch {
          if (
            state.status === "recording" &&
            sanitizeRecordedUrl(url) !== state.lastRecordedUrl &&
            state.viewport
          ) {
            const action = this.navigationAction(
              state,
              url,
              state.title,
              "navigation",
            );
            if (action) {
              try {
                await this.persistAction(state, action);
                state.lastRecordedUrl = sanitizeRecordedUrl(url);
              } catch {
                // Ignore.
              }
            }
          }
        }
      }

      if (changed) {
        await this.writeState(state);
        await this.notifyContent(state);
      }
    });
  }

  handleTabRemoved(tabId: number): Promise<void> {
    return this.serialize(async () => {
      const state = await this.readState();
      if (!state || state.tabId !== tabId) return;
      state.status = "paused";
      state.pausedAt = this.now();
      state.lastError = "The recording tab was closed";
      try {
        await this.deps.recordingStore.setStatus(state.recordingId, "paused", {
          lastError: state.lastError,
        });
      } catch {
        // Session may be missing.
      }
      await this.writeState(state);
    });
  }

  private async requireState(): Promise<RecorderState> {
    const state = await this.readState();
    if (!state) throw new RecordingError("No recording is in progress");
    return state;
  }
}
