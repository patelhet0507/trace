// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../src/api/client";
import type { SharePreview } from "../src/api/types";
import { SharePreviewPage } from "../src/pages/SharePreviewPage";

vi.mock("../src/api/endpoints", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/api/endpoints")>();
  return {
    ...actual,
    publicShareApi: {
      ...actual.publicShareApi,
      preview: vi.fn(),
      getPackage: vi.fn(),
    },
  };
});

import { publicShareApi } from "../src/api/endpoints";

const PING = {
  ok: true,
  extensionVersion: "0.1.0",
  protocolVersion: 1,
  nonce: "nonce_1234567890abcdef",
  expiresAt: "2026-01-01T12:02:00.000Z",
  capabilities: ["workflow-import-v1"],
};

const WORKFLOW_PACKAGE = {
  packageVersion: 1,
  share: { permission: "duplicate" },
  workflow: { name: "Example login flow" },
};

function preview(overrides: Partial<SharePreview> = {}): SharePreview {
  return {
    share_id: "share-1",
    workflow_name: "Example login flow",
    description: "Signs in and opens the dashboard",
    website_origin: "https://example.com",
    action_count: 12,
    action_summary: { click: 8, input: 3, navigation: 1 },
    permission: "duplicate",
    expires_at: "2026-02-01T00:00:00Z",
    created_at: "2026-01-01T00:00:00Z",
    shared_by_display_name: "Alice",
    ...overrides,
  };
}

type Handler = (message: Record<string, unknown>) => unknown;

function installExtensionMock(handlers: Record<string, Handler>) {
  const sendMessage = vi.fn(async (_extensionId: string, raw: unknown) => {
    const message = raw as Record<string, unknown>;
    const handler = handlers[String(message.type)];
    if (!handler) throw new Error(`No mock for ${String(message.type)}`);
    return handler(message);
  });
  vi.stubGlobal("chrome", { runtime: { sendMessage } });
  return sendMessage;
}

beforeEach(() => {
  vi.stubEnv("VITE_TRACE_EXTENSION_ID", "test-extension-id");
  vi.mocked(publicShareApi.preview).mockResolvedValue(preview());
  vi.mocked(publicShareApi.getPackage).mockResolvedValue(WORKFLOW_PACKAGE);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("shared workflow preview", () => {
  it("previews the workflow and sends it to the extension for explicit approval", async () => {
    let sentPackage: unknown;
    const sendMessage = installExtensionMock({
      TRACE_PING: () => PING,
      TRACE_IMPORT_WORKFLOW: (message) => {
        sentPackage = message.package;
        return {
          ok: true,
          importId: "import-123",
          status: "pending_approval",
          requiresApproval: true,
        };
      },
      TRACE_IMPORT_STATUS: () => ({
        ok: true,
        importId: "import-123",
        status: "pending_approval",
      }),
    });

    render(<SharePreviewPage token="share-token-1234567890" />);

    expect(await screen.findByText("Example login flow")).toBeTruthy();
    expect(await screen.findByText("TRACE extension detected")).toBeTruthy();
    expect(
      screen.getByText(/Cookies, passwords and login sessions are never transferred/),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Send workflow to TRACE" }));

    await waitFor(() =>
      expect(publicShareApi.getPackage).toHaveBeenCalledWith("share-token-1234567890"),
    );
    await waitFor(() =>
      expect(sendMessage).toHaveBeenCalledWith(
        "test-extension-id",
        expect.objectContaining({
          type: "TRACE_IMPORT_WORKFLOW",
          nonce: PING.nonce,
        }),
      ),
    );
    expect(sentPackage).toEqual(WORKFLOW_PACKAGE);
    expect(await screen.findByText("Waiting for approval")).toBeTruthy();
    expect(screen.getByText(/Nothing runs automatically/)).toBeTruthy();
  });

  it("shows the approved state without starting a replay", async () => {
    installExtensionMock({
      TRACE_PING: () => PING,
      TRACE_IMPORT_WORKFLOW: () => ({
        ok: true,
        importId: "import-123",
        status: "pending_approval",
        requiresApproval: true,
      }),
      TRACE_IMPORT_STATUS: () => ({
        ok: true,
        importId: "import-123",
        status: "approved",
      }),
    });

    render(<SharePreviewPage token="share-token-1234567890" />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Send workflow to TRACE" }),
    );
    expect(await screen.findByText("Workflow imported")).toBeTruthy();
    expect(screen.getByText(/Review it in the extension/)).toBeTruthy();
  });

  it("keeps view-only shares read-only", async () => {
    vi.mocked(publicShareApi.preview).mockResolvedValue(preview({ permission: "view" }));
    render(<SharePreviewPage token="share-token-1234567890" />);

    expect(await screen.findByText("Example login flow")).toBeTruthy();
    const button = screen.getByRole("button", { name: "View only" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(screen.queryByRole("button", { name: "Send workflow to TRACE" })).toBeNull();
    expect(screen.getByText(/viewing only/)).toBeTruthy();
  });

  it("offers detection retry when the extension is missing", async () => {
    render(<SharePreviewPage token="share-token-1234567890" />);
    expect(await screen.findByText("Extension not detected")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry detection" }));
    expect(await screen.findByText("Extension not detected")).toBeTruthy();
  });

  it("renders an unavailable share error", async () => {
    vi.mocked(publicShareApi.preview).mockRejectedValue(
      new ApiError(
        404,
        "share_unavailable",
        "This share link is invalid, expired or revoked",
      ),
    );
    render(<SharePreviewPage token="share-token-1234567890" />);
    expect(
      await screen.findByText("This share link is invalid, expired or revoked"),
    ).toBeTruthy();
    expect(screen.getByText(/Expired and revoked links intentionally look the same/)).toBeTruthy();
  });

  it("explains invited-only links without a fake sign-in button", async () => {
    vi.mocked(publicShareApi.preview).mockRejectedValue(
      new ApiError(
        401,
        "authentication_required",
        "This share link is limited to invited users. Sign in to continue.",
      ),
    );
    render(<SharePreviewPage token="share-token-1234567890" />);
    expect(
      await screen.findByText(/This share was limited to invited users/),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /sign in/i })).toBeNull();
  });
});
