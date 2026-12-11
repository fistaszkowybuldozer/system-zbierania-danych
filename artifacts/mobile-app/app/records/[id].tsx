import { Feather } from "@expo/vector-icons";
import { useAuth } from "@clerk/expo";
import { Image } from "expo-image";
import {
  getGetRecordHistoryQueryKey,
  getGetRecordQueryKey,
  getGetMeQueryKey,
  useGetRecord,
  useGetRecordHistory,
  useGetMe,
} from "@workspace/api-client-react";
import { useLocalSearchParams } from "expo-router";
import React, { useEffect, useState } from "react";
import {
  ActivityIndicator,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";

import { RecordHistoryList } from "@/components/RecordHistoryList";
import { RecordEditModal } from "@/components/RecordEditModal";
import { RecordAttachments } from "@/components/RecordAttachments";
import { DocumentAnalysisSection } from "@/components/DocumentAnalysisSection";
import { RecordCasesSection } from "@/components/CaseOrganization";
import { DiscussionSection } from "@/components/DiscussionSections";
import { WorkflowPanel } from "@/components/WorkflowPanel";
import { ObjectValues } from "@/components/ObjectForm";
import { useColors } from "@/hooks/useColors";
import { canEditRecords } from "@/lib/record-edit";
import { formatHistoryDate } from "@/lib/record-history";
import { useWorkspace } from "@/lib/WorkspaceProvider";
import { formatWorkDeadline, WORK_DEADLINE_LABELS, WORK_PRIORITY_LABELS } from "@/lib/work";

const sourceLabels: Record<string, string> = {
  mobile: "Aplikacja mobilna",
  web_form: "Formularz internetowy",
  api: "API",
};

export default function RecordDetailsScreen() {
  const colors = useColors();
  const { workspaceId } = useWorkspace();
  const { getToken } = useAuth();
  const { id: rawId } = useLocalSearchParams<{ id: string }>();
  const recordId = Number(rawId);
  const validId = Number.isSafeInteger(recordId) && recordId > 0;
  const [sourceToken, setSourceToken] = useState<string | null>(null);
  const [sourceFailed, setSourceFailed] = useState(false);
  const [editing, setEditing] = useState(false);

  const currentUserQuery = useGetMe({
    query: {
      enabled: validId,
      queryKey: getGetMeQueryKey(),
    },
  });
  const recordQuery = useGetRecord(recordId, {
    query: {
      enabled: validId,
      queryKey: getGetRecordQueryKey(recordId),
    },
  });
  const historyQuery = useGetRecordHistory(recordId, {
    query: {
      enabled: validId,
      queryKey: getGetRecordHistoryQueryKey(recordId),
    },
  });
  useEffect(() => {
    let active = true;
    if (!validId || !recordQuery.data?.hasSourceDocument) {
      setSourceToken(null);
      setSourceFailed(false);
      return () => { active = false; };
    }
    void getToken().then((token) => {
      if (active && token) setSourceToken(token);
      else if (active) setSourceFailed(true);
    }).catch(() => {
      if (active) setSourceFailed(true);
    });
    return () => { active = false; };
  }, [getToken, recordQuery.data?.hasSourceDocument, validId]);
  const refreshing = recordQuery.isRefetching || historyQuery.isRefetching;

  const refresh = () => {
    void Promise.all([recordQuery.refetch(), historyQuery.refetch()]);
  };

  if (!validId) {
    return (
      <View style={[styles.center, { backgroundColor: colors.background }]}>
        <Feather name="alert-circle" size={30} color={colors.destructive} />
        <Text style={[styles.stateText, { color: colors.text }]}>
          Nieprawidłowy numer rekordu.
        </Text>
      </View>
    );
  }

  if (recordQuery.isLoading && !recordQuery.data) {
    return (
      <View style={[styles.center, { backgroundColor: colors.background }]}>
        <ActivityIndicator color={colors.primary} />
      </View>
    );
  }

  const record = recordQuery.data;
  const canEdit = canEditRecords(currentUserQuery.data?.role);

  return (
    <ScrollView
      style={{ backgroundColor: colors.background }}
      contentContainerStyle={styles.content}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={refresh}
          tintColor={colors.primary}
        />
      }
    >
      {record ? (
        <View
          style={[
            styles.card,
            {
              backgroundColor: colors.card,
              borderColor: colors.border,
              borderRadius: colors.radius,
            },
          ]}
        >
          <View style={styles.titleRow}>
            <Text style={[styles.title, { color: colors.text }]}>
              {record.title}
            </Text>
            {canEdit && (
              <TouchableOpacity
                testID="edit-record"
                accessibilityRole="button"
                accessibilityLabel="Edytuj rekord"
                onPress={() => setEditing(true)}
                style={styles.editButton}
              >
                <Feather name="edit-2" size={18} color={colors.primary} />
              </TouchableOpacity>
            )}
          </View>
          <Text style={[styles.body, { color: colors.text }]}>
            {record.content || "Brak treści"}
          </Text>
          <Text style={{ color: colors.mutedForeground }}>Lokalizacja dokumentu</Text>
          <Text selectable testID="record-detail-location" style={{ color: colors.text }}>{record.location || "Nie podano"}</Text>
          <ObjectValues typedObject={record.typedObject} />
          {(record.assigneeName || record.priority || record.dueAt) && (
            <View style={{ marginTop: 16, padding: 12, borderWidth: 1, borderColor: colors.border, borderRadius: 8, gap: 5 }}>
              <Text style={{ color: colors.text, fontWeight: "600" }}>Praca i termin</Text>
              {!!record.assigneeName && <Text style={{ color: colors.mutedForeground }}>Odpowiedzialny: {record.assigneeName}{record.assigneeActive === false ? " (były członek)" : ""}</Text>}
              {!!record.priority && <Text style={{ color: colors.primary }}>Priorytet: {WORK_PRIORITY_LABELS[record.priority]}</Text>}
              {!!record.dueAt && <Text style={{ color: record.deadlineStatus === "overdue" ? colors.destructive : colors.mutedForeground }}>{record.deadlineStatus ? WORK_DEADLINE_LABELS[record.deadlineStatus] : "Termin"} · {formatWorkDeadline(record.dueAt, record.dueTimezone)}</Text>}
            </View>
          )}

          {record.hasSourceDocument && (
            <View style={styles.sourceSection} testID="record-source-document">
              <Text style={[styles.label, { color: colors.mutedForeground }]}>
                ORYGINALNY DOKUMENT
              </Text>
              {sourceToken ? (
                <Image
                  source={{
                    uri: `https://${process.env.EXPO_PUBLIC_DOMAIN}/api/records/${recordId}/source`,
                    headers: { Authorization: `Bearer ${sourceToken}`, "X-Workspace-Id": String(workspaceId) },
                  }}
                  style={[styles.sourceImage, { backgroundColor: colors.muted }]}
                  contentFit="contain"
                  accessibilityLabel="Oryginalne zdjęcie dokumentu"
                  onError={() => setSourceFailed(true)}
                />
              ) : sourceFailed ? (
                <Text style={[styles.meta, { color: colors.destructive }]}>
                  Nie udało się wczytać oryginalnego dokumentu.
                </Text>
              ) : (
                <ActivityIndicator color={colors.primary} />
              )}
            </View>
          )}

          <RecordAttachments recordId={recordId} canEdit={canEdit} />
          <DocumentAnalysisSection
            sources={[{ recordId, title: record.title }]}
            canWrite={canEdit}
          />

          <View style={[styles.divider, { backgroundColor: colors.border }]} />

          <Text style={[styles.label, { color: colors.mutedForeground }]}>
            TAGI
          </Text>
          {record.tags.length > 0 ? (
            <View style={styles.tags}>
              {record.tags.map((tag) => (
                <View
                  key={tag.id}
                  style={[styles.tag, { backgroundColor: `${tag.color}22` }]}
                >
                  <Text style={[styles.tagText, { color: tag.color }]}>
                    {tag.name}
                  </Text>
                </View>
              ))}
            </View>
          ) : (
            <Text style={[styles.meta, { color: colors.mutedForeground }]}>
              Brak tagów
            </Text>
          )}

          <View style={styles.metadata}>
            <Text style={[styles.meta, { color: colors.mutedForeground }]}>
              {sourceLabels[record.source] ?? record.source}
            </Text>
            <Text style={[styles.meta, { color: colors.mutedForeground }]}>
              Dodano {formatHistoryDate(record.createdAt)}
            </Text>
          </View>
        </View>
      ) : (
        <View
          style={[
            styles.unavailable,
            {
              backgroundColor: colors.card,
              borderColor: colors.border,
              borderRadius: colors.radius,
            },
          ]}
        >
          <Feather name="file-text" size={24} color={colors.mutedForeground} />
          <Text style={[styles.sectionTitle, { color: colors.text }]}>
            Rekord jest niedostępny
          </Text>
          <Text style={[styles.stateText, { color: colors.mutedForeground }]}>
            Mógł zostać usunięty. Zachowana historia zmian jest widoczna poniżej.
          </Text>
          {recordQuery.isError && (
            <TouchableOpacity
              onPress={() => void recordQuery.refetch()}
              accessibilityRole="button"
              testID="retry-record"
            >
              <Text style={[styles.retry, { color: colors.primary }]}>
                Spróbuj ponownie
              </Text>
            </TouchableOpacity>
          )}
        </View>
      )}

      {record && editing && canEdit && (
        <RecordEditModal record={record} onClose={() => setEditing(false)} />
      )}

      {record && <WorkflowPanel entityType="record" entityId={recordId} />}

      {recordQuery.isError && record && (
        <Text style={[styles.errorNote, { color: colors.destructive }]}>
          Nie udało się odświeżyć szczegółów rekordu.
        </Text>
      )}

      <View
        style={[
          styles.card,
          {
            backgroundColor: colors.card,
            borderColor: colors.border,
            borderRadius: colors.radius,
          },
        ]}
      >
        {record && (
        <View style={{ marginTop: 16 }}>
          <RecordCasesSection recordId={recordId} />
          <View style={{ marginTop: 16 }}>
            <DiscussionSection entityType="record" entityId={recordId} />
          </View>
        </View>
      )}
      <View style={styles.sectionHeader}>
          <Feather name="clock" size={18} color={colors.primary} />
          <Text style={[styles.sectionTitle, { color: colors.text }]}>
            Historia zmian
          </Text>
        </View>
        <RecordHistoryList
          entries={historyQuery.data?.entries ?? []}
          isLoading={historyQuery.isLoading}
          isError={historyQuery.isError}
        />
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  center: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
    padding: 24,
  },
  content: {
    padding: 16,
    paddingBottom: 32,
    gap: 14,
  },
  card: {
    borderWidth: 1,
    padding: 16,
  },
  title: {
    flex: 1,
    fontSize: 22,
    fontWeight: "700",
    lineHeight: 29,
  },
  titleRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
  },
  editButton: {
    minWidth: 44,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  body: {
    marginTop: 12,
    fontSize: 15,
    lineHeight: 23,
  },
  divider: {
    height: 1,
    marginVertical: 16,
  },
  sourceSection: { gap: 8, marginTop: 16 },
  sourceImage: { width: "100%", height: 280, borderRadius: 8 },
  label: {
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 0.7,
    marginBottom: 8,
  },
  tags: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
  },
  tag: {
    borderRadius: 14,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  tagText: {
    fontSize: 12,
    fontWeight: "600",
  },
  metadata: {
    marginTop: 16,
    gap: 4,
  },
  meta: {
    fontSize: 12,
    lineHeight: 18,
  },
  unavailable: {
    borderWidth: 1,
    alignItems: "center",
    padding: 18,
    gap: 8,
  },
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginBottom: 16,
  },
  sectionTitle: {
    fontSize: 16,
    fontWeight: "700",
  },
  stateText: {
    fontSize: 14,
    lineHeight: 20,
    textAlign: "center",
  },
  errorNote: {
    fontSize: 13,
    paddingHorizontal: 4,
  },
  retry: {
    fontSize: 14,
    fontWeight: "600",
    paddingVertical: 8,
  },
});