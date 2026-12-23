import { z } from "zod";
import { isHttpUrl, normalizeOrigin } from "@trace/validation";

/**
 * TRACE workflow schema, version 1.0.
 *
 * This is the canonical contract between the extension and the web app.
 * Everything is strict: unknown fields are rejected, action types are an
 * allowlist, URLs must be absolute http(s) without credentials, and sensitive
 * input values are structurally impossible to include.
 */

export const SCHEMA_VERSION = "1.0" as const;
export const PACKAGE_VERSION = 1 as const;
export const MAX_ACTIONS = 500;
export const MAX_PACKAGE_BYTES = 2_000_000;

const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

function text(maxLength: number) {
  return z
    .string()
    .max(maxLength)
    .refine((value) => !CONTROL_CHARS.test(value), "control characters are not allowed");
}

function nonEmptyText(maxLength: number) {
  return text(maxLength).refine((value) => value.trim().length > 0, "must not be blank");
}

export const httpUrlSchema = text(2048).refine(
  isHttpUrl,
  "must be an absolute http(s) URL without embedded credentials",
);

export const originSchema = text(255).refine(
  (value) => normalizeOrigin(value) === value,
  "must be a normalized http(s) origin, e.g. https://example.com",
);

export const pointSchema = z.strictObject({
  x: z.number().min(0).max(100_000),
  y: z.number().min(0).max(100_000),
});

export const viewportSchema = z.strictObject({
  width: z.number().int().min(1).max(20_000),
  height: z.number().int().min(1).max(20_000),
});

const attributesSchema = z
  .record(z.string().max(100), text(500))
  .refine((value) => Object.keys(value).length <= 40, "too many attributes");

export const elementContextSchema = z.strictObject({
  tag: nonEmptyText(60),
  id: text(300).optional(),
  role: text(100).optional(),
  accessibleName: text(300).optional(),
  text: text(500).optional(),
  attributes: attributesSchema.optional(),
});

export const elementFingerprintSchema = z.strictObject({
  tag: nonEmptyText(60),
  id: text(300).optional(),
  name: text(300).optional(),
  testId: text(300).optional(),
  role: text(100).optional(),
  accessibleName: text(300).optional(),
  visibleText: text(1000).optional(),
  attributes: attributesSchema,
  domPath: text(2000).optional(),
  parent: elementContextSchema.optional(),
  neighbors: z.array(elementContextSchema).max(8).optional(),
  /** Open shadow roots only; closed shadow DOM is not accessible. */
  shadowPath: z.array(text(500)).max(16).optional(),
});

export const LOCATOR_STRATEGIES = [
  "testid",
  "id",
  "role_name",
  "attribute",
  "text_parent",
  "css_path",
  "visual",
] as const;
export type LocatorStrategy = (typeof LOCATOR_STRATEGIES)[number];

export const elementLocatorSchema = z
  .strictObject({
    strategy: z.enum(LOCATOR_STRATEGIES),
    selector: text(1024).optional(),
    role: text(100).optional(),
    accessibleName: text(300).optional(),
    text: text(300).optional(),
    attributes: attributesSchema.optional(),
    /** Static confidence assigned at capture time, 0–100. */
    score: z.number().min(0).max(100),
    uniqueAtCapture: z.boolean(),
  })
  .superRefine((locator, ctx) => {
    if (locator.strategy === "role_name") {
      if (!locator.role) {
        ctx.addIssue({ code: "custom", path: ["role"], message: "role_name requires a role" });
      }
      if (!locator.accessibleName) {
        ctx.addIssue({
          code: "custom",
          path: ["accessibleName"],
          message: "role_name requires an accessible name",
        });
      }
      return;
    }
    if (locator.strategy === "text_parent" && !locator.text) {
      ctx.addIssue({ code: "custom", path: ["text"], message: "text_parent requires text" });
    }
    if (!locator.selector && locator.strategy !== "text_parent") {
      ctx.addIssue({ code: "custom", path: ["selector"], message: "selector is required" });
    }
    if (locator.selector && /^\s*(javascript|data|vbscript):/i.test(locator.selector)) {
      ctx.addIssue({
        code: "custom",
        path: ["selector"],
        message: "scripting selectors are not allowed",
      });
    }
  });

