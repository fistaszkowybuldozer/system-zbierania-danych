import { Feather } from "@expo/vector-icons";
import { useQueryClient } from "@tanstack/react-query";
import {
  getGetCaseImpactQueryKey,
  getGetFolderImpactQueryKey,
  getListCasesQueryKey,
  getListFoldersQueryKey,
  getListRecordCasesQueryKey,
  getListRecordsQueryKey,
  useCreateFolder,
  useGetCaseImpact,
  useGetFolderImpact,
  useListRecordCases,
  useListRecords,
  useUpdateFolder,
  type Folder,
  type RecordWithTags,
} from "@workspace/api-client-react";
import { useRouter } from "expo-router";
import React, { useState } from "react";
import { ActivityIndicator, Modal, Platform, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from "react-native";

import { useColors } from "@/hooks/useColors";
import { apiMessage, apiStatus, canLinkAs, folderAndDescendants, folderDestinations, impactMatches } from "@/lib/cases";

export function useInvalidateOrganization() {
  const qc = useQueryClient();
  return (recordIds: number[] = []) => {
    void qc.invalidateQueries({ queryKey: getListFoldersQueryKey() });
    void qc.invalidateQueries({ queryKey: getListCasesQueryKey() });
    void qc.invalidateQueries({ predicate: (q) => {
      const k = q.queryKey[0];
      return typeof k === "string" && (k.startsWith("/api/cases/") || k.startsWith("/api/folders/") || /^\/api\/records\/\d+\/cases$/.test(k));
    } });
    for (const r of recordIds) void qc.invalidateQueries({ queryKey: getListRecordCasesQueryKey(r) });
  };
}

export function Sheet({ visible, title, onClose, children, testID }: { visible: boolean; title: string; onClose: () => void; children: React.ReactNode; testID?: string }) {
  const colors = useColors();
  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <View style={[styles.backdrop]}>
        <View testID={testID} style={[styles.sheet, { backgroundColor: colors.background, borderColor: colors.border, paddingBottom: Platform.OS === "web" ? 34 : 24 }]}>
          <View style={styles.sheetHeader}>
            <Text accessibilityRole="header" style={[styles.sheetTitle, { color: colors.text }]}>{title}</Text>
            <TouchableOpacity onPress={onClose} accessibilityRole="button" accessibilityLabel="Zamknij" testID={`${testID ?? "sheet"}-close`} hitSlop={12}>
              <Feather name="x" size={22} color={colors.text} />
            </TouchableOpacity>
          </View>
          {children}
        </View>
      </View>
    </Modal>
  );
}

export function Btn({ label, onPress, variant = "primary", disabled, loading, testID, icon, accessibilityLabel }: {
  label: string; onPress: () => void; variant?: "primary" | "outline" | "danger"; disabled?: boolean; loading?: boolean; testID?: string; icon?: keyof typeof Feather.glyphMap; accessibilityLabel?: string;
}) {
  const colors = useColors();
  const bg = variant === "primary" ? colors.primary : variant === "danger" ? colors.destructive : colors.card;
  const fg = variant === "outline" ? colors.text : colors.primaryForeground;
  return (
    <TouchableOpacity testID={testID} accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? label} accessibilityState={{ disabled: !!disabled || !!loading }}
      disabled={disabled || loading} onPress={onPress}
      style={[styles.btn, { backgroundColor: bg, borderColor: variant === "outline" ? colors.border : bg, borderRadius: colors.radius, opacity: disabled ? 0.5 : 1 }]}>
      {loading ? <ActivityIndicator color={fg} size="small" /> : icon ? <Feather name={icon} size={16} color={fg} /> : null}
      <Text style={{ color: fg, fontWeight: "600" }}>{label}</Text>
    </TouchableOpacity>
  );
}

export type ImpactTarget = { entity: "folder" | "case"; id: number; name: string; action: "archive" | "delete" };

