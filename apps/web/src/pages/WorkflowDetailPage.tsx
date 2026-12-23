import { useCallback, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { validateSharedWorkflowPackage } from "@trace/workflow-schema";
import { ApiError } from "../api/client";
import { replaysApi, workflowsApi } from "../api/endpoints";
import type {
  Share,
  ShareAudience,
  SharePermission,
  WorkflowDetail,
  WorkflowVersion,
} from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { ActionTimeline } from "../components/ActionTimeline";
import { ExtensionImport } from "../components/ExtensionImport";
import { ReplayStatusBadge } from "../components/ReplayStatusBadge";
import {
  Badge,
  Button,
  Card,
  ErrorBanner,
  Field,
  Input,
  LoadingBlock,
  Modal,
  PageHeader,
  Select,
  SuccessBanner,
  Textarea,
} from "../components/ui";
import { useAsyncData } from "../hooks/useAsyncData";
import {
  downloadJson,
  formatDate,
  formatDateTime,
  safeExportFilename,
} from "../lib/format";

function messageOf(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  return error instanceof Error ? error.message : "Something went wrong.";
}

export function WorkflowDetailPage() {
  const { workflowId } = useParams<{ workflowId: string }>();
  const id = workflowId ?? "";
  const navigate = useNavigate();
  const { user } = useAuth();

  const load = useCallback(async () => {
    const [workflow, shares, replays] = await Promise.all([
      workflowsApi.get(id),
      workflowsApi.shares(id),
      replaysApi.list({ workflow_id: id, limit: 10 }),
    ]);
    return { workflow, shares: shares.items, replays: replays.items };
  }, [id]);

  const { data, error, loading, refresh } = useAsyncData(load, [id]);
  const workflow = data?.workflow ?? null;

  const [selectedVersionId, setSelectedVersionId] = useState<string | null>(null);
  const [selectedVersion, setSelectedVersion] = useState<{
    version: WorkflowVersion;
    steps: WorkflowDetail["latest_steps"];
  } | null>(null);
  const [versionBusy, setVersionBusy] = useState(false);

  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState<string | null>(null);

  const [editOpen, setEditOpen] = useState(false);
  const [editName, setEditName] = useState("");
  const [editDescription, setEditDescription] = useState("");

  const [deleteOpen, setDeleteOpen] = useState(false);

  const [shareOpen, setShareOpen] = useState(false);
  const [sharePermission, setSharePermission] = useState<SharePermission>("view");
  const [shareAudience, setShareAudience] = useState<ShareAudience>("anyone");
  const [shareEmails, setShareEmails] = useState("");
  const [shareExpiry, setShareExpiry] = useState("168");
  const [shareBusy, setShareBusy] = useState(false);
  const [shareError, setShareError] = useState<string | null>(null);
  const [createdLink, setCreatedLink] = useState<string | null>(null);
  const [copyState, setCopyState] = useState<"idle" | "copied" | "error">("idle");

  const openVersion = async (version: WorkflowVersion) => {
    if (!workflow) return;
    if (version.id === workflow.latest_version_id) {
      setSelectedVersionId(null);
      setSelectedVersion(null);
      return;
    }
    setSelectedVersionId(version.id);
    setVersionBusy(true);
    try {
      const detail = await workflowsApi.getVersion(id, version.id);
      setSelectedVersion({ version: detail.version, steps: detail.steps });
    } catch (reason) {
      setActionError(messageOf(reason));
    } finally {
      setVersionBusy(false);
    }
  };

  const toggleFavorite = async () => {
    if (!workflow) return;
    setActionBusy("favorite");
    setActionError(null);
    try {
      await workflowsApi.update(id, { is_favorite: !workflow.is_favorite });
      refresh();
    } catch (reason) {
      setActionError(messageOf(reason));
    } finally {
      setActionBusy(null);
    }
  };

  const openEdit = () => {
    if (!workflow) return;
    setEditName(workflow.name);
    setEditDescription(workflow.description ?? "");
    setEditOpen(true);
  };

  const saveEdit = async (event: FormEvent) => {
    event.preventDefault();
    setActionBusy("edit");
    setActionError(null);
    try {
      await workflowsApi.update(id, {
        name: editName.trim(),
        description: editDescription.trim() || null,
      });
      setEditOpen(false);
      setNotice("Workflow details updated.");
      refresh();
    } catch (reason) {
      setActionError(messageOf(reason));
    } finally {
      setActionBusy(null);
    }
  };

  const duplicate = async () => {
    if (!workflow) return;
    setActionBusy("duplicate");
    setActionError(null);
    try {
      const copy = await workflowsApi.create({
        name: `${workflow.name} (copy)`.slice(0, 120),
        ...(workflow.description ? { description: workflow.description } : {}),
        website_origin: workflow.website_origin,
        actions: workflow.latest_steps.map((step) => step.action),
      });
      navigate(`/app/workflows/${copy.id}`);
    } catch (reason) {
      setActionError(messageOf(reason));
    } finally {
      setActionBusy(null);
    }
  };

  const exportWorkflow = () => {
    if (!workflow) return;
    downloadJson(safeExportFilename(workflow.name), {
      format: "trace-workflow-export",
      formatVersion: 1,
      exportedAt: new Date().toISOString(),
      workflow: {
        schemaVersion: "1.0",
        id: workflow.id,
        name: workflow.name,
        ...(workflow.description ? { description: workflow.description } : {}),
        website: { origin: workflow.website_origin },
        createdAt: workflow.created_at,
        actions: workflow.latest_steps.map((step) => step.action),
      },
    });
  };

  const deleteWorkflow = async () => {
    setActionBusy("delete");
    setActionError(null);
    try {
      await workflowsApi.delete(id);
      navigate("/app/workflows", { replace: true });
    } catch (reason) {
      setActionError(messageOf(reason));
      setActionBusy(null);
    }
  };

  const createShare = async (event: FormEvent) => {
    event.preventDefault();
    setShareBusy(true);
    setShareError(null);
    setCreatedLink(null);
    setCopyState("idle");
    try {
      const emails = shareEmails
        .split(/[,\s]+/)
        .map((email) => email.trim())
        .filter(Boolean);
      if (shareAudience === "invited" && emails.length === 0) {
        throw new Error("Add at least one invited email.");
      }
      const hours = Number(shareExpiry);
      if (!Number.isInteger(hours) || hours < 1 || hours > 720) {
        throw new Error("Expiry must be between 1 and 720 hours.");
      }
      const response = await workflowsApi.createShare(id, {
        permission: sharePermission,
        audience: shareAudience,
        ...(shareAudience === "invited" ? { invited_emails: emails } : {}),
        expires_in_hours: hours,
      });
      setCreatedLink(response.share_url);
      refresh();
    } catch (reason) {
      setShareError(messageOf(reason));
    } finally {
      setShareBusy(false);
    }
  };

  const revokeShare = async (share: Share) => {
    setActionBusy(`revoke-${share.id}`);
    setActionError(null);
    try {
      await workflowsApi.revokeShare(share.id);
      refresh();
    } catch (reason) {
      setActionError(messageOf(reason));
    } finally {
      setActionBusy(null);
    }
  };

  const getExtensionPackage = async (): Promise<unknown> => {
    if (!workflow) throw new Error("Workflow is not loaded");
    const version = selectedVersion?.version ?? workflow.versions[0];
    if (!version) throw new Error("Workflow has no version");
    const steps = selectedVersion?.steps ?? workflow.latest_steps;
    const result = validateSharedWorkflowPackage({
      packageVersion: 1,
      share: {
        permission: "duplicate",
        expiresAt: null,
        sharedAt: new Date().toISOString(),
        sharedBy: user?.display_name ?? "TRACE user",
      },
      workflow: {
        schemaVersion: "1.0",
        id: workflow.id,
        name: workflow.name,
        ...(workflow.description ? { description: workflow.description } : {}),
        website: { origin: workflow.website_origin },
        createdAt: workflow.created_at,
        sourceVersionId: version.id,
        actions: steps.map((step) => step.action),
      },
    });
    if (!result.ok) throw new Error(result.errors[0] ?? "Invalid workflow package");
    return result.data;
  };

  if (loading && !data) return <LoadingBlock label="Loading workflow…" />;
  if (error) {
    return (
      <div className="space-y-4">
        <ErrorBanner message={error.message} onRetry={refresh} />
        <Link to="/app/workflows" className="text-xs text-brand-2 hover:underline">
          ← Back to workflows
        </Link>
      </div>
    );
  }
  if (!workflow) return null;

  const viewingVersion = selectedVersion?.version ?? workflow.versions[0];
  const viewingSteps = selectedVersion?.steps ?? workflow.latest_steps;

  return (
    <div className="space-y-6">
      <Link
        to="/app/workflows"
        className="inline-flex text-[11px] font-semibold text-slate-500 hover:text-slate-300"
      >
        ← Workflow library
      </Link>

      <PageHeader
        eyebrow="Workflow"
        title={workflow.name}
        description={workflow.description ?? "No description yet."}
        actions={
          <>
            <Button variant="secondary" size="sm" onClick={openEdit}>
              Edit details
            </Button>
            <Button
              variant="secondary"
              size="sm"
              loading={actionBusy === "duplicate"}
              onClick={() => void duplicate()}
            >
              Duplicate
            </Button>
            <Button variant="secondary" size="sm" onClick={exportWorkflow}>
              Export JSON
            </Button>
            <Button variant="danger" size="sm" onClick={() => setDeleteOpen(true)}>
              Delete
            </Button>
          </>
        }
      />

      <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
        <Badge tone="brand">{workflow.website_origin}</Badge>
        <button
          type="button"
          onClick={() => void toggleFavorite()}
          disabled={actionBusy === "favorite"}
          aria-pressed={workflow.is_favorite}
          className={
            workflow.is_favorite
              ? "text-amber-300 hover:brightness-110"
              : "text-slate-500 hover:text-amber-300"
          }
        >
          ★ {workflow.is_favorite ? "Favorite" : "Add to favorites"}
        </button>
        <span>·</span>
        <span>{workflow.versions.length} versions</span>
        <span>·</span>
        <span>Updated {formatDateTime(workflow.updated_at)}</span>
      </div>

      {notice ? <SuccessBanner message={notice} /> : null}
      {actionError ? <ErrorBanner message={actionError} /> : null}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="space-y-4">
          <Card className="p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-white">Action timeline</h2>
              <div className="flex items-center gap-2 text-[10.5px] text-slate-500">
                <span>
                  v{viewingVersion?.version_number ?? "?"} · {viewingSteps.length} steps
                </span>
                {selectedVersion ? (
                  <button
                    type="button"
                    className="font-semibold text-brand-2 hover:underline"
                    onClick={() => {
                      setSelectedVersionId(null);
                      setSelectedVersion(null);
                    }}
                  >
                    Back to latest
                  </button>
                ) : null}
              </div>
            </div>
            {versionBusy ? (
              <LoadingBlock label="Loading version…" />
            ) : (
              <div className="mt-4">
                <ActionTimeline steps={viewingSteps} />
              </div>
            )}
          </Card>

          <Card className="p-5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-white">Replay history</h2>
              <Link
                to={`/app/replays?workflow_id=${workflow.id}`}
                className="text-[11px] font-semibold text-brand-2 hover:underline"
              >
                View all →
              </Link>
            </div>
            {data?.replays.length === 0 ? (
              <p className="mt-3 text-[11.5px] leading-5 text-slate-500">
                No replay runs have been recorded for this workflow yet.
              </p>
            ) : (
              <ul className="mt-3 divide-y divide-white/5">
                {data?.replays.map((run) => (
                  <li key={run.id} className="flex items-center justify-between gap-3 py-2.5">
                    <div>
                      <p className="text-[11.5px] text-slate-300">
                        {formatDateTime(run.created_at)}
                      </p>
                      {run.error_message ? (
                        <p className="mt-0.5 text-[10.5px] text-rose-300">
                          {run.error_message}
                        </p>
                      ) : null}
                    </div>
                    <ReplayStatusBadge status={run.status} />
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>

        <div className="space-y-4">
          <Card className="p-5">
            <h2 className="text-sm font-semibold text-white">Send to extension</h2>
            <p className="mt-1 mb-3 text-[11px] leading-5 text-slate-500">
              Transfers this version's steps to the TRACE extension. You approve it
              there before anything runs.
            </p>
            <ExtensionImport getPackage={getExtensionPackage} />
          </Card>

          <Card className="p-5">
            <h2 className="text-sm font-semibold text-white">Versions</h2>
            <div className="mt-3 space-y-1.5">
              {workflow.versions.map((version) => (
                <button
                  key={version.id}
                  type="button"
                  onClick={() => void openVersion(version)}
                  className={
                    (selectedVersionId ?? workflow.latest_version_id) === version.id
                      ? "flex w-full items-center justify-between gap-2 rounded-lg border border-brand/25 bg-brand/10 px-3 py-2 text-left text-[11px] text-slate-200"
                      : "flex w-full items-center justify-between gap-2 rounded-lg border border-white/5 px-3 py-2 text-left text-[11px] text-slate-400 transition hover:bg-white/[0.03]"
                  }
                >
                  <span className="font-semibold">v{version.version_number}</span>
                  <span className="text-slate-500">
                    {version.action_count} steps · {formatDate(version.created_at)}
                  </span>
                </button>
              ))}
            </div>
          </Card>

          <Card className="p-5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-white">Share links</h2>
              <Button size="sm" variant="secondary" onClick={() => setShareOpen(true)}>
                New share
              </Button>
            </div>
            <p className="mt-1 text-[10.5px] leading-5 text-slate-500">
              Tokens are shown once and stored only as hashes. Create a new link if
              you lose one.
            </p>
            <div className="mt-3 space-y-2">
              {data?.shares.length === 0 ? (
                <p className="text-[11px] text-slate-500">No share links yet.</p>
              ) : (
                data?.shares.map((share) => (
                  <div
                    key={share.id}
                    className="rounded-xl border border-white/10 bg-white/[0.02] p-3"
                  >
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge tone={share.permission === "duplicate" ? "success" : "neutral"}>
                        {share.permission === "duplicate" ? "Can import" : "View only"}
                      </Badge>
                      <Badge tone="info">{share.audience}</Badge>
                      {share.revoked_at ? <Badge tone="danger">Revoked</Badge> : null}
                    </div>
                    <p className="mt-1.5 text-[10px] text-slate-500">
                      Expires {formatDateTime(share.expires_at)} · {share.access_count} opens
                    </p>
                    {share.invited_emails.length > 0 ? (
                      <p className="mt-1 text-[10px] text-slate-500">
                        Invited: {share.invited_emails.join(", ")}
                      </p>
                    ) : null}
                    {!share.revoked_at ? (
                      <button
                        type="button"
                        disabled={actionBusy === `revoke-${share.id}`}
                        onClick={() => void revokeShare(share)}
                        className="mt-2 text-[10px] font-semibold text-rose-300 hover:underline disabled:opacity-50"
                      >
                        Revoke
                      </button>
                    ) : null}
                  </div>
                ))
              )}
            </div>
          </Card>
        </div>
      </div>

      <Modal
        open={editOpen}
        title="Edit workflow details"
        description="Name and description only. Steps are immutable; create a new version to change them."
        onClose={() => setEditOpen(false)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setEditOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" form="edit-workflow-form" loading={actionBusy === "edit"}>
              Save changes
            </Button>
          </>
        }
      >
        <form id="edit-workflow-form" className="space-y-4" onSubmit={(event) => void saveEdit(event)}>
          <Field label="Name" htmlFor="edit-name">
            <Input
              id="edit-name"
              value={editName}
              maxLength={120}
              required
              onChange={(event) => setEditName(event.target.value)}
            />
          </Field>
          <Field label="Description" htmlFor="edit-description">
            <Textarea
              id="edit-description"
              value={editDescription}
              maxLength={2000}
              onChange={(event) => setEditDescription(event.target.value)}
            />
          </Field>
        </form>
      </Modal>

      <Modal
        open={deleteOpen}
        title="Delete this workflow?"
        description="This permanently removes the workflow and its versions, shares and replay records."
        onClose={() => setDeleteOpen(false)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setDeleteOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              loading={actionBusy === "delete"}
              onClick={() => void deleteWorkflow()}
            >
              Delete workflow
            </Button>
          </>
        }
      >
        <p className="text-xs leading-5 text-slate-400">
          “{workflow.name}” will be removed from your account. Existing share links
          stop working immediately.
        </p>
      </Modal>

      <Modal
        open={shareOpen}
        title="Create a share link"
        description="Anyone with the link can resolve it. Invited shares additionally require the matching account email."
        onClose={() => {
          setShareOpen(false);
          setCreatedLink(null);
          setShareError(null);
          setCopyState("idle");
        }}
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => {
                setShareOpen(false);
                setCreatedLink(null);
              }}
            >
              Close
            </Button>
            <Button type="submit" form="share-form" loading={shareBusy}>
              Create link
            </Button>
          </>
        }
      >
        <form id="share-form" className="space-y-4" onSubmit={(event) => void createShare(event)}>
          {shareError ? (
            <p role="alert" className="text-xs text-rose-300">
              {shareError}
            </p>
          ) : null}
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Permission" htmlFor="share-permission">
              <Select
                id="share-permission"
                value={sharePermission}
                onChange={(event) =>
                  setSharePermission(event.target.value as SharePermission)
                }
              >
                <option value="view">View only</option>
                <option value="duplicate">Can import</option>
              </Select>
            </Field>
            <Field label="Audience" htmlFor="share-audience">
              <Select
                id="share-audience"
                value={shareAudience}
                onChange={(event) =>
                  setShareAudience(event.target.value as ShareAudience)
                }
              >
                <option value="anyone">Anyone with the link</option>
                <option value="invited">Invited accounts only</option>
              </Select>
            </Field>
          </div>
          {shareAudience === "invited" ? (
            <Field
              label="Invited emails"
              htmlFor="share-emails"
              hint="Comma-separated. Each must belong to a TRACE account to accept."
            >
              <Input
                id="share-emails"
                value={shareEmails}
                onChange={(event) => setShareEmails(event.target.value)}
                placeholder="alice@example.com, bob@example.com"
              />
            </Field>
          ) : null}
          <Field
            label="Expires in hours"
            htmlFor="share-expiry"
            hint="1–720 hours. Share links always expire."
          >
            <Input
              id="share-expiry"
              type="number"
              min={1}
              max={720}
              value={shareExpiry}
              onChange={(event) => setShareExpiry(event.target.value)}
            />
          </Field>
          {createdLink ? (
            <div className="rounded-xl border border-emerald-400/25 bg-emerald-400/[0.06] p-3">
              <p className="text-[11px] font-semibold text-emerald-200">
                Share link created. It will not be shown again.
              </p>
              <div className="mt-2 flex gap-2">
                <Input readOnly value={createdLink} aria-label="Share link" onFocus={(event) => event.target.select()} />
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    if (!createdLink) return;
                    if (!navigator.clipboard) {
                      setCopyState("error");
                      return;
                    }
                    void navigator.clipboard
                      .writeText(createdLink)
                      .then(() => setCopyState("copied"))
                      .catch(() => setCopyState("error"));
                  }}
                >
                  Copy
                </Button>
              </div>
              {copyState === "copied" ? (
                <p className="mt-1 text-[10px] text-emerald-300">Copied.</p>
              ) : copyState === "error" ? (
                <p className="mt-1 text-[10px] text-amber-300">
                  Clipboard unavailable. Select the link and copy it manually.
                </p>
              ) : null}
            </div>
          ) : null}
        </form>
      </Modal>
    </div>
  );
}
