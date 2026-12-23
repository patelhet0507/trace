// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkflowAction } from "@trace/workflow-schema";
import {
  buildElementFingerprint,
  buildLocatorCandidates,
} from "../src/content/fingerprint";
import {
  isElementEnabled,
  isElementVisible,
  resolveActionTarget,
} from "../src/replay/resolve";

beforeEach(() => {
  document.body.innerHTML = "";
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({
    x: 0,
    y: 0,
    width: 120,
    height: 24,
    top: 0,
    left: 0,
    right: 120,
    bottom: 24,
    toJSON: () => ({}),
  } as DOMRect);
});

afterEach(() => {
  vi.restoreAllMocks();
});

function actionFor(
  element: Element,
  overrides: Partial<WorkflowAction> = {},
): WorkflowAction {
  return {
    id: "act_test_0001",
    sequence: 1,
    timestamp: "2026-01-01T12:00:00.000Z",
    type: "click",
    url: "http://localhost:3000/",
    pageTitle: "",
    origin: "http://localhost:3000",
    element: buildElementFingerprint(element),
    locators: buildLocatorCandidates(element),
    clickPoint: { x: 10, y: 10 },
    viewport: { width: 1024, height: 768 },
    ...overrides,
  } as WorkflowAction;
}

describe("visibility and enabled checks", () => {
  it("rejects hidden, aria-hidden and zero-layout elements", () => {
    document.body.innerHTML = `
      <button id="hidden" hidden>Hidden</button>
      <button id="aria" aria-hidden="true">Aria</button>
      <button id="display" style="display:none">Display</button>
    `;
    expect(isElementVisible(document.getElementById("hidden")!)).toBe(false);
    expect(isElementVisible(document.getElementById("aria")!)).toBe(false);
    expect(isElementVisible(document.getElementById("display")!)).toBe(false);

    const zero = document.createElement("button");
    zero.textContent = "Zero";
    document.body.append(zero);
    vi.spyOn(zero, "getBoundingClientRect").mockReturnValue({
      width: 0,
      height: 0,
    } as DOMRect);
    expect(isElementVisible(zero)).toBe(false);
  });

  it("rejects disabled, aria-disabled and inert elements", () => {
    document.body.innerHTML = `
      <button id="disabled" disabled>Disabled</button>
      <button id="aria" aria-disabled="true">Aria</button>
      <div inert><button id="inert">Inert</button></div>
      <button id="ok">OK</button>
    `;
    expect(isElementEnabled(document.getElementById("disabled")!)).toBe(false);
    expect(isElementEnabled(document.getElementById("aria")!)).toBe(false);
    expect(isElementEnabled(document.getElementById("inert")!)).toBe(false);
    expect(isElementEnabled(document.getElementById("ok")!)).toBe(true);
  });
});

describe("resolveActionTarget", () => {
  it("resolves a unique test id with high confidence", () => {
    document.body.innerHTML = `<button data-testid="save">Save</button>`;
    const result = resolveActionTarget(
      actionFor(document.querySelector("button")!),
      { document },
    );
    expect(result.status).toBe("resolved");
    expect(result.element).toBe(document.querySelector("button"));
    expect(result.strategy).toBe("testid");
    expect(result.confidence).toBeGreaterThanOrEqual(90);
  });

  it("resolves by accessible role and name", () => {
    document.body.innerHTML = `<button>Open settings</button>`;
    const result = resolveActionTarget(
      actionFor(document.querySelector("button")!),
      { document },
    );
    expect(result.status).toBe("resolved");
    expect(result.element?.textContent).toBe("Open settings");
  });

  it("refuses ambiguous elements", () => {
    document.body.innerHTML = `<button>Delete</button><button>Delete</button>`;
    const result = resolveActionTarget(
      actionFor(document.querySelector("button")!),
      { document },
    );
    expect(result.status).toBe("ambiguous");
    expect(result.element).toBeUndefined();
    expect(result.candidates.length).toBeGreaterThan(1);
  });

  it("uses parent context to disambiguate identical controls", () => {
    document.body.innerHTML = `
      <section id="billing" aria-label="Billing"><button>Delete</button></section>
      <section id="profile" aria-label="Profile"><button>Delete</button></section>
    `;
    const target = document.querySelector("#billing button")!;
    const result = resolveActionTarget(actionFor(target), { document });
    expect(result.status).toBe("resolved");
    expect(result.element).toBe(target);
  });

  it("refuses hidden elements", () => {
    document.body.innerHTML = `<button hidden>Save</button>`;
    const result = resolveActionTarget(
      actionFor(document.querySelector("button")!),
      { document },
    );
    expect(result.status).toBe("not_visible");
    expect(result.element).toBeUndefined();
  });

  it("refuses disabled elements", () => {
    document.body.innerHTML = `<button disabled>Save</button>`;
    const result = resolveActionTarget(
      actionFor(document.querySelector("button")!),
      { document },
    );
    expect(result.status).toBe("disabled");
    expect(result.element).toBeUndefined();
  });

  it("reports low-confidence coordinate-only matches without clicking", () => {
    document.body.innerHTML = `<button id="visual">Visual</button>`;
    const button = document.querySelector("button")!;
    (document as unknown as { elementFromPoint: () => Element }).elementFromPoint =
      () => button;
    const action = actionFor(button, {
      locators: [
        {
          strategy: "visual",
          selector: "#visual",
          score: 14,
          uniqueAtCapture: false,
        },
      ],
    });
    const withoutFallback = resolveActionTarget(action, { document });
    expect(withoutFallback.status).toBe("not_found");

    const withFallback = resolveActionTarget(action, {
      document,
      allowVisualFallback: true,
    });
    expect(withFallback.status).toBe("low_confidence");
    expect(withFallback.element).toBeUndefined();
  });

  it("falls back to a unique CSS path", () => {
    document.body.innerHTML = `<div><button>Only</button></div>`;
    const button = document.querySelector("button")!;
    const action = actionFor(button, {
      locators: buildLocatorCandidates(button).filter(
        (locator) => locator.strategy === "css_path",
      ),
    });
    expect(resolveActionTarget(action, { document }).status).toBe("resolved");
  });

  it("resolves text within a parent context", () => {
    document.body.innerHTML = `<section><button>Pay now</button></section>`;
    const button = document.querySelector("button")!;
    const action = actionFor(button, {
      locators: buildLocatorCandidates(button).filter(
        (locator) => locator.strategy === "text_parent",
      ),
    });
    const result = resolveActionTarget(action, { document });
    expect(result.status).toBe("resolved");
    expect(result.element).toBe(button);
  });

  it("returns not_found when there are no locators", () => {
    document.body.innerHTML = `<button>Save</button>`;
    const action = actionFor(document.querySelector("button")!, { locators: [] });
    expect(resolveActionTarget(action, { document }).status).toBe("not_found");
  });
});
