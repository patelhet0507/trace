import type { WorkflowAction } from "@trace/workflow-schema";
import type { ReplayState } from "../replay/types";

/** A workflow that lives in the extension's local IndexedDB. */
export interface StoredWorkflow {
  id: string;
  name: string;
  description?: string;
  websiteOrigin: string;
  schemaVersion: string;
  createdAt: string;
  updatedAt: string;
  sourceShareId?: string;
  sourceWorkflowId?: string;
  sourceVersionId?: string;
  sourceRecordingId?: string;
  sharedBy?: string;
  importedAt?: string;
  /** Replay always requires a fresh confirmation in the UI. */
  requiresReplayConfirmation: true;
  actions: WorkflowAction[];
}

export interface WorkflowStore {
  save(workflow: StoredWorkflow): Promise<void>;
  get(id: string): Promise<StoredWorkflow | undefined>;
  list(): Promise<StoredWorkflow[]>;
  delete(id: string): Promise<void>;
  findBySourceShare(sourceShareId: string): Promise<StoredWorkflow | undefined>;
}

export type RecordingStatus = "recording" | "paused" | "stopped";

export interface RecordingSession {
  id: string;
  name: string;
  websiteOrigin: string;
  startUrl: string;
  startedAt: string;
  updatedAt: string;
  status: RecordingStatus;
  actionCount: number;
  lastError?: string;
  recovered?: boolean;
}

export interface PersistedRecordingAction {
  id: string;
  recordingId: string;
  sequence: number;
  timestamp: string;
  action: WorkflowAction;
}

export interface RecordingStore {
  createSession(session: RecordingSession): Promise<void>;
  getSession(id: string): Promise<RecordingSession | undefined>;
  listSessions(): Promise<RecordingSession[]>;
  setStatus(
    id: string,
    status: RecordingStatus,
    patch?: { lastError?: string; recovered?: boolean },
  ): Promise<RecordingSession>;
  appendAction(recordingId: string, action: WorkflowAction): Promise<PersistedRecordingAction>;
  updateAction(
    recordingId: string,
    actionId: string,
    updater: (action: WorkflowAction) => WorkflowAction,
  ): Promise<PersistedRecordingAction>;
  listActions(recordingId: string): Promise<WorkflowAction[]>;
  deleteSession(recordingId: string): Promise<void>;
}

const DB_NAME = "trace-local";
const DB_VERSION = 3;
const WORKFLOW_STORE = "workflows";
const RECORDING_STORE = "recordings";
const ACTION_STORE = "recordingActions";
const REPLAY_REPORT_STORE = "replayReports";

const connections = new WeakMap<IDBFactory, Promise<IDBDatabase>>();

function openTraceDatabase(factory: IDBFactory = indexedDB): Promise<IDBDatabase> {
  const cached = connections.get(factory);
  if (cached) return cached;
  const connection = new Promise<IDBDatabase>((resolve, reject) => {
    const request = factory.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(WORKFLOW_STORE)) {
        const store = db.createObjectStore(WORKFLOW_STORE, { keyPath: "id" });
        store.createIndex("updatedAt", "updatedAt");
        store.createIndex("sourceShareId", "sourceShareId");
      }
      if (!db.objectStoreNames.contains(RECORDING_STORE)) {
        const store = db.createObjectStore(RECORDING_STORE, { keyPath: "id" });
        store.createIndex("status", "status");
        store.createIndex("updatedAt", "updatedAt");
      }
      if (!db.objectStoreNames.contains(ACTION_STORE)) {
        const store = db.createObjectStore(ACTION_STORE, { keyPath: "id" });
        store.createIndex("recordingId", "recordingId");
        store.createIndex("recordingSequence", ["recordingId", "sequence"], {
          unique: true,
        });
      }
      if (!db.objectStoreNames.contains(REPLAY_REPORT_STORE)) {
        const store = db.createObjectStore(REPLAY_REPORT_STORE, { keyPath: "id" });
        store.createIndex("workflowId", "workflowId");
        store.createIndex("updatedAt", "updatedAt");
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error("Could not open the local TRACE database"));
  });
  connections.set(factory, connection);
  connection.catch(() => connections.delete(factory));
  return connection;
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

async function withTransaction<T>(
  factory: IDBFactory,
  storeNames: string[],
  mode: IDBTransactionMode,
  operation: (tx: IDBTransaction) => Promise<T>,
): Promise<T> {
  const db = await openTraceDatabase(factory);
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(storeNames, mode);
    let result!: T;
    let settled = false;
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    tx.oncomplete = () => {
      if (!settled) {
        settled = true;
        resolve(result);
      }
    };
    tx.onerror = () => fail(tx.error ?? new Error("IndexedDB transaction failed"));
    tx.onabort = () => fail(tx.error ?? new Error("IndexedDB transaction aborted"));
    operation(tx)
      .then((value) => {
        result = value;
      })
      .catch((error: unknown) => {
        try {
          tx.abort();
        } catch {
          // already aborted
        }
        fail(error);
      });
  });
}

