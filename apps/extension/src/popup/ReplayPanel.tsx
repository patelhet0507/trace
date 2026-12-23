import { useCallback, useEffect, useRef, useState } from "react";
import { IndexedDbReplayReportStore, type StoredWorkflow } from "../lib/db";
import { downloadJson } from "../lib/download";
import { INTERNAL_MESSAGES, isErrorResponse } from "../messaging";
import { REPLAY_SPEEDS, type ReplayState } from "../replay/types";

const reportStore = new IndexedDbReplayReportStore();

const SPEED_LABELS: Record<number, string> = {
  0.5: "0.5×",
  1: "1×",
  2: "2×",
  4: "4×",
};

const STATUS_LABELS: Record<ReplayState["status"], string> = {
  running: "Replaying",
  paused: "Paused",
  completed: "Completed",
  failed: "Needs attention",
  stopped: "Stopped",
};

interface ReplayPanelProps {
  workflows: StoredWorkflow[];
  showHeader?: boolean;
}

interface ActiveTab {
  id: number;
  url?: string;
}

interface Notice {
  kind: "success" | "error";
  text: string;
}

async function send(message: unknown): Promise<Record<string, unknown> | undefined> {
  try {
    const response: unknown = await chrome.runtime.sendMessage(message);
    return response && typeof response === "object"
      ? (response as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function isActive(replay: ReplayState | null): boolean {
  return replay?.status === "running" || replay?.status === "paused";
}

export function ReplayPanel({ workflows, showHeader = true }: ReplayPanelProps) {
  const [activeTab, setActiveTab] = useState<ActiveTab | null>(null);
  const [replay, setReplay] = useState<ReplayState | null>(null);
  const [selectedId, setSelectedId] = useState("");
  const [speed, setSpeed] = useState(1);
  const [stepByStep, setStepByStep] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [reports, setReports] = useState<ReplayState[]>([]);
  const pollTimer = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    void chrome.tabs.query({ active: true, currentWindow: true }).then((tabs) => {
      const tab = tabs[0];
      if (tab && typeof tab.id === "number") setActiveTab({ id: tab.id, url: tab.url });
    });
  }, []);

  useEffect(() => {
    if (!selectedId && workflows[0]) setSelectedId(workflows[0].id);
  }, [selectedId, workflows]);

  const poll = useCallback(async () => {
    const response = await send({ type: INTERNAL_MESSAGES.replayStatus });
    if (response && response.ok === true) {
      setReplay((response.replay as ReplayState | null) ?? null);
    }
  }, []);

  useEffect(() => {
    void poll();
    pollTimer.current = setInterval(() => {
      void poll();
    }, 1000);
    return () => {
      if (pollTimer.current) clearInterval(pollTimer.current);
    };
  }, [poll]);

  const refreshReports = useCallback(async () => {
    setReports(await reportStore.list(10));
  }, []);

  useEffect(() => {
    void refreshReports();
  }, [refreshReports, replay?.id, replay?.status, replay?.currentIndex]);

  const start = async () => {
    if (!activeTab) {
      setNotice({ kind: "error", text: "Open a website tab to replay." });
      return;
    }
    if (!selectedId) {
      setNotice({ kind: "error", text: "Choose a workflow to replay." });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const granted = await chrome.permissions.request({
        origins: ["http://*/*", "https://*/*"],
      });
      if (!granted) {
        setNotice({ kind: "error", text: "Site access is required to replay." });
        return;
      }
      const response = await send({
        type: INTERNAL_MESSAGES.replayStart,
        workflowId: selectedId,
        tabId: activeTab.id,
        speed,
        stepByStep,
      });
      if (!response || isErrorResponse(response)) {
        setNotice({
          kind: "error",
          text:
            response && typeof response.error === "string"
              ? response.error
              : "Could not start the replay.",
        });
        return;
      }
      setReplay(response.replay as ReplayState);
    } finally {
      setBusy(false);
    }
  };

  const control = async (type: string, extra: Record<string, unknown> = {}) => {
    setBusy(true);
    setNotice(null);
    const response = await send({ type, ...extra });
    if (response && isErrorResponse(response)) {
      setNotice({ kind: "error", text: response.error });
    } else if (response && "replay" in response) {
      setReplay((response.replay as ReplayState | null) ?? null);
    }
    setBusy(false);
  };

  const progress =
    replay && replay.totalSteps > 0
      ? Math.min(100, Math.round((replay.currentIndex / replay.totalSteps) * 100))
      : 0;

  const chipClass = (status: string): string => {
    if (status === "completed" || status === "succeeded") return "chip chip-success";
    if (status === "failed") return "chip chip-danger";
    if (status === "paused" || status === "skipped") return "chip chip-warn";
    return "chip";
  };

  return (
    <section className="section">
      {showHeader ? (
        <div className="section-title">
          <h2>Replay</h2>
          {replay ? <span className="count count-muted">{replay.totalSteps}</span> : null}
        </div>
      ) : null}

      {notice ? (
        <div className={`banner banner-${notice.kind}`} role="status">
          {notice.text}
        </div>
      ) : null}

      {replay ? (
        <div className="replay-card">
          <div className="record-top">
            <span
              className={`status-pill ${replay.status === "running" ? "" : "paused"}`}
            >
              <span className="status-dot" />
              {STATUS_LABELS[replay.status]}
            </span>
            <span className="record-time">
              {Math.min(replay.currentIndex + 1, replay.totalSteps)} / {replay.totalSteps}
            </span>
          </div>
          <p className="record-url">{replay.workflowName}</p>
          <div className="progress-track" aria-label={`Replay progress ${progress}%`}>
            <span className="progress-fill" style={{ width: `${progress}%` }} />
          </div>
          <p className="record-meta">
            Speed {SPEED_LABELS[replay.speed] ?? `${replay.speed}×`}
            {replay.stepMode ? " · Step-by-step" : ""}
            {replay.recordedViewport
              ? ` · Recorded at ${replay.recordedViewport.width}×${replay.recordedViewport.height}`
              : ""}
            {replay.pauseReason === "user_input"
              ? " · Waiting for your input in the page"
              : ""}
          </p>

          {replay.lastError ? (
            <div className="replay-error" role="alert">
              <strong>{replay.lastError.errorCode.replace(/_/g, " ")}</strong>
              <p>{replay.lastError.message}</p>
              <span>
                Step {replay.lastError.index + 1} · {replay.lastError.attempts} attempt
                {replay.lastError.attempts === 1 ? "" : "s"}
                {replay.lastError.confidence !== undefined
                  ? ` · ${Math.round(replay.lastError.confidence)}% confidence`
                  : ""}
                {replay.lastError.strategy ? ` · ${replay.lastError.strategy}` : ""}
              </span>
              {replay.lastError.pageUrl ? (
                <span>Page: {replay.lastError.pageUrl}</span>
              ) : null}
              {replay.lastError.candidates && replay.lastError.candidates.length > 0 ? (
                <ul className="candidate-list">
                  {replay.lastError.candidates.map((candidate, index) => (
                    <li key={`${candidate.descriptor}-${index}`}>
                      <span>{candidate.descriptor}</span>
                      <span>
                        {candidate.score}% {candidate.visible ? "" : "hidden "}
                        {candidate.enabled ? "" : "disabled"}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}

          <div className="record-actions replay-controls">
            {replay.status === "running" ? (
              <button
                type="button"
                className="record-btn"
                disabled={busy}
                onClick={() => void control(INTERNAL_MESSAGES.replayPause)}
              >
                Pause
              </button>
            ) : null}
            {replay.status === "paused" ? (
              <>
                <button
                  type="button"
                  className="record-btn"
                  disabled={busy}
                  onClick={() => void control(INTERNAL_MESSAGES.replayResume)}
                >
                  Resume
                </button>
                <button
                  type="button"
                  className="record-btn"
                  disabled={busy}
                  onClick={() => void control(INTERNAL_MESSAGES.replayNext)}
                >
                  Next step
                </button>
              </>
            ) : null}
            {replay.status === "failed" ? (
              <button
                type="button"
                className="record-btn"
                disabled={busy}
                onClick={() => void control(INTERNAL_MESSAGES.replayRetry)}
              >
                Retry step
              </button>
            ) : null}
            {replay.status === "paused" || replay.status === "failed" ? (
              <button
                type="button"
                className="record-btn"
                disabled={busy}
                onClick={() => void control(INTERNAL_MESSAGES.replaySkip)}
              >
                Skip step
              </button>
            ) : null}
            {replay ? (
              <button
                type="button"
                className="record-btn"
                disabled={busy}
                onClick={() => void control(INTERNAL_MESSAGES.replayRestart)}
              >
                Restart
              </button>
            ) : null}
            {isActive(replay) ? (
              <button
                type="button"
                className="record-btn danger"
                disabled={busy}
                onClick={() => void control(INTERNAL_MESSAGES.replayStop)}
              >
                Stop
              </button>
            ) : null}
          </div>

          <label className="speed-row">
            <span>Speed</span>
            <select
              value={speed}
              onChange={(event) => {
                const value = Number(event.target.value);
                setSpeed(value);
                if (replay) void control(INTERNAL_MESSAGES.replaySpeed, { speed: value });
              }}
            >
              {REPLAY_SPEEDS.map((option) => (
                <option key={option} value={option}>
                  {SPEED_LABELS[option]}
                </option>
              ))}
            </select>
          </label>
        </div>
      ) : null}

      {!isActive(replay) ? (
        workflows.length === 0 ? (
          <div className="empty">
            <strong>No workflows to replay</strong>
            <span>Record or import a workflow first.</span>
          </div>
        ) : (
          <div className="replay-start">
            <label className="field-row">
              <span>Workflow</span>
              <select
                value={selectedId}
                onChange={(event) => setSelectedId(event.target.value)}
              >
                {workflows.map((workflow) => (
                  <option key={workflow.id} value={workflow.id}>
                    {workflow.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field-row">
              <span>Speed</span>
              <select
                value={speed}
                onChange={(event) => setSpeed(Number(event.target.value))}
              >
                {REPLAY_SPEEDS.map((option) => (
                  <option key={option} value={option}>
                    {SPEED_LABELS[option]}
                  </option>
                ))}
              </select>
            </label>
            <label className="check-row">
              <input
                type="checkbox"
                checked={stepByStep}
                onChange={(event) => setStepByStep(event.target.checked)}
              />
              Step-by-step (pause after every action)
            </label>
            <button
              type="button"
              className="btn-record"
              disabled={busy || !activeTab}
              onClick={() => void start()}
            >
              {busy ? "Starting…" : "Start replay"}
            </button>
          </div>
        )
      ) : null}

      {reports.length > 0 ? (
        <div className="replay-reports">
          <div className="section-title sub">
            <h2>Replay reports</h2>
            <span className="count count-muted">{reports.length}</span>
          </div>
          {reports.map((report) => {
            const succeeded = report.results.filter(
              (item) => item.status === "succeeded",
            ).length;
            const failed = report.results.filter(
              (item) => item.status === "failed",
            ).length;
            return (
              <details className="report-card" key={report.id}>
                <summary>
                  <span className="report-title">{report.workflowName}</span>
                  <span className={chipClass(report.status)}>{report.status}</span>
                  <span className="report-progress">
                    {succeeded}/{report.totalSteps}
                    {failed > 0 ? ` · ${failed} failed` : ""}
                  </span>
                </summary>
                <div className="report-body">
                  <p className="report-meta">
                    {report.workflowOrigin || "Unknown origin"} ·{" "}
                    {new Date(report.updatedAt).toLocaleString()}
                    {report.recordedViewport
                      ? ` · recorded ${report.recordedViewport.width}×${report.recordedViewport.height}`
                      : ""}
                  </p>
                  {report.lastError ? (
                    <p className="report-error">
                      {report.lastError.errorCode}: {report.lastError.message}
                      {report.lastError.confidence !== undefined
                        ? ` · ${Math.round(report.lastError.confidence)}% confidence`
                        : ""}
                      {report.lastError.strategy
                        ? ` · ${report.lastError.strategy}`
                        : ""}
                      {report.lastError.pageUrl
                        ? ` · on ${report.lastError.pageUrl}`
                        : ""}
                    </p>
                  ) : null}
                  <ul className="report-steps">
                    {report.results.map((result) => (
                      <li key={result.index}>
                        <span className="report-step-index">
                          {String(result.index + 1).padStart(2, "0")}
                        </span>
                        <span className="report-step-type">
                          {result.actionType || "step"}
                        </span>
                        <span className={chipClass(result.status)}>
                          {result.status}
                        </span>
                        {result.errorCode ? (
                          <span className="report-step-message">{result.errorCode}</span>
                        ) : null}
                        {result.message ? (
                          <span className="report-step-message">{result.message}</span>
                        ) : null}
                        {result.confidence !== undefined ? (
                          <span className="report-step-conf">
                            {Math.round(result.confidence)}%
                          </span>
                        ) : null}
                        {result.viewport ? (
                          <span className="report-step-vp">
                            {result.viewport.width}×{result.viewport.height}
                          </span>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                  <div className="report-actions">
                    <button
                      type="button"
                      className="btn-mini"
                      onClick={() =>
                        downloadJson(`trace-replay-${report.id}.json`, report)
                      }
                    >
                      Export JSON
                    </button>
                    <button
                      type="button"
                      className="btn-mini"
                      onClick={() => {
                        void reportStore.delete(report.id).then(refreshReports);
                      }}
                    >
                      Delete
                    </button>
                  </div>
                </div>
              </details>
            );
          })}
        </div>
      ) : null}
    </section>
  );
}
