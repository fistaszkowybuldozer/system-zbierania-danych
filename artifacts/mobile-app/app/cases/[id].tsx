import { Feather } from "@expo/vector-icons";
import {
  getGetCaseQueryKey,
  useCreateCase,
  useDeleteCase,
  useGetCase,
  useListFolders,
  useRemoveCaseLink,
  useSaveCaseLink,
  useUpdateCase,
  type CaseDetail,
  type Folder,
} from "@workspace/api-client-react";
import { renderTemplate, validateValues } from "@workspace/api-client-react/forms";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import React, { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Platform, StyleSheet, Text, TextInput, TouchableOpacity, View } from "react-native";

import { Btn, ImpactSheet, RecordPickerSheet, useInvalidateOrganization, type ImpactTarget } from "@/components/CaseOrganization";
import { KeyboardAwareScrollViewCompat } from "@/components/KeyboardAwareScrollViewCompat";
import { ObjectForm, emptyObjectForm, type ObjectFormDraft } from "@/components/ObjectForm";
import { RecordAttachments } from "@/components/RecordAttachments";
import { DocumentAnalysisSection } from "@/components/DocumentAnalysisSection";
import { WorkflowPanel } from "@/components/WorkflowPanel";
import { useColors } from "@/hooks/useColors";
import { apiMessage, apiStatus, folderDestinations, folderPath, nextTemplateDescription } from "@/lib/cases";
import { useWorkspace } from "@/lib/WorkspaceProvider";
import { WorkFieldsEditor, type MobileWorkFields } from "@/components/WorkFieldsEditor";
import { CaseWorkingNoteSection, DiscussionSection } from "@/components/DiscussionSections";

export default function CaseScreen() {
  const { id, folderId } = useLocalSearchParams<{ id: string; folderId?: string }>();
  const { canWrite } = useWorkspace();
  const colors = useColors();
  const folders = useListFolders();
  const isNew = !id || id === "new";
  const caseId = isNew ? 0 : Number(id);
  if (isNew) {
    return <>
      <Stack.Screen options={{ title: "Nowa sprawa" }} />
      {canWrite ? <CaseEditor key="new" folders={folders.data ?? []} initialFolderId={folderId ? Number(folderId) : null} canEdit />
        : <Text style={{ padding: 24, color: colors.mutedForeground }}>Odbiorca nie może tworzyć spraw.</Text>}
    </>;
  }
  return <>
    <Stack.Screen options={{ title: "Sprawa" }} />
    <CaseLoader caseId={caseId} folders={folders.data ?? []} canEdit={canWrite} />
  </>;
}

function CaseLoader({ caseId, folders, canEdit }: { caseId: number; folders: Folder[]; canEdit: boolean }) {
  const colors = useColors();
  const valid = Number.isSafeInteger(caseId) && caseId > 0;
  const q = useGetCase(caseId, { query: { enabled: valid, queryKey: getGetCaseQueryKey(caseId) } });
  const [epoch, setEpoch] = useState(0);
  if (!valid) return <Text style={{ padding: 24, color: colors.mutedForeground }}>Nieprawidłowa sprawa.</Text>;
  if (q.isLoading) return <View style={styles.center}><ActivityIndicator /></View>;
  if (q.isError || !q.data) {
    const missing = apiStatus(q.error) === 404 || apiStatus(q.error) === 403;
    return <View style={styles.center}>
      <Text accessibilityRole="alert" style={{ color: colors.text, textAlign: "center" }}>{missing ? "Sprawa nie istnieje lub nie masz do niej dostępu." : "Nie udało się pobrać sprawy."}</Text>
      {!missing && <Btn label="Ponów" variant="outline" onPress={() => void q.refetch()} testID="case-retry" />}
    </View>;
  }
  return <CaseEditor key={`${caseId}:${epoch}`} detail={q.data} folders={folders} canEdit={canEdit}
    onConflict={async () => { await q.refetch(); setEpoch((e) => e + 1); }} />;
}

