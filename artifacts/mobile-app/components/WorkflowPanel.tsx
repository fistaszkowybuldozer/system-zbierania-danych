import { Feather } from "@expo/vector-icons";
import {
  getGetCaseQueryKey,
  getGetEntityWorkflowQueryKey,
  getGetRecordHistoryQueryKey,
  getGetRecordQueryKey,
  getListCasesQueryKey,
  getListRecordsQueryKey,
  useAssignEntityWorkflow,
  useExecuteEntityWorkflowTransition,
  useGetEntityWorkflow,
  useMigrateEntityWorkflowVersion,
  type AvailableWorkflowTransition,
  type WorkflowUnmetCondition,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import React, { useState } from "react";
import {
  ActivityIndicator,
  Modal,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";

import { useColors } from "@/hooks/useColors";
import { formatHistoryDate } from "@/lib/record-history";

function extractError(e: unknown): {
  status?: number;
  message: string;
  unmetConditions?: WorkflowUnmetCondition[];
} {
  const err = e as {
    status?: number;
    data?: { error?: string; message?: string; unmetConditions?: WorkflowUnmetCondition[] };
  };
  return {
    status: err?.status,
    message: err?.data?.error || err?.data?.message || (e instanceof Error ? e.message : "Operacja nie powiodła się."),
    unmetConditions: err?.data?.unmetConditions,
  };
}

export function WorkflowPanel({
  entityType,
  entityId,
}: {
  entityType: "case" | "record";
  entityId: number;
}) {
  const colors = useColors();
  const qc = useQueryClient();
  const query = useGetEntityWorkflow(entityType, entityId, {
    query: {
      enabled: entityId > 0,
      queryKey: getGetEntityWorkflowQueryKey(entityType, entityId),
    },
  });
  const assign = useAssignEntityWorkflow();
  const execute = useExecuteEntityWorkflowTransition();
  const migrate = useMigrateEntityWorkflowVersion();

  const [activeTransition, setActiveTransition] = useState<AvailableWorkflowTransition | null>(null);
  const [reason, setReason] = useState("");
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [serverUnmet, setServerUnmet] = useState<WorkflowUnmetCondition[]>([]);
  const [bannerError, setBannerError] = useState<string | null>(null);

  const [migrateOpen, setMigrateOpen] = useState(false);
  const [migrateStatusKey, setMigrateStatusKey] = useState("");
  const [migrateReason, setMigrateReason] = useState("");
  const [migrateError, setMigrateError] = useState<string | null>(null);

  const invalidateAll = () => {
    void qc.invalidateQueries({ queryKey: getGetEntityWorkflowQueryKey(entityType, entityId) });
    if (entityType === "case") {
      void qc.invalidateQueries({ queryKey: getGetCaseQueryKey(entityId) });
      void qc.invalidateQueries({ queryKey: getListCasesQueryKey() });
    } else {
      void qc.invalidateQueries({ queryKey: getGetRecordQueryKey(entityId) });
      void qc.invalidateQueries({ queryKey: getListRecordsQueryKey() });
      void qc.invalidateQueries({ queryKey: getGetRecordHistoryQueryKey(entityId) });
    }
  };

  if (query.isLoading) {
    return (
      <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border, borderRadius: colors.radius }]}>
        <ActivityIndicator color={colors.primary} />
      </View>
    );
  }

  if (query.isError || !query.data) {
    return (
      <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border, borderRadius: colors.radius }]}>
        <Text style={{ color: colors.destructive, fontSize: 13 }}>Nie udało się pobrać statusu procesu.</Text>
        <TouchableOpacity onPress={() => void query.refetch()} accessibilityRole="button">
          <Text style={{ color: colors.primary, fontWeight: "600", marginTop: 6 }}>Spróbuj ponownie</Text>
        </TouchableOpacity>
      </View>
    );
  }

  const data = query.data;
  const state = data.state;

  if (!state && !data.availableWorkflowToAssign && data.history.length === 0) {
    return null;
  }

  const handleAssign = async () => {
    setBannerError(null);
    try {
      await assign.mutateAsync({
        entityType,
        entityId,
        data: { expectedVersion: data.entityVersion },
      });
      invalidateAll();
    } catch (e) {
      invalidateAll();
      setBannerError(extractError(e).message);
    }
  };

  const openTransition = (t: AvailableWorkflowTransition) => {
    setActiveTransition(t);
    setReason("");
    setDialogError(null);
    setServerUnmet([]);
  };

  const submitTransition = async () => {
    if (!activeTransition) return;
    setDialogError(null);
    setServerUnmet([]);
    try {
      await execute.mutateAsync({
        entityType,
        entityId,
        data: {
          transitionKey: activeTransition.key,
          expectedVersion: data.entityVersion,
          ...(reason.trim() ? { reason: reason.trim() } : {}),
        },
      });
      setActiveTransition(null);
      invalidateAll();
    } catch (e) {
      const parsed = extractError(e);
      if (parsed.status === 409) {
        invalidateAll();
        setDialogError(parsed.message);
        return;
      }
      if (parsed.unmetConditions?.length) {
        setServerUnmet(parsed.unmetConditions);
      } else {
        setDialogError(parsed.message);
      }
    }
  };

  const openMigrate = () => {
    if (!data.newerPublishedVersion) return;
    const sameStatus = data.newerPublishedVersion.statuses.find((s) => s.key === state?.statusKey);
    const initialStatus = data.newerPublishedVersion.statuses.find((s) => s.isInitial);
    setMigrateStatusKey(sameStatus?.key ?? initialStatus?.key ?? data.newerPublishedVersion.statuses[0]?.key ?? "");
    setMigrateReason("");
    setMigrateError(null);
    setMigrateOpen(true);
  };

  const submitMigrate = async () => {
    if (!data.newerPublishedVersion || !migrateStatusKey) return;
    setMigrateError(null);
    try {
      await migrate.mutateAsync({
        entityType,
        entityId,
        data: {
          targetVersion: data.newerPublishedVersion.version,
          targetStatusKey: migrateStatusKey,
          expectedVersion: data.entityVersion,
          ...(migrateReason.trim() ? { reason: migrateReason.trim() } : {}),
        },
      });
      setMigrateOpen(false);
      invalidateAll();
    } catch (e) {
      const parsed = extractError(e);
      if (parsed.status === 409) invalidateAll();
      setMigrateError(parsed.message);
    }
  };

  const combinedUnmet = activeTransition
    ? serverUnmet.length > 0
      ? serverUnmet
      : activeTransition.unmetConditions
    : [];

  return (
    <View
      testID="workflow-panel"
      style={[
        styles.card,
        { backgroundColor: colors.card, borderColor: colors.border, borderRadius: colors.radius },
      ]}
    >
      <View style={styles.headerRow}>
        <View style={styles.titleRow}>
          <Feather name="git-branch" size={16} color={colors.primary} />
          <Text style={[styles.heading, { color: colors.text }]}>Proces zatwierdzania</Text>
        </View>
        {state && (
          <View
            testID="workflow-status-badge"
            style={[
              styles.badge,
              { backgroundColor: state.statusColor || colors.primary },
            ]}
          >
            <Text style={styles.badgeText}>{state.statusLabel}</Text>
          </View>
        )}
      </View>

      {state && (
        <Text style={[styles.meta, { color: colors.mutedForeground }]}>
          {data.workflowName ? `${data.workflowName} · ` : ""}v{state.workflowVersion}
          {state.isFinal ? " · Status końcowy" : ""}
        </Text>
      )}

      {!state && data.availableWorkflowToAssign && (
        <View style={styles.section}>
          <Text style={[styles.meta, { color: colors.mutedForeground }]}>
            Dostępny proces: {data.availableWorkflowToAssign.workflowName} (v{data.availableWorkflowToAssign.version})
          </Text>
          <TouchableOpacity
            testID="workflow-assign-button"
            accessibilityRole="button"
            disabled={assign.isPending}
            onPress={() => void handleAssign()}
            style={[styles.actionBtn, { backgroundColor: colors.primary, borderColor: colors.primary }]}
          >
            {assign.isPending ? (
              <ActivityIndicator color={colors.primaryForeground} />
            ) : (
              <Text style={[styles.actionBtnText, { color: colors.primaryForeground }]}>Uruchom proces</Text>
            )}
          </TouchableOpacity>
        </View>
      )}

      {bannerError && (
        <Text accessibilityRole="alert" style={{ color: colors.destructive, fontSize: 13 }}>
          {bannerError}
        </Text>
      )}

      {state?.approval && (
        <View
          testID="workflow-approval-box"
          style={[styles.infoBox, { borderColor: "#10b981", backgroundColor: "#10b98114" }]}
        >
          <Text style={[styles.infoTitle, { color: colors.text }]}>
            Zatwierdzono ({state.approval.statusLabel}) · wersja v{state.approval.approvedVersion}
          </Text>
          <Text style={[styles.meta, { color: colors.mutedForeground }]}>
            {state.approval.approvedByName} · {formatHistoryDate(state.approval.approvedAt)}
          </Text>
          {data.entityVersion > state.approval.approvedVersion && (
            <Text style={[styles.meta, { color: colors.warning }]}>
              Treść była edytowana po zatwierdzeniu (aktualna wersja: v{data.entityVersion}).
            </Text>
          )}
        </View>
      )}

      {state && state.lastTransitionKind === "reject" && state.lastReason && (
        <View
          testID="workflow-rejection-box"
          style={[styles.infoBox, { borderColor: colors.destructive, backgroundColor: `${colors.destructive}14` }]}
        >
          <Text style={[styles.infoTitle, { color: colors.destructive }]}>Ostatnie odrzucenie</Text>
          <Text style={{ color: colors.text, fontSize: 13 }}>{state.lastReason}</Text>
        </View>
      )}

      {state && data.availableTransitions.length > 0 && (
        <View style={styles.section}>
          <Text style={[styles.label, { color: colors.mutedForeground }]}>DOZWOLONE DZIAŁANIA</Text>
          <View style={styles.actionsWrap}>
            {data.availableTransitions.map((t) => {
              const isApprove = t.kind === "approve";
              const isReject = t.kind === "reject";
              return (
                <TouchableOpacity
                  key={t.key}
                  testID={`workflow-transition-${t.key}`}
                  accessibilityRole="button"
                  onPress={() => openTransition(t)}
                  style={[
                    styles.actionBtn,
                    isApprove
                      ? { backgroundColor: colors.primary, borderColor: colors.primary }
                      : isReject
                        ? { backgroundColor: colors.destructive, borderColor: colors.destructive }
                        : { backgroundColor: colors.background, borderColor: colors.border },
                  ]}
                >
                  <Text
                    style={[
                      styles.actionBtnText,
                      { color: isApprove || isReject ? "#fff" : colors.text },
                    ]}
                  >
                    {t.label}
                    {t.unmetConditions.length > 0 ? ` (${t.unmetConditions.length})` : ""}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>
        </View>
      )}

      {state && data.newerPublishedVersion && (
        <View style={[styles.infoBox, { borderColor: colors.warning, backgroundColor: `${colors.warning}14` }]}>
          <Text style={{ color: colors.text, fontSize: 12 }}>
            Dostępna nowsza wersja procesu (v{data.newerPublishedVersion.version}). Obecna wersja v{state.workflowVersion} pozostaje bez zmian do jawnej decyzji.
          </Text>
          <TouchableOpacity
            testID="workflow-open-migrate"
            accessibilityRole="button"
            onPress={openMigrate}
            style={[styles.actionBtn, { borderColor: colors.border, backgroundColor: colors.card, marginTop: 6 }]}
          >
            <Text style={[styles.actionBtnText, { color: colors.text }]}>
              Przenieś na v{data.newerPublishedVersion.version}
            </Text>
          </TouchableOpacity>
        </View>
      )}

      {data.history.length > 0 && (
        <View style={[styles.section, { borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 10 }]}>
          <Text style={[styles.label, { color: colors.mutedForeground }]}>HISTORIA PRZEJŚĆ</Text>
          {data.history.map((h) => (
            <View key={h.id} style={[styles.historyItem, { borderLeftColor: colors.primary }]}>
              <Text style={{ color: colors.text, fontSize: 13, fontWeight: "600" }}>
                {h.transitionLabel}
                {h.fromStatusLabel ? ` (${h.fromStatusLabel} → ${h.toStatusLabel})` : ` (${h.toStatusLabel})`}
              </Text>
              <Text style={[styles.meta, { color: colors.mutedForeground }]}>
                {h.actorName} · {formatHistoryDate(h.createdAt)} · v{h.contentVersion}
              </Text>
              {h.reason && (
                <Text style={{ color: colors.text, fontSize: 12, marginTop: 2 }}>
                  {h.transitionKind === "reject" ? "Przyczyna odrzucenia: " : "Uzasadnienie: "}
                  {h.reason}
                </Text>
              )}
            </View>
          ))}
        </View>
      )}

      <Modal visible={!!activeTransition} transparent animationType="fade" onRequestClose={() => setActiveTransition(null)}>
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <Text style={[styles.heading, { color: colors.text }]}>{activeTransition?.label}</Text>
            <Text style={[styles.meta, { color: colors.mutedForeground }]}>
              Docelowy status: {activeTransition?.toStatusLabel}
            </Text>

            {combinedUnmet.length > 0 && (
              <View
                testID="workflow-unmet-conditions"
                style={[styles.infoBox, { borderColor: colors.destructive, backgroundColor: `${colors.destructive}14` }]}
              >
                <Text style={[styles.infoTitle, { color: colors.destructive }]}>Niespełnione warunki</Text>
                {combinedUnmet.map((u, idx) => (
                  <Text key={idx} style={{ color: colors.text, fontSize: 12 }}>
                    • {u.message}
                  </Text>
                ))}
              </View>
            )}

            <Text style={[styles.label, { color: colors.text, marginTop: 6 }]}>
              {activeTransition?.kind === "reject" ? "PRZYCZYNA ODRZUCENIA" : "UZASADNIENIE"}
              {activeTransition?.requireReason ? " *" : " (OPCJONALNIE)"}
            </Text>
            <TextInput
              testID="workflow-reason-input"
              value={reason}
              onChangeText={setReason}
              multiline
              maxLength={2000}
              placeholder="Wpisz uzasadnienie..."
              placeholderTextColor={colors.mutedForeground}
              style={[styles.input, { color: colors.text, borderColor: colors.border, backgroundColor: colors.background }]}
            />

            {dialogError && (
              <Text accessibilityRole="alert" style={{ color: colors.destructive, fontSize: 13 }}>
                {dialogError}
              </Text>
            )}

            <View style={styles.modalActions}>
              <TouchableOpacity
                accessibilityRole="button"
                onPress={() => setActiveTransition(null)}
                style={[styles.actionBtn, { flex: 1, borderColor: colors.border }]}
              >
                <Text style={[styles.actionBtnText, { color: colors.text }]}>Anuluj</Text>
              </TouchableOpacity>
              <TouchableOpacity
                testID="workflow-confirm-transition"
                accessibilityRole="button"
                disabled={execute.isPending}
                onPress={() => void submitTransition()}
                style={[
                  styles.actionBtn,
                  {
                    flex: 1,
                    backgroundColor: activeTransition?.kind === "reject" ? colors.destructive : colors.primary,
                    borderColor: activeTransition?.kind === "reject" ? colors.destructive : colors.primary,
                  },
                ]}
              >
                {execute.isPending ? (
                  <ActivityIndicator color="#fff" />
                ) : (
                  <Text style={[styles.actionBtnText, { color: "#fff" }]}>Potwierdź</Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      <Modal visible={migrateOpen} transparent animationType="fade" onRequestClose={() => setMigrateOpen(false)}>
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <Text style={[styles.heading, { color: colors.text }]}>
              Przenieś na wersję v{data.newerPublishedVersion?.version}
            </Text>
            <Text style={[styles.label, { color: colors.mutedForeground }]}>DOCELOWY STATUS</Text>
            <View style={{ gap: 6 }}>
              {(data.newerPublishedVersion?.statuses ?? []).map((s) => (
                <TouchableOpacity
                  key={s.key}
                  onPress={() => setMigrateStatusKey(s.key)}
                  style={[
                    styles.statusOption,
                    {
                      borderColor: migrateStatusKey === s.key ? colors.primary : colors.border,
                      backgroundColor: migrateStatusKey === s.key ? `${colors.primary}14` : colors.background,
                    },
                  ]}
                >
                  <Text style={{ color: colors.text, fontWeight: migrateStatusKey === s.key ? "700" : "400" }}>
                    {s.label}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>
            <TextInput
              value={migrateReason}
              onChangeText={setMigrateReason}
              placeholder="Powód migracji (opcjonalnie)"
              placeholderTextColor={colors.mutedForeground}
              style={[styles.input, { minHeight: 44, color: colors.text, borderColor: colors.border, backgroundColor: colors.background }]}
            />
            {migrateError && (
              <Text accessibilityRole="alert" style={{ color: colors.destructive, fontSize: 13 }}>
                {migrateError}
              </Text>
            )}
            <View style={styles.modalActions}>
              <TouchableOpacity
                accessibilityRole="button"
                onPress={() => setMigrateOpen(false)}
                style={[styles.actionBtn, { flex: 1, borderColor: colors.border }]}
              >
                <Text style={[styles.actionBtnText, { color: colors.text }]}>Anuluj</Text>
              </TouchableOpacity>
              <TouchableOpacity
                testID="workflow-confirm-migrate"
                accessibilityRole="button"
                disabled={migrate.isPending}
                onPress={() => void submitMigrate()}
                style={[styles.actionBtn, { flex: 1, backgroundColor: colors.primary, borderColor: colors.primary }]}
              >
                {migrate.isPending ? (
                  <ActivityIndicator color="#fff" />
                ) : (
                  <Text style={[styles.actionBtnText, { color: "#fff" }]}>Przenieś</Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderWidth: 1, padding: 14, gap: 10 },
  headerRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" },
  titleRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  heading: { fontSize: 16, fontWeight: "700" },
  badge: { borderRadius: 12, paddingHorizontal: 10, paddingVertical: 4 },
  badgeText: { color: "#fff", fontSize: 12, fontWeight: "700" },
  meta: { fontSize: 12, lineHeight: 17 },
  section: { gap: 8 },
  label: { fontSize: 11, fontWeight: "700", letterSpacing: 0.6 },
  infoBox: { borderWidth: 1, borderRadius: 6, padding: 10, gap: 4 },
  infoTitle: { fontSize: 13, fontWeight: "700" },
  actionsWrap: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  actionBtn: { borderWidth: 1, borderRadius: 6, paddingHorizontal: 12, minHeight: 40, alignItems: "center", justifyContent: "center" },
  actionBtnText: { fontSize: 13, fontWeight: "600" },
  historyItem: { borderLeftWidth: 2, paddingLeft: 10, gap: 2 },
  modalBackdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.45)", justifyContent: "center", padding: 20 },
  modalCard: { borderWidth: 1, borderRadius: 10, padding: 16, gap: 10 },
  input: { borderWidth: 1, borderRadius: 6, padding: 10, minHeight: 80, textAlignVertical: "top", fontSize: 14 },
  modalActions: { flexDirection: "row", gap: 8, marginTop: 4 },
  statusOption: { borderWidth: 1, borderRadius: 6, padding: 10 },
});
