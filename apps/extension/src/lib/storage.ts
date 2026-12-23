/**
 * Thin wrapper so handshake/storage logic can be tested without the Chrome
 * runtime. Only the small surface TRACE needs is exposed.
 */
export interface StorageAreaLike {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(key: string): Promise<void>;
}

export function chromeStorageArea(area: chrome.storage.StorageArea): StorageAreaLike {
  return {
    get: (key) => area.get(key),
    set: (items) => area.set(items),
    remove: (key) => area.remove(key),
  };
}
