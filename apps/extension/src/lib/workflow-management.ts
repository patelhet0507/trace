import type { StoredWorkflow } from "./db";
import type { WorkflowExport } from "./workflow-export";

export type WorkflowSourceFilter = "all" | "recorded" | "imported";

export type WorkflowSource = "recorded" | "imported" | "local";

export function workflowSource(workflow: StoredWorkflow): WorkflowSource {
  if (workflow.sourceRecordingId) return "recorded";
  if (workflow.sourceShareId || workflow.importedAt) return "imported";
  return "local";
}

export function filterWorkflows(
  workflows: StoredWorkflow[],
  query: string,
  sourceFilter: WorkflowSourceFilter = "all",
): StoredWorkflow[] {
  const needle = query.trim().toLowerCase();
  return workflows.filter((workflow) => {
    const source = workflowSource(workflow);
    if (sourceFilter === "recorded" && source !== "recorded") return false;
    if (sourceFilter === "imported" && source !== "imported") return false;
    if (!needle) return true;
    // Search metadata and step descriptions only; never captured values.
    const haystack = [
      workflow.name,
      workflow.description ?? "",
      workflow.websiteOrigin,
      ...workflow.actions.map(
        (action) =>
          `${action.type} ${action.pageTitle} ${action.origin} ${
            action.element?.accessibleName ?? ""
          }`,
      ),
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(needle);
  });
}

export function renameWorkflow(
  workflow: StoredWorkflow,
  name: string,
  now = new Date().toISOString(),
): StoredWorkflow {
  const trimmed = name.trim();
  if (!trimmed) throw new Error("Workflow name cannot be empty");
  if (trimmed.length > 120) throw new Error("Workflow name is too long");
  return { ...workflow, name: trimmed, updatedAt: now };
}

export function duplicateWorkflow(
  workflow: StoredWorkflow,
  newId: string,
  now = new Date().toISOString(),
): StoredWorkflow {
  const copyName = `${workflow.name} (copy)`.slice(0, 120);
  return {
    id: newId,
    name: copyName,
    ...(workflow.description ? { description: workflow.description } : {}),
    websiteOrigin: workflow.websiteOrigin,
    schemaVersion: workflow.schemaVersion,
    createdAt: now,
    updatedAt: now,
    requiresReplayConfirmation: true,
    // Independent copy: provenance that could merge it with the source is dropped.
    actions: structuredClone(workflow.actions),
  };
}

export function workflowFromExport(
  data: WorkflowExport,
  options: { newId: string; now?: string },
): StoredWorkflow {
  const now = options.now ?? new Date().toISOString();
  return {
    id: options.newId,
    name: data.workflow.name,
    ...(data.workflow.description ? { description: data.workflow.description } : {}),
    websiteOrigin: data.workflow.website.origin,
    schemaVersion: data.workflow.schemaVersion,
    createdAt: now,
    updatedAt: now,
    importedAt: now,
    requiresReplayConfirmation: true,
    actions: data.workflow.actions,
  };
}

export function exportFilename(name: string): string {
  const safe = name
    .replace(/[^A-Za-z0-9 _-]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .slice(0, 60);
  return `${safe || "trace-workflow"}.trace.json`;
}
