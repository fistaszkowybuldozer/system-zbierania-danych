import AsyncStorage from "@react-native-async-storage/async-storage";
import { useAuth } from "@clerk/expo";
import { QueryClient, QueryClientProvider, useQueryClient } from "@tanstack/react-query";
import { getListWorkspacesQueryKey, setWorkspaceId, useListWorkspaces, type Workspace } from "@workspace/api-client-react";
import React, { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Platform, Pressable, ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useColors } from "@/hooks/useColors";

type Scope = { workspaceId: number | null; canWrite: boolean; available: Workspace[]; select(id: number): Promise<void> };
const Context = createContext<Scope | null>(null);
export function useWorkspace() {
  const value = useContext(Context);
  if (!value) throw new Error("WorkspaceProvider missing");
  return value;
}
export function WorkspaceProvider({ children }: { children: React.ReactNode }) {
  const { userId, isSignedIn } = useAuth();
  return <AccountWorkspace key={isSignedIn ? userId : "out"} userId={isSignedIn ? userId : null}>{children}</AccountWorkspace>;
}
function AccountWorkspace({ userId, children }: { userId: string | null | undefined; children: React.ReactNode }) {
  const { signOut } = useAuth();
  const client = useQueryClient();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const key = `workspaces:v1:${userId ?? "none"}`;
  const [selected, setSelected] = useState<number | null>(null);
  const [cached, setCached] = useState<Workspace[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [storageError, setStorageError] = useState(false);
  const [open, setOpen] = useState(false);
  const [changing, setChanging] = useState(false);
  const live = useRef(true);
  const list = useListWorkspaces({ query: {
    queryKey: [...getListWorkspacesQueryKey(), userId], enabled: !!userId,
    refetchInterval: 15000, refetchOnWindowFocus: true, retry: false,
  } });
  useEffect(() => {
    live.current = true;
    void client.cancelQueries({ predicate: (q) => q.queryKey[0] !== getListWorkspacesQueryKey()[0] });
    client.removeQueries({ predicate: (q) => q.queryKey[0] !== getListWorkspacesQueryKey()[0] });
    if (!userId) { setLoaded(true); return () => { live.current = false; }; }
    void AsyncStorage.getItem(key).then((raw) => {
      if (!live.current) return;
      if (raw) {
        const data = JSON.parse(raw) as { selected?: number; workspaces?: Workspace[] };
        if (Number.isInteger(data.selected) && data.selected! > 0) setSelected(data.selected!);
        if (Array.isArray(data.workspaces) && data.workspaces.every((w) =>
          Number.isInteger(w.id) && typeof w.name === "string" && ["administrator", "operator", "viewer"].includes(w.role))) setCached(data.workspaces);
      } else setSelected(1); // Existing offline drafts always belong to the default workspace.
      setLoaded(true);
    }).catch(() => { if (live.current) { setStorageError(true); setLoaded(true); } });
    return () => { live.current = false; };
  }, [key, userId, client]);
  const available = list.data?.workspaces ?? cached;
  const active = available.find((w) => w.id === selected);
  const scopedClient = useMemo(() => new QueryClient(), [userId, selected, active?.accessRevision, active?.role]);
  useEffect(() => () => { void scopedClient.cancelQueries(); scopedClient.clear(); }, [scopedClient]);
  const allowed = !!active && loaded && !changing && !storageError;
  // This is set before child queries can start. A blocked scope sends 0, never
  // silently falls back to the default workspace.
  setWorkspaceId(allowed ? selected : 0);
  useEffect(() => {
    if (!userId || !loaded || storageError || !list.data) return;
    void AsyncStorage.setItem(key, JSON.stringify({ selected, workspaces: list.data.workspaces }))
      .catch(() => { if (live.current) setStorageError(true); });
  }, [key, userId, loaded, storageError, selected, list.data]);
  const select = async (id: number) => {
    if (!available.some((w) => w.id === id) || !userId) return;
    setChanging(true);
    try {
      await AsyncStorage.setItem(key, JSON.stringify({ selected: id, workspaces: available }));
      await scopedClient.cancelQueries();
      scopedClient.clear();
      if (!live.current) return;
      setSelected(id); setOpen(false); setStorageError(false);
    } catch { if (live.current) setStorageError(true); }
    finally { if (live.current) setChanging(false); }
  };
  const scope = { workspaceId: selected, canWrite: allowed && active?.role !== "viewer", available, select };
  if (!userId) return <Context.Provider value={scope}>{children}</Context.Provider>;
  return <Context.Provider value={scope}>
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <View style={{ paddingTop: Platform.OS === "web" ? Math.max(67, insets.top) : insets.top,
        paddingHorizontal: 16, paddingBottom: 8, backgroundColor: colors.card }}>
        <Pressable testID="workspace-selector" accessibilityRole="button" accessibilityLabel="Wybierz przestrzeń"
          onPress={() => setOpen(!open)} style={{ paddingVertical: 10 }}>
          <Text style={{ color: colors.primary, fontWeight: "600" }}>{active?.name ?? "Wybierz przestrzeń"} ▾</Text>
        </Pressable>
        {(open || (!active && loaded)) && <ScrollView style={{ maxHeight: 240 }}>
          {available.map((w) => <Pressable key={w.id} testID={`workspace-${w.id}`} accessibilityRole="button"
            onPress={() => void select(w.id)} style={{ paddingVertical: 12 }}>
            <Text style={{ color: w.id === selected ? colors.primary : colors.text }}>{w.name} · {w.role}</Text>
          </Pressable>)}
        </ScrollView>}
      </View>
      {!loaded || changing || (!active && list.isLoading) ? <ActivityIndicator /> : storageError ?
        <Text accessibilityRole="alert" style={{ color: colors.destructive, padding: 20 }}>Nie można odczytać lub zapisać ustawień przestrzeni. Nie nadpisano szkiców.</Text> :
        !active ? <View style={{ padding: 20, gap: 16 }}>
          <Text style={{ color: colors.text }}>Nie masz dostępu do wybranej przestrzeni. Szkice i kolejka pozostały na urządzeniu.</Text>
          <Pressable accessibilityRole="button" testID="workspace-retry" onPress={() => void list.refetch()}>
            <Text style={{ color: colors.primary }}>Sprawdź dostęp ponownie</Text>
          </Pressable>
          <Pressable accessibilityRole="button" testID="workspace-sign-out" onPress={() => void signOut()}>
            <Text style={{ color: colors.primary }}>Wyloguj się</Text>
          </Pressable>
        </View> : <QueryClientProvider client={scopedClient} key={`${userId}:${selected}:${active.accessRevision}:${active.role}`}>{children}</QueryClientProvider>}
    </View>
  </Context.Provider>;
}
