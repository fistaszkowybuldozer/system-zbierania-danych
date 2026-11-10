import AsyncStorage from "@react-native-async-storage/async-storage";
import { useAuth } from "@clerk/expo";
import { useQueryClient } from "@tanstack/react-query";
import * as Crypto from "expo-crypto";
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { AppState } from "react-native";
import { createRecord, healthCheck, getListRecordsQueryKey, getListNotificationsQueryKey, useListTags, type CreateRecordBody, type Tag } from "@workspace/api-client-react";
import { OfflineQueue, QueueStorageError, type OfflineRecord } from "./offline-queue";
import { useWorkspace } from "./WorkspaceProvider";

type QueueContext = {
  items: OfflineRecord[];
  ready: boolean;
  storageError: string | null;
  syncError: string | null;
  isSyncing: boolean;
  isOnline: boolean | null;
  enqueue(data: CreateRecordBody): Promise<void>;
  edit(id: string, data: CreateRecordBody): Promise<void>;
  sync(): Promise<void>;
  retry(id: string): Promise<void>;
  remove(id: string): Promise<void>;
  tags: Tag[];
  tagsError: boolean;
  tagsLoading: boolean;
  retryTags(): Promise<void>;
};
const Context = createContext<QueueContext | null>(null);

function isQueueStorageError(error: unknown): boolean {
  return error instanceof QueueStorageError ||
    (error as { name?: string } | null)?.name === "QueueStorageError";
}

// Mount at the root, but remount the account queue on identity changes.
export function OfflineRecordsProvider({ children }: { children: React.ReactNode }) {
  const { isLoaded, isSignedIn, userId } = useAuth();
  const { workspaceId, canWrite } = useWorkspace();
  return <AccountQueue key={`${userId ?? "signed-out"}:${workspaceId}`} userId={isLoaded && isSignedIn ? userId : null} workspaceId={workspaceId} canWrite={canWrite}>
    {children}
  </AccountQueue>;
}

