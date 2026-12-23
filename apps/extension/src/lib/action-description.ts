import type { WorkflowAction } from "@trace/workflow-schema";

export const ACTION_LABELS: Record<string, string> = {
  click: "Click",
  dblclick: "Double-click",
  input: "Text input",
  select: "Select",
  checkbox: "Checkbox",
  radio: "Radio",
  scroll: "Scroll",
  navigation: "Navigate",
  spa_route: "Route change",
  key: "Key press",
  submit: "Submit",
  wait: "Wait",
};

/**
 * Describes a step for human review without ever rendering captured values.
 */
export function describeAction(action: WorkflowAction): string {
  switch (action.type) {
    case "input":
    case "select":
      if (action.sensitive) return "Sensitive value hidden";
      return action.valueIncluded ? "Approved value included" : "No value recorded";
    case "navigation":
    case "spa_route":
      return action.toUrl;
    case "scroll":
      return `Scroll to ${action.x}, ${action.y}`;
    case "key":
      return `Press ${action.key}`;
    case "checkbox":
    case "radio":
      return action.checked ? "Check" : "Uncheck";
    case "submit":
      return action.formUrl ? `Submit to ${action.formUrl}` : "Submit form";
    case "wait":
      return action.waitFor.url ?? action.waitFor.selectorVisible ?? "Wait for page";
    case "click":
    case "dblclick":
      return (
        action.element?.accessibleName ??
        action.element?.visibleText ??
        action.element?.tag ??
        "Element"
      );
  }
}

export interface ActionPrivacyBadge {
  label: string;
  tone: "muted" | "warn" | "ok";
}

export function actionPrivacyBadge(action: WorkflowAction): ActionPrivacyBadge | null {
  if (action.type !== "input" && action.type !== "select") return null;
  if (action.sensitive) return { label: "value never recorded", tone: "warn" };
  if (action.valueIncluded) return { label: "approved value", tone: "ok" };
  return { label: "no value", tone: "muted" };
}
