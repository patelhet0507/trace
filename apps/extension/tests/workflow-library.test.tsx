// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkflowAction } from "@trace/workflow-schema";
import { WorkflowLibrary } from "../src/popup/WorkflowLibrary";
import { MemoryWorkflowStore } from "./support/memory-workflow-store";
import { storedWorkflow } from "./support/workflow-store-fixture";

afterEach(cleanup);

async function renderLibrary(workflowOverrides = {}) {
  const store = new MemoryWorkflowStore();
  const workflow = storedWorkflow(workflowOverrides);
  await store.save(workflow);
  const onChanged = vi.fn();
  render(
    <WorkflowLibrary
      workflows={[workflow]}
      store={store}
      onChanged={onChanged}
    />,
  );
  return { store, workflow, onChanged };
}

function expand(workflowName: string) {
  fireEvent.click(screen.getByRole("button", { name: new RegExp(workflowName) }));
}

describe("WorkflowLibrary", () => {
  it("searches workflows and shows an empty result state", async () => {
    await renderLibrary();
    const search = screen.getByLabelText("Search workflows");
    fireEvent.change(search, { target: { value: "does-not-exist" } });
    expect(screen.getByText("No matching workflows")).toBeTruthy();
    fireEvent.change(search, { target: { value: "example" } });
    expect(screen.getByText("Example login flow")).toBeTruthy();
  });

  it("renders the action timeline without any captured value", async () => {
    const approved: WorkflowAction = {
      ...storedWorkflow().actions[1]!,
      id: "act_input_approved",
      type: "input",
      sensitive: false,
      valueIncluded: true,
      userApproved: true,
      redacted: false,
      value: "alice@example.com",
    } as WorkflowAction;
    await renderLibrary({ actions: [approved] });
    expand("Example login flow");
    expect(screen.getByText("Action timeline")).toBeTruthy();
    expect(screen.getByText("Text input")).toBeTruthy();
    expect(screen.getByText("approved value")).toBeTruthy();
    expect(screen.queryByText("alice@example.com")).toBeNull();
  });

  it("renames a workflow in place", async () => {
    const { store, workflow, onChanged } = await renderLibrary();
    expand("Example login flow");
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    fireEvent.change(screen.getByLabelText("Workflow name"), {
      target: { value: "Renamed flow" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Workflow renamed.")).toBeTruthy();
    expect((await store.get(workflow.id))?.name).toBe("Renamed flow");
    expect(onChanged).toHaveBeenCalled();
  });

  it("requires a second click before deleting", async () => {
    const { store, workflow } = await renderLibrary();
    expand("Example login flow");
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(await store.get(workflow.id)).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(await screen.findByText("Workflow deleted.")).toBeTruthy();
    expect(await store.get(workflow.id)).toBeUndefined();
  });
});