export class IndexedDbWorkflowStore implements WorkflowStore {
  constructor(private readonly factory: IDBFactory = indexedDB) {}

  async save(workflow: StoredWorkflow): Promise<void> {
    await withTransaction(this.factory, [WORKFLOW_STORE], "readwrite", async (tx) => {
      await requestToPromise(tx.objectStore(WORKFLOW_STORE).put(workflow));
    });
  }

  async get(id: string): Promise<StoredWorkflow | undefined> {
    return withTransaction(this.factory, [WORKFLOW_STORE], "readonly", (tx) =>
      requestToPromise(
        tx.objectStore(WORKFLOW_STORE).get(id) as IDBRequest<StoredWorkflow | undefined>,
      ),
    );
  }

  async list(): Promise<StoredWorkflow[]> {
    const workflows = await withTransaction(
      this.factory,
      [WORKFLOW_STORE],
      "readonly",
      (tx) =>
        requestToPromise(
          tx.objectStore(WORKFLOW_STORE).getAll() as IDBRequest<StoredWorkflow[]>,
        ),
    );
    return workflows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async delete(id: string): Promise<void> {
    await withTransaction(this.factory, [WORKFLOW_STORE], "readwrite", async (tx) => {
      await requestToPromise(tx.objectStore(WORKFLOW_STORE).delete(id));
    });
  }

  async findBySourceShare(sourceShareId: string): Promise<StoredWorkflow | undefined> {
    return withTransaction(this.factory, [WORKFLOW_STORE], "readonly", async (tx) => {
      const request = tx
        .objectStore(WORKFLOW_STORE)
        .index("sourceShareId")
        .getAll(sourceShareId);
      const matches = await requestToPromise(request);
      return (matches as StoredWorkflow[])[0];
    });
  }
}

export class IndexedDbRecordingStore implements RecordingStore {
  constructor(
    private readonly factory: IDBFactory = indexedDB,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  async createSession(session: RecordingSession): Promise<void> {
    await withTransaction(this.factory, [RECORDING_STORE], "readwrite", async (tx) => {
      await requestToPromise(tx.objectStore(RECORDING_STORE).add(session));
    });
  }

  async getSession(id: string): Promise<RecordingSession | undefined> {
    return withTransaction(this.factory, [RECORDING_STORE], "readonly", (tx) =>
      requestToPromise(
        tx.objectStore(RECORDING_STORE).get(id) as IDBRequest<
          RecordingSession | undefined
        >,
      ),
    );
  }

  async listSessions(): Promise<RecordingSession[]> {
    const sessions = await withTransaction(
      this.factory,
      [RECORDING_STORE],
      "readonly",
      (tx) =>
        requestToPromise(
          tx.objectStore(RECORDING_STORE).getAll() as IDBRequest<RecordingSession[]>,
        ),
    );
    return sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async setStatus(
    id: string,
    status: RecordingStatus,
    patch: { lastError?: string; recovered?: boolean } = {},
  ): Promise<RecordingSession> {
    return withTransaction(this.factory, [RECORDING_STORE], "readwrite", async (tx) => {
      const store = tx.objectStore(RECORDING_STORE);
      const session = await requestToPromise(
        store.get(id) as IDBRequest<RecordingSession | undefined>,
      );
      if (!session) throw new Error("Recording session not found");
      session.status = status;
      session.updatedAt = this.clock().toISOString();
      if (patch.lastError !== undefined) session.lastError = patch.lastError;
      if (patch.recovered !== undefined) session.recovered = patch.recovered;
      await requestToPromise(store.put(session));
      return session;
    });
  }

  async appendAction(
    recordingId: string,
    action: WorkflowAction,
  ): Promise<PersistedRecordingAction> {
    return withTransaction(
      this.factory,
      [RECORDING_STORE, ACTION_STORE],
      "readwrite",
      async (tx) => {
        const sessions = tx.objectStore(RECORDING_STORE);
        const session = await requestToPromise(
          sessions.get(recordingId) as IDBRequest<RecordingSession | undefined>,
        );
        if (!session) throw new Error("Recording session not found");
        const sequence = session.actionCount + 1;
        const persisted: PersistedRecordingAction = {
          id: action.id,
          recordingId,
          sequence,
          timestamp: action.timestamp,
          action: { ...action, sequence } as WorkflowAction,
        };
        await requestToPromise(tx.objectStore(ACTION_STORE).add(persisted));
        session.actionCount = sequence;
        session.updatedAt = this.clock().toISOString();
        await requestToPromise(sessions.put(session));
        return persisted;
      },
    );
  }

  async updateAction(
    recordingId: string,
    actionId: string,
    updater: (action: WorkflowAction) => WorkflowAction,
  ): Promise<PersistedRecordingAction> {
    return withTransaction(this.factory, [ACTION_STORE], "readwrite", async (tx) => {
      const store = tx.objectStore(ACTION_STORE);
      const persisted = await requestToPromise(
        store.get(actionId) as IDBRequest<PersistedRecordingAction | undefined>,
      );
      if (!persisted || persisted.recordingId !== recordingId) {
        throw new Error("Recorded action not found");
      }
      const updated = updater(persisted.action);
      persisted.action = updated;
      await requestToPromise(store.put(persisted));
      return persisted;
    });
  }

  async listActions(recordingId: string): Promise<WorkflowAction[]> {
    const records = await withTransaction(
      this.factory,
      [ACTION_STORE],
      "readonly",
      (tx) =>
        requestToPromise(
          tx
            .objectStore(ACTION_STORE)
            .index("recordingId")
            .getAll(recordingId) as IDBRequest<PersistedRecordingAction[]>,
        ),
    );
    return records
      .sort((a, b) => a.sequence - b.sequence)
      .map((record) => record.action);
  }

  async deleteSession(recordingId: string): Promise<void> {
    await withTransaction(
      this.factory,
      [RECORDING_STORE, ACTION_STORE],
      "readwrite",
      async (tx) => {
        const actions = tx.objectStore(ACTION_STORE);
        const keys = await requestToPromise(
          actions.index("recordingId").getAllKeys(recordingId),
        );
        for (const key of keys) {
          await requestToPromise(actions.delete(key));
        }
        await requestToPromise(tx.objectStore(RECORDING_STORE).delete(recordingId));
      },
    );
  }
}

export interface ReplayReportStore {
  save(report: ReplayState): Promise<void>;
  get(id: string): Promise<ReplayState | undefined>;
  list(limit?: number): Promise<ReplayState[]>;
  delete(id: string): Promise<void>;
}

const MAX_REPLAY_REPORTS = 100;

/**
 * Replay reports survive service-worker suspension, popup closure and browser
 * restart in IndexedDB. Oldest reports are pruned once the cap is exceeded.
 */
export class IndexedDbReplayReportStore implements ReplayReportStore {
  constructor(private readonly factory: IDBFactory = indexedDB) {}

  async save(report: ReplayState): Promise<void> {
    await withTransaction(
      this.factory,
      [REPLAY_REPORT_STORE],
      "readwrite",
      async (tx) => {
        const store = tx.objectStore(REPLAY_REPORT_STORE);
        await requestToPromise(store.put(report));
        const count = await requestToPromise(store.count());
        let excess = count - MAX_REPLAY_REPORTS;
        if (excess <= 0) return;
        await new Promise<void>((resolve, reject) => {
          const cursorRequest = store.index("updatedAt").openCursor();
          cursorRequest.onerror = () =>
            reject(cursorRequest.error ?? new Error("Could not prune replay reports"));
          cursorRequest.onsuccess = () => {
            const cursor = cursorRequest.result;
            if (!cursor || excess <= 0) {
              resolve();
              return;
            }
            cursor.delete();
            excess -= 1;
            cursor.continue();
          };
        });
      },
    );
  }

  async get(id: string): Promise<ReplayState | undefined> {
    return withTransaction(this.factory, [REPLAY_REPORT_STORE], "readonly", (tx) =>
      requestToPromise(
        tx.objectStore(REPLAY_REPORT_STORE).get(id) as IDBRequest<
          ReplayState | undefined
        >,
      ),
    );
  }

  async list(limit = 20): Promise<ReplayState[]> {
    const reports = await withTransaction(
      this.factory,
      [REPLAY_REPORT_STORE],
      "readonly",
      (tx) =>
        requestToPromise(
          tx
            .objectStore(REPLAY_REPORT_STORE)
            .index("updatedAt")
            .getAll() as IDBRequest<ReplayState[]>,
        ),
    );
    return reports.reverse().slice(0, limit);
  }

  async delete(id: string): Promise<void> {
    await withTransaction(this.factory, [REPLAY_REPORT_STORE], "readwrite", (tx) =>
      requestToPromise(tx.objectStore(REPLAY_REPORT_STORE).delete(id)),
    );
  }
}
