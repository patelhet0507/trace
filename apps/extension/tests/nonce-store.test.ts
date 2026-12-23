import { describe, expect, it } from "vitest";
import {
  NONCE_TTL_MS,
  NonceCapacityError,
  NonceStore,
} from "../src/handshake/nonce-store";
import { MemoryStorageArea } from "./support/memory-storage";

function setup() {
  let now = 1_000_000;
  let counter = 0;
  const area = new MemoryStorageArea();
  const store = new NonceStore(
    area,
    () => now,
    () => `nonce_${++counter}_${"a".repeat(24)}`,
  );
  return {
    store,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe("NonceStore", () => {
  it("issues a nonce that can be consumed exactly once", async () => {
    const { store } = setup();
    const { nonce } = await store.issue("https://trace.app");
    expect(await store.consume(nonce, "https://trace.app")).toBe("ok");
    expect(await store.consume(nonce, "https://trace.app")).toBe("reused");
  });

  it("is bound to the origin that requested it", async () => {
    const { store } = setup();
    const { nonce } = await store.issue("https://trace.app");
    expect(await store.consume(nonce, "http://localhost:5173")).toBe(
      "origin_mismatch",
    );
    // A mismatched attempt must not burn the legitimate origin's nonce.
    expect(await store.consume(nonce, "https://trace.app")).toBe("ok");
  });

  it("expires after the TTL", async () => {
    const { store, advance } = setup();
    const { nonce } = await store.issue("https://trace.app");
    advance(NONCE_TTL_MS + 1);
    expect(await store.consume(nonce, "https://trace.app")).toBe("expired");
  });

  it("rejects unknown nonces", async () => {
    const { store } = setup();
    expect(await store.consume("never-issued-nonce", "https://trace.app")).toBe(
      "unknown",
    );
  });

  it("caps outstanding nonces instead of evicting active handshakes", async () => {
    const { store } = setup();
    for (let index = 0; index < 40; index += 1) {
      await store.issue("https://trace.app");
    }
    await expect(store.issue("https://trace.app")).rejects.toBeInstanceOf(
      NonceCapacityError,
    );
  });
});
