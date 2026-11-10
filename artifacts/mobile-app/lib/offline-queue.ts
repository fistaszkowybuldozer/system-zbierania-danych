import type { CreateRecordBody } from "@workspace/api-client-react";

export type OfflineRecord = {
  id: string;
  data: CreateRecordBody;
  createdAt: string;
  status: "pending" | "error";
  error?: string;
  // Only a persisted, definite server rejection permits changing the payload.
  // Older records intentionally have no permission to rotate their key.
  editSafe?: boolean;
  // Missing on legacy entries: their send history is unknown, so they are not
  // eligible for key rotation even if a later response looks like a rejection.
  attemptCount?: number;
  // Durable in-flight state makes a process/account remount conservative.
  requestInFlight?: boolean;
  uncertain?: boolean;
};

type Storage = { getItem(key: string): Promise<string | null>; setItem(key: string, value: string): Promise<void> };

// Account remounts must share the same lock, including reads. An obsolete
// instance may still have a storage operation outstanding after unmount.
const storageLocks = new WeakMap<Storage, Map<string, Promise<unknown>>>();
const activeUploads = new WeakMap<Storage, Map<string, Set<string>>>();

function validateData(data: CreateRecordBody): CreateRecordBody {
  validateTypedPayload(data?.typedObject);
  if (!data || typeof data !== "object" ||
      typeof data.title !== "string" || data.title.trim().length < 1 || data.title.length > 500 ||
      typeof data.content !== "string" || data.source !== "mobile" ||
      (data.location != null && (typeof data.location !== "string" || data.location.length > 1000)) ||
      !Array.isArray(data.tagIds) ||
      data.tagIds.some((id) => !Number.isInteger(id) || id <= 0 || id > 2_147_483_647) ||
      (data.attachmentId !== undefined &&
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(data.attachmentId))) {
    throw new Error("Sprawdź tytuł (1–500 znaków), treść i poprawne identyfikatory tagów.");
  }
  return JSON.parse(JSON.stringify({ ...data, tagIds: [...data.tagIds] }));
}

function validateTypedPayload(value: CreateRecordBody["typedObject"]) {
  if (value === undefined) return;
  if (!value || !Number.isInteger(value.typeId) || value.typeId <= 0 ||
      !Number.isInteger(value.schemaVersion) || value.schemaVersion <= 0 ||
      !value.values || typeof value.values !== "object" || Array.isArray(value.values) ||
      Object.entries(value.values).some(([key, v]) => !/^[a-z][a-z0-9_]{0,63}$/.test(key) ||
        ["constructor", "prototype", "__proto__"].includes(key) ||
        !(v === null || typeof v === "string" || (typeof v === "number" && Number.isFinite(v)) ||
          (Array.isArray(v) && v.every((item) => typeof item === "string")))) ||
      JSON.stringify(value).length > 250000)
    throw new Error("Nieprawidłowe pola lub wersja formularza. Wartości zachowano.");
}

function sameData(a: CreateRecordBody, b: CreateRecordBody) {
  if (JSON.stringify(a.typedObject) !== JSON.stringify(b.typedObject)) return false;
  if (a.title !== b.title || a.content !== b.content || a.source !== b.source) return false;
  if (a.attachmentId !== b.attachmentId) return false;
  if (a.location !== b.location) return false;
  const aTagIds = a.tagIds;
  const bTagIds = b.tagIds;
  if (aTagIds === undefined || bTagIds === undefined) return aTagIds === bTagIds;
  return aTagIds.length === bTagIds.length && aTagIds.every((id, index) => id === bTagIds[index]);
}

function parseRecords(raw: string | null): OfflineRecord[] {
  const items: unknown = raw ? JSON.parse(raw) : [];
  if (!Array.isArray(items) || items.some((item) =>
    !item || typeof item.id !== "string" || typeof item.createdAt !== "string" ||
    !["pending", "error"].includes(item.status) || typeof item.data?.title !== "string" ||
    typeof item.data?.content !== "string" || item.data?.source !== "mobile" ||
    (item.data?.location != null && (typeof item.data.location !== "string" || item.data.location.length > 1000)) ||
    !Array.isArray(item.data?.tagIds) || item.data.tagIds.some((id: unknown) => !Number.isInteger(id)) ||
    (item.data?.attachmentId !== undefined &&
      (typeof item.data.attachmentId !== "string" ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(item.data.attachmentId))) ||
    (item.attemptCount !== undefined &&
      (!Number.isInteger(item.attemptCount) || item.attemptCount < 0)) ||
    (item.requestInFlight !== undefined && typeof item.requestInFlight !== "boolean") ||
    (item.uncertain !== undefined && typeof item.uncertain !== "boolean")
  )) throw new Error("Nie można odczytać zapisanych rekordów. Nie nadpisano danych.");
  for (const item of items) validateTypedPayload(item.data.typedObject);
  return items;
}