export function ImpactSheet({ target, currentVersion, onClose, onConfirm, pending, error }: {
  currentVersion: number | undefined;
  target: ImpactTarget | null; onClose: () => void; onConfirm: (version: number) => void; pending: boolean; error: string | null;
}) {
  const colors = useColors();
  const open = !!target;
  const fid = target?.entity === "folder" ? target.id : 0;
  const cid = target?.entity === "case" ? target.id : 0;
  const fq = useGetFolderImpact(fid, { query: { enabled: open && !!fid, queryKey: getGetFolderImpactQueryKey(fid), staleTime: 0 } });
  const cq = useGetCaseImpact(cid, { query: { enabled: open && !!cid, queryKey: getGetCaseImpactQueryKey(cid), staleTime: 0 } });
  const q = target?.entity === "folder" ? fq : cq;
  const impact = q.data;
  const invalidate = useInvalidateOrganization();
  const stale = !!impact && !impactMatches(currentVersion, impact.version);
  const blocked = !!impact && target?.entity === "folder" && target.action === "delete" && (impact.childFolders > 0 || impact.cases > 0);
  const verb = target?.action === "archive" ? "Archiwizuj" : "Usuń";
  return (
    <Sheet visible={open} onClose={onClose} title={`${verb}: ${target?.name ?? ""}`} testID="impact-sheet">
      <ScrollView contentContainerStyle={{ gap: 12 }}>
        <Text style={{ color: colors.mutedForeground }}>Skutki według serwera, sprawdzone przed potwierdzeniem.</Text>
        {q.isLoading ? <ActivityIndicator /> : q.isError ? (
          <View style={{ gap: 8 }}>
            <Text accessibilityRole="alert" style={{ color: colors.destructive }}>{apiMessage(q.error, "Nie udało się pobrać skutków operacji.")}</Text>
            <Btn label="Ponów" variant="outline" onPress={() => void q.refetch()} testID="impact-retry" />
          </View>
        ) : impact && target ? (
          <View style={{ gap: 10 }} testID="impact-preview">
            <Text style={{ color: colors.text }} testID="impact-message">{impact.message}</Text>
            {target.entity === "folder" && <Text style={{ color: colors.text }} testID="impact-counts">Podfoldery: {impact.childFolders} · Sprawy: {impact.cases}</Text>}
            <Text style={{ color: colors.text }}>Widoczne powiązania: {impact.visibleLinks}</Text>
            {target.action === "archive" && <Text style={{ color: colors.mutedForeground }}>Archiwizacja dotyczy tylko tego elementu. {target.entity === "folder" ? "Podfoldery, sprawy i rekordy pozostają bez zmian." : "Powiązania zostają zachowane."} Można ją cofnąć.</Text>}
            {target.action === "delete" && target.entity === "case" && <Text style={{ color: colors.mutedForeground }}>Rekordy nie są usuwane, znikają tylko powiązania tej sprawy.</Text>}
            {blocked && <Text accessibilityRole="alert" style={{ color: colors.destructive }}>Folder nie jest pusty. Najpierw przenieś lub usuń jego zawartość.</Text>}
          </View>
        ) : null}
        {stale && <View style={{ gap: 8 }}><Text accessibilityRole="alert" style={{ color: colors.warning }} testID="impact-stale">Dane zmieniły się od otwarcia. Odśwież i potwierdź ponownie.</Text><Btn label="Odśwież" variant="outline" onPress={() => { invalidate(); void q.refetch(); }} testID="impact-refresh" /></View>}
        {!!error && <Text accessibilityRole="alert" style={{ color: colors.destructive }} testID="impact-error">{error}</Text>}
        <Btn label={verb} variant={target?.action === "delete" ? "danger" : "primary"} disabled={!impact || q.isError || q.isFetching || blocked || stale} loading={pending}
          onPress={() => impact && onConfirm(impact.version)} testID="impact-confirm" />
      </ScrollView>
    </Sheet>
  );
}

export type FolderEdit = { mode: "create"; parentId: number | null } | { mode: "edit"; folder: Folder };

