import type { LocatorStrategy } from "@trace/workflow-schema";

export const REPLAY_SPEEDS = [0.5, 1, 2, 4] as const;

export type ReplayRunStatus =
  | "running"
  | "paused"
  | "completed"
  | "failed"
  | "stopped";

export type ReplayPauseReason = "user" | "step_mode" | "user_input" | "intervention";

export interface ReplayCandidate {
  strategy: LocatorStrategy;
  descriptor: string;
  matches: number;
  score: number;
  visible: boolean;
  enabled: boolean;
}

export interface ReplayFailureReport {
  index: number;
  actionId: string;
  actionType: string;
  errorCode: string;
  message: string;
  confidence?: number;
  strategy?: string;
  candidates?: ReplayCandidate[];
  attempts: number;
  pageUrl?: string;
}

export interface ReplayStepRecord {
  index: number;
  actionId: string;
  actionType: string;
  status: "succeeded" | "failed" | "skipped";
  attempts: number;
  errorCode?: string;
  message?: string;
  confidence?: number;
  strategy?: string;
  viewport?: { width: number; height: number };
  candidates?: ReplayCandidate[];
  pageUrl?: string;
  startedAt: number;
  finishedAt: number;
}

export interface ReplayState {
  id: string;
  tabId: number;
  workflowId: string;
  workflowName: string;
  workflowOrigin: string;
  status: ReplayRunStatus;
  currentIndex: number;
  totalSteps: number;
  speed: number;
  stepMode: boolean;
  startedAt: number;
  updatedAt: number;
  epoch: number;
  pauseReason?: ReplayPauseReason;
  lastError?: ReplayFailureReport;
  results: ReplayStepRecord[];
  attempts: number;
  recordedViewport?: { width: number; height: number };
}

export interface ReplayStatusResponse {
  replay: ReplayState | null;
}
