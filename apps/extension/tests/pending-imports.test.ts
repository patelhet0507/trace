import { describe, expect, it } from "vitest";
import {
  PendingImportLimitError,
  PendingImportStore,
} from "../src/handshake/pending-imports";
import { MemoryStorageArea } from "./support/memory-storage";
import { packageFixture } from "./support/workflow-fixture";

function setup() {
  let now = Date.parse("2026-01-01T12:00:00.000Z");
  let counter = 0;
  const area = new MemoryStorageArea();
  const store = new PendingImportStore(
    area,
    () => now,
    () => `import-${++counter}`,
  );
  return {
    store,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe("PendingImportStore", () => {
  it("quarantines an import until a decision is made", async () => {
    const { store } = setup();
    const record = await store.create("https://trace.app", packageFixture(), [
      "warning",
    ]);
    expect(record.status).toBe("pending_approval");
    expect(await store.listPending()).toHaveLength(1);

    const decided = await store.decide(record.importId, "approved");
    expect(decided.status).toBe("approved");
    expect(await store.listPending()).toHaveLength(0);
    const stored = await store.get(record.importId);
    expect(stored).toMatchObject({ status: "approved" });
    // Payload is discarded as soon as the recipient decides.
    expect(stored?.package).toBeUndefined();
  });

  it("is idempotent for the same decision but rejects conflicting ones", async () => {
    const { store } = setup();
    const record = await store.create("https://trace.app", packageFixture(), []);
    await store.decide(record.importId, "approved");
    await expect(store.decide(record.importId, "approved")).resolves.toMatchObject({
      status: "approved",
    });
    await expect(store.decide(record.importId, "rejected")).rejects.toThrow(
      /already decided/,
    );
  });

  it("expires undecided imports after 24 hours", async () => {
    const { store, advance } = setup();
    const record = await store.create("https://trace.app", packageFixture(), []);
    advance(24 * 60 * 60 * 1000 + 1);
    expect(await store.get(record.importId)).toBeUndefined();
  });

  it("expires decided imports after the status window", async () => {
    const { store, advance } = setup();
    const record = await store.create("https://trace.app", packageFixture(), []);
    await store.decide(record.importId, "rejected");
    advance(15 * 60 * 1000 + 1);
    expect(await store.get(record.importId)).toBeUndefined();
  });

  it("caps pending imports to prevent storage abuse", async () => {
    const { store } = setup();
    await store.create("https://trace.app", packageFixture(), []);
    await store.create("https://trace.app", packageFixture(), []);
    await store.create("https://trace.app", packageFixture(), []);
    await expect(
      store.create("https://trace.app", packageFixture(), []),
    ).rejects.toBeInstanceOf(PendingImportLimitError);
  });
});
