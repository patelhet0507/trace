// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import {
  buildElementFingerprint,
  buildLocatorCandidates,
  getAccessibleName,
  getRole,
} from "../src/content/fingerprint";

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("accessible names and roles", () => {
  it("computes names from labels, aria-label and text", () => {
    document.body.innerHTML = `
      <label for="email">Email address</label>
      <input id="email" />
      <button id="close" aria-label="Close dialog">×</button>
      <button id="save">Save changes</button>
    `;
    expect(getAccessibleName(document.getElementById("email")!)).toBe("Email address");
    expect(getAccessibleName(document.getElementById("close")!)).toBe("Close dialog");
    expect(getAccessibleName(document.getElementById("save")!)).toBe("Save changes");
  });

  it("uses aria-labelledby references", () => {
    document.body.innerHTML = `
      <span id="label-a">Billing</span><span id="label-b">email</span>
      <input id="target" aria-labelledby="label-a label-b" />
    `;
    expect(getAccessibleName(document.getElementById("target")!)).toBe("Billing email");
  });

  it("maps implicit and explicit roles", () => {
    document.body.innerHTML = `
      <button id="b">B</button>
      <a id="a" href="/x">A</a>
      <a id="no-href">No</a>
      <select id="s"><option>One</option></select>
      <input id="cb" type="checkbox" />
      <div id="custom" role="switch">S</div>
    `;
    expect(getRole(document.getElementById("b")!)).toBe("button");
    expect(getRole(document.getElementById("a")!)).toBe("link");
    expect(getRole(document.getElementById("no-href")!)).toBeUndefined();
    expect(getRole(document.getElementById("s")!)).toBe("combobox");
    expect(getRole(document.getElementById("cb")!)).toBe("checkbox");
    expect(getRole(document.getElementById("custom")!)).toBe("switch");
  });
});

describe("element fingerprints", () => {
  it("captures identity, context, neighbours and a DOM path", () => {
    document.body.innerHTML = `
      <section id="container" aria-label="Checkout">
        <button data-testid="save-btn" name="save" class="primary">Save <span>changes</span></button>
        <button>Cancel</button>
      </section>
    `;
    const button = document.querySelector('[data-testid="save-btn"]')!;
    const fingerprint = buildElementFingerprint(button);
    expect(fingerprint).toMatchObject({
      tag: "button",
      testId: "save-btn",
      name: "save",
      role: "button",
      accessibleName: "Save changes",
      visibleText: "Save changes",
    });
    expect(fingerprint.parent?.tag).toBe("section");
    expect(fingerprint.parent?.accessibleName).toBe("Checkout");
    expect(fingerprint.neighbors?.[0]?.accessibleName).toBe("Cancel");
    expect(fingerprint.domPath).toBeTruthy();
  });

  it("never includes input values or query strings from links", () => {
    document.body.innerHTML = `
      <label for="email">Email</label>
      <input id="email" name="email" value="hunter2@example.com" />
      <a id="link" href="https://example.com/path?token=super-secret#frag">Open</a>
    `;
    const input = document.getElementById("email")!;
    const link = document.getElementById("link")!;
    const inputFingerprint = JSON.stringify(buildElementFingerprint(input));
    const locatorJson = JSON.stringify(buildLocatorCandidates(input));
    expect(inputFingerprint).not.toContain("hunter2");
    expect(locatorJson).not.toContain("hunter2");

    const linkFingerprint = buildElementFingerprint(link);
    expect(linkFingerprint.attributes.href).toBe("https://example.com/path");
    expect(JSON.stringify(linkFingerprint)).not.toContain("super-secret");
  });

  it("never includes contenteditable drafts in text or parent context", () => {
    document.body.innerHTML = `
      <main><div id="editor" contenteditable="true" aria-label="Message">secret draft</div></main>
    `;
    const editor = document.getElementById("editor")!;
    const fingerprint = buildElementFingerprint(editor);
    const serialized = JSON.stringify(fingerprint);
    expect(serialized).not.toContain("secret draft");
    expect(fingerprint.parent?.text ?? "").not.toContain("secret draft");
  });

  it("records open shadow DOM paths", () => {
    document.body.innerHTML = `<div id="host"></div>`;
    const host = document.getElementById("host")!;
    const shadow = host.attachShadow({ mode: "open" });
    shadow.innerHTML = `<button id="inner">Inner action</button>`;
    const inner = shadow.getElementById ? shadow.getElementById("inner")! : shadow.querySelector("#inner")!;
    const fingerprint = buildElementFingerprint(inner);
    expect(fingerprint.shadowPath?.length).toBe(1);
    expect(fingerprint.shadowPath?.[0]).toContain("host");
    expect(fingerprint.accessibleName).toBe("Inner action");
  });
});

describe("semantic locator candidates", () => {
  it("prioritizes unique stable locators", () => {
    document.body.innerHTML = `<button data-testid="save" id="save-button" name="save">Save</button>`;
    const button = document.querySelector("button")!;
    const locators = buildLocatorCandidates(button);
    expect(locators[0]).toMatchObject({
      strategy: "testid",
      uniqueAtCapture: true,
    });
    expect(locators[0]?.score).toBeGreaterThan(90);
    expect(locators.some((locator) => locator.strategy === "id")).toBe(true);
    expect(locators.some((locator) => locator.strategy === "role_name")).toBe(true);
    expect(locators.some((locator) => locator.strategy === "css_path")).toBe(true);
    expect(locators.length).toBeLessThanOrEqual(10);
  });

  it("marks duplicated role/name candidates as non-unique", () => {
    document.body.innerHTML = `
      <button>Delete</button><button>Delete</button>
    `;
    const button = document.querySelector("button")!;
    const roleLocator = buildLocatorCandidates(button).find(
      (locator) => locator.strategy === "role_name",
    );
    expect(roleLocator).toMatchObject({ uniqueAtCapture: false });
    expect(roleLocator?.score).toBeLessThan(80);
  });
});