export class QueueStorageError extends Error {
  constructor() {
    super("Nie można zapisać pamięci lokalnej. Dane zachowano; zwolnij miejsce i ponów synchronizację.");
    this.name = "QueueStorageError";
  }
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
    const data = validateData(item.data);
    return this.update((items) => {
      if (items.some((entry) => entry.id === item.id)) {
        throw new Error("Ten identyfikator zapisu jest już używany w kolejce.");
      }
      return [...items, {
        ...item,
        data,
        attemptCount: 0,
        requestInFlight: false,
        uncertain: false,
      }];
    });
  }

  async edit(id: string, data: CreateRecordBody, newId: string | (() => string)): Promise<void> {
    const validatedData = validateData(data);
    await this.update((items) => {
      const index = items.findIndex((item) => item.id === id);
      if (index < 0) throw new Error("Rekord nie znajduje się w kolejce.");
      const current = items[index];
      if (current.status !== "error") {
        throw new Error("Można edytować tylko rekordy, których zapis nie powiódł się.");
      }
      if (current.editSafe !== true || current.attemptCount === undefined ||
          current.requestInFlight === true || current.uncertain === true) {
        throw new Error(current.error?.includes("Konflikt")
          ? "Nie można bezpiecznie edytować rekordu po konflikcie. Konflikt może oznaczać wcześniejszy zapis; zmiana identyfikatora mogłaby utworzyć duplikat."
          : "Nie można bezpiecznie edytować tego starszego lub niepewnego zapisu. Poprzednia próba mogła utworzyć rekord; najpierw sprawdź zapis.");
      }
      const changed = !sameData(current.data, validatedData);
      if (activeUploads.get(this.storage)?.get(this.key)?.has(id)) {
        throw new Error("Nie można edytować rekordu podczas wysyłania. Poczekaj na zakończenie próby.");
      }
      const replacementId = changed
        ? (typeof newId === "function" ? newId() : newId)
        : current.id;
      if (changed && (!replacementId || replacementId === current.id ||
          items.some((item) => item.id === replacementId))) {
        throw new Error("Nie udało się utworzyć nowego identyfikatora zapisu. Spróbuj ponownie.");
      }
      const next = [...items];
      next[index] = {
        ...current,
        id: replacementId,
        data: validatedData,
        status: "error",
        error: "Zmiany zapisano lokalnie. Naciśnij Ponów, aby wysłać rekord.",
        attemptCount: changed ? 0 : current.attemptCount,
        requestInFlight: false,
        uncertain: false,
      };
      return next;
    });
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
      const claimed = await this.locked(async () => {
        const latest = parseRecords(await this.storage.getItem(this.key));
        const current = latest.find((entry) => entry.id === item.id);
        if (!active() || !current || current.status !== "pending" || !sameData(current.data, item.data)) return null;
        if (activeUploads.get(this.storage)?.get(this.key)?.has(item.id)) return null;
        const priorUncertain = current.attemptCount === undefined ||
          current.requestInFlight === true || current.uncertain === true;
        const attemptCount = current.attemptCount === undefined ? undefined : current.attemptCount + 1;
        const next = latest.map((entry) => entry.id === item.id
          ? { ...entry, attemptCount, requestInFlight: true } : entry);
        try { await this.storage.setItem(this.key, JSON.stringify(next)); }
        catch { throw new QueueStorageError(); }
        this.items = next;
        this.changed();
        let byKey = activeUploads.get(this.storage);
        if (!byKey) { byKey = new Map(); activeUploads.set(this.storage, byKey); }
        let ids = byKey.get(this.key);
        if (!ids) { ids = new Set(); byKey.set(this.key, ids); }
        ids.add(item.id);
        return {
          item: { ...current, attemptCount, requestInFlight: true },
          priorUncertain,
        };
      });
      if (!claimed) continue;
      try {
        await send(claimed.item);
        if (!active()) return;
        // If this durable removal fails, retry uses the SAME idempotency key.
        await this.remove(claimed.item.id);
      } catch (error) {
        if (!active()) return;
        const status = (error as { status?: number })?.status;
        if (status && status >= 400 && status < 500 && ![401, 408, 429].includes(status)) {
          const responseBody = (error as { data?: { error?: unknown } })?.data;
          const invalidTagsRejected = status === 400 &&
            responseBody?.error === "One or more tag IDs are invalid";
          const message = status === 403 ? "Brak uprawnień do zapisania rekordu."
            : status === 409 ? "Konflikt zapisu. Rekord zachowano lokalnie."
            : "Serwer odrzucił rekord. Sprawdź dane lub spróbuj ponownie.";
          await this.update((items) => items.map((entry) => entry.id === claimed.item.id &&
            sameData(entry.data, claimed.item.data)
            ? {
              ...entry,
              status: "error",
              error: message,
              requestInFlight: false,
              uncertain: claimed.priorUncertain && !invalidTagsRejected,
              attemptCount: invalidTagsRejected && entry.attemptCount === undefined
                ? 1 : entry.attemptCount,
              editSafe: invalidTagsRejected || (!claimed.priorUncertain && status !== 409 &&
                (claimed.item.attemptCount === 1 || claimed.item.editSafe === true)),
            } : entry));
        } else {
          await this.update((items) => items.map((entry) => entry.id === claimed.item.id &&
            sameData(entry.data, claimed.item.data)
            ? { ...entry, requestInFlight: false, uncertain: true, editSafe: false } : entry));
          throw error;
        }
      } finally {
        const byKey = activeUploads.get(this.storage);
        const ids = byKey?.get(this.key);
        ids?.delete(claimed.item.id);
        if (ids?.size === 0) byKey?.delete(this.key);
        if (byKey?.size === 0) activeUploads.delete(this.storage);
      }
    }
  }
}