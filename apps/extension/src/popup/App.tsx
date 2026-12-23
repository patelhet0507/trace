import {
  useCallback,
  useEffect,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { approveImport, declineImport } from "../handshake/approve";
import {
  PENDING_IMPORTS_KEY,
  PendingImportStore,
  type PendingImportReview,
} from "../handshake/pending-imports";
import { updateActionBadge } from "../lib/badge";
import { IndexedDbWorkflowStore, type StoredWorkflow } from "../lib/db";
import { chromeStorageArea } from "../lib/storage";
import { RecordingPanel } from "./RecordingPanel";
import { ReplayPanel } from "./ReplayPanel";
import { ReviewCard } from "./ReviewCard";
import { WorkflowLibrary } from "./WorkflowLibrary";

const importStore = new PendingImportStore(chromeStorageArea(chrome.storage.local));
const workflowStore = new IndexedDbWorkflowStore();

interface Banner {
  kind: "success" | "error";
  text: string;
}

type TabId = "record" | "replay" | "library" | "imports";

const TABS: Array<{ id: TabId; label: string }> = [
  { id: "record", label: "Record" },
  { id: "replay", label: "Replay" },
  { id: "library", label: "Library" },
  { id: "imports", label: "Imports" },
];

export function App() {
  const [pending, setPending] = useState<PendingImportReview[]>([]);
  const [workflows, setWorkflows] = useState<StoredWorkflow[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [banner, setBanner] = useState<Banner | null>(null);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<TabId>("record");
  const [tabInitialized, setTabInitialized] = useState(false);

  const refresh = useCallback(async () => {
    const [records, saved] = await Promise.all([
      importStore.listPending(),
      workflowStore.list(),
    ]);
    setPending(records);
    setWorkflows(saved);
    await updateActionBadge(records.length);
  }, []);

  useEffect(() => {
    let cancelled = false;
    refresh()
      .catch(() => {
        if (!cancelled) {
          setBanner({ kind: "error", text: "Could not load local TRACE data." });
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    const onChanged = (
      changes: Record<string, chrome.storage.StorageChange>,
      area: string,
    ) => {
      if (area === "local" && changes[PENDING_IMPORTS_KEY]) {
        void refresh().catch(() => undefined);
      }
    };
    chrome.storage.onChanged.addListener(onChanged);
    return () => {
      cancelled = true;
      chrome.storage.onChanged.removeListener(onChanged);
    };
  }, [refresh]);

  useEffect(() => {
    if (loading || tabInitialized) return;
    // Pending imports need attention; open that tab on first popup load.
    if (pending.length > 0) setActiveTab("imports");
    setTabInitialized(true);
  }, [loading, pending, tabInitialized]);

  const onTabKeyDown = (
    event: ReactKeyboardEvent<HTMLButtonElement>,
    index: number,
  ) => {
    const keys = ["ArrowLeft", "ArrowRight", "Home", "End"];
    if (!keys.includes(event.key)) return;
    event.preventDefault();
    let next = index;
    if (event.key === "ArrowLeft") next = (index - 1 + TABS.length) % TABS.length;
    if (event.key === "ArrowRight") next = (index + 1) % TABS.length;
    if (event.key === "Home") next = 0;
    if (event.key === "End") next = TABS.length - 1;
    const target = TABS[next];
    if (!target) return;
    setActiveTab(target.id);
    document.getElementById(`tab-${target.id}`)?.focus();
  };

  const handleApprove = async (importId: string) => {
    setBusyId(importId);
    setBanner(null);
    try {
      const result = await approveImport(importId, { importStore, workflowStore });
      setBanner({
        kind: "success",
        text: result.alreadyImported
          ? "This workflow is already imported."
          : `Imported “${result.workflow.name}”.`,
      });
      await refresh();
    } catch (error) {
      setBanner({
        kind: "error",
        text: error instanceof Error ? error.message : "Import failed.",
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleDecline = async (importId: string) => {
    setBusyId(importId);
    setBanner(null);
    try {
      await declineImport(importId, { importStore });
      setBanner({ kind: "success", text: "Import declined." });
      await refresh();
    } catch (error) {
      setBanner({
        kind: "error",
        text: error instanceof Error ? error.message : "Could not decline the import.",
      });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            T
          </span>
          <div>
            <h1>TRACE</h1>
            <p>Local workflow workspace</p>
          </div>
        </div>
        <span className="version">v{chrome.runtime.getManifest().version}</span>
      </header>

      <nav className="tabbar" role="tablist" aria-label="TRACE workspace">
        {TABS.map((tab, index) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            id={`tab-${tab.id}`}
            aria-selected={activeTab === tab.id}
            aria-controls={`panel-${tab.id}`}
            tabIndex={activeTab === tab.id ? 0 : -1}
            className={`tab ${activeTab === tab.id ? "active" : ""}`}
            onClick={() => setActiveTab(tab.id)}
            onKeyDown={(event) => onTabKeyDown(event, index)}
          >
            {tab.label}
            {tab.id === "imports" && pending.length > 0 ? (
              <span className="tab-badge" aria-label={`${pending.length} pending imports`}>
                {pending.length}
              </span>
            ) : null}
          </button>
        ))}
      </nav>

      <main className="tab-content">
        {banner ? (
          <div className={`banner banner-${banner.kind}`} role="status">
            {banner.text}
          </div>
        ) : null}

        {loading ? (
          <p className="muted">Loading local data…</p>
        ) : (
          <>
            <div
              role="tabpanel"
              id="panel-record"
              aria-labelledby="tab-record"
              hidden={activeTab !== "record"}
            >
              {activeTab === "record" ? (
                <RecordingPanel
                  showHeader={false}
                  onLibraryChanged={() => void refresh()}
                />
              ) : null}
            </div>

            <div
              role="tabpanel"
              id="panel-replay"
              aria-labelledby="tab-replay"
              hidden={activeTab !== "replay"}
            >
              {activeTab === "replay" ? (
                <ReplayPanel workflows={workflows} showHeader={false} />
              ) : null}
            </div>

            <div
              role="tabpanel"
              id="panel-library"
              aria-labelledby="tab-library"
              hidden={activeTab !== "library"}
            >
              {activeTab === "library" ? (
                <WorkflowLibrary
                  workflows={workflows}
                  store={workflowStore}
                  onChanged={() => void refresh()}
                />
              ) : null}
            </div>

            <div
              role="tabpanel"
              id="panel-imports"
              aria-labelledby="tab-imports"
              hidden={activeTab !== "imports"}
            >
              {activeTab === "imports" ? (
                <section className="section">
                  <div className="section-title">
                    <h2>Pending imports</h2>
                    {pending.length > 0 ? (
                      <span className="count">{pending.length}</span>
                    ) : null}
                  </div>
                  <p className="section-note">
                    Shared workflows wait here until you review and approve them.
                    Nothing is saved or replayed automatically.
                  </p>
                  {pending.length === 0 ? (
                    <div className="empty">
                      <strong>No pending imports</strong>
                      <span>Open a shared TRACE link to send a workflow here.</span>
                    </div>
                  ) : (
                    pending.map((record) => (
                      <ReviewCard
                        key={record.importId}
                        record={record}
                        busy={busyId === record.importId}
                        onApprove={(id) => void handleApprove(id)}
                        onDecline={(id) => void handleDecline(id)}
                      />
                    ))
                  )}
                </section>
              ) : null}
            </div>
          </>
        )}
      </main>

      <footer className="footer">
        <span className="lock-dot" aria-hidden="true" />
        Local-first · cookies and sessions are never imported
      </footer>
    </div>
  );
}
