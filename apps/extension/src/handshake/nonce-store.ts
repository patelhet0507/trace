import { randomToken } from "../lib/encoding";
import type { StorageAreaLike } from "../lib/storage";

const STORAGE_KEY = "trace_handshake_nonces_v1";
export const NONCE_TTL_MS = 120_000;
const MAX_NONCES = 40;

interface NonceRecord {
  origin: string;
  expiresAt: number;
  usedAt?: number;
}

type NonceState = Record<string, NonceRecord>;

export type NonceConsumeResult =
  | "ok"
  | "unknown"
  | "expired"
  | "reused"
  | "origin_mismatch";

export class NonceCapacityError extends Error {
  constructor() {
    super("Too many handshakes in progress");
    this.name = "NonceCapacityError";
  }
}

/**
 * Short-lived, single-use handshake nonces. A nonce is bound to the exact web
 * origin that requested it and is burned before an import payload is trusted.
 */
export class NonceStore {
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly area: StorageAreaLike,
    private readonly clock: () => number = Date.now,
    private readonly makeToken: () => string = () => randomToken(32),
  ) {}

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.queue.then(operation, operation);
    this.queue = next.catch(() => undefined);
    return next;
  }

  private async read(): Promise<NonceState> {
    const stored = await this.area.get(STORAGE_KEY);
    const raw = stored[STORAGE_KEY];
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    const state: NonceState = {};
    for (const [nonce, value] of Object.entries(raw as Record<string, unknown>)) {
      if (!value || typeof value !== "object") continue;
      const record = value as NonceRecord;
      if (typeof record.origin === "string" && typeof record.expiresAt === "number") {
        state[nonce] = record;
      }
    }
    return state;
  }

  private prune(state: NonceState, now: number): void {
    for (const [nonce, record] of Object.entries(state)) {
      if (record.expiresAt <= now) delete state[nonce];
    }
  }

  private async write(state: NonceState): Promise<void> {
    await this.area.set({ [STORAGE_KEY]: state });
  }

  issue(origin: string): Promise<{ nonce: string; expiresAt: string }> {
    return this.serialize(async () => {
      const now = this.clock();
      const state = await this.read();
      this.prune(state, now);
      if (Object.keys(state).length >= MAX_NONCES) throw new NonceCapacityError();
      const nonce = this.makeToken();
      const expiresAt = now + NONCE_TTL_MS;
      state[nonce] = { origin, expiresAt };
      await this.write(state);
      return { nonce, expiresAt: new Date(expiresAt).toISOString() };
    });
  }

  consume(nonce: string, origin: string): Promise<NonceConsumeResult> {
    return this.serialize(async () => {
      const now = this.clock();
      const state = await this.read();
      const existing = state[nonce];
      if (existing && existing.expiresAt <= now) {
        delete state[nonce];
        this.prune(state, now);
        await this.write(state);
        return "expired";
      }
      this.prune(state, now);
      const record = state[nonce];
      if (!record) {
        await this.write(state);
        return "unknown";
      }
      if (record.origin !== origin) return "origin_mismatch";
      if (record.usedAt !== undefined) return "reused";
      record.usedAt = now;
      await this.write(state);
      return "ok";
    });
  }
}
