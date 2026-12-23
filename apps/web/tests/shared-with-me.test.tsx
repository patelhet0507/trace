// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SharedWithMePage } from "../src/pages/SharedWithMePage";

vi.mock("../src/api/endpoints", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/api/endpoints")>();
  return { ...actual, shareInboxApi: { list: vi.fn(), getPackage: vi.fn() } };
});

vi.mock("../src/components/ExtensionImport", () => ({
  ExtensionImport: () => <button type="button">Send to TRACE extension</button>,
}));

import { shareInboxApi } from "../src/api/endpoints";

beforeEach(() => {
  vi.mocked(shareInboxApi.list).mockResolvedValue({
    total: 2,
    items: [
      {
        share_id: "share-1",
        workflow_name: "Importable flow",
        description: "Can be imported",
        website_origin: "https://example.com",
        action_count: 4,
        action_summary: { click: 4 },
        permission: "duplicate",
        expires_at: "2026-02-01T00:00:00Z",
        created_at: "2026-01-01T00:00:00Z",
        shared_by_display_name: "Alice",
      },
      {
        share_id: "share-2",
        workflow_name: "Read-only flow",
        description: null,
        website_origin: "https://other.example",
        action_count: 2,
        action_summary: { click: 2 },
        permission: "view",
        expires_at: null,
        created_at: "2026-01-01T00:00:00Z",
        shared_by_display_name: "Bob",
      },
    ],
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("SharedWithMePage", () => {
  it("renders invited shares and only offers import for duplicate permission", async () => {
    render(
      <MemoryRouter>
        <SharedWithMePage />
      </MemoryRouter>,
    );
    expect(await screen.findByText("Importable flow")).toBeTruthy();
    expect(screen.getByText("Read-only flow")).toBeTruthy();
    expect(screen.getByText("Can import")).toBeTruthy();
    expect(screen.getByText("View only")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Send to TRACE extension" })).toBeTruthy();
    expect(screen.getByText(/View-only share/)).toBeTruthy();
  });

  it("shows an empty state when nothing was shared", async () => {
    vi.mocked(shareInboxApi.list).mockResolvedValue({ total: 0, items: [] });
    render(
      <MemoryRouter>
        <SharedWithMePage />
      </MemoryRouter>,
    );
    expect(await screen.findByText("Nothing shared with you")).toBeTruthy();
  });
});
