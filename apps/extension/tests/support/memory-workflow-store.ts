import type { StoredWorkflow, WorkflowStore } from "../../src/lib/db";

export class MemoryWorkflowStore implements WorkflowStore {
  private readonly workflows = new Map<string, StoredWorkflow>();

  async save(workflow: StoredWorkflow): Promise<void> {
    this.workflows.set(workflow.id, structuredClone(workflow));
  }

  async get(id: string): Promise<StoredWorkflow | undefined> {
    const workflow = this.workflows.get(id);
    return workflow ? structuredClone(workflow) : undefined;
  }

  async list(): Promise<StoredWorkflow[]> {
    return [...this.workflows.values()]
      .map((workflow) => structuredClone(workflow))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async delete(id: string): Promise<void> {
    this.workflows.delete(id);
  }

  async findBySourceShare(sourceShareId: string): Promise<StoredWorkflow | undefined> {
    const workflow = [...this.workflows.values()].find(
      (item) => item.sourceShareId === sourceShareId,
    );
    return workflow ? structuredClone(workflow) : undefined;
  }
}
