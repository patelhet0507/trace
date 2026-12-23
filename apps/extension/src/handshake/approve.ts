import type { PendingImportStore } from "../handshake/pending-imports";
import type { StoredWorkflow, WorkflowStore } from "../lib/db";

export interface ApprovalDeps {
  importStore: PendingImportStore;
  workflowStore: WorkflowStore;
  now?: () => Date;
  newId?: () => string;
}

export interface ApprovalResult {
  workflow: StoredWorkflow;
  alreadyImported: boolean;
}

/**
 * The recipient's explicit approval. This is the only path that moves a
 * quarantined shared workflow into the local library. Replay consent is still
 * false: starting a replay always requires another explicit action.
 */
export async function approveImport(
  importId: string,
  deps: ApprovalDeps,
): Promise<ApprovalResult> {
  const record = await deps.importStore.get(importId);
  if (!record) throw new Error("Import not found or expired");

  const existing = await deps.workflowStore.findBySourceShare(importId);
  if (record.status === "approved") {
    if (existing) return { workflow: existing, alreadyImported: true };
    throw new Error("This import was already decided");
  }
  if (record.status !== "pending_approval") {
    throw new Error("This import was declined");
  }
  if (existing) {
    // The workflow was saved before an interrupted decision: finish the decision.
    await deps.importStore.decide(importId, "approved");
    return { workflow: existing, alreadyImported: true };
  }
  if (!record.package) {
    throw new Error("Import data is no longer available");
  }

  const now = (deps.now ? deps.now() : new Date()).toISOString();
  const workflow: StoredWorkflow = {
    id: (deps.newId ?? (() => crypto.randomUUID()))(),
    name: record.package.workflow.name,
    description: record.package.workflow.description,
    websiteOrigin: record.package.workflow.website.origin,
    schemaVersion: record.package.workflow.schemaVersion,
    createdAt: now,
    updatedAt: now,
    sourceShareId: record.importId,
    sourceWorkflowId: record.package.workflow.id,
    sourceVersionId: record.package.workflow.sourceVersionId,
    sharedBy: record.package.share.sharedBy,
    importedAt: now,
    requiresReplayConfirmation: true,
    actions: record.package.workflow.actions,
  };

  await deps.workflowStore.save(workflow);
  try {
    await deps.importStore.decide(importId, "approved");
  } catch (error) {
    // Keep quarantine and library consistent if the decision cannot be saved.
    await deps.workflowStore.delete(workflow.id);
    throw error;
  }
  return { workflow, alreadyImported: false };
}

export async function declineImport(
  importId: string,
  deps: Pick<ApprovalDeps, "importStore">,
): Promise<void> {
  await deps.importStore.decide(importId, "rejected");
}
