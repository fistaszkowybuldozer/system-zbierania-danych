import type { CreateRecordBody } from "@workspace/api-client-react";

export type OfflineRecord = {
  id: string;
  data: CreateRecordBody;
  createdAt: string;
  status: "pending" | "error";
  error?: string;
};

type Storage = { getItem(key: string): Promise<string | null>; setItem(key: string, value: string): Promise<void> };

// Account remounts must share the same lock, including reads. An obsolete
// instance may still have a storage operation outstanding after unmount.
const storageLocks = new WeakMap<Storage, Map<string, Promise<unknown>>>();

function parseRecords(raw: string | null): OfflineRecord[] {
  const items: unknown = raw ? JSON.parse(raw) : [];
  if (!Array.isArray(items) || items.some((item) =>
    !item || typeof item.id !== "string" || typeof item.createdAt !== "string" ||
    !["pending", "error"].includes(item.status) || typeof item.data?.title !== "string" ||
    typeof item.data?.content !== "string" || item.data?.source !== "mobile" ||
    !Array.isArray(item.data?.tagIds) || item.data.tagIds.some((id: unknown) => !Number.isInteger(id))
  )) throw new Error("Nie można odczytać zapisanych rekordów. Nie nadpisano danych.");
  return items;
}

export class QueueStorageError extends Error {
  constructor() { super("Nie można zapisać pamięci lokalnej. Dane zachowano; zwolnij miejsce i ponów synchronizację."); }
}

// One queue instance per account. All read/modify/write operations share a lock.
export class OfflineQueue {
  items: OfflineRecord[] = [];
  ready = false;
  private writes: Promise<unknown> = Promise.resolve();
  private syncing: Promise<void> | null = null;

  constructor(
    private storage: Storage,
    private key: string,
    private changed: () => void,
  ) {}

  private locked<T>(operation: () => Promise<T>): Promise<T> {
    let locks = storageLocks.get(this.storage);
    if (!locks) { locks = new Map(); storageLocks.set(this.storage, locks); }
    const result = (locks.get(this.key) ?? Promise.resolve()).then(operation);
    const settled = result.catch(() => {});
    locks.set(this.key, settled);
    void settled.then(() => {
      if (locks.get(this.key) === settled) locks.delete(this.key);
    });
    return result;
  }

  load() {
    return this.locked(async () => {
      this.items = parseRecords(await this.storage.getItem(this.key));
      this.ready = true;
      this.changed();
    });
  }

  private update(transform: (items: OfflineRecord[]) => OfflineRecord[]) {
    const operation = this.locked(async () => {
      if (!this.ready) throw new Error("Pamięć lokalna nie jest gotowa.");
      // Never transform a snapshot held by a previous mounted provider.
      const latest = parseRecords(await this.storage.getItem(this.key));
      const next = transform(latest);
      try { await this.storage.setItem(this.key, JSON.stringify(next)); }
      catch { throw new QueueStorageError(); }
      this.items = next;
      this.changed();
    });
    this.writes = operation.catch(() => {});
    return operation;
  }

  enqueue(item: OfflineRecord) {
    return this.update((items) => [...items, item]);
  }

  remove(id: string) {
    return this.update((items) => items.filter((item) => item.id !== id));
  }

  checkStorage() {
    return this.update((items) => items);
  }

  retry(id: string) {
    return this.update((items) => items.map((item) =>
      item.id === id ? { ...item, status: "pending", error: undefined } : item
    ));
  }

  sync(send: (item: OfflineRecord) => Promise<unknown>, active: () => boolean) {
    if (this.syncing) return this.syncing;
    this.syncing = this.flush(send, active).finally(() => { this.syncing = null; });
    return this.syncing;
  }

  private async flush(send: (item: OfflineRecord) => Promise<unknown>, active: () => boolean) {
    await this.writes;
    const attempted = new Set<string>();
    while (active()) {
      const item = this.items.find((entry) => entry.status === "pending" && !attempted.has(entry.id));
      if (!item) return;
      attempted.add(item.id);
      try {
        await send(item);
        if (!active()) return;
        // If this durable removal fails, retry uses the SAME idempotency key.
        await this.remove(item.id);
      } catch (error) {
        if (!active()) return;
        const status = (error as { status?: number })?.status;
        if (status && status >= 400 && status < 500 && ![401, 408, 429].includes(status)) {
          const message = status === 403 ? "Brak uprawnień do zapisania rekordu."
            : status === 409 ? "Konflikt zapisu. Rekord zachowano lokalnie."
            : "Serwer odrzucił rekord. Sprawdź dane lub spróbuj ponownie.";
          await this.update((items) => items.map((entry) => entry.id === item.id
            ? { ...entry, status: "error", error: message } : entry));
        } else {
          throw error;
        }
      }
    }
  }
}