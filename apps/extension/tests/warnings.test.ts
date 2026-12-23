import { describe, expect, it } from "vitest";
import type { WorkflowAction } from "@trace/workflow-schema";
import { reviewWarnings } from "../src/handshake/warnings";
import { clickAction, inputAction, packageFixture } from "./support/workflow-fixture";

describe("reviewWarnings", () => {
  it("always states that sessions are not transferred", () => {
    const warnings = reviewWarnings(packageFixture());
    expect(warnings.join(" ")).toMatch(/cookies, passwords or your login session/i);
  });

  it("flags cross-origin steps", () => {
    const crossOrigin = {
      ...inputAction(2),
      origin: "https://other.example",
      url: "https://other.example/form",
    } as WorkflowAction;
    const warnings = reviewWarnings(
      packageFixture({ actions: [clickAction(1), crossOrigin] }),
    );
    expect(warnings.join(" ")).toContain("other.example");
  });

  it("flags included text values without printing them", () => {
    const warnings = reviewWarnings(
      packageFixture({ actions: [inputAction(1, { valueIncluded: true })] }),
    );
    expect(warnings.join(" ")).toMatch(/include text values/);
    expect(warnings.join(" ")).not.toContain("alice@example.com");
  });

  it("flags sensitive fields that were redacted", () => {
    const sensitive = {
      ...inputAction(1),
      sensitive: true,
      redacted: true,
      valueIncluded: false,
      userApproved: false,
    } as WorkflowAction;
    const warnings = reviewWarnings(packageFixture({ actions: [sensitive] }));
    expect(warnings.join(" ")).toMatch(/recorded without values/);
  });

  it("flags form submissions", () => {
    const submit = {
      ...clickAction(1),
      type: "submit",
    } as WorkflowAction;
    const warnings = reviewWarnings(packageFixture({ actions: [submit] }));
    expect(warnings.join(" ")).toMatch(/submits a form/);
  });
});
