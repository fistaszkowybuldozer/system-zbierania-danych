import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useAuth } from "@clerk/react";
import { QueryClient, QueryClientProvider, useQueryClient } from "@tanstack/react-query";
import {
  useListWorkspaces,
  getListWorkspacesQueryKey,
  setWorkspaceId,
} from "@workspace/api-client-react";
import type { Workspace, WorkspaceRole } from "@workspace/api-client-react";

export type WorkspaceStatus = "loading" | "error" | "none" | "revoked" | "ready";

interface WorkspaceContextValue {
  accountId: string | null;
  workspaces: Workspace[];
  globalAdministrator: boolean;
  selectedId: number | null;
  activeWorkspace: Workspace | null;
  role: WorkspaceRole | null;
  status: WorkspaceStatus;
  scopeKey: string;
  listQueryKey: readonly unknown[];
  selectWorkspace: (id: number) => void;
  resetScopedData: () => void;
  refetch: () => void;
}

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

const LEGACY_DEFAULT_ID = 1;

function storageKey(accountId: string) {
  return `system-danych:workspace:${accountId}`;
}

function readStored(accountId: string | null): number | null {
  if (!accountId) return null;
  try {
    const raw = window.localStorage.getItem(storageKey(accountId));
    const n = raw ? Number(raw) : NaN;
    return Number.isInteger(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const { userId } = useAuth();
  const accountId = userId ?? null;
  const queryClient = useQueryClient();

  const listQueryKey = useMemo(() => [...getListWorkspacesQueryKey(), accountId] as const, [accountId]);
  const list = useListWorkspaces({
    query: {
      queryKey: listQueryKey,
      enabled: !!accountId,
      refetchInterval: 15_000,
      refetchOnWindowFocus: true,
      refetchIntervalInBackground: false,
    },
  });

  // Explicit user choice; undefined = never chosen (fall back to stored/default).
  const [chosen, setChosen] = useState<number | null | undefined>(() => readStored(accountId) ?? undefined);
  const [epoch, setEpoch] = useState(0);

  const workspaces = list.data?.workspaces ?? [];
  const globalAdministrator = list.data?.globalAdministrator ?? false;

  let selectedId: number | null = null;
  if (chosen !== undefined) {
    selectedId = chosen;
  } else if (list.data) {
    const legacy = workspaces.find((w) => w.id === LEGACY_DEFAULT_ID);
    selectedId = legacy?.id ?? workspaces[0]?.id ?? null;
  }

  const activeWorkspace = selectedId != null ? workspaces.find((w) => w.id === selectedId) ?? null : null;
  // Separate client instances also isolate late mutation callbacks: cancelling
  // reads alone cannot prevent an old mutation from populating a new cache.
  const scopeClient = useMemo(() => new QueryClient(), [accountId, selectedId, activeWorkspace?.accessRevision, activeWorkspace?.role]);

  let status: WorkspaceStatus;
  if (!list.data) status = list.isError ? "error" : "loading";
  else if (selectedId == null) status = "none";
  else if (!activeWorkspace) status = "revoked";
  else status = "ready";

  // Apply the scope synchronously before any child subtree renders/mounts queries.
  const appliedId = status === "ready" ? selectedId : 0;
  const appliedRef = useRef<number | null | undefined>(undefined);
  if (appliedRef.current !== appliedId) {
    setWorkspaceId(appliedId);
    appliedRef.current = appliedId;
  }

  const purgeScoped = useCallback(() => {
    void scopeClient.cancelQueries();
    scopeClient.clear();
  }, [scopeClient]);
  useEffect(() => () => { void scopeClient.cancelQueries(); scopeClient.clear(); }, [scopeClient]);

  // When access is revoked mid-session, drop scoped data once (transition-guarded, never clears the list query).
  const prevStatus = useRef<WorkspaceStatus>(status);
  useEffect(() => {
    if (prevStatus.current === "ready" && status !== "ready" && status !== "loading") {
      purgeScoped();
    }
    prevStatus.current = status;
  }, [status, purgeScoped]);

  const selectWorkspace = useCallback(
    (id: number) => {
      purgeScoped();
      setWorkspaceId(0);
      appliedRef.current = undefined;
      if (accountId) {
        try {
          window.localStorage.setItem(storageKey(accountId), String(id));
        } catch {
          /* storage unavailable */
        }
      }
      setChosen(id);
      setEpoch((e) => e + 1);
    },
    [accountId, purgeScoped],
  );

  const resetScopedData = useCallback(() => {
    purgeScoped();
    setEpoch((e) => e + 1);
    void queryClient.invalidateQueries({ queryKey: getListWorkspacesQueryKey() });
  }, [purgeScoped, queryClient]);

  const refetch = useCallback(() => {
    void list.refetch();
  }, [list.refetch]); // eslint-disable-line react-hooks/exhaustive-deps

  const value: WorkspaceContextValue = {
    accountId,
    workspaces,
    globalAdministrator,
    selectedId,
    activeWorkspace,
    role: activeWorkspace?.role ?? null,
    status,
    scopeKey: `${accountId ?? "anon"}:${selectedId ?? "none"}:${activeWorkspace?.accessRevision ?? 0}:${activeWorkspace?.role ?? "none"}:${epoch}`,
    listQueryKey,
    selectWorkspace,
    resetScopedData,
    refetch,
  };

  return <WorkspaceContext.Provider value={value}><QueryClientProvider client={scopeClient}>{children}</QueryClientProvider></WorkspaceContext.Provider>;
}

export function useWorkspace() {
  const ctx = useContext(WorkspaceContext);
  if (!ctx) throw new Error("useWorkspace must be used within WorkspaceProvider");
  return ctx;
}

export const workspaceRoleLabel: Record<string, string> = {
  administrator: "Administrator",
  operator: "Operator",
  viewer: "Przeglądający",
};
