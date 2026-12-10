import { Feather } from "@expo/vector-icons";
import { useAuth } from "@clerk/expo";
import * as Crypto from "expo-crypto";
import {
  createRecordFieldExtraction,
  getGetFieldExtractionJobQueryKey,
  getGetRecordHistoryQueryKey,
  getGetRecordQueryKey,
  getListObjectTypesQueryKey,
  retryFieldExtractionJob,
  updateRecord,
  useGetFieldExtractionJob,
  useGetRecord,
  useListObjectTypes,
  type DocumentVersion,
  type FieldExtractionJobSummary,
  type ObjectType,
} from "@workspace/api-client-react";
import {
  defaultValues,
  validateValues,
  type FormDefinition,
  type TypedObject,
} from "@workspace/api-client-react/forms";
import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";

import { ObjectForm, type ObjectFormDraft } from "@/components/ObjectForm";
import { useColors } from "@/hooks/useColors";
import { useWorkspace } from "@/lib/WorkspaceProvider";
import { apiMessage } from "@/lib/cases";
import { useQueryClient } from "@tanstack/react-query";

function latestPublished(type: ObjectType) {
  return [...type.versions].filter((version) => version.status === "published")
    .sort((a, b) => b.version - a.version)[0];
}

export function FieldExtractionModal({
  visible,
  onClose,
  recordId,
  documentVersion,
}: {
  visible: boolean;
  onClose: () => void;
  recordId: number;
  documentVersion: DocumentVersion | null;
}) {
  const colors = useColors();
  const queryClient = useQueryClient();
  const { userId } = useAuth();
  const { workspaceId } = useWorkspace();
  const recordQuery = useGetRecord(recordId, {
    query: { enabled: visible && recordId > 0, queryKey: getGetRecordQueryKey(recordId) },
  });
  const typesQuery = useListObjectTypes({
    query: { enabled: visible, queryKey: getListObjectTypesQueryKey() },
  });
  const [typeId, setTypeId] = useState<number | null>(null);
  const [schemaVersion, setSchemaVersion] = useState<number | null>(null);
  const [form, setForm] = useState<ObjectFormDraft>({ typedObject: null, formDefinition: null });
  const [job, setJob] = useState<FieldExtractionJobSummary | null>(null);
  const [accepted, setAccepted] = useState<Record<string, boolean>>({});
  const startKeyRef = useRef<{ scope: string; key: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const types = typesQuery.data ?? [];
  const record = recordQuery.data;
  const existingTyped = record?.typedObject ?? null;
  const selectedType = types.find((type) => type.id === typeId);
  const selectedVersion = selectedType?.versions.find(
    (version) => version.version === schemaVersion && version.status === "published",
  );
  const definition = (form.formDefinition ?? selectedVersion?.definition) as FormDefinition | undefined;
  const jobQuery = useGetFieldExtractionJob(job?.id ?? "", {
    query: {
      enabled: visible && !!job?.id,
      queryKey: [...getGetFieldExtractionJobQueryKey(job?.id ?? ""), userId ?? "anonymous", workspaceId ?? 0],
      refetchInterval: (query) => {
        const status = query.state.data?.status;
        return status === "pending" || status === "processing" ? 1500 : false;
      },
      retry: false,
    },
  });
  const detail = jobQuery.data;
  const proposals = detail?.result?.proposals ?? [];
  const isActive = detail?.status === "pending" || detail?.status === "processing";
  const activeTypes = useMemo(
    () => types.filter((type) => !type.retired && latestPublished(type)),
    [types],
  );
  const baseValues = useMemo(() => {
    if (!definition) return {};
    if (
      existingTyped &&
      existingTyped.typeId === typeId &&
      existingTyped.schemaVersion === schemaVersion
    ) {
      return { ...defaultValues(definition), ...existingTyped.values };
    }
    return defaultValues(definition);
  }, [definition, existingTyped, schemaVersion, typeId]);

  useEffect(() => {
    if (!visible) return;
    setJob(null);
    setError(null);
    setAccepted({});
    setTypeId(null);
    setSchemaVersion(null);
    setForm({ typedObject: null, formDefinition: null });
  }, [visible, documentVersion?.id, recordId]);

  useEffect(() => {
    if (!visible || !record) return;
    if (record.typedObject) {
      const type = types.find((candidate) => candidate.id === record.typedObject!.typeId);
      const version = type?.versions.find((candidate) => candidate.version === record.typedObject!.schemaVersion);
      setTypeId(record.typedObject.typeId);
      setSchemaVersion(record.typedObject.schemaVersion);
      setForm({
        typedObject: record.typedObject as TypedObject,
        formDefinition: version?.definition as FormDefinition | undefined ?? null,
      });
    }
  }, [visible, record?.version, types]);

  const pickType = (type: ObjectType) => {
    const version = latestPublished(type);
    if (!version) return;
    const definitionForType = version.definition as FormDefinition;
    setTypeId(type.id);
    setSchemaVersion(version.version);
    setForm({
      typedObject: { typeId: type.id, schemaVersion: version.version, values: defaultValues(definitionForType) },
      formDefinition: definitionForType,
    });
    setAccepted({});
  };

  const pickVersion = (version: NonNullable<typeof selectedVersion>) => {
    const nextDefinition = version.definition as FormDefinition;
    setSchemaVersion(version.version);
    setForm({
      typedObject: { typeId: selectedType!.id, schemaVersion: version.version, values: defaultValues(nextDefinition) },
      formDefinition: nextDefinition,
    });
    setAccepted({});
  };

  const start = async () => {
    if (!documentVersion || !selectedType || !selectedVersion || !form.typedObject) return;
    if (selectedVersion.definition.fields.length > 30) {
      setError("Analiza obsługuje formularze zawierające maksymalnie 30 pól.");
      return;
    }
    setBusy(true);
    setError(null);
    const scope = `${recordId}:${documentVersion.id}:${selectedType.id}:${selectedVersion.version}`;
    if (startKeyRef.current?.scope !== scope) {
      startKeyRef.current = { scope, key: Crypto.randomUUID() };
    }
    const key = startKeyRef.current.key;
    try {
      const result = await createRecordFieldExtraction(recordId, documentVersion.id, {
        idempotencyKey: key,
        objectTypeId: selectedType.id,
        schemaVersion: selectedVersion.version,
      }, { headers: { "Idempotency-Key": key } });
      setJob(result);
      startKeyRef.current = null;
    } catch (cause) {
      setError(apiMessage(cause, "Nie udało się rozpocząć analizy tego dokumentu."));
    } finally {
      setBusy(false);
    }
  };

  const retry = async () => {
    if (!job) return;
    setBusy(true);
    setError(null);
    try {
      setJob(await retryFieldExtractionJob(job.id));
      await queryClient.invalidateQueries({ queryKey: getGetFieldExtractionJobQueryKey(job.id) });
    } catch (cause) {
      setError(apiMessage(cause, "Nie udało się ponowić analizy."));
    } finally {
      setBusy(false);
    }
  };

  const applyProposal = (key: string, useProposal: boolean) => {
    const proposal = detail?.result?.proposals.find((candidate) => candidate.key === key);
    if (!proposal || !form.typedObject || !definition) return;
    setAccepted((previous) => ({ ...previous, [key]: useProposal }));
    setForm((previous) => ({
      ...previous,
      typedObject: previous.typedObject ? {
        ...previous.typedObject,
        values: {
          ...previous.typedObject.values,
          [key]: useProposal ? proposal.value : baseValues[key] ?? null,
        },
      } : null,
    }));
  };

  const acceptAll = () => {
    if (!form.typedObject || !detail?.result) return;
    const nextAccepted: Record<string, boolean> = {};
    const nextValues = { ...form.typedObject.values };
    for (const proposal of detail.result.proposals) {
      nextAccepted[proposal.key] = proposal.value !== null;
      if (proposal.value !== null) nextValues[proposal.key] = proposal.value;
    }
    setAccepted(nextAccepted);
    setForm((previous) => previous.typedObject ? {
      ...previous,
      typedObject: { ...previous.typedObject, values: nextValues },
    } : previous);
  };

  const save = async () => {
    if (!detail || detail.status !== "completed" || !definition || !form.typedObject) return;
    setBusy(true);
    setError(null);
    try {
      const typedObject = {
        ...form.typedObject,
        values: validateValues(definition, form.typedObject.values),
      };
      await updateRecord(recordId, { expectedVersion: detail.recordVersion, typedObject });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: getGetRecordQueryKey(recordId) }),
        queryClient.invalidateQueries({ queryKey: getGetRecordHistoryQueryKey(recordId) }),
      ]);
      onClose();
    } catch (cause) {
      setError(apiMessage(cause, "Nie udało się zapisać pól. Sprawdź wymagane wartości i ponów próbę."));
    } finally {
      setBusy(false);
    }
  };

  const publishedVersions = selectedType?.versions
    .filter((version) => version.status === "published")
    .sort((a, b) => b.version - a.version) ?? [];
  const isPinned = !!existingTyped;

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={() => { if (!busy) onClose(); }}>
      <View style={[styles.screen, { backgroundColor: colors.background }]} testID="modal-field-extraction">
        <View style={[styles.header, { backgroundColor: colors.card, borderBottomColor: colors.border }]}>
          <View style={{ flex: 1 }}>
            <Text style={[styles.title, { color: colors.text }]}>Pola z dokumentu</Text>
            <Text numberOfLines={1} style={[styles.caption, { color: colors.mutedForeground }]}>
              {documentVersion?.fileName} · wersja {documentVersion?.version}
            </Text>
          </View>
          <TouchableOpacity disabled={busy} onPress={onClose} accessibilityRole="button" accessibilityLabel="Zamknij analizę">
            <Feather name="x" size={22} color={colors.text} />
          </TouchableOpacity>
        </View>
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          {!job && (
            <View style={styles.section}>
              <Text style={[styles.label, { color: colors.text }]}>Typ obiektu</Text>
              {isPinned ? (
                <Text style={[styles.caption, { color: colors.mutedForeground }]}>
                  Rekord jest przypięty do {selectedType?.name ?? `typu #${existingTyped?.typeId}`} · wersja {existingTyped?.schemaVersion}.
                </Text>
              ) : activeTypes.map((type) => (
                <TouchableOpacity
                  key={type.id}
                  testID={`extract-type-${type.id}`}
                  accessibilityRole="button"
                  accessibilityState={{ selected: type.id === typeId }}
                  onPress={() => pickType(type)}
                  style={[styles.choice, { borderColor: type.id === typeId ? colors.primary : colors.border }]}
                >
                  <Text style={{ color: colors.text, fontWeight: "600" }}>{type.name}</Text>
                </TouchableOpacity>
              ))}
              {!!selectedType && !isPinned && (
                <>
                  <Text style={[styles.label, { color: colors.text, marginTop: 8 }]}>Opublikowana wersja formularza</Text>
                  <View style={styles.choices}>
                    {publishedVersions.map((version) => (
                      <TouchableOpacity
                        key={version.version}
                        testID={`extract-version-${version.version}`}
                        accessibilityRole="button"
                        accessibilityState={{ selected: version.version === schemaVersion }}
                        onPress={() => pickVersion(version)}
                        style={[styles.versionChoice, { borderColor: version.version === schemaVersion ? colors.primary : colors.border }]}
                      >
                        <Text style={{ color: colors.text }}>v{version.version}</Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                </>
              )}
              <Text style={[styles.caption, { color: colors.mutedForeground }]}>
                Limit: 8 MB i pierwsze 4 strony PDF. AI otrzyma wyłącznie wybraną wersję dokumentu.
              </Text>
              {error && <Text accessibilityRole="alert" style={{ color: colors.destructive }}>{error}</Text>}
              <TouchableOpacity
                testID="extract-start"
                disabled={busy || !record || !documentVersion || !selectedType || !selectedVersion || (selectedVersion?.definition.fields.length ?? 0) > 30}
                onPress={() => void start()}
                accessibilityRole="button"
                style={[styles.primaryButton, { backgroundColor: colors.primary }]}
              >
                {busy ? <ActivityIndicator color={colors.primaryForeground} /> : <Feather name="zap" size={16} color={colors.primaryForeground} />}
                <Text style={[styles.primaryText, { color: colors.primaryForeground }]}>Rozpocznij analizę</Text>
              </TouchableOpacity>
            </View>
          )}

          {!!job && (
            <View style={styles.section}>
              {jobQuery.isLoading || isActive ? (
                <View style={styles.progress}>
                  <ActivityIndicator color={colors.primary} />
                  <Text style={{ color: colors.text }}>{detail?.status === "processing" ? "AI analizuje wybrany dokument…" : "Zadanie oczekuje na analizę…"}</Text>
                </View>
              ) : null}
              {(detail?.status === "retry_needed" || jobQuery.isError) && (
                <View style={styles.errorBox}>
                  <Text style={{ color: colors.destructive }}>{detail?.errorMessage ?? "Nie udało się pobrać wyniku analizy."}</Text>
                  <TouchableOpacity
                    disabled={busy || job.attemptCount >= job.maxAttempts}
                    onPress={() => void retry()}
                    accessibilityRole="button"
                    style={[styles.secondaryButton, { borderColor: colors.border }]}
                  >
                    <Text style={{ color: colors.primary }}>Ponów analizę</Text>
                  </TouchableOpacity>
                </View>
              )}
              {detail?.status === "completed" && detail.result && definition && (
                <>
                  <View style={[styles.summary, { backgroundColor: colors.muted }]}>
                    <Text style={{ color: colors.text }}>{selectedType?.name ?? `Typ #${detail.objectTypeId}`} · wersja {detail.schemaVersion}</Text>
                    <TouchableOpacity onPress={acceptAll} accessibilityRole="button" testID="extract-accept-all">
                      <Text style={{ color: colors.primary, fontWeight: "700" }}>Przyjmij dostępne propozycje</Text>
                    </TouchableOpacity>
                  </View>
                  {detail.result.truncated && <Text style={{ color: colors.mutedForeground }}>Przeanalizowano tylko pierwsze {detail.result.processedPages.length} strony dokumentu.</Text>}
                  {proposals.map((proposal) => {
                    const field = definition.fields.find((candidate) => candidate.key === proposal.key);
                    return (
                      <View key={proposal.key} style={[styles.proposal, { borderColor: colors.border }]} testID={`field-proposal-${proposal.key}`}>
                        <TouchableOpacity
                          disabled={proposal.value === null || busy}
                          onPress={() => applyProposal(proposal.key, !accepted[proposal.key])}
                          accessibilityRole="checkbox"
                          accessibilityState={{ checked: !!accepted[proposal.key], disabled: proposal.value === null }}
                          style={styles.proposalTop}
                        >
                          <Feather name={accepted[proposal.key] ? "check-square" : "square"} size={19} color={colors.primary} />
                          <Text style={{ flex: 1, color: colors.text, fontWeight: "600" }}>
                            {field?.label ?? proposal.key}{proposal.value === null ? " · brak danych" : ""}
                          </Text>
                        </TouchableOpacity>
                        {proposal.quote && <Text style={[styles.quote, { color: colors.mutedForeground }]}>„{proposal.quote}” · strona {proposal.page}</Text>}
                        {proposal.value === null
                          ? <Text style={[styles.caption, { color: colors.mutedForeground }]}>{proposal.missingReason ?? "Nie znaleziono wartości w dokumencie."}</Text>
                          : <Text style={[styles.caption, { color: colors.mutedForeground }]}>Pewność modelu: {Math.round((proposal.confidence ?? 0) * 100)}%</Text>}
                      </View>
                    );
                  })}
                  <View style={[styles.formCard, { borderColor: colors.border }]}>
                    <Text style={[styles.label, { color: colors.text }]}>Sprawdź wartości przed zapisem</Text>
                    <ObjectForm
                      value={form}
                      onChange={setForm}
                      onAppend={() => {}}
                      pinned
                    />
                  </View>
                  {error && <Text accessibilityRole="alert" style={{ color: colors.destructive }}>{error}</Text>}
                  <TouchableOpacity
                    testID="extract-save"
                    disabled={busy}
                    onPress={() => void save()}
                    accessibilityRole="button"
                    style={[styles.primaryButton, { backgroundColor: colors.primary }]}
                  >
                    {busy ? <ActivityIndicator color={colors.primaryForeground} /> : null}
                    <Text style={[styles.primaryText, { color: colors.primaryForeground }]}>Zapisz zweryfikowane pola</Text>
                  </TouchableOpacity>
                </>
              )}
            </View>
          )}
        </ScrollView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  header: { flexDirection: "row", alignItems: "center", gap: 12, padding: 16, borderBottomWidth: 1 },
  title: { fontSize: 18, fontWeight: "700" },
  caption: { fontSize: 12, lineHeight: 18 },
  content: { padding: 16, gap: 14, paddingBottom: 36 },
  section: { gap: 12 },
  label: { fontSize: 14, fontWeight: "700" },
  choices: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  choice: { borderWidth: 1, borderRadius: 8, padding: 12 },
  versionChoice: { borderWidth: 1, borderRadius: 6, paddingHorizontal: 14, paddingVertical: 9 },
  primaryButton: { minHeight: 46, borderRadius: 8, paddingHorizontal: 16, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8 },
  primaryText: { fontWeight: "700" },
  secondaryButton: { minHeight: 42, borderWidth: 1, borderRadius: 8, alignItems: "center", justifyContent: "center", paddingHorizontal: 14 },
  progress: { flexDirection: "row", alignItems: "center", gap: 10, padding: 14 },
  errorBox: { gap: 12, borderWidth: 1, borderColor: "#dc2626", borderRadius: 8, padding: 12 },
  summary: { gap: 10, padding: 12, borderRadius: 8 },
  proposal: { borderWidth: 1, borderRadius: 8, padding: 12, gap: 6 },
  proposalTop: { minHeight: 40, flexDirection: "row", alignItems: "center", gap: 8 },
  quote: { borderLeftWidth: 2, borderLeftColor: "#94a3b8", paddingLeft: 8, fontSize: 13, lineHeight: 19 },
  formCard: { borderWidth: 1, borderRadius: 8, padding: 12, gap: 14 },
});
