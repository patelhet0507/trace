import type { WorkflowAction } from "@trace/workflow-schema";

/** Internal extension messages (never exposed to web pages). */
export const INTERNAL_MESSAGES = {
  getRecorderState: "TRACE_GET_RECORDER_STATE",
  recorderState: "TRACE_RECORDER_STATE",
  recorderStopped: "TRACE_RECORDER_STOPPED",
  contentReady: "TRACE_CONTENT_READY",
  contentAction: "TRACE_CONTENT_ACTION",
  valueDecision: "TRACE_CONTENT_VALUE_DECISION",
  flushRecorder: "TRACE_FLUSH_RECORDER",
  toolbarCommand: "TRACE_TOOLBAR_COMMAND",
  startRecording: "TRACE_START_RECORDING",
  pauseRecording: "TRACE_PAUSE_RECORDING",
  resumeRecording: "TRACE_RESUME_RECORDING",
  stopRecording: "TRACE_STOP_RECORDING",
  getRecordingStatus: "TRACE_GET_RECORDING_STATUS",
  finalizeRecording: "TRACE_FINALIZE_RECORDING",
  discardRecording: "TRACE_DISCARD_RECORDING",
  replayExecuteStep: "TRACE_REPLAY_EXECUTE_STEP",
  replayStart: "TRACE_REPLAY_START",
  replayPause: "TRACE_REPLAY_PAUSE",
  replayResume: "TRACE_REPLAY_RESUME",
  replayNext: "TRACE_REPLAY_NEXT_STEP",
  replaySkip: "TRACE_REPLAY_SKIP",
  replayRetry: "TRACE_REPLAY_RETRY",
  replayRestart: "TRACE_REPLAY_RESTART",
  replayStop: "TRACE_REPLAY_STOP",
  replaySpeed: "TRACE_REPLAY_SET_SPEED",
  replayStatus: "TRACE_REPLAY_STATUS",
} as const;

export interface RecorderStateView {
  active: boolean;
  recordingId?: string;
  tabId?: number;
  status?: "recording" | "paused";
  startedAt?: number;
  elapsedMs: number;
  actionCount: number;
  url?: string;
  title?: string;
  viewport?: { width: number; height: number };
  lastError?: string;
}

export interface ContentReadyMessage {
  type: typeof INTERNAL_MESSAGES.contentReady;
  url: string;
  title: string;
  viewport: { width: number; height: number };
}

export interface ContentActionMessage {
  type: typeof INTERNAL_MESSAGES.contentAction;
  action: WorkflowAction;
}

export interface ValueDecisionMessage {
  type: typeof INTERNAL_MESSAGES.valueDecision;
  actionId: string;
  approved: boolean;
  value?: string;
}

export interface ToolbarCommandMessage {
  type: typeof INTERNAL_MESSAGES.toolbarCommand;
  command: "pause" | "resume" | "stop";
}

export interface StartRecordingMessage {
  type: typeof INTERNAL_MESSAGES.startRecording;
  tabId: number;
}

export interface RecorderStateMessage {
  type: typeof INTERNAL_MESSAGES.recorderState;
  state: RecorderStateView;
}

export interface RecorderStoppedMessage {
  type: typeof INTERNAL_MESSAGES.recorderStopped;
}

export interface OkStateResponse {
  ok: true;
  state: RecorderStateView;
}

export interface OkActionResponse {
  ok: true;
  actionCount: number;
}

export interface OkResponse {
  ok: true;
}

export interface ErrorResponse {
  ok: false;
  error: string;
}

export type StateResponse = OkStateResponse | ErrorResponse;
export type ActionResponse = OkActionResponse | ErrorResponse;
export type SimpleResponse = OkResponse | ErrorResponse;

export function isErrorResponse(value: unknown): value is ErrorResponse {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { ok?: unknown }).ok === false &&
    typeof (value as { error?: unknown }).error === "string"
  );
}
