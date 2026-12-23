import { describe, expect, it } from "vitest";
import {
  createSharePackage,
  validateSharedWorkflow,
  validateSharedWorkflowPackage,
  type ShareMetadata,
  type SharedWorkflow,
  type SharedWorkflowPackage,
} from "./index";

const NOW = "2026-01-01T12:00:00.000Z";

const clickAction = {
  id: "act_click_0001",
  sequence: 1,
  timestamp: NOW,
  type: "click",
  url: "https://example.com/login",
  pageTitle: "Login",
  origin: "https://example.com",
  element: {
    tag: "button",
    role: "button",
    accessibleName: "Sign in",
    visibleText: "Sign in",
    attributes: { type: "submit" },
  },
  locators: [
    {
      strategy: "role_name",
      role: "button",
      accessibleName: "Sign in",
      score: 85,
      uniqueAtCapture: true,
    },
  ],
  clickPoint: { x: 120, y: 240 },
  viewport: { width: 1280, height: 720 },
};

const inputAction = {
  ...clickAction,
  id: "act_input_0002",
  sequence: 2,
  type: "input",
  inputType: "email",
  element: {
    tag: "input",
    name: "email",
    role: "textbox",
    accessibleName: "Email",
    attributes: { type: "email" },
  },
  locators: [{ strategy: "attribute", selector: 'input[name="email"]', score: 80, uniqueAtCapture: true }],
  sensitive: false,
  valueIncluded: true,
  userApproved: true,
  value: "alice@example.com",
  redacted: false,
};

function workflow(overrides: Partial<SharedWorkflow> = {}): SharedWorkflow {
  return {
    schemaVersion: "1.0",
    id: "123e4567-e89b-42d3-a456-426614174000",
    name: "Example login flow",
    description: "Clicks sign in and enters an email",
    website: { origin: "https://example.com", title: "Example" },
    createdAt: NOW,
    actions: [clickAction, inputAction] as SharedWorkflow["actions"],
    ...overrides,
  };
}

function share(overrides: Partial<ShareMetadata> = {}): ShareMetadata {
  return {
    permission: "view",
    expiresAt: null,
    sharedAt: NOW,
    sharedBy: "Alice",
    ...overrides,
  };
}

function pkg(): SharedWorkflowPackage {
  return createSharePackage(workflow(), share());
}

describe("share package validation", () => {
  it("accepts a well-formed package", () => {
    const result = validateSharedWorkflowPackage(pkg());
    expect(result.ok).toBe(true);
  });

  it("rejects unknown action types", () => {
    const invalid = structuredClone(pkg()) as Record<string, any>;
    invalid.workflow.actions[0].type = "eval_js";
    const result = validateSharedWorkflowPackage(invalid);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.join(" ")).toMatch(/type/);
  });

  it("rejects unknown fields (strict schema)", () => {
    const invalid = structuredClone(pkg()) as Record<string, any>;
    invalid.workflow.actions[0].injectedCode = "alert(1)";
    const result = validateSharedWorkflowPackage(invalid);
    expect(result.ok).toBe(false);
  });

  it("never allows a sensitive value, even with user approval", () => {
    const invalid = structuredClone(pkg()) as Record<string, any>;
    const action = invalid.workflow.actions[1];
    action.element.name = "password";
    action.sensitive = true;
    action.userApproved = true;
    action.valueIncluded = true;
    action.value = "hunter2";
    const result = validateSharedWorkflowPackage(invalid);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.join(" ")).toMatch(/sensitive/);
  });

  it("requires explicit approval before including an ordinary value", () => {
    const invalid = structuredClone(pkg()) as Record<string, any>;
    invalid.workflow.actions[1].userApproved = false;
    const result = validateSharedWorkflowPackage(invalid);
    expect(result.ok).toBe(false);
  });

  it("rejects javascript URLs", () => {
    const invalid = structuredClone(pkg()) as Record<string, any>;
    invalid.workflow.actions[0].url = "javascript:alert(1)";
    const result = validateSharedWorkflowPackage(invalid);
    expect(result.ok).toBe(false);
  });

  it("rejects credential-like keys smuggled into the package", () => {
    const invalid = structuredClone(pkg()) as Record<string, any>;
    invalid.workflow.cookies = "session=abc";
    const result = validateSharedWorkflowPackage(invalid);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.join(" ")).toMatch(/forbidden credential-like key/);
  });

  it("rejects duplicate action ids and non-increasing sequences", () => {
    const invalid = structuredClone(pkg()) as Record<string, any>;
    invalid.workflow.actions[1].id = invalid.workflow.actions[0].id;
    invalid.workflow.actions[1].sequence = 0;
    const result = validateSharedWorkflowPackage(invalid);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.join(" ")).toMatch(/duplicate action id/);
      expect(result.errors.join(" ")).toMatch(/strictly increasing/);
    }
  });

  it("rejects an origin that does not match the URL", () => {
    const invalid = structuredClone(pkg()) as Record<string, any>;
    invalid.workflow.actions[0].origin = "https://evil.example";
    const result = validateSharedWorkflowPackage(invalid);
    expect(result.ok).toBe(false);
  });

  it("rejects over-long fields", () => {
    const invalid = structuredClone(pkg()) as Record<string, any>;
    invalid.workflow.name = "x".repeat(121);
    const result = validateSharedWorkflowPackage(invalid);
    expect(result.ok).toBe(false);
  });
});

describe("workflow validation", () => {
  it("accepts a valid workflow", () => {
    expect(validateSharedWorkflow(workflow()).ok).toBe(true);
  });

  it("rejects an empty action list", () => {
    const result = validateSharedWorkflow({ ...workflow(), actions: [] });
    expect(result.ok).toBe(false);
  });
});
