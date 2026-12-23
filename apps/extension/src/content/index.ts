import type { WorkflowAction } from "@trace/workflow-schema";
import {
  INTERNAL_MESSAGES,
  isErrorResponse,
  type RecorderStateView,
  type StateResponse,
} from "../messaging";
import { executeReplayStep } from "../replay/executor";
import { ActionRecorder } from "./recorder";
import { RecordingToolbar } from "./toolbar";

interface RecordingController {
  refresh(): Promise<void>;
  applyState(state: RecorderStateView): void;
  teardown(): void;
  flush(): Promise<void>;
}

interface ContentRegistry {
  controller: RecordingController | null;
  listenerRegistered: boolean;
}

const REGISTRY_KEY = "__TRACE_CONTENT_RUNTIME__";
const holder = globalThis as unknown as Record<string, ContentRegistry | undefined>;
const registry: ContentRegistry = holder[REGISTRY_KEY] ?? {
  controller: null,
  listenerRegistered: false,
};
holder[REGISTRY_KEY] = registry;

if (!registry.listenerRegistered) {
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message !== "object") return false;
    const type = (message as { type?: unknown }).type;

    if (type === INTERNAL_MESSAGES.recorderState) {
      const state = (message as { state?: RecorderStateView }).state;
      if (state && typeof state === "object") registry.controller?.applyState(state);
      return false;
    }
    if (type === INTERNAL_MESSAGES.recorderStopped) {
      registry.controller?.teardown();
      return false;
    }
    if (type === INTERNAL_MESSAGES.flushRecorder) {
      const flush = registry.controller?.flush() ?? Promise.resolve();
      void flush.then(() => sendResponse({ ok: true }));
      return true;
    }
    if (type === INTERNAL_MESSAGES.replayExecuteStep) {
      const action = (message as { action?: WorkflowAction }).action;
      const timeoutMs = (message as { timeoutMs?: unknown }).timeoutMs;
      if (!action || typeof action !== "object") {
        sendResponse({
          status: "failed",
          errorCode: "execution_error",
          message: "Invalid replay step.",
        });
        return false;
      }
      void executeReplayStep(action, {
        document,
        window,
        ...(typeof timeoutMs === "number" ? { timeoutMs } : {}),
      })
        .then(sendResponse)
        .catch(() =>
          sendResponse({
            status: "failed",
            errorCode: "execution_error",
            message: "The replay step failed unexpectedly.",
          }),
        );
      return true;
    }
    return false;
  });
  registry.listenerRegistered = true;
}

if (registry.controller) {
  void registry.controller.refresh();
} else {
  const controller = createRecordingController();
  registry.controller = controller;
  void controller.refresh();
}

function createRecordingController(): RecordingController {
  let toolbar: RecordingToolbar | null = null;
  let recorder: ActionRecorder | null = null;
  let ticker: ReturnType<typeof setInterval> | null = null;
  let stateView: RecorderStateView | null = null;
  let syncedAt = performance.now();
  const inFlight = new Set<Promise<unknown>>();

  const sendTracked = (message: unknown): Promise<unknown> => {
    const promise = chrome.runtime.sendMessage(message).catch(() => undefined);
    inFlight.add(promise);
    void promise.then(() => inFlight.delete(promise));
    return promise;
  };

  const elapsed = (): number => {
    if (!stateView) return 0;
    if (stateView.status === "paused") return stateView.elapsedMs;
    return stateView.elapsedMs + (performance.now() - syncedAt);
  };

  const updateToolbar = (): void => {
    if (!toolbar || !stateView?.active || !stateView.status) return;
    toolbar.setState({
      status: stateView.status,
      elapsedMs: elapsed(),
      actionCount: stateView.actionCount,
    });
  };

  const teardown = (): void => {
    if (ticker !== null) clearInterval(ticker);
    ticker = null;
    recorder?.stop();
    recorder = null;
    toolbar?.destroy();
    toolbar = null;
    stateView = null;
    registry.controller = null;
  };

  const sendToolbarCommand = (command: "pause" | "resume" | "stop"): void => {
    void sendTracked({ type: INTERNAL_MESSAGES.toolbarCommand, command }).then(
      (response) => {
        if (isErrorResponse(response)) toolbar?.showError(response.error);
      },
    );
  };

  const ensureUi = (): void => {
    if (toolbar) return;
    toolbar = new RecordingToolbar(document, {
      onPause: () => sendToolbarCommand("pause"),
      onResume: () => sendToolbarCommand("resume"),
      onStop: () => sendToolbarCommand("stop"),
      onApproveValue: (actionId) => {
        recorder?.approveValue(actionId);
      },
      onDenyValue: (actionId) => {
        recorder?.denyValue(actionId);
      },
    });
    toolbar.mount();
    recorder = new ActionRecorder({
      document,
      window,
      toolbarHost: toolbar.host,
      onAction: (action) => {
        void sendTracked({ type: INTERNAL_MESSAGES.contentAction, action }).then(
          (response) => {
            if (isErrorResponse(response)) {
              toolbar?.showError(response.error);
              return;
            }
            const actionCount = (response as { actionCount?: unknown } | undefined)
              ?.actionCount;
            if (stateView && typeof actionCount === "number") {
              stateView.actionCount = actionCount;
              updateToolbar();
            }
          },
        );
      },
      onValueDecisionRequest: (request) => toolbar?.addPendingValue(request),
      onValueDecision: (decision) => {
        void sendTracked({
          type: INTERNAL_MESSAGES.valueDecision,
          actionId: decision.actionId,
          approved: decision.approved,
          ...(decision.value !== undefined ? { value: decision.value } : {}),
        });
      },
      onError: () => toolbar?.showError("An action could not be recorded."),
    });
    recorder.start();
    ticker = setInterval(updateToolbar, 1000);
  };

  const applyState = (state: RecorderStateView): void => {
    stateView = state;
    syncedAt = performance.now();
    if (!state.active) {
      teardown();
      return;
    }
    ensureUi();
    recorder?.setPaused(state.status === "paused");
    updateToolbar();
  };

  return {
    async refresh() {
      try {
        const response = (await chrome.runtime.sendMessage({
          type: INTERNAL_MESSAGES.getRecorderState,
        })) as StateResponse | undefined;
        if (!response || isErrorResponse(response) || !("state" in response)) return;
        applyState(response.state);
        if (response.state.active) {
          await chrome.runtime.sendMessage({
            type: INTERNAL_MESSAGES.contentReady,
            url: location.href,
            title: document.title,
            viewport: {
              width: Math.max(1, Math.min(20_000, window.innerWidth || 1)),
              height: Math.max(1, Math.min(20_000, window.innerHeight || 1)),
            },
          });
        }
      } catch {
        // Extension context invalidated (reload/update); nothing to do.
      }
    },
    applyState,
    teardown,
    async flush() {
      recorder?.flushNow();
      await Promise.allSettled([...inFlight]);
    },
  };
}
