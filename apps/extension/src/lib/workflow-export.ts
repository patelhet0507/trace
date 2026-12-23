import { findForbiddenKeys } from "@trace/validation";
import {
  MAX_PACKAGE_BYTES,
  sharedWorkflowSchema,
  type ValidationResult,
} from "@trace/workflow-schema";
import { z } from "zod";
import type { StoredWorkflow } from "./db";

export const WORKFLOW_EXPORT_FORMAT = "trace-workflow-export" as const;
export const WORKFLOW_EXPORT_VERSION = 1 as const;

/**
 * Offline file format for a single local workflow. It is intentionally the
 * sanitized workflow structure only: no chrome storage, cookies, sessions or
 * extension-local provenance.
 */
export const workflowExportSchema = z.strictObject({
  format: z.literal(WORKFLOW_EXPORT_FORMAT),
  formatVersion: z.literal(WORKFLOW_EXPORT_VERSION),
  exportedAt: z.iso.datetime(),
  workflow: sharedWorkflowSchema,
});

export type WorkflowExport = z.infer<typeof workflowExportSchema>;

export function createWorkflowExport(
  workflow: StoredWorkflow,
  exportedAt = new Date().toISOString(),
): WorkflowExport {
  return {
    format: WORKFLOW_EXPORT_FORMAT,
    formatVersion: WORKFLOW_EXPORT_VERSION,
    exportedAt,
    workflow: {
      schemaVersion: "1.0",
      id: workflow.id,
      name: workflow.name,
      ...(workflow.description ? { description: workflow.description } : {}),
      website: { origin: workflow.websiteOrigin },
      createdAt: workflow.createdAt,
      actions: workflow.actions,
    },
  };
}

export function parseWorkflowExport(
  raw: unknown,
): ValidationResult<WorkflowExport> {
  let serialized: string;
  try {
    serialized = JSON.stringify(raw);
  } catch {
    return { ok: false, errors: ["Export is not valid JSON data"] };
  }
  if (new TextEncoder().encode(serialized).length > MAX_PACKAGE_BYTES) {
    return { ok: false, errors: ["Export exceeds the maximum workflow size"] };
  }
  const forbidden = findForbiddenKeys(raw);
  if (forbidden.length > 0) {
    return {
      ok: false,
      errors: forbidden.map((path) => `forbidden credential-like key at ${path}`),
    };
  }
  const parsed = workflowExportSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues
        .slice(0, 25)
        .map(
          (issue) =>
            `${issue.path.length > 0 ? issue.path.join(".") : "(root)"}: ${issue.message}`,
        ),
    };
  }
  return { ok: true, data: parsed.data };
}

export function serializeWorkflowExport(data: WorkflowExport): string {
  return JSON.stringify(data, null, 2);
}