export const ACTION_TYPES = [
  "click",
  "dblclick",
  "input",
  "select",
  "checkbox",
  "radio",
  "scroll",
  "navigation",
  "spa_route",
  "key",
  "submit",
  "wait",
] as const;
export type ActionType = (typeof ACTION_TYPES)[number];
export const actionTypeSchema = z.enum(ACTION_TYPES);

const modifiersSchema = z.strictObject({
  alt: z.boolean().optional(),
  ctrl: z.boolean().optional(),
  meta: z.boolean().optional(),
  shift: z.boolean().optional(),
});

const expectedPostConditionSchema = z.strictObject({
  url: httpUrlSchema.optional(),
  selectorVisible: text(1024).optional(),
  timeoutMs: z.number().int().min(100).max(60_000).optional(),
});

const baseActionSchema = z.strictObject({
  id: z
    .string()
    .min(8)
    .max(64)
    .regex(/^[A-Za-z0-9_-]+$/, "action id must be URL-safe"),
  sequence: z.number().int().min(0).max(1_000_000),
  timestamp: z.iso.datetime(),
  type: actionTypeSchema,
  url: httpUrlSchema,
  pageTitle: text(300),
  origin: originSchema,
  element: elementFingerprintSchema.optional(),
  locators: z.array(elementLocatorSchema).max(10),
  clickPoint: pointSchema.optional(),
  viewport: viewportSchema,
  expectedPostCondition: expectedPostConditionSchema.optional(),
});

const valueFields = {
  /** True when the field was classified as sensitive (password, OTP, card…). */
  sensitive: z.boolean(),
  valueIncluded: z.boolean(),
  /** Explicit, per-field user approval is required to include a value. */
  userApproved: z.boolean(),
  value: text(5000).optional(),
  redacted: z.boolean(),
};

const clickSchema = baseActionSchema.extend({
  type: z.literal("click"),
  button: z.enum(["left", "middle", "right"]).optional(),
  modifiers: modifiersSchema.optional(),
});

const doubleClickSchema = baseActionSchema.extend({
  type: z.literal("dblclick"),
  button: z.enum(["left", "middle", "right"]).optional(),
  modifiers: modifiersSchema.optional(),
});

const inputSchema = baseActionSchema.extend({
  type: z.literal("input"),
  inputType: text(40).optional(),
  ...valueFields,
});

const selectSchema = baseActionSchema.extend({
  type: z.literal("select"),
  selectedLabel: text(300).optional(),
  ...valueFields,
});

const checkboxSchema = baseActionSchema.extend({
  type: z.literal("checkbox"),
  checked: z.boolean(),
});

const radioSchema = baseActionSchema.extend({
  type: z.literal("radio"),
  checked: z.boolean(),
});

const scrollSchema = baseActionSchema.extend({
  type: z.literal("scroll"),
  x: z.number().int().min(0).max(1_000_000),
  y: z.number().int().min(0).max(1_000_000),
  target: z.enum(["window", "element"]),
});

const navigationSchema = baseActionSchema.extend({
  type: z.literal("navigation"),
  toUrl: httpUrlSchema,
});

const spaRouteSchema = baseActionSchema.extend({
  type: z.literal("spa_route"),
  toUrl: httpUrlSchema,
});

const keySchema = baseActionSchema.extend({
  type: z.literal("key"),
  /** Only approved, non-typing keys are recorded. */
  key: z.enum(["Enter", "Escape", "Tab"]),
  modifiers: modifiersSchema.optional(),
});

const submitSchema = baseActionSchema.extend({
  type: z.literal("submit"),
  formUrl: httpUrlSchema.optional(),
  submitter: elementFingerprintSchema.optional(),
});

const waitSchema = baseActionSchema.extend({
  type: z.literal("wait"),
  waitFor: z.strictObject({
    url: httpUrlSchema.optional(),
    selectorVisible: text(1024).optional(),
    timeoutMs: z.number().int().min(100).max(120_000),
  }),
});

const actionUnion = z.discriminatedUnion("type", [
  clickSchema,
  doubleClickSchema,
  inputSchema,
  selectSchema,
  checkboxSchema,
  radioSchema,
  scrollSchema,
  navigationSchema,
  spaRouteSchema,
  keySchema,
  submitSchema,
  waitSchema,
]);

