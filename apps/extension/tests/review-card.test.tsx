// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PendingImportReview } from "../src/handshake/pending-imports";
import { ReviewCard } from "../src/popup/ReviewCard";
import {
  FIXTURE_NOW,
  clickAction,
  inputAction,
  packageFixture,
} from "./support/workflow-fixture";

afterEach(cleanup);

function record(): PendingImportReview {
  return {
    importId: "import-1",
    workflowName: "Example login flow",
    senderOrigin: "https://trace.app",
    createdAt: FIXTURE_NOW,
    expiresAt: Date.parse(FIXTURE_NOW) + 60_000,
    status: "pending_approval",
    package: packageFixture(),
    warnings: ["This workflow runs on another origin.", "Never imports cookies."],
  };
}

describe("ReviewCard", () => {
  it("shows the workflow, origin and warnings before any action", () => {
    render(
      <ReviewCard record={record()} busy={false} onApprove={() => {}} onDecline={() => {}} />,
    );
    expect(screen.getByText("Example login flow")).toBeTruthy();
    expect(screen.getAllByText(/example\.com/).length).toBeGreaterThan(0);
    expect(screen.getByText(/another origin/)).toBeTruthy();
    expect(screen.getByText(/Nothing runs until you start a replay/)).toBeTruthy();
  });

  it("lists every step without rendering captured values", () => {
    render(
      <ReviewCard
        record={{
          ...record(),
          package: packageFixture({
            actions: [clickAction(1), inputAction(2, { valueIncluded: true })],
          }),
        }}
        busy={false}
        onApprove={() => {}}
        onDecline={() => {}}
      />,
    );
    expect(screen.getByText(/Review all 2 steps/)).toBeTruthy();
    expect(screen.getByText("Approved value included")).toBeTruthy();
    expect(screen.queryByText("alice@example.com")).toBeNull();
  });

  it("requires explicit button presses to approve or decline", () => {
    const onApprove = vi.fn();
    const onDecline = vi.fn();
    render(
      <ReviewCard
        record={record()}
        busy={false}
        onApprove={onApprove}
        onDecline={onDecline}
      />,
    );
    expect(onApprove).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Import workflow" }));
    expect(onApprove).toHaveBeenCalledWith("import-1");
    fireEvent.click(screen.getByRole("button", { name: "Decline" }));
    expect(onDecline).toHaveBeenCalledWith("import-1");
  });

  it("disables both decisions while an action is in flight", () => {
    render(
      <ReviewCard record={record()} busy onApprove={() => {}} onDecline={() => {}} />,
    );
    expect(
      (screen.getByRole("button", { name: /Working/ }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(
      (screen.getByRole("button", { name: "Decline" }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });
});
