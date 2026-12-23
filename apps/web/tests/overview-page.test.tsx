// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OverviewPage } from "../src/pages/OverviewPage";

vi.mock("../src/api/endpoints", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/api/endpoints")>();
  return { ...actual, overviewApi: { get: vi.fn() } };
});

import { overviewApi } from "../src/api/endpoints";

beforeEach(() => {
  vi.mocked(overviewApi.get).mockResolvedValue({
    workflow_count: 7,
    replay_count: 5,
    replay_succeeded_count: 4,
    replay_failed_count: 1,
    replay_active_count: 1,
    share_count: 2,
    shared_with_me_count: 3,
    recent_workflows: [
      {
        id: "wf-1",
        name: "Checkout flow",
        website_origin: "https://shop.example",
        action_count: 12,
        updated_at: "2026-01-02T00:00:00Z",
      },
    ],
    recent_replays: [
      {
        id: "run-1",
        workflow_id: "wf-1",
        workflow_name: "Checkout flow",
        status: "completed",
        created_at: "2026-01-03T00:00:00Z",
      },
    ],
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("OverviewPage", () => {
  it("renders real aggregated counts and recent activity", async () => {
    render(
      <MemoryRouter>
        <OverviewPage />
      </MemoryRouter>,
    );
    expect(await screen.findByText("80%")).toBeTruthy();
    expect(screen.getByText("1 active right now")).toBeTruthy();
    expect(screen.getByText("4 succeeded · 1 failed")).toBeTruthy();
    expect(screen.getAllByText("Checkout flow").length).toBeGreaterThan(0);
    expect(screen.getByText("Completed")).toBeTruthy();
    expect(screen.getByText(/3 workflow shares are waiting/)).toBeTruthy();
  });

  it("shows honest empty states when there is no activity", async () => {
    vi.mocked(overviewApi.get).mockResolvedValue({
      workflow_count: 0,
      replay_count: 0,
      replay_succeeded_count: 0,
      replay_failed_count: 0,
      replay_active_count: 0,
      share_count: 0,
      shared_with_me_count: 0,
      recent_workflows: [],
      recent_replays: [],
    });
    render(
      <MemoryRouter>
        <OverviewPage />
      </MemoryRouter>,
    );
    expect(await screen.findByText("No workflows yet")).toBeTruthy();
    expect(screen.getByText("No replay runs yet")).toBeTruthy();
  });
});
