import { describe, expect, it } from "vitest";
import { REDACTED, sanitizeRecordedUrl } from "../src/lib/url";

describe("sanitizeRecordedUrl", () => {
  it("keeps ordinary routes and parameters", () => {
    expect(sanitizeRecordedUrl("https://example.com/products?page=2#reviews")).toBe(
      "https://example.com/products?page=2#reviews",
    );
  });

  it("redacts credential-like query parameters", () => {
    const sanitized = sanitizeRecordedUrl(
      "https://example.com/callback?code=abc123&access_token=tok&state=xyz&next=%2Fhome",
    );
    expect(sanitized).toContain(`code=${encodeURIComponent(REDACTED)}`);
    expect(sanitized).toContain(`access_token=${encodeURIComponent(REDACTED)}`);
    expect(sanitized).toContain(`state=${encodeURIComponent(REDACTED)}`);
    expect(sanitized).toContain("next=%2Fhome");
    expect(sanitized).not.toContain("abc123");
    const params = new URL(sanitized).searchParams;
    expect(params.get("access_token")).toBe(REDACTED);
    expect(params.get("code")).toBe(REDACTED);
  });

  it("redacts tokens in query-like fragments but keeps route fragments", () => {
    const tokenHash = sanitizeRecordedUrl(
      "https://example.com/#access_token=secret&state=s1",
    );
    expect(tokenHash).not.toContain("secret");
    expect(decodeURIComponent(tokenHash)).toContain(REDACTED);

    const route = sanitizeRecordedUrl("https://example.com/#/dashboard?tab=overview");
    expect(route).toBe("https://example.com/#/dashboard?tab=overview");

    const routeWithToken = sanitizeRecordedUrl(
      "https://example.com/#/callback?token=abc",
    );
    expect(routeWithToken).toContain("/callback");
    expect(routeWithToken).not.toContain("abc");
  });

  it("strips embedded credentials", () => {
    expect(sanitizeRecordedUrl("https://user:pass@example.com/path")).toBe(
      "https://example.com/path",
    );
  });

  it("leaves non-http values untouched", () => {
    expect(sanitizeRecordedUrl("not a url")).toBe("not a url");
  });
});
