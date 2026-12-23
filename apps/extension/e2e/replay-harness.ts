import {
  workflowActionSchema,
  type WorkflowAction,
} from "@trace/workflow-schema";
import {
  buildElementFingerprint,
  buildLocatorCandidates,
} from "../src/content/fingerprint";
import { ActionRecorder } from "../src/content/recorder";
import { executeReplayStep, type ReplayStepResult } from "../src/replay/executor";

export interface ReplayHarness {
  makeAction(
    selector: string,
    type: string,
    extra?: Record<string, unknown>,
  ): WorkflowAction;
  execute(action: WorkflowAction): Promise<ReplayStepResult>;
  recordedActions(): WorkflowAction[];
  clearRecorded(): void;
}

declare global {
  interface Window {
    __traceReplayHarness?: ReplayHarness;
  }
}

let counter = 0;
const recorded: WorkflowAction[] = [];

// The real content recorder runs alongside the replay executor. Replayed
// actions are synthetic (untrusted) clicks, so the recorder ignores them.
const recorder = new ActionRecorder({
  document,
  window,
  onAction: (action) => recorded.push(action),
});
recorder.start();

function makeAction(
  selector: string,
  type: string,
  extra: Record<string, unknown> = {},
): WorkflowAction {
  const element = document.querySelector(selector);
  if (!element) throw new Error(`Missing fixture element: ${selector}`);
  const rect = element.getBoundingClientRect();
  const shared = {
    id: `act_e2e_${String(++counter).padStart(4, "0")}`,
    sequence: counter,
    timestamp: new Date().toISOString(),
    url: location.href,
    pageTitle: document.title,
    origin: location.origin,
    element: buildElementFingerprint(element),
    locators: buildLocatorCandidates(element),
    clickPoint: {
      x: Math.max(0, Math.round(rect.left + rect.width / 2)),
      y: Math.max(0, Math.round(rect.top + rect.height / 2)),
    },
    viewport: {
      width: Math.max(1, window.innerWidth),
      height: Math.max(1, window.innerHeight),
    },
  };

  let action: Record<string, unknown>;
  switch (type) {
    case "click":
    case "dblclick":
      action = { ...shared, type };
      break;
    case "input":
      action = {
        ...shared,
        type,
        inputType: (element as HTMLInputElement).type || "text",
        sensitive: false,
        valueIncluded: false,
        userApproved: false,
        redacted: true,
        ...extra,
      };
      break;
    case "select":
      action = {
        ...shared,
        type,
        sensitive: false,
        valueIncluded: false,
        userApproved: false,
        redacted: true,
        ...extra,
      };
      break;
    case "checkbox":
    case "radio":
      action = {
        ...shared,
        type,
        checked: (element as HTMLInputElement).checked,
        ...extra,
      };
      break;
    case "submit":
      action = { ...shared, type };
      break;
    case "scroll":
      action = { ...shared, type, target: "window", x: 0, y: 0, ...extra };
      break;
    case "spa_route":
      action = { ...shared, type, toUrl: `${location.origin}${extra.path ?? "/next"}`, locators: [] };
      break;
    case "wait":
      action = { ...shared, type, waitFor: { timeoutMs: 500, ...extra }, locators: [] };
      break;
    default:
      throw new Error(`Unsupported harness action type: ${type}`);
  }

  const parsed = workflowActionSchema.safeParse(action);
  if (!parsed.success) {
    throw new Error(
      `Harness action is not schema-valid: ${parsed.error.issues
        .map((issue) => `${issue.path.join(".")} ${issue.message}`)
        .join("; ")}`,
    );
  }
  return parsed.data;
}

window.__traceReplayHarness = {
  makeAction,
  execute: (action) =>
    executeReplayStep(action, {
      document,
      window,
      timeoutMs: 3000,
      elementWaitMs: 400,
      pollIntervalMs: 20,
    }),
  recordedActions: () => recorded.slice(),
  clearRecorded: () => {
    recorded.length = 0;
  },
};
