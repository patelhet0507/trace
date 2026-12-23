import type { SharedWorkflowPackage } from "@trace/workflow-schema";
import type { StorageAreaLike } from "../lib/storage";

export const PENDING_IMPORTS_KEY = "trace_pending_imports_v1";

const PENDING_TTL_MS = 24 * 60 * 60 * 1000;
const DECIDED_TTL_MS = 15 * 60 * 1000;
const MAX_PENDING = 3;
const MAX_RECORDS = 12;

export type ImportDecision = "approved" | "rejected";
export type PendingImportStatus = "pending_approval" | ImportDecision;

export interface PendingImportRecord {
  importId: string;
  workflowName: string;
  senderOrigin: string;
  createdAt: string;
  expiresAt: number;
  status: PendingImportStatus;
  decidedAt?: string;
  /** Dropped as soon as the recipient decides; only kept while pending. */
  package?: SharedWorkflowPackage;
  warnings: string[];
}

export type PendingImportReview = PendingImportRecord & {
  status: "pending_approval";
  package: SharedWorkflowPackage;
};

export class PendingImportLimitError extends Error {
  constructor() {
    super("Too many pending imports");
    this.name = "PendingImportLimitError";
  }
}

/**
 * Quarantine for workflows delivered by the web page. Nothing here is replayed
 * or merged into the user's workflow list until the recipient approves it.
 */
export class PendingImportStore {
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly area: StorageAreaLike,
    private readonly clock: () => number = Date.now,
    private readonly makeId: () => string = () => crypto.randomUUID(),
  ) {}

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.queue.then(operation, operation);
    this.queue = next.catch(() => undefined);
    return next;
  }

  private async readRaw(): Promise<PendingImportRecord[]> {
    const stored = await this.area.get(PENDING_IMPORTS_KEY);
    const raw = stored[PENDING_IMPORTS_KEY];
    if (!Array.isArray(raw)) return [];
    const records: PendingImportRecord[] = [];
    for (const value of raw) {
      if (!value || typeof value !== "object") continue;
      const record = value as PendingImportRecord;
      if (
        typeof record.importId === "string" &&
        typeof record.workflowName === "string" &&
        typeof record.senderOrigin === "string" &&
        typeof record.expiresAt === "number" &&
        typeof record.status === "string" &&
        (record.package === undefined ||
          (record.package && typeof record.package === "object"))
      ) {
        records.push(record);
      }
    }
    return records;
  }

  private prune(records: PendingImportRecord[], now: number): PendingImportRecord[] {
    return records
      .filter((record) => {
        if (record.status === "pending_approval") return record.expiresAt > now;
        const decidedAt = record.decidedAt ? Date.parse(record.decidedAt) : 0;
        return Number.isFinite(decidedAt) && now - decidedAt < DECIDED_TTL_MS;
      })
      .slice(0, MAX_RECORDS);
  }

  private async write(records: PendingImportRecord[]): Promise<void> {
    await this.area.set({ [PENDING_IMPORTS_KEY]: records });
  }

  create(
    senderOrigin: string,
    workflowPackage: SharedWorkflowPackage,
    warnings: string[],
  ): Promise<PendingImportRecord> {
    return this.serialize(async () => {
      const now = this.clock();
      const records = this.prune(await this.readRaw(), now);
      const pendingCount = records.filter(
        (record) => record.status === "pending_approval",
      ).length;
      if (pendingCount >= MAX_PENDING) throw new PendingImportLimitError();

      const record: PendingImportRecord = {
        importId: this.makeId(),
        workflowName: workflowPackage.workflow.name,
        senderOrigin,
        createdAt: new Date(now).toISOString(),
        expiresAt: now + PENDING_TTL_MS,
        status: "pending_approval",
        package: workflowPackage,
        warnings: warnings.slice(0, 10),
      };
      records.unshift(record);
      await this.write(records);
      return record;
    });
  }

  get(importId: string): Promise<PendingImportRecord | undefined> {
    return this.serialize(async () => {
      const records = this.prune(await this.readRaw(), this.clock());
      return records.find((record) => record.importId === importId);
    });
  }

  list(): Promise<PendingImportRecord[]> {
    return this.serialize(async () => this.prune(await this.readRaw(), this.clock()));
  }

  listPending(): Promise<PendingImportReview[]> {
    return this.list().then((records) =>
      records.filter(
        (record): record is PendingImportReview =>
          record.status === "pending_approval" && record.package !== undefined,
      ),
    );
  }

  decide(importId: string, decision: ImportDecision): Promise<PendingImportRecord> {
    return this.serialize(async () => {
      const now = this.clock();
      const records = this.prune(await this.readRaw(), now);
      const record = records.find((item) => item.importId === importId);
      if (!record) throw new Error("Import not found or expired");
      if (record.status === decision) return record;
      if (record.status !== "pending_approval") {
        throw new Error("This import was already decided");
      }
      record.status = decision;
      record.decidedAt = new Date(now).toISOString();
      // Minimize retention: the workflow payload is no longer needed once
      // decided (approved data lives in IndexedDB, rejected data is discarded).
      delete record.package;
      await this.write(records);
      return record;
    });
  }
}
