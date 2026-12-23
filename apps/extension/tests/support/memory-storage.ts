import type { StorageAreaLike } from "../../src/lib/storage";

/** Behaves like chrome.storage: values are serialized, not shared by reference. */
export class MemoryStorageArea implements StorageAreaLike {
  private readonly data = new Map<string, unknown>();

  async get(key: string): Promise<Record<string, unknown>> {
    if (!this.data.has(key)) return {};
    return { [key]: structuredClone(this.data.get(key)) };
  }

  async set(items: Record<string, unknown>): Promise<void> {
    for (const [key, value] of Object.entries(items)) {
      this.data.set(key, structuredClone(value));
    }
  }

  async remove(key: string): Promise<void> {
    this.data.delete(key);
  }
}
