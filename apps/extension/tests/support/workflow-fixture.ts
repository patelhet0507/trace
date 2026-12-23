import {
  createSharePackage,
  type ShareMetadata,
  type SharedWorkflow,
  type SharedWorkflowPackage,
  type WorkflowAction,
} from "@trace/workflow-schema";

export const FIXTURE_NOW = "2026-01-01T12:00:00.000Z";

export function clickAction(sequence = 1): WorkflowAction {
  return {
    id: `act_click_${String(sequence).padStart(4, "0")}`,
    sequence,
    timestamp: FIXTURE_NOW,
    type: "click",
    url: "https://example.com/login",
    pageTitle: "Login",
    origin: "https://example.com",
    element: {
      tag: "button",
      role: "button",
      accessibleName: "Sign in",
      visibleText: "Sign in",
      attributes: {},
    },
    locators: [
      {
        strategy: "role_name",
        role: "button",
        accessibleName: "Sign in",
        score: 90,
        uniqueAtCapture: true,
      },
    ],
    clickPoint: { x: 12, y: 24 },
    viewport: { width: 1280, height: 720 },
  };
}

export function inputAction(
  sequence = 2,
  { valueIncluded = false }: { valueIncluded?: boolean } = {},
): WorkflowAction {
  return {
    id: `act_input_${String(sequence).padStart(4, "0")}`,
    sequence,
    timestamp: FIXTURE_NOW,
    type: "input",
    inputType: "email",
    url: "https://example.com/login",
    pageTitle: "Login",
    origin: "https://example.com",
    element: {
      tag: "input",
      name: "email",
      role: "textbox",
      accessibleName: "Email",
      attributes: { type: "email" },
    },
    locators: [
      {
        strategy: "attribute",
        selector: 'input[name="email"]',
        score: 80,
        uniqueAtCapture: true,
      },
    ],
    viewport: { width: 1280, height: 720 },
    sensitive: false,
    valueIncluded,
    userApproved: valueIncluded,
    ...(valueIncluded ? { value: "alice@example.com" } : {}),
    redacted: !valueIncluded,
  };
}

export function workflowFixture(
  actions: WorkflowAction[] = [clickAction(1), inputAction(2)],
): SharedWorkflow {
  return {
    schemaVersion: "1.0",
    id: "123e4567-e89b-42d3-a456-426614174000",
    name: "Example login flow",
    description: "Clicks sign in and enters an email",
    website: { origin: "https://example.com", title: "Example" },
    createdAt: FIXTURE_NOW,
    actions,
  };
}

export function shareFixture(
  overrides: Partial<ShareMetadata> = {},
): ShareMetadata {
  return {
    permission: "duplicate",
    expiresAt: null,
    sharedAt: FIXTURE_NOW,
    sharedBy: "Alice",
    ...overrides,
  };
}

export function packageFixture(
  overrides: {
    actions?: WorkflowAction[];
    share?: Partial<ShareMetadata>;
  } = {},
): SharedWorkflowPackage {
  return createSharePackage(
    workflowFixture(overrides.actions),
    shareFixture(overrides.share),
  );
}
