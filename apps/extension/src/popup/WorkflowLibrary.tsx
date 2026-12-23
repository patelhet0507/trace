import { useMemo, useRef, useState, type ChangeEvent } from "react";
import { MAX_PACKAGE_BYTES } from "@trace/workflow-schema";
import {
  ACTION_LABELS,
  actionPrivacyBadge,
  describeAction,
} from "../lib/action-description";
import type { StoredWorkflow, WorkflowStore } from "../lib/db";
import { downloadJson } from "../lib/download";
import {
  createWorkflowExport,
  parseWorkflowExport,
} from "../lib/workflow-export";
import {
  duplicateWorkflow,
  exportFilename,
  filterWorkflows,
  renameWorkflow,
  workflowFromExport,
  workflowSource,
  type WorkflowSourceFilter,
} from "../lib/workflow-management";

interface WorkflowLibraryProps {
  workflows: StoredWorkflow[];
  store: WorkflowStore;
  onChanged: () => void;
}

interface Notice {
  kind: "success" | "error";
  text: string;
}

function SourceBadge({ workflow }: { workflow: StoredWorkflow }) {
  const source = workflowSource(workflow);
  return (
    <span
      className={`chip ${source === "recorded" ? "chip-accent" : ""}`}
      title="Where this workflow came from"
    >
      {source === "recorded" ? "Recorded" : source === "imported" ? "Imported" : "Local"}
    </span>
  );
}

