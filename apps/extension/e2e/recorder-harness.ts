import type { WorkflowAction } from "@trace/workflow-schema";
import {
  ActionRecorder,
  type PendingValueRequest,
  type ValueDecision,
} from "../src/content/recorder";
import { RecordingToolbar } from "../src/content/toolbar";

export interface TraceHarness {
  actions: WorkflowAction[];
  pending: PendingValueRequest[];
  decisions: ValueDecision[];
  approve(actionId: string): boolean;
  deny(actionId: string): boolean;
  flush(): void;
}

declare global {
  interface Window {
    __traceHarness?: TraceHarness;
  }
}

const actions: WorkflowAction[] = [];
const pending: PendingValueRequest[] = [];
const decisions: ValueDecision[] = [];
let recorder!: ActionRecorder;

const toolbar = new RecordingToolbar(document, {
  onPause: () => {
    recorder.setPaused(true);
    toolbar.setState({ status: "paused", elapsedMs: 0, actionCount: actions.length });
  },
  onResume: () => {
    recorder.setPaused(false);
    toolbar.setState({ status: "recording", elapsedMs: 0, actionCount: actions.length });
  },
  onStop: () => {
    recorder.stop();
    toolbar.destroy();
  },
  onApproveValue: (actionId) => {
    recorder.approveValue(actionId);
  },
  onDenyValue: (actionId) => {
    recorder.denyValue(actionId);
  },
});
toolbar.mount();

recorder = new ActionRecorder({
  document,
  window,
  toolbarHost: toolbar.host,
  onAction: (action) => {
    actions.push(action);
    toolbar.setState({
      status: recorder.isPaused() ? "paused" : "recording",
      elapsedMs: 0,
      actionCount: actions.length,
    });
  },
  onValueDecisionRequest: (request) => {
    pending.push(request);
    toolbar.addPendingValue(request);
  },
  onValueDecision: (decision) => {
    decisions.push(decision);
  },
});
recorder.start();

window.__traceHarness = {
  actions,
  pending,
  decisions,
  approve: (actionId) => recorder.approveValue(actionId),
  deny: (actionId) => recorder.denyValue(actionId),
  flush: () => recorder.flushNow(),
};
