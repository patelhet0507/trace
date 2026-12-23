import type { StoredWorkflow } from "../../src/lib/db";
import { packageFixture } from "./workflow-fixture";

export function storedWorkflow(
  overrides: Partial<StoredWorkflow> = {},
): StoredWorkflow {
  return {
    id: "123e4567-e89b-42d3-a456-426614174010",
    name: "Example login flow",
    description: "Signs in to the example app",
    websiteOrigin: "https://example.com",
    schemaVersion: "1.0",
    createdAt: "2026-01-01T12:00:00.000Z",
    updatedAt: "2026-01-01T12:00:00.000Z",
    requiresReplayConfirmation: true,
    actions: packageFixture().workflow.actions,
    ...overrides,
  };
}
