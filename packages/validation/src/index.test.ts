import { describe, expect, it } from "vitest";
import {
  findForbiddenKeys,
  isExactTrustedOrigin,
  isHttpUrl,
  normalizeOrigin,
  parseHttpUrl,
} from "./index";

describe("URL validation", () => {
  it("accepts absolute http(s) URLs", () => {
    expect(isHttpUrl("https://example.com/path?q=1")).toBe(true);
    expect(isHttpUrl("http://localhost:8000")).toBe(true);
  });

  it("rejects dangerous or relative URLs", () => {
    for (const url of [
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "file:///C:/secret",
      "chrome://settings",
      "//example.com",
      "not a url",
      "",
    ]) {
      expect(isHttpUrl(url), url).toBe(false);
    }
  });

  it("rejects URLs with embedded credentials", () => {
    expect(parseHttpUrl("https://user:pass@example.com")).toBeNull();
    expect(parseHttpUrl("https://token@example.com")).toBeNull();
  });
});

describe("origin validation", () => {
  it("normalizes origins", () => {
    expect(normalizeOrigin("https://trace.app/")).toBe("https://trace.app");
    expect(normalizeOrigin("http://localhost:5173/some/path")).toBe(
      "http://localhost:5173",
    );
    expect(normalizeOrigin("javascript:alert(1)")).toBeNull();
  });

  it("requires an exact origin match", () => {
    const allowed = ["https://trace.app"];
    expect(isExactTrustedOrigin("https://trace.app", allowed)).toBe(true);
    expect(isExactTrustedOrigin("https://trace.app/", allowed)).toBe(true);
    expect(isExactTrustedOrigin("https://evil.trace.app", allowed)).toBe(false);
    expect(isExactTrustedOrigin("https://trace.app.evil.com", allowed)).toBe(false);
    expect(isExactTrustedOrigin("http://trace.app", allowed)).toBe(false);
    expect(isExactTrustedOrigin("http://localhost:5173", allowed)).toBe(false);
  });
});

describe("forbidden key scanning", () => {
  it("finds credential keys recursively", () => {
    const findings = findForbiddenKeys({
      workflow: {
        actions: [{ value: "x", cookies: "session=1", nested: { accessToken: "t" } }],
      },
    });
    expect(findings).toEqual([
      "$.workflow.actions[0].cookies",
      "$.workflow.actions[0].nested.accessToken",
    ]);
  });

  it("allows ordinary keys", () => {
    expect(
      findForbiddenKeys({
        workflow: { name: "Login flow", actions: [{ type: "click", value: "x" }] },
      }),
    ).toEqual([]);
  });
});