export function FolderSheet({ edit, folders, onClose }: { edit: FolderEdit; folders: Folder[]; onClose: () => void }) {
  const colors = useColors();
  const invalidate = useInvalidateOrganization();
  const editing = edit.mode === "edit" ? edit.folder : null;
  const [name, setName] = useState(editing?.name ?? "");
  const [parentId, setParentId] = useState<number | null>(editing ? editing.parentId : edit.mode === "create" ? edit.parentId : null);
  const [error, setError] = useState<string | null>(null);
  const create = useCreateFolder({ mutation: { onSuccess: () => { invalidate(); onClose(); }, onError: (e) => setError(apiMessage(e)) } });
  const update = useUpdateFolder();
  const excluded = editing ? folderAndDescendants(folders, editing.id) : new Set<number>();
  const targets = folderDestinations(folders, excluded);
  const submit = () => {
    const trimmed = name.trim();
    if (!trimmed) return setError("Podaj nazwę folderu.");
    setError(null);
    if (!editing) return create.mutate({ data: { name: trimmed, parentId } });
    update.mutate({ id: editing.id, data: { name: trimmed, parentId, archived: editing.archived, expectedVersion: editing.version } }, {
      onSuccess: () => { invalidate(); onClose(); },
      onError: (e) => { invalidate(); setError(apiStatus(e) === 409 ? "Folder zmieniono w międzyczasie. Zamknij i otwórz ponownie, aby wczytać aktualną wersję." : apiMessage(e)); },
    });
  };
  return (
    <Sheet visible onClose={onClose} title={editing ? "Edytuj folder" : "Nowy folder"} testID="folder-sheet">
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 10 }}>
        <Text style={{ color: colors.text, fontWeight: "600" }}>Nazwa</Text>
        <TextInput value={name} onChangeText={setName} maxLength={200} accessibilityLabel="Nazwa folderu" testID="folder-name-input"
          style={[styles.input, { color: colors.text, borderColor: colors.border, backgroundColor: colors.card }]} />
        <Text style={{ color: colors.text, fontWeight: "600" }}>Folder nadrzędny</Text>
        {[{ id: null as number | null, label: "Poziom główny", depth: 0 }, ...targets.map((t) => ({ id: t.folder.id as number | null, label: t.folder.name, depth: t.depth }))].map((o) => (
          <TouchableOpacity key={String(o.id)} accessibilityRole="radio" accessibilityState={{ checked: parentId === o.id }} onPress={() => setParentId(o.id)}
            testID={`folder-parent-${o.id ?? "root"}`} style={[styles.option, { borderColor: parentId === o.id ? colors.primary : colors.border, marginLeft: o.depth * 12 }]}>
            <Text style={{ color: parentId === o.id ? colors.primary : colors.text }}>{o.label}</Text>
          </TouchableOpacity>
        ))}
        {!!error && <Text accessibilityRole="alert" style={{ color: colors.destructive }}>{error}</Text>}
        <Btn label="Zapisz" onPress={submit} loading={create.isPending || update.isPending} testID="folder-save" />
      </ScrollView>
    </Sheet>
  );
}

