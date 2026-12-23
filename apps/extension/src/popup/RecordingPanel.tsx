import { useCallback, useEffect, useRef, useState } from "react";
import { IndexedDbRecordingStore, type RecordingSession } from "../lib/db";
import {
  INTERNAL_MESSAGES,
  isErrorResponse,
  type RecorderStateView,
  type StateResponse,
} from "../messaging";

const recordingStore = new IndexedDbRecordingStore();

interface RecordingPanelProps {
  onLibraryChanged: () => void;
  showHeader?: boolean;
}

interface ActiveTab {
  id: number;
  url?: string;
  title?: string;
}

interface Notice {
  kind: "success" | "error";
  text: string;
}

function formatDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const pad = (value: number) => String(value).padStart(2, "0");
  return hours > 0
    ? `${hours}:${pad(minutes)}:${pad(seconds)}`
    : `${pad(minutes)}:${pad(seconds)}`;
}

function hostOf(url?: string): string {
  if (!url) return "No active tab";
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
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

export function RecordingPanel({
  onLibraryChanged,
  showHeader = true,
}: RecordingPanelProps) {
  const [activeTab, setActiveTab] = useState<ActiveTab | null>(null);
  const [status, setStatus] = useState<RecorderStateView | null>(null);
  const [sessions, setSessions] = useState<RecordingSession[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState<string | null>(null);
  const wasActive = useRef<boolean | null>(null);
  const libraryChanged = useRef(onLibraryChanged);

  useEffect(() => {
    libraryChanged.current = onLibraryChanged;
  }, [onLibraryChanged]);

  const refreshSessions = useCallback(async () => {
    setSessions(await recordingStore.listSessions());
  }, []);

  const poll = useCallback(async () => {
    const response = (await send({
      type: INTERNAL_MESSAGES.getRecordingStatus,
    })) as StateResponse | undefined;
    if (!response || isErrorResponse(response) || !("state" in response)) return;
    setStatus(response.state);
    const active = response.state.active;
    if (wasActive.current === true && !active) {
      await refreshSessions();
      libraryChanged.current();
    }
    wasActive.current = active;
  }, [refreshSessions]);

  useEffect(() => {
    let cancelled = false;
    void chrome.tabs.query({ active: true, currentWindow: true }).then((tabs) => {
      if (cancelled) return;
      const tab = tabs[0];
      setActiveTab(
        tab && typeof tab.id === "number"
          ? { id: tab.id, url: tab.url, title: tab.title }
          : null,
      );
    });
    void refreshSessions();
    void poll();
    const timer = setInterval(() => {
      void poll();
    }, 1000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [poll, refreshSessions]);

  const start = async () => {
    if (!activeTab) {
      setNotice({ kind: "error", text: "Open a website tab to record." });
      return;
    }
    if (activeTab.url && !/^https?:/i.test(activeTab.url)) {
      setNotice({ kind: "error", text: "TRACE can only record http(s) pages." });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      // Must be initiated directly by the click (user gesture).
      const granted = await chrome.permissions.request({
        origins: ["http://*/*", "https://*/*"],
      });
      if (!granted) {
        setNotice({
          kind: "error",
          text: "Site access is required to record across pages.",
        });
        return;
      }
      const response = await send({
        type: INTERNAL_MESSAGES.startRecording,
        tabId: activeTab.id,
      });
      if (!response || isErrorResponse(response)) {
        setNotice({
          kind: "error",
          text:
            response && typeof response.error === "string"
              ? response.error
              : "Could not start recording.",
        });
        return;
      }
      wasActive.current = true;
      if ("state" in response) setStatus(response.state as RecorderStateView);
      setNotice({ kind: "success", text: "Recording started." });
    } finally {
      setBusy(false);
    }
  };

  const pauseOrResume = async (command: "pause" | "resume") => {
    setBusy(true);
    setNotice(null);
    const response = await send({
      type:
        command === "pause"
          ? INTERNAL_MESSAGES.pauseRecording
          : INTERNAL_MESSAGES.resumeRecording,
    });
    if (response && isErrorResponse(response)) {
      setNotice({ kind: "error", text: response.error });
    } else if (response && "state" in response) {
      setStatus(response.state as RecorderStateView);
    }
    setBusy(false);
  };

  const stop = async () => {
    setBusy(true);
    setNotice(null);
    const response = await send({ type: INTERNAL_MESSAGES.stopRecording });
    wasActive.current = false;
    if (response && isErrorResponse(response)) {
      setNotice({ kind: "error", text: response.error });
    } else {
      const saved = response?.saved === true;
      setNotice({
        kind: saved ? "success" : "error",
        text: saved
          ? "Recording saved to your local workflows."
          : "Recording stopped without any actions.",
      });
      await refreshSessions();
      libraryChanged.current();
    }
    await poll();
    setBusy(false);
  };

  const finalize = async (recordingId: string) => {
    setBusy(true);
    setNotice(null);
    const response = await send({
      type: INTERNAL_MESSAGES.finalizeRecording,
      recordingId,
    });
    if (response && isErrorResponse(response)) {
      setNotice({ kind: "error", text: response.error });
    } else {
      setNotice({ kind: "success", text: "Recording saved." });
      await refreshSessions();
      libraryChanged.current();
    }
    setBusy(false);
  };

  const discard = async (recordingId: string) => {
    setBusy(true);
    setNotice(null);
    const response = await send({
      type: INTERNAL_MESSAGES.discardRecording,
      recordingId,
    });
    if (response && isErrorResponse(response)) {
      setNotice({ kind: "error", text: response.error });
    } else {
      setNotice({ kind: "success", text: "Recording discarded." });
      setConfirmDiscard(null);
      await refreshSessions();
    }
    setBusy(false);
  };

  const visibleSessions = sessions.filter(
    (session) => session.id !== status?.recordingId,
  );

  return (
    <section className="section">
      {showHeader ? (
        <div className="section-title">
          <h2>Record</h2>
          {status?.active ? (
            <span className="count">{status.actionCount}</span>
          ) : null}
        </div>
      ) : null}

      {notice ? (
        <div className={`banner banner-${notice.kind}`} role="status">
          {notice.text}
        </div>
      ) : null}

      {status?.active ? (
        <div className="record-card">
          <div className="record-top">
            <span
              className={`status-pill ${status.status === "paused" ? "paused" : ""}`}
            >
              <span className="status-dot" />
              {status.status === "paused" ? "Paused" : "Recording"}
            </span>
            <span className="record-time">{formatDuration(status.elapsedMs)}</span>
          </div>
          <p className="record-url">{hostOf(status.url)}</p>
          <p className="record-meta">
            {status.actionCount} action{status.actionCount === 1 ? "" : "s"} captured
            {status.lastError ? ` · ${status.lastError}` : ""}
          </p>
          <div className="record-actions">
            {status.status === "recording" ? (
              <button
                type="button"
                className="record-btn"
                disabled={busy}
                onClick={() => void pauseOrResume("pause")}
              >
                Pause
              </button>
            ) : (
              <button
                type="button"
                className="record-btn"
                disabled={busy}
                onClick={() => void pauseOrResume("resume")}
              >
                Resume
              </button>
            )}
            <button
              type="button"
              className="record-btn danger"
              disabled={busy}
              onClick={() => void stop()}
            >
              Stop &amp; save
            </button>
          </div>
        </div>
      ) : (
        <div className="record-card">
          <div className="record-top">
            <span className="status-pill idle">Ready to record</span>
          </div>
          <p className="record-url">{hostOf(activeTab?.url)}</p>
          <p className="record-hint">
            Records clicks, navigation, scrolling and approved form interactions
            on this tab.
          </p>
          <button
            type="button"
            className="btn-record"
            disabled={busy || !activeTab}
            onClick={() => void start()}
          >
            {busy ? "Starting…" : "Start recording"}
          </button>
        </div>
      )}

      {visibleSessions.length > 0 ? (
        <>
          <div className="section-title sub">
            <h2>Recording sessions</h2>
            <span className="count count-muted">{visibleSessions.length}</span>
          </div>
          <ul className="workflow-list">
            {visibleSessions.map((session) => (
              <li className="workflow-row" key={session.id}>
                <div className="workflow-copy">
                  <strong>{session.name}</strong>
                  <span>
                    {session.websiteOrigin} · {session.actionCount} actions
                    {session.recovered ? " · Recovered" : ""}
                  </span>
                  {session.lastError ? (
                    <span className="session-error">{session.lastError}</span>
                  ) : null}
                </div>
                {confirmDiscard === session.id ? (
                  <div className="confirm-actions">
                    <button
                      type="button"
                      className="btn-mini btn-danger"
                      disabled={busy}
                      onClick={() => void discard(session.id)}
                    >
                      Discard
                    </button>
                    <button
                      type="button"
                      className="btn-mini"
                      onClick={() => setConfirmDiscard(null)}
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <div className="confirm-actions">
                    <button
                      type="button"
                      className="btn-mini"
                      disabled={busy || session.actionCount === 0}
                      onClick={() => void finalize(session.id)}
                    >
                      Save
                    </button>
                    <button
                      type="button"
                      className="btn-mini"
                      onClick={() => setConfirmDiscard(session.id)}
                    >
                      Discard
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </section>
  );
}
