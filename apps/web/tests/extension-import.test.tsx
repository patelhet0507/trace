// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ExtensionImport } from "../src/components/ExtensionImport";

vi.mock("../src/extension-bridge", () => ({
  detectExtension: vi.fn(),
  requestWorkflowImport: vi.fn(),
  getImportStatus: vi.fn(),
}));

import {
  detectExtension,
  getImportStatus,
  requestWorkflowImport,
} from "../src/extension-bridge";

const PING = {
  ok: true as const,
  extensionVersion: "0.1.0",
  protocolVersion: 1 as const,
  nonce: "nonce_1234567890abcdef",
  expiresAt: "2026-01-01T12:02:00.000Z",
  capabilities: ["workflow-import-v1" as const],
};

beforeEach(() => {
  vi.mocked(detectExtension).mockResolvedValue(PING);
  vi.mocked(requestWorkflowImport).mockResolvedValue({
    ok: true,
    importId: "import-1",
    status: "pending_approval",
    requiresApproval: true,
  });
  vi.mocked(getImportStatus).mockResolvedValue({
    ok: true,
    importId: "import-1",
    status: "approved",
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("ExtensionImport", () => {
  it("sends the package after detection and shows the approval result", async () => {
    const getPackage = vi.fn(async () => ({ packageVersion: 1 }));
    render(<ExtensionImport getPackage={getPackage} />);

    expect(await screen.findByText(/TRACE extension detected/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Send to TRACE extension" }));

    await waitFor(() => expect(getPackage).toHaveBeenCalled());
    await waitFor(() =>
      expect(requestWorkflowImport).toHaveBeenCalledWith(PING.nonce, {
        packageVersion: 1,
      }),
    );
    expect(await screen.findByText(/Imported. Review it in the extension/)).toBeTruthy();
  });

  it("offers retry when the extension is missing", async () => {
    vi.mocked(detectExtension).mockResolvedValue(null);
    render(<ExtensionImport getPackage={vi.fn()} />);
    expect(await screen.findByText("TRACE extension not detected")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry detection" })).toBeTruthy();
  });
});
