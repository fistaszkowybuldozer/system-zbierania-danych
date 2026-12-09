import { Feather } from "@expo/vector-icons";
import {
  getGetRecordHistoryQueryKey,
  getGetRecordQueryKey,
  getListRecordsQueryKey,
  useListTags,
  useUpdateRecord,
  type RecordWithTags,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import React, { useRef, useState } from "react";
import {
  ActivityIndicator,
  Modal,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { KeyboardAwareScrollViewCompat } from "@/components/KeyboardAwareScrollViewCompat";
import { TagPicker } from "@/components/TagPicker";
import { RecordLocationInput } from "@/components/RecordLocationInput";
import { getRecordVersionConflict } from "@/lib/record-edit";
import { useColors } from "@/hooks/useColors";
import { useWorkspaceDraft } from "@/lib/useWorkspaceDraft";
import { ObjectForm, type ObjectFormDraft } from "@/components/ObjectForm";
import { validateValues } from "@workspace/api-client-react/forms";
import { WorkFieldsEditor, type MobileWorkFields } from "@/components/WorkFieldsEditor";

interface RecordEditModalProps {
  record: RecordWithTags;
  onClose: () => void;
}

export function RecordEditModal({ record, onClose }: RecordEditModalProps) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const queryClient = useQueryClient();
  const tagsQuery = useListTags();
  const updateRecord = useUpdateRecord();
  const savedDraft = useWorkspaceDraft(`edit-record:${record.id}`, {
    title: record.title, content: record.content, location: record.location ?? "",
    selectedTagIds: record.tags.map((tag) => tag.id), expectedVersion: record.version,
    typedObject: record.typedObject ?? null, formDefinition: null as ObjectFormDraft["formDefinition"],
    workFields: {
      assigneeId: record.assigneeId ?? null,
      dueAt: record.dueAt ?? null,
      dueTimezone: record.dueTimezone ?? null,
      priority: record.priority ?? null,
    } as MobileWorkFields,
  });
  const { title, content, location, selectedTagIds, expectedVersion } = savedDraft.draft;
  const setTitle = (value: string) => savedDraft.setDraft((d) => ({ ...d, title: value }));
  const setContent = (value: string) => savedDraft.setDraft((d) => ({ ...d, content: value }));
  const setLocation = (value: string) => savedDraft.setDraft((d) => ({ ...d, location: value }));
  const setExpectedVersion = (value: number) => savedDraft.setDraft((d) => ({ ...d, expectedVersion: value }));
  const setSelectedTagIds = (value: number[] | ((previous: number[]) => number[])) =>
    savedDraft.setDraft((d) => ({ ...d, selectedTagIds: typeof value === "function" ? value(d.selectedTagIds) : value }));
  const [conflictRecord, setConflictRecord] = useState<RecordWithTags | null>(null);
  const [error, setError] = useState<string | null>(null);
  const savingRef = useRef(false);
  const tags = tagsQuery.data ?? [];
  const missingTagIds = selectedTagIds.filter(
    (id) => !tags.some((tag) => tag.id === id),
  );

  const close = () => {
    if (!savingRef.current) onClose();
  };

  const toggleTag = (id: number) => {
    if (savingRef.current) return;
    setSelectedTagIds((selected) =>
      selected.includes(id)
        ? selected.filter((selectedId) => selectedId !== id)
        : [...selected, id],
    );
  };

  const save = async (version = expectedVersion) => {
    if (savingRef.current || !savedDraft.ready || savedDraft.error) return;
    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      setError("Tytuł jest wymagany.");
      return;
    }
    if (savedDraft.draft.typedObject) {
      try {
        if (!savedDraft.draft.formDefinition) throw new Error("Brak definicji formularza. Połącz się z siecią.");
        validateValues(savedDraft.draft.formDefinition, savedDraft.draft.typedObject.values);
      } catch (error) { setError((error as Error).message); return; }
    }

    savingRef.current = true;
    setError(null);
    setExpectedVersion(version);
    try {
      const updated = await updateRecord.mutateAsync({
        id: record.id,
        data: {
          expectedVersion: version,
          title: trimmedTitle,
          content,
          location: location || null,
          tagIds: selectedTagIds,
          ...savedDraft.draft.workFields,
          ...(savedDraft.draft.typedObject ? { typedObject: savedDraft.draft.typedObject } : {}),
        },
      });
      queryClient.setQueryData(getGetRecordQueryKey(record.id), updated);
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: getListRecordsQueryKey(),
        }),
        queryClient.invalidateQueries({
          queryKey: getGetRecordHistoryQueryKey(record.id),
        }),
      ]);
      await savedDraft.clear();
      onClose();
    } catch (cause) {
      const latest = getRecordVersionConflict(cause);
      if (latest) {
        setConflictRecord(latest);
        queryClient.setQueryData(getGetRecordQueryKey(record.id), latest);
      } else {
        setError(
          "Nie udało się zapisać zmian. Formularz zachował wpisane dane. Spróbuj ponownie.",
        );
      }
    } finally {
      savingRef.current = false;
    }
  };

  const loadLatest = () => {
    if (!conflictRecord) return;
    setTitle(conflictRecord.title);
    setContent(conflictRecord.content);
    setLocation(conflictRecord.location ?? "");
    setSelectedTagIds(conflictRecord.tags.map((tag) => tag.id));
    setExpectedVersion(conflictRecord.version);
    savedDraft.setDraft((d) => ({ ...d, typedObject: conflictRecord.typedObject ?? null, formDefinition: null }));
    savedDraft.setDraft((d) => ({
      ...d,
      workFields: {
        assigneeId: conflictRecord.assigneeId ?? null,
        dueAt: conflictRecord.dueAt ?? null,
        dueTimezone: conflictRecord.dueTimezone ?? null,
        priority: conflictRecord.priority ?? null,
      },
    }));
    setConflictRecord(null);
    setError(null);
  };

  const reapplyDraft = () => {
    if (!conflictRecord) return;
    const latestVersion = conflictRecord.version;
    setConflictRecord(null);
    void save(latestVersion);
  };

  const inputStyle = [
    styles.input,
    {
      color: colors.text,
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: colors.radius,
    },
  ];

  return (
    <Modal
      visible
      animationType="slide"
      onRequestClose={close}
      testID="record-edit-modal"
    >
      <View style={[styles.flex, { backgroundColor: colors.background }]}>
        <KeyboardAwareScrollViewCompat
          contentContainerStyle={[
            styles.content,
            {
              paddingTop: insets.top + 12,
              paddingBottom: insets.bottom + 24,
            },
          ]}
          keyboardShouldPersistTaps="handled"
        >
          <View style={styles.header}>
            <View style={styles.headerCopy}>
              <Text style={[styles.heading, { color: colors.text }]}>
                Edytuj rekord
              </Text>
              <Text style={[styles.help, { color: colors.mutedForeground }]}>
                Zmiany zapiszą się w szczegółach i historii rekordu.
              </Text>
            </View>
            <TouchableOpacity
              testID="record-edit-close"
              accessibilityRole="button"
              accessibilityLabel="Zamknij edycję"
              disabled={updateRecord.isPending}
              onPress={close}
              style={styles.iconButton}
            >
              <Feather name="x" size={22} color={colors.text} />
            </TouchableOpacity>
          </View>

          <View style={styles.field}>
            <Text style={[styles.label, { color: colors.text }]}>Tytuł</Text>
            <TextInput
              testID="record-edit-title"
              accessibilityLabel="Tytuł rekordu"
              value={title}
              onChangeText={setTitle}
              editable={!updateRecord.isPending && savedDraft.ready && !savedDraft.error}
              maxLength={500}
              placeholder="Wpisz tytuł"
              placeholderTextColor={colors.mutedForeground}
              style={inputStyle}
            />
          </View>

          <View style={styles.field}>
            <Text style={[styles.label, { color: colors.text }]}>Treść</Text>
            <TextInput
              testID="record-edit-content"
              accessibilityLabel="Treść rekordu"
              value={content}
              onChangeText={setContent}
              editable={!updateRecord.isPending && savedDraft.ready && !savedDraft.error}
              multiline
              textAlignVertical="top"
              placeholder="Dodaj treść"
              placeholderTextColor={colors.mutedForeground}
              style={[inputStyle, styles.contentInput]}
            />
          </View>

          <ObjectForm value={savedDraft.draft} pinned={!!record.typedObject} disabled={updateRecord.isPending || !savedDraft.ready || !!savedDraft.error}
            onChange={(value) => savedDraft.setDraft((d) => ({ ...d, ...value }))}
            onAppend={(text) => setContent(content ? `${content}\n\n${text}` : text)} />
          <RecordLocationInput value={location} onChange={setLocation} disabled={updateRecord.isPending || !savedDraft.ready || !!savedDraft.error} testID="record-edit-location" />
          <WorkFieldsEditor
            value={savedDraft.draft.workFields ?? { assigneeId: null, dueAt: null, dueTimezone: null, priority: null }}
            onChange={(workFields) => savedDraft.setDraft((d) => ({ ...d, workFields }))}
            recordId={record.id}
            existingAssigneeName={record.assigneeName}
            existingAssigneeActive={record.assigneeActive}
            deadlineStatus={record.deadlineStatus}
            disabled={updateRecord.isPending || !savedDraft.ready || !!savedDraft.error}
          />
          <View style={styles.field}>
            <Text style={[styles.label, { color: colors.text }]}>Tagi</Text>
            {tagsQuery.isLoading ? (
              <ActivityIndicator color={colors.primary} />
            ) : (
              <TagPicker
                tags={tags}
                selected={selectedTagIds}
                onToggle={toggleTag}
                disabled={updateRecord.isPending}
              />
            )}
            {tagsQuery.isError && (
              <View style={styles.inlineActions}>
                <Text style={[styles.help, { color: colors.destructive }]}>
                  Nie udało się pobrać tagów.
                </Text>
                <TouchableOpacity
                  testID="record-edit-retry-tags"
                  accessibilityRole="button"
                  onPress={() => void tagsQuery.refetch()}
                >
                  <Text style={[styles.link, { color: colors.primary }]}>
                    Spróbuj ponownie
                  </Text>
                </TouchableOpacity>
              </View>
            )}
            {missingTagIds.length > 0 && (
              <View style={styles.missingTags}>
                <Text style={[styles.help, { color: colors.mutedForeground }]}>
                  Niektóre wybrane tagi nie są już dostępne. Usuń je lub
                  odśwież listę tagów przed zapisem.
                </Text>
                {missingTagIds.map((id) => (
                  <TouchableOpacity
                    key={id}
                    testID={`record-edit-remove-missing-tag-${id}`}
                    accessibilityRole="button"
                    accessibilityLabel={`Usuń niedostępny tag ${id}`}
                    disabled={updateRecord.isPending}
                    onPress={() => toggleTag(id)}
                  >
                    <Text style={[styles.link, { color: colors.destructive }]}>
                      Usuń niedostępny tag #{id}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
            )}
            {!tagsQuery.isLoading && tags.length > 0 && (
              <TouchableOpacity
                testID="record-edit-refresh-tags"
                accessibilityRole="button"
                disabled={tagsQuery.isFetching || updateRecord.isPending}
                onPress={() => void tagsQuery.refetch()}
              >
                <Text style={[styles.link, { color: colors.primary }]}>
                  {tagsQuery.isFetching ? "Odświeżanie tagów…" : "Odśwież tagi"}
                </Text>
              </TouchableOpacity>
            )}
          </View>

          {conflictRecord && (
            <View
              testID="record-edit-conflict"
              accessibilityRole="alert"
              style={[
                styles.conflict,
                { borderColor: colors.destructive, backgroundColor: colors.card },
              ]}
            >
              <Text style={[styles.conflictTitle, { color: colors.destructive }]}>
                Rekord został zmieniony
              </Text>
              <Text style={[styles.help, { color: colors.text }]}>
                Aktualna wersja: {conflictRecord.version}
              </Text>
              <Text style={[styles.conflictLabel, { color: colors.mutedForeground }]}>
                TYTUŁ
              </Text>
              <Text style={[styles.conflictValue, { color: colors.text }]}>
                {conflictRecord.title}
              </Text>
              <Text style={[styles.conflictLabel, { color: colors.mutedForeground }]}>
                TREŚĆ
              </Text>
              <Text style={[styles.conflictValue, { color: colors.text }]}>
                {conflictRecord.content || "Brak treści"}
              </Text>
              <Text style={[styles.conflictLabel, { color: colors.mutedForeground }]}>LOKALIZACJA</Text>
              <Text style={[styles.conflictValue, { color: colors.text }]}>{conflictRecord.location || "Nie podano"}</Text>
              <Text style={[styles.conflictLabel, { color: colors.mutedForeground }]}>
                TAGI
              </Text>
              <Text style={[styles.conflictValue, { color: colors.text }]}>
                {conflictRecord.tags.map((tag) => tag.name).join(", ") || "Brak tagów"}
              </Text>
              <Text style={[styles.help, { color: colors.text }]}>
                Możesz wczytać aktualne dane albo ponownie zapisać swój szkic.
              </Text>
              <TouchableOpacity
                testID="record-edit-load-latest"
                accessibilityRole="button"
                disabled={updateRecord.isPending}
                onPress={loadLatest}
                style={[styles.secondaryButton, { borderColor: colors.border }]}
              >
                <Text style={[styles.buttonText, { color: colors.text }]}>
                  Wczytaj aktualną wersję
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                testID="record-edit-reapply-draft"
                accessibilityRole="button"
                disabled={updateRecord.isPending}
                onPress={reapplyDraft}
                style={[
                  styles.primaryButton,
                  { backgroundColor: colors.primary, borderColor: colors.primary },
                ]}
              >
                <Text style={[styles.buttonText, { color: colors.primaryForeground }]}>
                  Ponownie zastosuj mój szkic
                </Text>
              </TouchableOpacity>
            </View>
          )}

          {(error || savedDraft.error) && (
            <Text
              testID="record-edit-error"
              accessibilityRole="alert"
              style={[styles.error, { color: colors.destructive }]}
            >
              {error ?? savedDraft.error}
            </Text>
          )}

          <TouchableOpacity
            testID="record-edit-save"
            accessibilityRole="button"
            accessibilityLabel="Zapisz zmiany"
            disabled={updateRecord.isPending}
            onPress={() => void save()}
            style={[
              styles.primaryButton,
              { backgroundColor: colors.primary, borderColor: colors.primary },
            ]}
          >
            {updateRecord.isPending ? (
              <ActivityIndicator color={colors.primaryForeground} />
            ) : (
              <>
                <Feather name="save" size={17} color={colors.primaryForeground} />
                <Text style={[styles.buttonText, { color: colors.primaryForeground }]}>
                  Zapisz zmiany
                </Text>
              </>
            )}
          </TouchableOpacity>

          <TouchableOpacity
            testID="record-edit-cancel"
            accessibilityRole="button"
            disabled={updateRecord.isPending}
            onPress={close}
            style={[styles.secondaryButton, { borderColor: colors.border }]}
          >
            <Text style={[styles.buttonText, { color: colors.text }]}>Anuluj</Text>
          </TouchableOpacity>
        </KeyboardAwareScrollViewCompat>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { paddingHorizontal: 20, gap: 18 },
  header: { flexDirection: "row", alignItems: "center", gap: 12 },
  headerCopy: { flex: 1, gap: 4 },
  heading: { fontSize: 22, fontWeight: "700" },
  help: { fontSize: 14, lineHeight: 20 },
  iconButton: { minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" },
  field: { gap: 9 },
  label: { fontSize: 14, fontWeight: "600" },
  input: { borderWidth: 1, padding: 12, fontSize: 16, minHeight: 48 },
  contentInput: { minHeight: 160 },
  inlineActions: { gap: 8 },
  missingTags: { gap: 8 },
  link: { fontSize: 14, fontWeight: "600", paddingVertical: 4 },
  conflict: { borderWidth: 1, padding: 14, gap: 10 },
  conflictTitle: { fontSize: 16, fontWeight: "700" },
  conflictLabel: { fontSize: 11, fontWeight: "700", letterSpacing: 0.7 },
  conflictValue: { fontSize: 14, lineHeight: 20 },
  primaryButton: {
    minHeight: 48,
    borderWidth: 1,
    paddingHorizontal: 14,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  secondaryButton: {
    minHeight: 48,
    borderWidth: 1,
    paddingHorizontal: 14,
    alignItems: "center",
    justifyContent: "center",
  },
  buttonText: { fontSize: 14, fontWeight: "600", textAlign: "center" },
  error: { fontSize: 14, lineHeight: 20 },
});
