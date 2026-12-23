import { findForbiddenKeys } from "@trace/validation";
import type { ZodError } from "zod";
import {
  MAX_PACKAGE_BYTES,
  sharedWorkflowPackageSchema,
  sharedWorkflowSchema,
  type ShareMetadata,
  type SharedWorkflow,
  type SharedWorkflowPackage,
} from "./schema";

export type ValidationResult<T> =
  | { ok: true; data: T }
  | { ok: false; errors: string[] };

const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function findDangerousKeys(value: unknown, path = "$", depth = 0): string[] {
  if (depth > 24) return [`${path}: max depth exceeded`];
  if (Array.isArray(value)) {
    return value.flatMap((item, index) =>
      findDangerousKeys(item, `${path}[${index}]`, depth + 1),
    );
  }
  if (value !== null && typeof value === "object") {
    return Object.entries(value as Record<string, unknown>).flatMap(([key, child]) => {
      const childPath = `${path}.${key}`;
      const own = DANGEROUS_KEYS.has(key) ? [`dangerous key at ${childPath}`] : [];
      return [...own, ...findDangerousKeys(child, childPath, depth + 1)];
    });
  }
  return [];
}

function packageSize(value: unknown): number {
  try {
    return new TextEncoder().encode(JSON.stringify(value)).length;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

export function formatIssues(error: ZodError): string[] {
  return error.issues.slice(0, 25).map((issue) => {
    const path = issue.path.length > 0 ? issue.path.join(".") : "(root)";
    return `${path}: ${issue.message}`;
  });
}

function securityPrecheck(value: unknown): string[] {
  const errors: string[] = [];
  if (packageSize(value) > MAX_PACKAGE_BYTES) {
    errors.push(`package exceeds the ${MAX_PACKAGE_BYTES} byte limit`);
  }
  for (const path of findForbiddenKeys(value)) {
    errors.push(`forbidden credential-like key at ${path}`);
  }
  errors.push(...findDangerousKeys(value));
  return errors;
}

export function validateSharedWorkflowPackage(
  value: unknown,
): ValidationResult<SharedWorkflowPackage> {
  const precheck = securityPrecheck(value);
  if (precheck.length > 0) return { ok: false, errors: precheck };
  const parsed = sharedWorkflowPackageSchema.safeParse(value);
  if (!parsed.success) return { ok: false, errors: formatIssues(parsed.error) };
  return { ok: true, data: parsed.data };
}

export function validateSharedWorkflow(value: unknown): ValidationResult<SharedWorkflow> {
  const precheck = securityPrecheck(value);
  if (precheck.length > 0) return { ok: false, errors: precheck };
  const parsed = sharedWorkflowSchema.safeParse(value);
  if (!parsed.success) return { ok: false, errors: formatIssues(parsed.error) };
  return { ok: true, data: parsed.data };
}

export class WorkflowValidationError extends Error {
  readonly errors: string[];

  constructor(errors: string[]) {
    super(`Invalid workflow: ${errors[0] ?? "unknown error"}`);
    this.name = "WorkflowValidationError";
    this.errors = errors;
  }
}

export function assertValidSharedWorkflowPackage(value: unknown): SharedWorkflowPackage {
  const result = validateSharedWorkflowPackage(value);
  if (!result.ok) throw new WorkflowValidationError(result.errors);
  return result.data;
}

/**
 * Build the sanitized transfer package. It validates the result so a caller
 * can never construct a package that the extension would reject.
 */
export function createSharePackage(
  workflow: SharedWorkflow,
  share: ShareMetadata,
): SharedWorkflowPackage {
  return assertValidSharedWorkflowPackage({
    packageVersion: 1,
    share,
    workflow,
  });
}