/** Action types that must identify a DOM element. */
const ELEMENT_REQUIRED = new Set<ActionType>([
  "click",
  "dblclick",
  "input",
  "select",
  "checkbox",
  "radio",
  "key",
  "submit",
]);

export const workflowActionSchema = actionUnion.superRefine((action, ctx) => {
  if (action.origin !== new URL(action.url).origin) {
    ctx.addIssue({
      code: "custom",
      path: ["origin"],
      message: "origin must match the origin of url",
    });
  }
  if (ELEMENT_REQUIRED.has(action.type)) {
    if (!action.element) {
      ctx.addIssue({ code: "custom", path: ["element"], message: "element is required" });
    }
    if (action.locators.length === 0) {
      ctx.addIssue({
        code: "custom",
        path: ["locators"],
        message: "at least one locator candidate is required",
      });
    }
  }
  switch (action.type) {
    case "input":
    case "select": {
      if (action.sensitive) {
        if (action.value !== undefined) {
          ctx.addIssue({
            code: "custom",
            path: ["value"],
            message: "sensitive values must never be recorded",
          });
        }
        if (action.valueIncluded) {
          ctx.addIssue({
            code: "custom",
            path: ["valueIncluded"],
            message: "sensitive values can never be included",
          });
        }
      } else if (action.value !== undefined) {
        if (!action.valueIncluded || !action.userApproved) {
          ctx.addIssue({
            code: "custom",
            path: ["value"],
            message: "a value may only be included after explicit user approval",
          });
        }
      }
      if (action.valueIncluded && action.value === undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["value"],
          message: "valueIncluded requires the approved value",
        });
      }
      break;
    }
    case "navigation":
    case "spa_route":
    case "wait":
    case "scroll":
      break;
    default:
      break;
  }
});

export type WorkflowAction = z.infer<typeof workflowActionSchema>;
export type ElementFingerprint = z.infer<typeof elementFingerprintSchema>;
export type ElementLocator = z.infer<typeof elementLocatorSchema>;
export type ElementContext = z.infer<typeof elementContextSchema>;

export const sharedWorkflowSchema = z.strictObject({
  schemaVersion: z.literal(SCHEMA_VERSION),
  id: z.uuid(),
  name: nonEmptyText(120),
  description: text(2000).optional(),
  website: z.strictObject({
    origin: originSchema,
    title: text(300).optional(),
  }),
  createdAt: z.iso.datetime(),
  /** Backend workflow version this package was exported from, if any. */
  sourceVersionId: z.uuid().optional(),
  actions: z.array(workflowActionSchema).min(1).max(MAX_ACTIONS),
});

export type SharedWorkflow = z.infer<typeof sharedWorkflowSchema>;

export const shareMetadataSchema = z.strictObject({
  permission: z.enum(["view", "duplicate"]),
  expiresAt: z.iso.datetime().nullable(),
  sharedAt: z.iso.datetime(),
  sharedBy: text(120).optional(),
});

export type ShareMetadata = z.infer<typeof shareMetadataSchema>;

/**
 * The exact payload transferred from the web preview to the extension.
 * It contains workflow structure only: never cookies, headers, passwords or
 * authentication sessions.
 */
export const sharedWorkflowPackageSchema = z
  .strictObject({
    packageVersion: z.literal(PACKAGE_VERSION),
    share: shareMetadataSchema,
    workflow: sharedWorkflowSchema,
  })
  .superRefine((pkg, ctx) => {
    const ids = new Set<string>();
    let lastSequence = -1;
    pkg.workflow.actions.forEach((action, index) => {
      if (ids.has(action.id)) {
        ctx.addIssue({
          code: "custom",
          path: ["workflow", "actions", index, "id"],
          message: "duplicate action id",
        });
      }
      ids.add(action.id);
      if (action.sequence <= lastSequence) {
        ctx.addIssue({
          code: "custom",
          path: ["workflow", "actions", index, "sequence"],
          message: "actions must be in strictly increasing sequence order",
        });
      }
      lastSequence = action.sequence;
    });
  });

export type SharedWorkflowPackage = z.infer<typeof sharedWorkflowPackageSchema>;