function CaseEditor({ detail, folders, initialFolderId = null, canEdit, onConflict }: {
  detail?: CaseDetail; folders: Folder[]; initialFolderId?: number | null; canEdit: boolean; onConflict?: () => Promise<void>;
}) {
  const colors = useColors();
  const router = useRouter();
  const invalidate = useInvalidateOrganization();
  const c = detail?.case;
  const isNew = !c;
  const [subject, setSubject] = useState(c?.subject ?? "");
  const [description, setDescription] = useState(c?.description ?? "");
  const [notes, setNotes] = useState(c?.notes ?? "");
  const [folderId, setFolderId] = useState<number | null>(c ? c.folderId : initialFolderId);
  const [workFields, setWorkFields] = useState<MobileWorkFields>({
    assigneeId: c?.assigneeId ?? null,
    dueAt: c?.dueAt ?? null,
    dueTimezone: c?.dueTimezone ?? null,
    priority: c?.priority ?? null,
  });
  const [form, setForm] = useState<ObjectFormDraft>(c?.typedObject ? { typedObject: c.typedObject, formDefinition: null } : emptyObjectForm);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [blocked, setBlocked] = useState(false);
  const [folderPicker, setFolderPicker] = useState(false);
  const [picker, setPicker] = useState(false);
  const [openFiles, setOpenFiles] = useState<Record<number, boolean>>({});
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const [impact, setImpact] = useState<ImpactTarget | null>(null);
  const [impactError, setImpactError] = useState<string | null>(null);
  const lastAuto = useRef<string | null>(null);
  const baseCase = useRef(c);
  const [outdated, setOutdated] = useState(false);
  const b = baseCase.current;
  const dirty = !!b && (
    subject !== b.subject ||
    description !== b.description ||
    notes !== b.notes ||
    folderId !== b.folderId ||
    JSON.stringify(form.typedObject?.values ?? null) !== JSON.stringify(b.typedObject?.values ?? null) ||
    workFields.assigneeId !== (b.assigneeId ?? null) ||
    workFields.dueAt !== (b.dueAt ?? null) ||
    workFields.dueTimezone !== (b.dueTimezone ?? null) ||
    workFields.priority !== (b.priority ?? null)
  );
  const loadFresh = () => {
    if (!c) return;
    baseCase.current = c;
    setSubject(c.subject); setDescription(c.description); setNotes(c.notes); setFolderId(c.folderId);
    setForm(c.typedObject ? { typedObject: c.typedObject, formDefinition: null } : emptyObjectForm);
    setWorkFields({
      assigneeId: c.assigneeId ?? null,
      dueAt: c.dueAt ?? null,
      dueTimezone: c.dueTimezone ?? null,
      priority: c.priority ?? null,
    });
    setOutdated(false); setError(null);
  };
  useEffect(() => {
    if (!c || !baseCase.current || c.version === baseCase.current.version) return;
    if (dirty) setOutdated(true); else loadFresh();
  }, [c?.version]);
  const create = useCreateCase();
  const update = useUpdateCase();
  const del = useDeleteCase();
  const saveLink = useSaveCaseLink();
  const removeLink = useRemoveCaseLink();
  const recordIds = detail?.links.map((l) => l.recordId) ?? [];
  const ro = !canEdit;

  const onFormChange = (next: ObjectFormDraft) => {
    setForm(next);
    if (!isNew || !next.typedObject || !next.formDefinition?.caseTemplate) return;
    let rendered: string;
    try { rendered = renderTemplate(next.formDefinition, next.typedObject.values, "case"); } catch { return; }
    setDescription((cur) => {
      const r = nextTemplateDescription(cur, lastAuto.current, rendered);
      lastAuto.current = r.lastAuto;
      setBlocked(r.blocked);
      return r.description;
    });
  };

  const fail = (e: unknown) => {
    invalidate(recordIds);
    if (apiStatus(e) === 409 && onConflict) { setNotice("Sprawę zmieniono w międzyczasie. Wczytano aktualną wersję."); void onConflict(); return; }
    setError(apiMessage(e));
  };

  const save = () => {
    setError(null); setNotice(null);
    if (!subject.trim()) return setError("Podaj temat sprawy.");
    let typedObject;
    try {
      if (form.typedObject) typedObject = form.formDefinition
        ? { ...form.typedObject, values: validateValues(form.formDefinition, Object.fromEntries(form.formDefinition.fields.map((f) => [f.key, form.typedObject!.values[f.key] ?? null]))) }
        : form.typedObject;
    } catch (e) { return setError(e instanceof Error ? e.message : "Popraw pola formularza."); }
    const base = { subject: subject.trim(), description, notes, folderId, ...workFields, ...(typedObject ? { typedObject } : {}) };
    if (!c) return create.mutate({ data: base }, { onSuccess: (created) => { invalidate(); router.replace({ pathname: "/cases/[id]", params: { id: String(created.id) } }); }, onError: fail });
    update.mutate({ id: c.id, data: { ...base, archived: c.archived, expectedVersion: baseCase.current?.version ?? c.version } }, { onSuccess: (updated) => { baseCase.current = updated; invalidate(recordIds); setNotice("Zapisano sprawę."); }, onError: fail });
  };

  const setArchived = (archived: boolean, version: number) => {
    if (!c) return;
    update.mutate({ id: c.id, data: { subject: c.subject, description: c.description, notes: c.notes, folderId: c.folderId, assigneeId: c.assigneeId ?? null, dueAt: c.dueAt ?? null, dueTimezone: c.dueTimezone ?? null, priority: c.priority ?? null, ...(c.typedObject ? { typedObject: c.typedObject } : {}), archived, expectedVersion: version } }, {
      onSuccess: () => { invalidate(recordIds); setImpact(null); setNotice(archived ? "Zarchiwizowano sprawę." : "Przywrócono sprawę."); },
      onError: (e) => { invalidate(recordIds); if (impact) setImpactError(apiMessage(e)); else fail(e); },
    });
  };
  const confirm = (version: number) => {
    if (!c || !impact) return;
    setImpactError(null);
    if (impact.action === "archive") return setArchived(true, version);
    del.mutate({ id: c.id, params: { expectedVersion: version } }, {
      onSuccess: () => { invalidate(recordIds); setImpact(null); router.back(); },
      onError: (e) => { invalidate(recordIds); setImpactError(apiMessage(e)); },
    });
  };
  const link = (recordId: number, kind: "document" | "object", op: "save" | "remove") => {
    if (!c) return;
    const key = `${recordId}:${kind}`;
    setPendingKey(key);
    (op === "save" ? saveLink : removeLink).mutate({ id: c.id, data: { recordId, kind } }, {
      onSuccess: () => invalidate([recordId]),
      onError: (e) => { invalidate([recordId]); setError(apiMessage(e)); },
      onSettled: () => setPendingKey(null),
    });
  };

  const inputStyle = [styles.input, { color: colors.text, borderColor: colors.border, backgroundColor: colors.card }];
  const folderTargets = folderDestinations(folders);

  return (
    <KeyboardAwareScrollViewCompat style={{ backgroundColor: colors.background }} contentContainerStyle={[styles.content, { paddingBottom: Platform.OS === "web" ? 34 + 24 : 48 }]} bottomOffset={24}>
      {c && <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <Text style={{ color: colors.mutedForeground }}>Sprawa #{c.id} · wersja {c.version}</Text>
        {c.archived && <Text testID="case-archived" style={{ color: colors.warning, fontWeight: "600" }}>Zarchiwizowana</Text>}
        {ro && <Text style={{ color: colors.mutedForeground }}>Tylko odczyt</Text>}
      </View>}
      {c && <WorkflowPanel entityType="case" entityId={c.id} />}
      {!!notice && <Text accessibilityRole="alert" style={{ color: colors.text }} testID="case-notice">{notice}</Text>}

      <Text style={[styles.label, { color: colors.text }]}>Temat</Text>
      <TextInput value={subject} onChangeText={setSubject} editable={!ro} maxLength={500} accessibilityLabel="Temat sprawy" testID="case-subject" style={inputStyle} />

      <Text style={[styles.label, { color: colors.text }]}>Folder</Text>
      <TouchableOpacity disabled={ro} onPress={() => setFolderPicker((v) => !v)} accessibilityRole="button" accessibilityLabel="Wybierz folder" testID="case-folder" style={[...inputStyle, { flexDirection: "row", justifyContent: "space-between" }]}>
        <Text style={{ color: colors.text }}>{folderId == null ? "Bez folderu" : folderPath(folders, folderId).join(" / ")}</Text>
        {!ro && <Feather name={folderPicker ? "chevron-up" : "chevron-down"} size={18} color={colors.mutedForeground} />}
      </TouchableOpacity>
      {folderPicker && [{ id: null as number | null, name: "Bez folderu", depth: 0 }, ...folderTargets.map((t) => ({ id: t.folder.id as number | null, name: t.folder.name, depth: t.depth }))].map((o) => (
        <TouchableOpacity key={String(o.id)} accessibilityRole="radio" accessibilityState={{ checked: folderId === o.id }} testID={`case-folder-${o.id ?? "none"}`}
          onPress={() => { setFolderId(o.id); setFolderPicker(false); }} style={[styles.option, { marginLeft: o.depth * 12, borderColor: folderId === o.id ? colors.primary : colors.border }]}>
          <Text style={{ color: folderId === o.id ? colors.primary : colors.text }}>{o.name}</Text>
        </TouchableOpacity>
      ))}

      {(isNew || form.typedObject) && <View style={[styles.box, { borderColor: colors.border }]}>
        <ObjectForm value={form} onChange={onFormChange} pinned={!isNew} disabled={ro} templateTarget="case"
          onAppend={(t) => { setDescription((d) => d.trim() ? `${d.replace(/\s+$/, "")}\n\n${t}` : t); setBlocked(false); }} />
        {isNew && form.typedObject && <Btn label="Bez formularza" variant="outline" onPress={() => { setForm(emptyObjectForm); setBlocked(false); }} testID="case-clear-type" />}
      </View>}

      <Text style={[styles.label, { color: colors.text }]}>Opis</Text>
      <TextInput value={description} onChangeText={setDescription} editable={!ro} multiline maxLength={50000} accessibilityLabel="Opis sprawy" testID="case-description" style={[...inputStyle, styles.multi]} />
      {blocked && <Text style={{ color: colors.warning }} testID="case-template-blocked">Opis wpisano ręcznie, więc szablon go nie zastępuje. Użyj dopisania w podglądzie szablonu.</Text>}
      <Text style={[styles.label, { color: colors.text }]}>Notatki</Text>
      <TextInput value={notes} onChangeText={setNotes} editable={!ro} multiline maxLength={50000} accessibilityLabel="Notatki sprawy" testID="case-notes" style={[...inputStyle, styles.multi]} />
      <WorkFieldsEditor
        value={workFields}
        onChange={setWorkFields}
        existingAssigneeName={c?.assigneeName}
        existingAssigneeActive={c?.assigneeActive}
        deadlineStatus={c?.deadlineStatus}
        disabled={ro}
      />
      {c && <CaseWorkingNoteSection caseId={c.id} />}
      {c && <DiscussionSection entityType="case" entityId={c.id} />}

      {outdated && <View style={{ gap: 8 }}><Text accessibilityRole="alert" style={{ color: colors.warning }} testID="case-outdated">Sprawa zmieniła się na serwerze. Zapis Twoich zmian zostanie odrzucony jako konflikt.</Text><Btn label="Wczytaj aktualną wersję" variant="outline" onPress={loadFresh} testID="case-load-fresh" /></View>}
      {!!error && <Text accessibilityRole="alert" style={{ color: colors.destructive }} testID="case-error">{error}</Text>}
      {canEdit && <Btn label={isNew ? "Utwórz sprawę" : "Zapisz zmiany"} onPress={save} loading={create.isPending || update.isPending} testID="case-save" />}
      {c && canEdit && <View style={{ flexDirection: "row", gap: 8 }}>
        <View style={{ flex: 1 }}>{c.archived
          ? <Btn label="Przywróć" variant="outline" icon="rotate-ccw" onPress={() => setArchived(false, c.version)} loading={update.isPending} testID="case-restore" />
          : <Btn label="Archiwizuj" variant="outline" icon="archive" onPress={() => { setImpactError(null); setImpact({ entity: "case", id: c.id, name: c.subject, action: "archive" }); }} testID="case-archive" />}</View>
        <View style={{ flex: 1 }}><Btn label="Usuń" variant="danger" icon="trash-2" onPress={() => { setImpactError(null); setImpact({ entity: "case", id: c.id, name: c.subject, action: "delete" }); }} testID="case-delete" /></View>
      </View>}

      {detail && c && <View style={{ gap: 8, marginTop: 12 }} testID="case-links">
        <Text accessibilityRole="header" style={{ color: colors.text, fontSize: 17, fontWeight: "700" }}>Powiązane rekordy</Text>
        <Text style={{ color: colors.mutedForeground }}>Widoczne dla Ciebie powiązania. Rekordy nie są kopiowane.</Text>
        {!detail.links.length && <Text style={{ color: colors.mutedForeground }} testID="case-links-empty">Brak widocznych powiązań.</Text>}
        {detail.links.map((l) => (
          <View key={`${l.recordId}:${l.kind}`} style={[styles.linkCard, { borderColor: colors.border, backgroundColor: colors.card }]} testID={`case-link-${l.recordId}-${l.kind}`}>
            <View style={styles.linkRowInner}>
              <TouchableOpacity style={{ flex: 1 }} accessibilityRole="link" accessibilityLabel={`Otwórz rekord ${l.title}`} onPress={() => router.push({ pathname: "/records/[id]", params: { id: String(l.recordId) } })}>
                <Text style={{ color: colors.text, fontWeight: "600" }}>{l.title}</Text>
                <Text style={{ color: colors.mutedForeground }}>{l.kind === "document" ? "Dokument" : "Obiekt"}</Text>
              </TouchableOpacity>
              {l.kind === "document" && (
                <TouchableOpacity
                  onPress={() => setOpenFiles((prev) => ({ ...prev, [l.recordId]: !prev[l.recordId] }))}
                  accessibilityRole="button"
                  accessibilityState={{ expanded: !!openFiles[l.recordId] }}
                  testID={`case-link-files-${l.recordId}`}
                  style={[styles.filesToggle, { borderColor: colors.border, backgroundColor: colors.background }]}
                >
                  <Feather name="paperclip" size={14} color={colors.primary} />
                  <Text style={{ color: colors.primary, fontSize: 12, fontWeight: "600" }}>Pliki</Text>
                </TouchableOpacity>
              )}
              {canEdit && <TouchableOpacity hitSlop={10} disabled={pendingKey !== null} onPress={() => link(l.recordId, l.kind, "remove")} accessibilityRole="button" accessibilityLabel={`Usuń powiązanie z ${l.title}`} testID={`case-unlink-${l.recordId}-${l.kind}`}>
                {pendingKey === `${l.recordId}:${l.kind}` ? <ActivityIndicator /> : <Feather name="x" size={20} color={colors.destructive} />}
              </TouchableOpacity>}
            </View>
            {l.kind === "document" && openFiles[l.recordId] && (
              <View style={{ borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 10 }}>
                <RecordAttachments recordId={l.recordId} canEdit={canEdit} compact />
              </View>
            )}
          </View>
        ))}
        {canEdit && <Btn label="Powiąż rekord" icon="link" variant="outline" onPress={() => setPicker(true)} testID="case-add-link" />}
        {canEdit && <RecordPickerSheet visible={picker} onClose={() => setPicker(false)} linked={new Set(detail.links.map((l) => `${l.recordId}:${l.kind}`))} pendingKey={pendingKey} onPick={(r, kind) => link(r.id, kind, "save")} />}
      </View>}
      {detail && c && (
        <DocumentAnalysisSection
          caseId={c.id}
          sources={detail.links.filter((entry) => entry.kind === "document").map((entry) => ({
            recordId: entry.recordId,
            title: entry.title,
          }))}
          canWrite={canEdit}
        />
      )}
      <ImpactSheet target={impact} currentVersion={c?.version} onClose={() => setImpact(null)} onConfirm={confirm} pending={update.isPending || del.isPending} error={impactError} />
    </KeyboardAwareScrollViewCompat>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: "center", justifyContent: "center", gap: 12, padding: 24 },
  content: { padding: 16, gap: 8 },
  label: { fontWeight: "600", marginTop: 8 },
  input: { borderWidth: 1, borderRadius: 4, padding: 12, fontSize: 16, minHeight: 44 },
  multi: { minHeight: 120, textAlignVertical: "top" },
  option: { borderWidth: 1, borderRadius: 4, padding: 12, minHeight: 44 },
  box: { borderWidth: 1, borderRadius: 4, padding: 12, gap: 8, marginTop: 8 },
  linkCard: { borderWidth: 1, borderRadius: 4, padding: 12, gap: 10 },
  linkRowInner: { flexDirection: "row", alignItems: "center", gap: 10 },
  filesToggle: { flexDirection: "row", alignItems: "center", gap: 4, borderWidth: 1, borderRadius: 6, paddingHorizontal: 10, minHeight: 34 },
});
