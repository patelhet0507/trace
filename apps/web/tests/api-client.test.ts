// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ApiError,
  apiRequest,
  getAccessToken,
  setAccessToken,
} from "../src/api/client";

afterEach(() => {
  setAccessToken(null);
  vi.unstubAllGlobals();
});

function stubFetch(response: unknown) {
  const fetchMock = vi.fn(
    async (_input: RequestInfo | URL, _init?: RequestInit) => response,
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("API client", () => {
  it("stores the access token and attaches it as a bearer header", async () => {
    setAccessToken("token-1");
    expect(getAccessToken()).toBe("token-1");
    const fetchMock = stubFetch({
      ok: true,
      status: 200,
      json: async () => ({ value: 1 }),
    });
    const result = await apiRequest<{ value: number }>("/api/v1/overview");
    expect(result.value).toBe(1);
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect((init.headers as Record<string, string>).Authorization).toBe(
      "Bearer token-1",
    );
  });

  it("does not attach auth for public requests", async () => {
    setAccessToken("token-1");
    const fetchMock = stubFetch({ ok: true, status: 200, json: async () => ({}) });
    await apiRequest("/api/v1/shares/public-token", { auth: false });
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect((init.headers as Record<string, string>).Authorization).toBeUndefined();
  });

  it("surfaces backend error envelopes", async () => {
    stubFetch({
      ok: false,
      status: 403,
      json: async () => ({
        error: { code: "import_not_allowed", message: "View only" },
      }),
    });
    await expect(apiRequest("/api/v1/shares/x")).rejects.toMatchObject({
      name: "ApiError",
      status: 403,
      code: "import_not_allowed",
      message: "View only",
    });
  });

  it("reports network failures", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("offline");
      }),
    );
    const error = await apiRequest("/api/v1/overview").catch((reason) => reason);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 0, code: "network_error" });
  });

  it("returns undefined for 204 responses", async () => {
    stubFetch({ ok: true, status: 204, json: async () => null });
    await expect(apiRequest("/api/v1/auth/change-password")).resolves.toBeUndefined();
  });
});
