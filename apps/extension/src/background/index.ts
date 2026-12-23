import { handleExternalMessage } from "../handshake/handshake";
import { NonceStore } from "../handshake/nonce-store";
import { PendingImportStore } from "../handshake/pending-imports";
import {
  IndexedDbRecordingStore,
  IndexedDbReplayReportStore,
  IndexedDbWorkflowStore,
} from "../lib/db";
import { updateActionBadge } from "../lib/badge";
import { chromeStorageArea } from "../lib/storage";
import { INTERNAL_MESSAGES } from "../messaging";
import type { WorkflowAction } from "@trace/workflow-schema";
import { RecordingError, RecordingService } from "./recording";
import { createNavigationWaiter } from "./navigation-waiter";
import { ReplayError, ReplayService } from "../replay/service";

const trustedOrigins = __TRACE_DEV__
  ? ["https://trace.app", "http://localhost:5173"]
  : ["https://trace.app"];

// ---------------------------------------------------------------- sharing

const nonceStore = new NonceStore(chromeStorageArea(chrome.storage.session));
const importStore = new PendingImportStore(chromeStorageArea(chrome.storage.local));

const handshakeDeps = {
  extensionId: chrome.runtime.id,
  extensionVersion: chrome.runtime.getManifest().version,
  trustedOrigins,
  nonceStore,
  importStore,
};

async function refreshBadge(): Promise<void> {
  const pending = await importStore.listPending();
  await updateActionBadge(pending.length);
}

chrome.runtime.onMessageExternal.addListener((message, sender, sendResponse) => {
  void (async () => {
    try {
      const response = await handleExternalMessage(
        message,
        { id: sender.id, origin: sender.origin, url: sender.url },
        handshakeDeps,
      );
      if (response !== undefined) sendResponse(response);
      await refreshBadge();
    } catch (error) {
      // Never echo payloads or internal details back to the web page.
      console.error("TRACE external message failed", error);
      sendResponse({
        ok: false,
        error: "internal_error",
        message: "TRACE could not process this request.",
      });
    }
  })();
  return true;
});

// ---------------------------------------------------------------- recording

const workflowStore = new IndexedDbWorkflowStore();
const recordingStore = new IndexedDbRecordingStore();

async function injectContentScript(tabId: number): Promise<void> {
  await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
}

async function getTabInfo(tabId: number) {
  const tab = await chrome.tabs.get(tabId);
  return { url: tab.url, status: tab.status, title: tab.title };
}

const recordingService = new RecordingService({
  sessionStorage: chromeStorageArea(chrome.storage.session),
  recordingStore,
  workflowStore,
  sendToTab: (tabId, message) => chrome.tabs.sendMessage(tabId, message),
  injectContentScript,
});

const replayService = new ReplayService({
  sessionStorage: chromeStorageArea(chrome.storage.session),
  workflowStore,
  reportStore: new IndexedDbReplayReportStore(),
  sendToTab: (tabId, message) => chrome.tabs.sendMessage(tabId, message),
  injectContentScript,
  getTab: getTabInfo,
  updateTab: async (tabId, url) => {
    await chrome.tabs.update(tabId, { url });
  },
  waitForNavigation: createNavigationWaiter(getTabInfo),
  delay: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
});

// A replay loop does not survive a service-worker restart. Pause any stale
// "running" state so the popup never shows a phantom active replay.
void replayService.recoverInterrupted();