const PAGE = 20;
export function RecordPickerSheet({ visible, onClose, linked, pendingKey, onPick }: {
  visible: boolean; onClose: () => void; linked: Set<string>; pendingKey: string | null; onPick: (r: RecordWithTags, kind: "document" | "object") => void;
}) {
  const colors = useColors();
  const [page, setPage] = useState(0);
  const params = { limit: PAGE, offset: page * PAGE };
  const q = useListRecords(params, { query: { enabled: visible, queryKey: getListRecordsQueryKey(params) } });
  const pages = Math.max(1, Math.ceil((q.data?.total ?? 0) / PAGE));
  return (
    <Sheet visible={visible} onClose={onClose} title="Powiąż rekord" testID="record-picker">
      <Text style={{ color: colors.mutedForeground, marginBottom: 8 }}>Rekord nie jest kopiowany. Obiekt wymaga rekordu z typem.</Text>
      <ScrollView contentContainerStyle={{ gap: 8 }}>
        {q.isLoading ? <ActivityIndicator /> : q.isError ? <Btn label="Ponów pobieranie rekordów" variant="outline" onPress={() => void q.refetch()} testID="picker-retry" />
          : !q.data?.records.length ? <Text style={{ color: colors.mutedForeground }}>Brak dostępnych rekordów.</Text>
          : q.data.records.map((r) => (
            <View key={r.id} style={[styles.row, { borderColor: colors.border, backgroundColor: colors.card }]} testID={`picker-record-${r.id}`}>
              <Text style={{ color: colors.text, fontWeight: "600" }} numberOfLines={2}>{r.title}</Text>
              <View style={{ flexDirection: "row", gap: 8 }}>
                {(["document", "object"] as const).map((kind) => {
                  const key = `${r.id}:${kind}`;
                  const done = linked.has(key);
                  return <Btn key={kind} variant="outline" label={done ? "Powiązano" : kind === "document" ? "Dokument" : "Obiekt"}
                    accessibilityLabel={`Powiąż ${r.title} jako ${kind === "document" ? "dokument" : "obiekt"}`}
                    disabled={done || !canLinkAs(kind, r) || (pendingKey !== null && pendingKey !== key)} loading={pendingKey === key}
                    onPress={() => onPick(r, kind)} testID={`picker-link-${kind}-${r.id}`} />;
                })}
              </View>
            </View>
          ))}
      </ScrollView>
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginTop: 10 }}>
        <Btn label="Poprzednia" variant="outline" disabled={page === 0 || q.isFetching} onPress={() => setPage((p) => p - 1)} testID="picker-prev" />
        <Text style={{ color: colors.mutedForeground }}>{page + 1} / {pages}</Text>
        <Btn label="Następna" variant="outline" disabled={page + 1 >= pages || q.isFetching} onPress={() => setPage((p) => p + 1)} testID="picker-next" />
      </View>
    </Sheet>
  );
}

export function RecordCasesSection({ recordId }: { recordId: number }) {
  const colors = useColors();
  const router = useRouter();
  const q = useListRecordCases(recordId, { query: { enabled: recordId > 0, queryKey: getListRecordCasesQueryKey(recordId) } });
  return (
    <View style={{ gap: 8 }} testID="record-cases">
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Feather name="briefcase" size={18} color={colors.primary} />
        <Text accessibilityRole="header" style={{ color: colors.text, fontSize: 17, fontWeight: "700" }}>Sprawy z tym rekordem</Text>
      </View>
      {q.isLoading ? <ActivityIndicator /> : q.isError ? <Btn label="Ponów pobieranie spraw" variant="outline" onPress={() => void q.refetch()} testID="record-cases-retry" />
        : !q.data?.length ? <Text style={{ color: colors.mutedForeground }}>Brak widocznych spraw z tym rekordem.</Text>
        : q.data.map((c) => (
          <TouchableOpacity key={c.id} accessibilityRole="link" accessibilityLabel={`Otwórz sprawę ${c.subject}`} testID={`record-case-${c.id}`}
            onPress={() => router.push({ pathname: "/cases/[id]", params: { id: String(c.id) } })}
            style={[styles.row, { borderColor: colors.border, backgroundColor: colors.card }]}>
            <Text style={{ color: colors.text }}>{c.subject}{c.archived ? " (zarchiwizowana)" : ""}</Text>
          </TouchableOpacity>
        ))}
    </View>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: "flex-end", backgroundColor: "rgba(15,23,41,0.4)" },
  sheet: { maxHeight: "88%", padding: 20, borderTopLeftRadius: 16, borderTopRightRadius: 16, borderWidth: 1, gap: 8 },
  sheetHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 6 },
  sheetTitle: { fontSize: 18, fontWeight: "700", flex: 1 },
  btn: { flexDirection: "row", gap: 6, alignItems: "center", justifyContent: "center", minHeight: 44, paddingHorizontal: 14, borderWidth: 1 },
  input: { borderWidth: 1, borderRadius: 4, padding: 12, fontSize: 16, minHeight: 44 },
  option: { borderWidth: 1, borderRadius: 4, padding: 12, minHeight: 44 },
  row: { borderWidth: 1, borderRadius: 4, padding: 12, gap: 8 },
});
