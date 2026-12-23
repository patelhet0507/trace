import type { WorkflowStep } from "../api/types";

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

function stringField(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

export function stepOrigin(step: WorkflowStep): string {
  const origin = stringField(step.action.origin);
  if (!origin) return "";
  return origin.replace(/^https?:\/\//, "");
}

/** Human description of a step. Never reads or renders captured values. */
export function describeStep(step: WorkflowStep): string {
  const action = step.action;
  switch (step.action_type) {
    case "input":
    case "select":
      if (action.sensitive === true) return "Sensitive value hidden";
      return action.valueIncluded === true ? "Approved value included" : "No value recorded";
    case "navigation":
    case "spa_route":
      return stringField(action.toUrl) ?? "Route change";
    case "scroll": {
      const x = typeof action.x === "number" ? action.x : 0;
      const y = typeof action.y === "number" ? action.y : 0;
      return `Scroll to ${x}, ${y}`;
    }
    case "key":
      return `Press ${stringField(action.key) ?? "key"}`;
    case "checkbox":
    case "radio":
      return action.checked === true ? "Check" : "Uncheck";
    case "submit":
      return stringField(action.formUrl)
        ? `Submit to ${stringField(action.formUrl)}`
        : "Submit form";
    case "wait": {
      const waitFor = action.waitFor as
        | { url?: unknown; selectorVisible?: unknown }
        | undefined;
      return (
        stringField(waitFor?.url) ?? stringField(waitFor?.selectorVisible) ?? "Wait for page"
      );
    }
    default: {
      const element = action.element as
        | { accessibleName?: unknown; visibleText?: unknown; tag?: unknown }
        | undefined;
      return (
        stringField(element?.accessibleName) ??
        stringField(element?.visibleText) ??
        stringField(element?.tag) ??
        "Element"
      );
    }
  }
}

export type PrivacyTone = "muted" | "warn" | "ok";

export function stepPrivacyBadge(step: WorkflowStep): {
  label: string;
  tone: PrivacyTone;
} | null {
  if (step.action_type !== "input" && step.action_type !== "select") return null;
  if (step.action.sensitive === true) return { label: "value never recorded", tone: "warn" };
  if (step.action.valueIncluded === true) return { label: "approved value", tone: "ok" };
  return { label: "no value", tone: "muted" };
}
