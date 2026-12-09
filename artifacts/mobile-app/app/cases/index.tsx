import { Feather } from "@expo/vector-icons";
import { useDeleteFolder, useGetMe, useListCases, useListFolders, useUpdateFolder, type Folder } from "@workspace/api-client-react";
import { Stack, useRouter } from "expo-router";
import React, { useMemo, useState } from "react";
import { ActivityIndicator, Platform, RefreshControl, ScrollView, StyleSheet, Switch, Text, TextInput, TouchableOpacity, View } from "react-native";

import { Btn, FolderSheet, ImpactSheet, useInvalidateOrganization, type FolderEdit, type ImpactTarget } from "@/components/CaseOrganization";
import { useColors } from "@/hooks/useColors";
import { apiMessage, flattenFolderTree, folderPath } from "@/lib/cases";
import { useWorkspace } from "@/lib/WorkspaceProvider";
import { WORK_DEADLINE_LABELS, WORK_PRIORITY_LABELS, formatWorkDeadline } from "@/lib/work";

type Filter = "all" | "none" | number;

export default function CasesScreen() {
  const colors = useColors();
  const router = useRouter();
  const { canWrite } = useWorkspace();
  const folders = useListFolders();
  const cases = useListCases();
  const me = useGetMe();
  const invalidate = useInvalidateOrganization();
  const updateFolder = useUpdateFolder();
  const deleteFolder = useDeleteFolder();
  const [filter, setFilter] = useState<Filter>("all");
  const [archived, setArchived] = useState(false);
  const [search, setSearch] = useState("");
  const [assigneeFilter, setAssigneeFilter] = useState<"all" | "me" | "unassigned">("all");
  const [deadlineFilter, setDeadlineFilter] = useState<"all" | "overdue" | "due_soon" | "upcoming" | "none" | "closed">("all");
  const [priorityFilter, setPriorityFilter] = useState<"all" | "low" | "normal" | "high" | "urgent">("all");
  const [folderEdit, setFolderEdit] = useState<FolderEdit | null>(null);
  const [actionsFor, setActionsFor] = useState<Folder | null>(null);
  const [impact, setImpact] = useState<ImpactTarget | null>(null);
  const [impactError, setImpactError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const folderList = folders.data ?? [];
  const tree = flattenFolderTree(folderList, archived);
  const list = useMemo(() => {
    const s = search.trim().toLowerCase();
    return (cases.data ?? []).filter((c) => archived || !c.archived)
      .filter((c) => filter === "all" ? true : filter === "none" ? c.folderId == null : c.folderId === filter)
      .filter((c) => !s || c.subject.toLowerCase().includes(s))
      .filter((c) => assigneeFilter === "all" || (assigneeFilter === "me" ? c.assigneeId === me.data?.id : !c.assigneeId))
      .filter((c) => deadlineFilter === "all" || c.deadlineStatus === deadlineFilter)
      .filter((c) => priorityFilter === "all" || c.priority === priorityFilter)
      .sort((a, b) => Number(a.archived) - Number(b.archived) || b.id - a.id);
  }, [cases.data, filter, archived, search, assigneeFilter, deadlineFilter, priorityFilter, me.data?.id]);

  const restore = (f: Folder) => updateFolder.mutate({ id: f.id, data: { name: f.name, parentId: f.parentId, archived: false, expectedVersion: f.version } }, {
    onSuccess: () => { invalidate(); setNotice("Przywrócono folder."); },
    onError: (e) => { invalidate(); setNotice(apiMessage(e)); },
  });
  const confirm = (version: number) => {
    if (!impact) return;
    const f = folderList.find((x) => x.id === impact.id);
    setImpactError(null);
    const cb = { onSuccess: () => { invalidate(); setImpact(null); if (filter === impact.id) setFilter("all"); }, onError: (e: unknown) => { invalidate(); setImpactError(apiMessage(e)); } };
    if (impact.action === "delete") deleteFolder.mutate({ id: impact.id, params: { expectedVersion: version } }, cb);
    else if (f) updateFolder.mutate({ id: f.id, data: { name: f.name, parentId: f.parentId, archived: true, expectedVersion: version } }, cb);
  };

  const chip = (key: Filter, label: string, depth = 0, f?: Folder) => (
    <TouchableOpacity key={String(key)} testID={`folder-filter-${key}`} accessibilityRole="button" accessibilityState={{ selected: filter === key }}
      accessibilityLabel={`Folder ${label}`} onPress={() => setFilter(key)} onLongPress={f && canWrite ? () => setActionsFor(f) : undefined}
      style={[styles.folderRow, { marginLeft: depth * 14, borderColor: filter === key ? colors.primary : colors.border, backgroundColor: filter === key ? colors.secondary : colors.card }]}>
      <Feather name={key === "all" ? "briefcase" : key === "none" ? "inbox" : "folder"} size={16} color={filter === key ? colors.primary : colors.mutedForeground} />
      <Text style={{ color: filter === key ? colors.primary : colors.text, flex: 1, opacity: f?.archived ? 0.6 : 1 }} numberOfLines={1}>{label}{f?.archived ? " (archiwum)" : ""}</Text>
      {f && canWrite && <TouchableOpacity hitSlop={10} onPress={() => setActionsFor(f)} accessibilityRole="button" accessibilityLabel={`Akcje folderu ${f.name}`} testID={`folder-actions-${f.id}`}>
        <Feather name="more-horizontal" size={18} color={colors.mutedForeground} />
      </TouchableOpacity>}
    </TouchableOpacity>
  );

  return (
    <>
      <Stack.Screen options={{ title: "Sprawy" }} />
      <ScrollView style={{ backgroundColor: colors.background }} contentContainerStyle={[styles.content, { paddingBottom: Platform.OS === "web" ? 34 + 24 : 40 }]}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={cases.isFetching && !cases.isLoading} onRefresh={() => { void cases.refetch(); void folders.refetch(); }} tintColor={colors.primary} />}>
        <Text style={{ color: colors.mutedForeground }}>Foldery i sprawy porządkują rekordy bez kopiowania plików.{canWrite ? "" : " Masz dostęp tylko do odczytu."}</Text>
        {canWrite && <View style={{ flexDirection: "row", gap: 8 }}>
          <View style={{ flex: 1 }}><Btn label="Nowa sprawa" icon="plus" onPress={() => router.push({ pathname: "/cases/[id]", params: { id: "new", folderId: typeof filter === "number" ? String(filter) : "" } })} testID="new-case" /></View>
          <View style={{ flex: 1 }}><Btn label="Nowy folder" icon="folder-plus" variant="outline" onPress={() => setFolderEdit({ mode: "create", parentId: null })} testID="new-folder" /></View>
        </View>}
        {!!notice && <Text accessibilityRole="alert" style={{ color: colors.text }}>{notice}</Text>}

        <Text accessibilityRole="header" style={[styles.h, { color: colors.text }]}>Foldery</Text>
        {chip("all", "Wszystkie sprawy")}
        {chip("none", "Bez folderu")}
        {folders.isLoading ? <ActivityIndicator /> : folders.isError ? <Btn label="Ponów pobieranie folderów" variant="outline" onPress={() => void folders.refetch()} testID="folders-retry" />
          : tree.map((n) => chip(n.folder.id, n.folder.name, n.depth, n.folder))}

        <View style={styles.searchRow}>
          <TextInput value={search} onChangeText={setSearch} placeholder="Szukaj spraw" placeholderTextColor={colors.mutedForeground} accessibilityLabel="Szukaj spraw" testID="cases-search"
            style={[styles.input, { color: colors.text, borderColor: colors.border, backgroundColor: colors.card }]} />
          <View style={{ alignItems: "center" }}>
            <Switch value={archived} onValueChange={setArchived} accessibilityLabel="Pokaż zarchiwizowane" testID="cases-show-archived" />
            <Text style={{ color: colors.mutedForeground, fontSize: 12 }}>Archiwum</Text>
          </View>
        </View>
        <Text style={{ color: colors.mutedForeground, fontSize: 12 }}>Filtr odpowiedzialnego</Text>
        <View style={styles.filterRow}>
          {([["all", "Wszyscy"], ["me", "Moje"], ["unassigned", "Nieprzypisane"]] as const).map(([value, label]) => (
            <TouchableOpacity key={value} onPress={() => setAssigneeFilter(value)} style={[styles.filterChip, { borderColor: assigneeFilter === value ? colors.primary : colors.border, backgroundColor: assigneeFilter === value ? colors.secondary : colors.card }]} testID={`case-assignee-filter-${value}`}>
              <Text style={{ color: assigneeFilter === value ? colors.primary : colors.text, fontSize: 12 }}>{label}</Text>
            </TouchableOpacity>
          ))}
        </View>
        <Text style={{ color: colors.mutedForeground, fontSize: 12 }}>Filtr terminu</Text>
        <View style={styles.filterRow}>
          {([["all", "Wszystkie"], ["overdue", "Po terminie"], ["due_soon", "Zbliża się"], ["upcoming", "Zaplanowane"], ["none", "Bez terminu"]] as const).map(([value, label]) => (
            <TouchableOpacity key={value} onPress={() => setDeadlineFilter(value)} style={[styles.filterChip, { borderColor: deadlineFilter === value ? colors.primary : colors.border, backgroundColor: deadlineFilter === value ? colors.secondary : colors.card }]} testID={`case-deadline-filter-${value}`}>
              <Text style={{ color: deadlineFilter === value ? colors.primary : colors.text, fontSize: 12 }}>{label}</Text>
            </TouchableOpacity>
          ))}
        </View>
        <Text style={{ color: colors.mutedForeground, fontSize: 12 }}>Filtr priorytetu</Text>
        <View style={styles.filterRow}>
          {(["all", "urgent", "high", "normal", "low"] as const).map((value) => (
            <TouchableOpacity key={value} onPress={() => setPriorityFilter(value)} style={[styles.filterChip, { borderColor: priorityFilter === value ? colors.primary : colors.border, backgroundColor: priorityFilter === value ? colors.secondary : colors.card }]} testID={`case-priority-filter-${value}`}>
              <Text style={{ color: priorityFilter === value ? colors.primary : colors.text, fontSize: 12 }}>{value === "all" ? "Wszystkie" : WORK_PRIORITY_LABELS[value]}</Text>
            </TouchableOpacity>
          ))}
        </View>

        <Text accessibilityRole="header" style={[styles.h, { color: colors.text }]}>Sprawy</Text>
        {cases.isLoading ? <ActivityIndicator /> : cases.isError ? <Btn label="Ponów pobieranie spraw" variant="outline" onPress={() => void cases.refetch()} testID="cases-retry" />
          : !list.length ? <View style={styles.empty} testID="cases-empty"><Feather name="inbox" size={28} color={colors.mutedForeground} /><Text style={{ color: colors.mutedForeground }}>Brak spraw w tym widoku.</Text></View>
          : list.map((c) => (
            <TouchableOpacity key={c.id} testID={`case-${c.id}`} accessibilityRole="button" accessibilityLabel={`Sprawa ${c.subject}`}
              onPress={() => router.push({ pathname: "/cases/[id]", params: { id: String(c.id) } })}
              style={[styles.card, { borderColor: colors.border, backgroundColor: colors.card, opacity: c.archived ? 0.7 : 1 }]}>
              <Text style={{ color: colors.text, fontWeight: "600", fontSize: 16 }}>{c.subject}</Text>
              <Text style={{ color: colors.mutedForeground }} numberOfLines={1}>{c.folderId == null ? "Bez folderu" : folderPath(folderList, c.folderId).join(" / ")}{c.archived ? " · zarchiwizowana" : ""}</Text>
              {!!c.assigneeName && <Text style={{ color: colors.mutedForeground, fontSize: 12 }}>Odpowiedzialny: {c.assigneeName}{c.assigneeActive === false ? " (były członek)" : ""}</Text>}
              {!!c.priority && <Text style={{ color: colors.primary, fontSize: 12 }}>Priorytet: {WORK_PRIORITY_LABELS[c.priority]}</Text>}
              {!!c.dueAt && <Text style={{ color: c.deadlineStatus === "overdue" ? colors.destructive : colors.mutedForeground, fontSize: 12 }}>{c.deadlineStatus ? WORK_DEADLINE_LABELS[c.deadlineStatus] : "Termin"} · {formatWorkDeadline(c.dueAt, c.dueTimezone)}</Text>}
            </TouchableOpacity>
          ))}
      </ScrollView>

      {actionsFor && (
        <View style={[styles.actions, { backgroundColor: colors.card, borderColor: colors.border, paddingBottom: Platform.OS === "web" ? 34 + 12 : 28 }]} testID="folder-actions-sheet">
          <Text style={{ color: colors.text, fontWeight: "700" }}>{actionsFor.name}</Text>
          {!actionsFor.archived && <Btn variant="outline" label="Nowy podfolder" onPress={() => { setFolderEdit({ mode: "create", parentId: actionsFor.id }); setActionsFor(null); }} testID="folder-add-child" />}
          <Btn variant="outline" label="Zmień nazwę lub przenieś" onPress={() => { setFolderEdit({ mode: "edit", folder: actionsFor }); setActionsFor(null); }} testID="folder-edit" />
          {actionsFor.archived
            ? <Btn variant="outline" label="Przywróć" onPress={() => { restore(actionsFor); setActionsFor(null); }} testID="folder-restore" />
            : <Btn variant="outline" label="Archiwizuj" onPress={() => { setImpactError(null); setImpact({ entity: "folder", id: actionsFor.id, name: actionsFor.name, action: "archive" }); setActionsFor(null); }} testID="folder-archive" />}
          <Btn variant="danger" label="Usuń pusty folder" onPress={() => { setImpactError(null); setImpact({ entity: "folder", id: actionsFor.id, name: actionsFor.name, action: "delete" }); setActionsFor(null); }} testID="folder-delete" />
          <Btn variant="outline" label="Anuluj" onPress={() => setActionsFor(null)} testID="folder-actions-cancel" />
        </View>
      )}
      {folderEdit && <FolderSheet edit={folderEdit} folders={folderList} onClose={() => setFolderEdit(null)} />}
      <ImpactSheet target={impact} currentVersion={impact ? folderList.find((x) => x.id === impact.id)?.version : undefined} onClose={() => setImpact(null)} onConfirm={confirm} pending={updateFolder.isPending || deleteFolder.isPending} error={impactError} />
    </>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10 },
  h: { fontSize: 17, fontWeight: "700", marginTop: 8 },
  folderRow: { flexDirection: "row", alignItems: "center", gap: 10, borderWidth: 1, borderRadius: 4, paddingHorizontal: 12, minHeight: 44 },
  searchRow: { flexDirection: "row", alignItems: "center", gap: 10, marginTop: 8 },
  filterRow: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  filterChip: { borderWidth: 1, borderRadius: 16, paddingHorizontal: 10, paddingVertical: 7 },
  input: { flex: 1, borderWidth: 1, borderRadius: 4, padding: 12, fontSize: 16, minHeight: 44 },
  card: { borderWidth: 1, borderRadius: 4, padding: 14, gap: 4 },
  empty: { alignItems: "center", gap: 8, paddingVertical: 32 },
  actions: { position: "absolute", left: 0, right: 0, bottom: 0, padding: 16, gap: 8, borderTopWidth: 1 },
});
