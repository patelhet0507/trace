// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkflowSummary } from "../src/api/types";
import { WorkflowsPage } from "../src/pages/WorkflowsPage";

vi.mock("../src/api/endpoints", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/api/endpoints")>();
  return {
    ...actual,
    workflowsApi: { list: vi.fn(), update: vi.fn() },
  };
});

import { workflowsApi } from "../src/api/endpoints";

const workflow: WorkflowSummary = {
  id: "wf-1",
  name: "Checkout flow",
  description: "Adds an item and pays",
  website_origin: "https://shop.example",
  is_favorite: false,
  action_count: 12,
  latest_version_id: "version-1",
  latest_version_number: 3,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-02T00:00:00Z",
};

beforeEach(() => {
  vi.mocked(workflowsApi.list).mockResolvedValue({
    items: [workflow],
    total: 1,
    limit: 20,
    offset: 0,
  });
  vi.mocked(workflowsApi.update).mockResolvedValue({
    ...workflow,
    is_favorite: true,
    versions: [],
    latest_steps: [],
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("WorkflowsPage", () => {
  it("lists real workflows with version and action counts", async () => {
    render(
      <MemoryRouter>
        <WorkflowsPage />
      </MemoryRouter>,
    );
    expect(await screen.findByText("Checkout flow")).toBeTruthy();
    expect(screen.getByText("12 actions")).toBeTruthy();
    expect(screen.getByText("v3")).toBeTruthy();
  });

  it("toggles a favorite through the API", async () => {
    render(
      <MemoryRouter>
        <WorkflowsPage />
      </MemoryRouter>,
    );
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Add Checkout flow to favorites",
      }),
    );
    await waitFor(() =>
      expect(workflowsApi.update).toHaveBeenCalledWith("wf-1", {
        is_favorite: true,
      }),
    );
    expect(await screen.findByText(/Added “Checkout flow” to favorites/)).toBeTruthy();
  });

  it("search is sent to the backend after debouncing", async () => {
    render(
      <MemoryRouter>
        <WorkflowsPage />
      </MemoryRouter>,
    );
    await screen.findByText("Checkout flow");
    fireEvent.change(screen.getByLabelText("Search workflows"), {
      target: { value: "login" },
    });
    await waitFor(
      () =>
        expect(workflowsApi.list).toHaveBeenLastCalledWith(
          expect.objectContaining({ search: "login", offset: 0 }),
        ),
      { timeout: 2000 },
    );
  });
});