function errorResponse(message: string): { ok: false; error: string } {
  return { ok: false, error: message };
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

async function handleInternalMessage(
  message: unknown,
  sender: chrome.runtime.MessageSender,
): Promise<unknown> {
  if (!message || typeof message !== "object") return errorResponse("Invalid message");
  const record = message as Record<string, unknown>;
  const tabId = sender.tab?.id;

  try {
    switch (record.type) {
      case INTERNAL_MESSAGES.getRecorderState:
      case INTERNAL_MESSAGES.getRecordingStatus:
        return { ok: true, state: await recordingService.getStatus() };

      case INTERNAL_MESSAGES.startRecording: {
        if (typeof record.tabId !== "number") return errorResponse("Missing tab id");
        const replay = await replayService.getStatus();
        if (
          replay.replay &&
          (replay.replay.status === "running" || replay.replay.status === "paused")
        ) {
          return errorResponse("Stop the current replay before recording.");
        }
        const tab = await chrome.tabs.get(record.tabId);
        const state = await recordingService.start({
          id: tab.id,
          url: tab.url,
          title: tab.title,
        });
        return { ok: true, state };
      }

      case INTERNAL_MESSAGES.pauseRecording:
        return { ok: true, state: await recordingService.pause(tabId) };

      case INTERNAL_MESSAGES.resumeRecording:
        return { ok: true, state: await recordingService.resume(tabId) };

      case INTERNAL_MESSAGES.stopRecording: {
        const result = await recordingService.stop();
        return { ok: true, saved: result.saved, workflowId: result.workflow?.id ?? null };
      }

      case INTERNAL_MESSAGES.finalizeRecording: {
        if (typeof record.recordingId !== "string") {
          return errorResponse("Missing recording id");
        }
        const result = await recordingService.finalizeSession(record.recordingId);
        return { ok: true, saved: result.saved, workflowId: result.workflow?.id ?? null };
      }

      case INTERNAL_MESSAGES.discardRecording: {
        if (typeof record.recordingId !== "string") {
          return errorResponse("Missing recording id");
        }
        await recordingService.discard(record.recordingId);
        return { ok: true };
      }

      case INTERNAL_MESSAGES.toolbarCommand: {
        const command = record.command;
        if (command === "pause") {
          return { ok: true, state: await recordingService.pause(tabId) };
        }
        if (command === "resume") {
          return { ok: true, state: await recordingService.resume(tabId) };
        }
        if (command === "stop") {
          const result = await recordingService.stop();
          return { ok: true, saved: result.saved };
        }
        return errorResponse("Unknown toolbar command");
      }

      case INTERNAL_MESSAGES.contentReady: {
        if (typeof tabId !== "number") return errorResponse("Missing tab");
        if (
          typeof record.url !== "string" ||
          typeof record.title !== "string" ||
          !isViewport(record.viewport)
        ) {
          return errorResponse("Invalid page state");
        }
        return recordingService.handleContentReady(tabId, {
          url: record.url,
          title: record.title,
          viewport: record.viewport,
        });
      }

      case INTERNAL_MESSAGES.contentAction: {
        if (typeof tabId !== "number") return errorResponse("Missing tab");
        if (!record.action || typeof record.action !== "object") {
          return errorResponse("Invalid action");
        }
        return recordingService.handleContentAction(
          tabId,
          record.action as WorkflowAction,
        );
      }

      case INTERNAL_MESSAGES.valueDecision: {
        if (typeof tabId !== "number") return errorResponse("Missing tab");
        if (
          typeof record.actionId !== "string" ||
          typeof record.approved !== "boolean" ||
          (record.value !== undefined && typeof record.value !== "string")
        ) {
          return errorResponse("Invalid value decision");
        }
        return recordingService.handleValueDecision(
          tabId,
          record.actionId,
          record.approved,
          record.value as string | undefined,
        );
      }

      case INTERNAL_MESSAGES.replayStatus:
        return { ok: true, replay: (await replayService.getStatus()).replay };

      case INTERNAL_MESSAGES.replayStart: {
        if (typeof record.workflowId !== "string" || typeof record.tabId !== "number") {
          return errorResponse("Invalid replay request");
        }
        const recording = await recordingService.getStatus();
        if (recording.active) {
          return errorResponse("Stop the current recording before replaying.");
        }
        const result = await replayService.start(record.workflowId, record.tabId, {
          ...(typeof record.speed === "number" ? { speed: record.speed } : {}),
          stepByStep: record.stepByStep === true,
        });
        return { ok: true, replay: result.replay };
      }

      case INTERNAL_MESSAGES.replayPause:
        return { ok: true, replay: (await replayService.pause()).replay };

      case INTERNAL_MESSAGES.replayResume:
        return { ok: true, replay: (await replayService.resume()).replay };

      case INTERNAL_MESSAGES.replayNext:
        return { ok: true, replay: (await replayService.nextStep()).replay };

      case INTERNAL_MESSAGES.replaySkip:
        return { ok: true, replay: (await replayService.skip()).replay };

      case INTERNAL_MESSAGES.replayRetry:
        return { ok: true, replay: (await replayService.retry()).replay };

      case INTERNAL_MESSAGES.replayRestart:
        return { ok: true, replay: (await replayService.restart()).replay };

      case INTERNAL_MESSAGES.replayStop:
        return { ok: true, replay: (await replayService.stop()).replay };

      case INTERNAL_MESSAGES.replaySpeed: {
        if (typeof record.speed !== "number") return errorResponse("Missing speed");
        return { ok: true, replay: (await replayService.setSpeed(record.speed)).replay };
      }

      default:
        return errorResponse("Unknown message type");
    }
  } catch (error) {
    if (error instanceof RecordingError || error instanceof ReplayError) {
      return errorResponse(error.message);
    }
    // Never log message payloads: they may contain recorded page data.
    console.error("TRACE internal message failed", error);
    return errorResponse("TRACE could not process this request");
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  void handleInternalMessage(message, sender).then(sendResponse);
  return true;
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  void recordingService.handleTabUpdated(
    tabId,
    { url: changeInfo.url, status: changeInfo.status, title: changeInfo.title },
    { id: tab.id, url: tab.url, title: tab.title },
  );
});

chrome.tabs.onRemoved.addListener((tabId) => {
  void recordingService.handleTabRemoved(tabId);
});

// ---------------------------------------------------------------- lifecycle

chrome.runtime.onInstalled.addListener(() => {
  void refreshBadge();
  void recordingService.recoverInterrupted();
});

chrome.runtime.onStartup.addListener(() => {
  void refreshBadge();
  void recordingService.recoverInterrupted();
});