export function WorkflowLibrary({ workflows, store, onChanged }: WorkflowLibraryProps) {
  const [query, setQuery] = useState("");
  const [sourceFilter, setSourceFilter] = useState<WorkflowSourceFilter>("all");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busy, setBusy] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const filtered = useMemo(
    () => filterWorkflows(workflows, query, sourceFilter),
    [workflows, query, sourceFilter],
  );

  const handleImport = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setBusy(true);
    setNotice(null);
    try {
      if (file.size > MAX_PACKAGE_BYTES) throw new Error("File is too large");
      const text = await file.text();
      let raw: unknown;
      try {
        raw = JSON.parse(text);
      } catch {
        throw new Error("File is not valid JSON");
      }
      const parsed = parseWorkflowExport(raw);
      if (!parsed.ok) throw new Error(parsed.errors[0] ?? "Invalid workflow export");
      const workflow = workflowFromExport(parsed.data, {
        newId: crypto.randomUUID(),
      });
      await store.save(workflow);
      setExpandedId(workflow.id);
      setNotice({ kind: "success", text: `Imported “${workflow.name}”.` });
      onChanged();
    } catch (error) {
      setNotice({
        kind: "error",
        text: error instanceof Error ? error.message : "Import failed.",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleRename = async (workflow: StoredWorkflow) => {
    setBusy(true);
    setNotice(null);
    try {
      const updated = renameWorkflow(workflow, renameDraft);
      await store.save(updated);
      setRenamingId(null);
      setNotice({ kind: "success", text: "Workflow renamed." });
      onChanged();
    } catch (error) {
      setNotice({
        kind: "error",
        text: error instanceof Error ? error.message : "Rename failed.",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleDuplicate = async (workflow: StoredWorkflow) => {
    setBusy(true);
    setNotice(null);
    try {
      const copy = duplicateWorkflow(workflow, crypto.randomUUID());
      await store.save(copy);
      setExpandedId(copy.id);
      setNotice({ kind: "success", text: `Duplicated as “${copy.name}”.` });
      onChanged();
    } catch {
      setNotice({ kind: "error", text: "Could not duplicate the workflow." });
    } finally {
      setBusy(false);
    }
  };

  const handleExport = (workflow: StoredWorkflow) => {
    setNotice(null);
    try {
      const data = createWorkflowExport(workflow);
      downloadJson(exportFilename(workflow.name), data);
      setNotice({ kind: "success", text: `Exported “${workflow.name}”.` });
    } catch {
      setNotice({ kind: "error", text: "Could not export the workflow." });
    }
  };

  const handleDelete = async (workflow: StoredWorkflow) => {
    setBusy(true);
    setNotice(null);
    try {
      await store.delete(workflow.id);
      setExpandedId(null);
      setConfirmDeleteId(null);
      setNotice({ kind: "success", text: "Workflow deleted." });
      onChanged();
    } catch {
      setNotice({ kind: "error", text: "Could not delete the workflow." });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="section">
      <div className="section-title">
        <h2>My workflows</h2>
        <span className="count count-muted">{workflows.length}</span>
      </div>

      {notice ? (
        <div className={`banner banner-${notice.kind}`} role="status">
          {notice.text}
        </div>
      ) : null}

      <div className="library-tools">
        <input
          type="search"
          className="search-input"
          placeholder="Search workflows…"
          aria-label="Search workflows"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <select
          className="filter-select"
          aria-label="Filter by source"
          value={sourceFilter}
          onChange={(event) =>
            setSourceFilter(event.target.value as WorkflowSourceFilter)
          }
        >
          <option value="all">All</option>
          <option value="recorded">Recorded</option>
          <option value="imported">Imported</option>
        </select>
        <button
          type="button"
          className="btn-mini import-btn"
          disabled={busy}
          onClick={() => fileInput.current?.click()}
        >
          Import
        </button>
        <input
          ref={fileInput}
          type="file"
          accept=".json,application/json"
          aria-label="Import workflow file"
          hidden
          onChange={(event) => void handleImport(event)}
        />
      </div>

      {filtered.length === 0 ? (
        <div className="empty">
          <strong>{workflows.length === 0 ? "Nothing saved yet" : "No matching workflows"}</strong>
          <span>
            {workflows.length === 0
              ? "Record or import a workflow to see it here."
              : "Try a different search or source filter."}
          </span>
        </div>
      ) : (
        <ul className="workflow-list library-list">
          {filtered.map((workflow) => {
            const expanded = expandedId === workflow.id;
            return (
              <li
                className={`library-item ${expanded ? "expanded" : ""}`}
                key={workflow.id}
              >
                <button
                  type="button"
                  className="library-toggle"
                  aria-expanded={expanded}
                  onClick={() => setExpandedId(expanded ? null : workflow.id)}
                >
                  <span className="workflow-copy">
                    <strong>{workflow.name}</strong>
                    <span>
                      {workflow.websiteOrigin} · {workflow.actions.length} actions
                    </span>
                  </span>
                  <SourceBadge workflow={workflow} />
                  <span className={`chevron ${expanded ? "open" : ""}`} aria-hidden="true">
                    ⌄
                  </span>
                </button>

                {expanded ? (
                  <div className="library-body">
                    {renamingId === workflow.id ? (
                      <form
                        className="rename-form"
                        onSubmit={(event) => {
                          event.preventDefault();
                          void handleRename(workflow);
                        }}
                      >
                        <input
                          autoFocus
                          aria-label="Workflow name"
                          maxLength={120}
                          value={renameDraft}
                          onChange={(event) => setRenameDraft(event.target.value)}
                        />
                        <button type="submit" className="btn-mini" disabled={busy}>
                          Save
                        </button>
                        <button
                          type="button"
                          className="btn-mini"
                          onClick={() => setRenamingId(null)}
                        >
                          Cancel
                        </button>
                      </form>
                    ) : null}

                    <div className="library-actions">
                      <button
                        type="button"
                        className="btn-mini"
                        onClick={() => {
                          setRenamingId(workflow.id);
                          setRenameDraft(workflow.name);
                        }}
                      >
                        Rename
                      </button>
                      <button
                        type="button"
                        className="btn-mini"
                        disabled={busy}
                        onClick={() => void handleDuplicate(workflow)}
                      >
                        Duplicate
                      </button>
                      <button
                        type="button"
                        className="btn-mini"
                        onClick={() => handleExport(workflow)}
                      >
                        Export
                      </button>
                      {confirmDeleteId === workflow.id ? (
                        <>
                          <button
                            type="button"
                            className="btn-mini btn-danger"
                            disabled={busy}
                            onClick={() => void handleDelete(workflow)}
                          >
                            Delete
                          </button>
                          <button
                            type="button"
                            className="btn-mini"
                            onClick={() => setConfirmDeleteId(null)}
                          >
                            Cancel
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="btn-mini"
                          onClick={() => setConfirmDeleteId(workflow.id)}
                        >
                          Delete
                        </button>
                      )}
                    </div>

                    {workflow.description ? (
                      <p className="library-desc">{workflow.description}</p>
                    ) : null}

                    <div className="timeline-header">
                      <span>Action timeline</span>
                      <span>{workflow.actions.length} steps</span>
                    </div>
                    <ol className="timeline">
                      {workflow.actions.map((action, index) => {
                        const badge = actionPrivacyBadge(action);
                        return (
                          <li className="timeline-item" key={action.id}>
                            <span className="timeline-index">
                              {String(index + 1).padStart(2, "0")}
                            </span>
                            <div className="timeline-copy">
                              <div className="timeline-title">
                                <strong>{ACTION_LABELS[action.type] ?? action.type}</strong>
                                <span className="timeline-origin">
                                  {action.origin.replace(/^https?:\/\//, "")}
                                </span>
                              </div>
                              <p>{describeAction(action)}</p>
                              <div className="timeline-meta">
                                <span>
                                  {new Date(action.timestamp).toLocaleTimeString(
                                    undefined,
                                    {
                                      hour: "2-digit",
                                      minute: "2-digit",
                                      second: "2-digit",
                                    },
                                  )}
                                </span>
                                {badge ? (
                                  <span className={`timeline-badge ${badge.tone}`}>
                                    {badge.label}
                                  </span>
                                ) : null}
                              </div>
                            </div>
                          </li>
                        );
                      })}
                    </ol>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