function AccountQueue({ userId, workspaceId, canWrite, children }: { userId: string | null | undefined; workspaceId: number | null; canWrite: boolean; children: React.ReactNode }) {
  const { getToken } = useAuth();
  const client = useQueryClient();
  const [, render] = useState(0);
  const [storageError, setStorageError] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [isOnline, setOnline] = useState<boolean | null>(null);
  const [isSyncing, setSyncing] = useState(false);
  const [cachedTags, setCachedTags] = useState<Tag[]>([]);
  const active = useRef(false);
  const writable = useRef(canWrite);
  writable.current = canWrite;
  const denied = useRef(false);
  const tokenGetter = useRef(getToken);
  tokenGetter.current = getToken;
  const queue = useMemo(() => new OfflineQueue(AsyncStorage,
    // Keep the old key for the default workspace: no copying or deletion of legacy drafts.
    workspaceId === 1 ? `offline-records:v1:${userId ?? "none"}` : `offline-records:v2:${userId ?? "none"}:${workspaceId}`,
    () => { if (active.current) render((n) => n + 1); }), [userId, workspaceId]);
  const tagKey = workspaceId === 1 ? `offline-tags:v1:${userId ?? "none"}` : `offline-tags:v2:${userId ?? "none"}:${workspaceId}`;
  const tagsQuery = useListTags({ query: { queryKey: ["/api/tags", userId, workspaceId], enabled: !!userId && !!workspaceId, retry: false } });

  const sync = useCallback(async () => {
    if (!userId || !workspaceId || !writable.current || denied.current || !queue.ready || !active.current) return;
    setSyncing(true);
    setSyncError(null);
    try {
      await queue.checkStorage();
      if (active.current) setStorageError(null);
      await queue.sync(async (item) => {
        if (!active.current || !writable.current || denied.current) throw new Error("Dostęp został zmieniony.");
        const token = await tokenGetter.current();
        if (!token || !active.current) throw new Error("Zaloguj się ponownie, aby zsynchronizować.");
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 15000);
        try {
          await createRecord(item.data, {
            headers: { Authorization: `Bearer ${token}`, "Idempotency-Key": item.id, "X-Workspace-Id": String(workspaceId) },
            signal: controller.signal,
          });
          if (active.current) {
            setOnline(true);
            void client.invalidateQueries({ queryKey: getListRecordsQueryKey() }).catch(() => {});
            void client.invalidateQueries({ queryKey: getListNotificationsQueryKey() }).catch(() => {});
          }
        } catch (error) {
          if ((error as { status?: number })?.status === 403) {
            denied.current = true;
            if (active.current) setSyncError("Dostęp został cofnięty. Zapis wstrzymano; szkice zachowano lokalnie.");
          }
          throw error;
        } finally { clearTimeout(timeout); }
      }, () => active.current && writable.current && !denied.current);
    } catch (error) {
      if (active.current) {
        if (error instanceof TypeError || (error as Error)?.name === "AbortError") setOnline(false);
        else if (isQueueStorageError(error)) setStorageError((error as Error).message);
        else setSyncError((error as { status?: number })?.status === 401
          ? "Sesja wygasła. Zaloguj się ponownie. Rekordy zachowano lokalnie."
          : "Nie udało się zsynchronizować. Rekordy zachowano; ponowimy automatycznie.");
      }
    } finally { if (active.current) setSyncing(false); }
  }, [queue, client, userId, workspaceId]);

  useEffect(() => {
    active.current = true;
    if (!userId) return () => { active.current = false; };
    void queue.load().then(() => sync()).catch(() => {
      if (active.current) setStorageError("Nie można odczytać pamięci lokalnej. Nie nadpisano danych.");
    });
    void AsyncStorage.getItem(tagKey).then((raw) => {
      if (!raw || !active.current) return;
      const tags: unknown = JSON.parse(raw);
      if (Array.isArray(tags) && tags.every((tag) => typeof tag.id === "number" && typeof tag.name === "string")) setCachedTags(tags);
    }).catch(() => {}); // Tag cache is optional; queue storage is not.
    let probing = false;
    const probe = async () => {
      if (probing || AppState.currentState === "background") return;
      probing = true;
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 8000);
      try {
        await healthCheck({ signal: controller.signal });
        if (!active.current) return;
        setOnline(true);
        await sync();
        void client.invalidateQueries({ queryKey: ["/api/tags", userId, workspaceId] }).catch(() => {});
      } catch { if (active.current) setOnline(false); }
      finally { clearTimeout(timeout); probing = false; }
    };
    void probe();
    const timer = setInterval(() => { void probe(); }, 15000);
    const subscription = AppState.addEventListener("change", (state) => { if (state === "active") void probe(); });
    return () => { active.current = false; clearInterval(timer); subscription.remove(); };
   }, [queue, sync, userId, workspaceId, tagKey, client]);

  useEffect(() => {
    if (!userId || !tagsQuery.data) return;
    setCachedTags(tagsQuery.data);
    void AsyncStorage.setItem(tagKey, JSON.stringify(tagsQuery.data)).catch(() => {});
  }, [tagsQuery.data, tagKey, userId]);

  const value: QueueContext = {
    items: queue.items, ready: !!userId && queue.ready, storageError, syncError, isOnline, isSyncing,
    tags: tagsQuery.data ?? cachedTags,
    tagsError: tagsQuery.isError,
    tagsLoading: tagsQuery.isFetching,
    enqueue: async (data) => {
      if (!userId || !active.current) throw new Error("Zaloguj się, aby zapisać rekord.");
      try {
        await queue.enqueue({ id: Crypto.randomUUID(), data, createdAt: new Date().toISOString(), status: "pending" });
        setStorageError(null);
      } catch (error) {
        if (isQueueStorageError(error)) setStorageError((error as Error).message);
        throw error;
      }
      void sync();
    },
    edit: async (id, data) => {
      if (!userId || !active.current) throw new Error("Zaloguj się, aby edytować rekord.");
      try {
        await queue.edit(id, data, () => Crypto.randomUUID());
        setStorageError(null);
      } catch (error) {
        if (isQueueStorageError(error)) setStorageError((error as Error).message);
        throw error;
      }
    },
    sync,
    retry: async (id) => { await queue.retry(id); setStorageError(null); await sync(); },
    remove: async (id) => { await queue.remove(id); },
    retryTags: async () => { await tagsQuery.refetch(); },
  };
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useOfflineRecords() {
  const value = useContext(Context);
  if (!value) throw new Error("OfflineRecordsProvider is missing.");
  return value;
}