import type { SharedWorkflowPackage } from "@trace/workflow-schema";

/**
 * Human-readable review notes shown before the recipient approves an import.
 * They describe the workflow; they never contain input values.
 */
export function reviewWarnings(workflowPackage: SharedWorkflowPackage): string[] {
  const warnings: string[] = [];
  const actions = workflowPackage.workflow.actions;
  const baseOrigin = workflowPackage.workflow.website.origin;

  const crossOrigins = [
    ...new Set(actions.filter((action) => action.origin !== baseOrigin).map((action) => action.origin)),
  ];
  if (crossOrigins.length > 0) {
    const shown = crossOrigins.slice(0, 3).join(", ");
    const extra = crossOrigins.length > 3 ? ` and ${crossOrigins.length - 3} more` : "";
    warnings.push(
      `This workflow runs on other origins: ${shown}${extra}. Only replay it if you trust them.`,
    );
  }

  const values = actions.filter(
    (action) =>
      (action.type === "input" || action.type === "select") && action.valueIncluded,
  );
  if (values.length > 0) {
    warnings.push(
      `${values.length} step${values.length === 1 ? "" : "s"} include text values. Review them before replaying.`,
    );
  }

  const sensitive = actions.filter(
    (action) =>
      (action.type === "input" || action.type === "select") && action.sensitive,
  );
  if (sensitive.length > 0) {
    warnings.push(
      `${sensitive.length} sensitive field${sensitive.length === 1 ? " was" : "s were"} recorded without values. You must enter them yourself.`,
    );
  }

  if (actions.some((action) => action.type === "submit")) {
    warnings.push("This workflow submits a form and may make irreversible changes.");
  }

  warnings.push(
    "TRACE never imports cookies, passwords or your login session. Sign in to the target site yourself.",
  );
  return warnings;
}
