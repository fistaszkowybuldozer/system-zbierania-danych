import { useAuth } from "@clerk/expo";
import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { router } from "expo-router";
import React, { useState } from "react";
import {
  ActivityIndicator,
  Alert,
  FlatList,
  RefreshControl,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { RecordCard } from "@/components/RecordCard";
import { FailedRecordEditor } from "@/components/FailedRecordEditor";
import type { OfflineRecord } from "@/lib/offline-queue";
import { useColors } from "@/hooks/useColors";
import { useOfflineRecords } from "@/lib/OfflineRecordsProvider";
import { formatWorkDeadline, WORK_DEADLINE_LABELS, WORK_PRIORITY_LABELS } from "@/lib/work";
import {
  getCurrentExpoPushToken,
  getExpoProjectId,
  saveExpoPushToken,
} from "@/lib/push-device";
import {
  useListRecords,
  useListNotifications,
  useGetMyTasks,
  useUpdateNotificationPushToken,
} from "@workspace/api-client-react";

export default function HomeScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { signOut } = useAuth();
  const updatePushToken = useUpdateNotificationPushToken();
  const [refreshing, setRefreshing] = useState(false);
  const [editing, setEditing] = useState<OfflineRecord | null>(null);
  const offlineRecords = useOfflineRecords();
  const {
    items: offlineItems,
    ready,
    storageError,
    isSyncing,
    isOnline,
    sync,
    retry,
    edit,
    remove,
    tags,
  } = offlineRecords;
  const syncError =
    "syncError" in offlineRecords &&
    typeof offlineRecords.syncError === "string"
      ? offlineRecords.syncError
      : null;

  const { data, isLoading, isError, refetch } = useListRecords({
    source: "mobile",
    limit: 50,
  });
  const { data: notificationData, refetch: refetchNotifications } =
    useListNotifications();
  const { data: taskData } = useGetMyTasks();

  const records = data?.records ?? [];
  const unreadCount = notificationData?.unreadCount ?? 0;
  const totalCount = records.length + offlineItems.length;
  const syncLabel = !ready
    ? "Ładowanie danych offline…"
    : storageError
      ? "Pamięć offline niedostępna"
      : isOnline === false
        ? `Offline · ${offlineItems.length} do synchronizacji`
        : isSyncing
          ? "Synchronizowanie…"
          : offlineItems.length > 0
            ? `${offlineItems.length} do synchronizacji`
            : isOnline === null
              ? "Stan połączenia nieznany"
              : "Wszystkie rekordy zsynchronizowane";

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await Promise.allSettled([refetch(), refetchNotifications(), sync()]);
    } finally {
      setRefreshing(false);
    }
  };

  const handleManualSync = async () => {
    try {
      await sync();
    } catch (error) {
      Alert.alert(
        "Synchronizacja nie powiodła się",
        error instanceof Error
          ? error.message
          : "Sprawdź połączenie i spróbuj ponownie.",
      );
    }
  };

  const confirmRemove = (id: string) => {
    Alert.alert(
      "Usuń oczekujący rekord?",
      "Ten rekord zostanie usunięty z kolejki na tym urządzeniu.",
      [
        { text: "Anuluj", style: "cancel" },
        {
          text: "Usuń",
          style: "destructive",
          onPress: () => {
            void remove(id).catch((error: unknown) => {
              Alert.alert(
                "Nie udało się usunąć rekordu",
                error instanceof Error ? error.message : "Spróbuj ponownie.",
              );
            });
          },
        },
      ],
    );
  };

  const handleSignOut = async () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    const completeSignOut = async () => {
      const token = await getCurrentExpoPushToken(getExpoProjectId());
      if (token) {
        await updatePushToken
          .mutateAsync({ data: { token, enabled: false } })
          .then(() => saveExpoPushToken(null))
          .catch(() => {});
      }
      await signOut();
    };
    if (offlineItems.length > 0) {
      const pendingCount = offlineItems.length;
      const pendingLabel = `${pendingCount} ${
        pendingCount === 1
          ? "rekord oczekuje"
          : pendingCount % 10 >= 2 &&
              pendingCount % 10 <= 4 &&
              (pendingCount % 100 < 12 || pendingCount % 100 > 14)
            ? "rekordy oczekują"
            : "rekordów oczekuje"
      }`;
      Alert.alert(
        "Wylogować się?",
        `${pendingLabel} na synchronizację. Zostaną zachowane na tym urządzeniu dla tego konta.`,
        [
          { text: "Zostań", style: "cancel" },
          {
            text: "Wyloguj się",
            style: "destructive",
            onPress: () => {
              void completeSignOut();
            },
          },
        ],
      );
      return;
    }
    await completeSignOut();
  };

  const listItems = [
    ...offlineItems.map((item) => ({ kind: "offline" as const, item })),
    ...records.map((item) => ({ kind: "server" as const, item })),
  ];

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      <FlatList
        data={listItems}
        keyExtractor={(entry) =>
          entry.kind === "offline"
            ? `offline-${entry.item.id}`
            : `record-${entry.item.id}`
        }
        contentContainerStyle={[
          styles.list,
          { paddingBottom: insets.bottom + 100 },
        ]}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={handleRefresh}
            tintColor={colors.primary}
          />
        }
        ListHeaderComponent={
          <View>
            <View style={styles.header}>
              <View style={styles.headerCopy}>
                <Text style={[styles.headerTitle, { color: colors.text }]}>
                  Moje rekordy
                </Text>
                <Text
                  style={[styles.headerSub, { color: colors.mutedForeground }]}
                >
                  {totalCount} rekord
                  {totalCount === 1 ? "" : totalCount < 5 ? "y" : "ów"} w
                  aplikacji mobilnej
                </Text>
              </View>
              <View style={styles.headerActions}>
                <TouchableOpacity
                  onPress={() => router.push("/my-tasks")}
                  style={[
                    styles.iconBtn,
                    {
                      backgroundColor: colors.card,
                      borderColor: colors.border,
                    },
                  ]}
                  accessibilityRole="button"
                  accessibilityLabel={`Otwórz Moje zadania${taskData?.summary.overdue ? `, ${taskData.summary.overdue} po terminie` : ""}`}
                  testID="open-my-tasks"
                >
                  <Feather name="check-square" size={18} color={colors.text} />
                  {!!taskData?.summary.overdue && (
                    <View
                      style={[
                        styles.unreadBadge,
                        { backgroundColor: colors.destructive },
                      ]}
                    >
                      <Text style={[styles.unreadBadgeText, { color: colors.destructiveForeground }]}>
                        {taskData.summary.overdue > 9 ? "9+" : taskData.summary.overdue}
                      </Text>
                    </View>
                  )}
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={() => router.push({ pathname: "/cases" })}
                  style={[
                    styles.iconBtn,
                    {
                      backgroundColor: colors.card,
                      borderColor: colors.border,
                    },
                  ]}
                  accessibilityRole="button"
                  accessibilityLabel="Otwórz sprawy i foldery"
                  testID="open-cases"
                >
                  <Feather name="briefcase" size={18} color={colors.text} />
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={() => router.push("/activity")}
                  style={[
                    styles.iconBtn,
                    {
                      backgroundColor: colors.card,
                      borderColor: colors.border,
                    },
                  ]}
                  accessibilityRole="button"
                  accessibilityLabel="Otwórz aktywność"
                  testID="open-activity"
                >
                  <Feather name="bell" size={18} color={colors.text} />
                  {unreadCount > 0 && (
                    <View
                      style={[
                        styles.unreadBadge,
                        { backgroundColor: colors.destructive },
                      ]}
                    >
                      <Text
                        style={[
                          styles.unreadBadgeText,
                          { color: colors.destructiveForeground },
                        ]}
                      >
                        {unreadCount > 9 ? "9+" : unreadCount}
                      </Text>
                    </View>
                  )}
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={handleSignOut}
                  style={[
                    styles.signOutBtn,
                    {
                      backgroundColor: colors.muted,
                      borderColor: colors.border,
                    },
                  ]}
                  accessibilityRole="button"
                  accessibilityLabel="Wyloguj się"
                  testID="sign-out"
                >
                  <Feather
                    name="log-out"
                    size={16}
                    color={colors.mutedForeground}
                  />
                </TouchableOpacity>
              </View>
            </View>

            <View
              testID="offline-sync-status"
              accessibilityLiveRegion="polite"
              style={[
                styles.syncStatus,
                { backgroundColor: colors.card, borderColor: colors.border },
              ]}
            >
              {isSyncing ? (
                <ActivityIndicator size="small" color={colors.primary} />
              ) : (
                <Feather
                  name={
                    isOnline === false
                      ? "wifi-off"
                      : offlineItems.length > 0
                        ? "upload-cloud"
                        : "check-circle"
                  }
                  size={16}
                  color={
                    storageError
                      ? colors.destructive
                      : isOnline === false
                        ? colors.destructive
                        : colors.primary
                  }
                />
              )}
              <Text
                style={[
                  styles.syncLabel,
                  { color: storageError ? colors.destructive : colors.text },
                ]}
              >
                {syncLabel}
              </Text>
              <TouchableOpacity
                testID="sync-now"
                accessibilityRole="button"
                accessibilityLabel="Ponów synchronizację"
                accessibilityState={{ disabled: !ready || isSyncing }}
                style={[
                  styles.syncButton,
                  { borderColor: colors.border, backgroundColor: colors.muted },
                  (!ready || isSyncing) && styles.disabled,
                ]}
                onPress={handleManualSync}
                disabled={!ready || isSyncing}
              >
                <Text style={[styles.syncButtonText, { color: colors.text }]}>
                  Ponów
                </Text>
              </TouchableOpacity>
            </View>
            {storageError && (
              <Text
                testID="offline-storage-error"
                accessibilityRole="alert"
                style={[styles.storageError, { color: colors.destructive }]}
              >
                Nie udało się odczytać lub zapisać danych offline:{" "}
                {storageError}
              </Text>
            )}
            {syncError && (
              <Text
                testID="offline-sync-error"
                accessibilityRole="alert"
                style={[styles.remoteError, { color: colors.destructive }]}
              >
                Synchronizacja nie powiodła się: {syncError}
              </Text>
            )}
            {isError && (
              <Text style={[styles.remoteError, { color: colors.destructive }]}>
                Nie udało się pobrać zsynchronizowanych rekordów. Sprawdź
                połączenie i ponów próbę.
              </Text>
            )}
            {isLoading && (
              <View style={styles.loadingRow}>
                <ActivityIndicator size="small" color={colors.primary} />
                <Text
                  style={[styles.emptyText, { color: colors.mutedForeground }]}
                >
                  Ładowanie zsynchronizowanych rekordów…
                </Text>
              </View>
            )}
          </View>
        }
        ListEmptyComponent={
          !isLoading ? (
            <View style={styles.emptyState}>
              <Feather
                name={isError ? "alert-circle" : "inbox"}
                size={40}
                color={isError ? colors.destructive : colors.mutedForeground}
              />
              <Text style={[styles.emptyTitle, { color: colors.text }]}>
                {isError ? "Brak zsynchronizowanych rekordów" : "Brak rekordów"}
              </Text>
              <Text
                style={[styles.emptyText, { color: colors.mutedForeground }]}
              >
                {isError
                  ? "Oczekujące rekordy są zachowane. Spróbuj ponownie po przywróceniu połączenia."
                  : "Dodaj pierwszy rekord ręcznie lub zeskanuj dokument."}
              </Text>
              {isError && (
                <TouchableOpacity
                  testID="retry-records"
                  style={[
                    styles.retryBtn,
                    {
                      backgroundColor: colors.primary,
                      borderRadius: colors.radius,
                    },
                  ]}
                  onPress={() => {
                    void refetch();
                  }}
                >
                  <Text style={styles.retryBtnText}>Spróbuj ponownie</Text>
                </TouchableOpacity>
              )}
            </View>
          ) : null
        }
        renderItem={({ item: entry }) => {
          if (entry.kind === "offline") {
            const item = entry.item;
            const itemTags = tags.filter((tag) =>
              item.data.tagIds?.includes(tag.id),
            );
            return (
              <View testID={`offline-record-${item.id}`}>
                <RecordCard
                  title={item.data.title}
                  content={item.data.content ?? ""}
                  source={item.data.source ?? "mobile"}
                  createdAt={item.createdAt}
                  tags={itemTags}
                />
                <View
                  style={[
                    styles.pendingMeta,
                    {
                      borderColor: colors.border,
                      backgroundColor: colors.card,
                    },
                  ]}
                >
                  <View style={styles.pendingStatus}>
                    <Feather
                      name={item.status === "error" ? "alert-circle" : "clock"}
                      size={14}
                      color={
                        item.status === "error"
                          ? colors.destructive
                          : colors.mutedForeground
                      }
                    />
                    <Text
                      testID={`offline-record-status-${item.id}`}
                      style={[
                        styles.pendingText,
                        {
                          color:
                            item.status === "error"
                              ? colors.destructive
                              : colors.mutedForeground,
                        },
                      ]}
                    >
                      {item.status === "error"
                        ? "Nie udało się zsynchronizować"
                        : "Oczekuje na synchronizację"}
                    </Text>
                  </View>
                  {item.error && (
                    <Text
                      style={[
                        styles.pendingError,
                        { color: colors.destructive },
                      ]}
                      numberOfLines={2}
                    >
                      {item.error}
                    </Text>
                  )}
                  <View style={styles.pendingActions}>
                    {item.status === "error" && (
                      <TouchableOpacity
                        testID={`offline-record-edit-${item.id}`}
                        style={[
                          styles.actionButton,
                          {
                            borderColor: colors.border,
                            backgroundColor: colors.muted,
                          },
                          (!ready || isSyncing) && styles.disabled,
                        ]}
                        onPress={() => setEditing(item)}
                        disabled={!ready || isSyncing}
                        accessibilityRole="button"
                        accessibilityLabel={`Popraw rekord: ${item.data.title}`}
                      >
                        <Feather name="edit-2" size={14} color={colors.text} />
                        <Text
                          style={[styles.actionText, { color: colors.text }]}
                        >
                          Popraw
                        </Text>
                      </TouchableOpacity>
                    )}
                    {item.status === "error" && (
                      <TouchableOpacity
                        testID={`offline-record-retry-${item.id}`}
                        style={[
                          styles.actionButton,
                          {
                            borderColor: colors.border,
                            backgroundColor: colors.muted,
                          },
                          (!ready ||
                            !!storageError ||
                            isSyncing ||
                            isOnline === false) &&
                            styles.disabled,
                        ]}
                        onPress={() => {
                          void retry(item.id).catch((error: unknown) => {
                            Alert.alert(
                              "Synchronizacja nie powiodła się",
                              error instanceof Error
                                ? error.message
                                : "Sprawdź połączenie i spróbuj ponownie.",
                            );
                          });
                        }}
                        disabled={
                          !ready ||
                          !!storageError ||
                          isSyncing ||
                          isOnline === false
                        }
                        accessibilityRole="button"
                        accessibilityLabel={`Ponów synchronizację: ${item.data.title}`}
                      >
                        <Feather
                          name="refresh-cw"
                          size={14}
                          color={colors.text}
                        />
                        <Text
                          style={[styles.actionText, { color: colors.text }]}
                        >
                          Ponów
                        </Text>
                      </TouchableOpacity>
                    )}
                    <TouchableOpacity
                      testID={`offline-record-delete-${item.id}`}
                      style={[
                        styles.actionButton,
                        {
                          borderColor: colors.border,
                          backgroundColor: colors.muted,
                        },
                        (!ready || !!storageError || isSyncing) &&
                          styles.disabled,
                      ]}
                      onPress={() => confirmRemove(item.id)}
                      disabled={!ready || !!storageError || isSyncing}
                      accessibilityRole="button"
                      accessibilityLabel={`Usuń oczekujący rekord: ${item.data.title}`}
                    >
                      <Feather
                        name="trash-2"
                        size={14}
                        color={colors.destructive}
                      />
                      <Text
                        style={[
                          styles.actionText,
                          { color: colors.destructive },
                        ]}
                      >
                        Usuń
                      </Text>
                    </TouchableOpacity>
                  </View>
                </View>
              </View>
            );
          }
          const record = entry.item;
          return (
            <View testID={`synced-record-${record.id}`}>
              <RecordCard
                title={record.title}
                content={record.content}
                source={record.source}
                createdAt={record.createdAt}
                tags={record.tags}
                onPress={() =>
                  router.push({
                    pathname: "/records/[id]",
                    params: { id: String(record.id) },
                  })
                }
              />
              {(record.assigneeName || record.priority || record.dueAt) && (
                <View style={[styles.pendingMeta, { borderColor: colors.border, backgroundColor: colors.card, marginTop: -8 }]}>
                  {!!record.assigneeName && <Text style={{ color: colors.mutedForeground, fontSize: 12 }}>Odpowiedzialny: {record.assigneeName}{record.assigneeActive === false ? " (były członek)" : ""}</Text>}
                  {!!record.priority && <Text style={{ color: colors.primary, fontSize: 12 }}>Priorytet: {WORK_PRIORITY_LABELS[record.priority]}</Text>}
                  {!!record.dueAt && <Text style={{ color: record.deadlineStatus === "overdue" ? colors.destructive : colors.mutedForeground, fontSize: 12 }}>{record.deadlineStatus ? WORK_DEADLINE_LABELS[record.deadlineStatus] : "Termin"} · {formatWorkDeadline(record.dueAt, record.dueTimezone)}</Text>}
                </View>
              )}
              <View style={styles.syncedStatus}>
                <Feather name="check-circle" size={13} color={colors.primary} />
                <Text
                  style={[styles.syncedText, { color: colors.mutedForeground }]}
                >
                  Zsynchronizowano
                </Text>
              </View>
            </View>
          );
        }}
      />
      {editing && (
        <FailedRecordEditor
          key={editing.id}
          record={editing}
          tags={tags}
          tagsError={offlineRecords.tagsError}
          tagsLoading={offlineRecords.tagsLoading}
          retryTags={offlineRecords.retryTags}
          edit={edit}
          onClose={() => setEditing(null)}
        />
      )}

      <View style={[styles.fab, { bottom: insets.bottom + 80 }]}>
        <TouchableOpacity
          style={[
            styles.fabBtn,
            { backgroundColor: colors.primary, borderRadius: colors.radius },
          ]}
          onPress={() => {
            Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
            router.push("/add");
          }}
          activeOpacity={0.85}
        >
          <Feather name="plus" size={22} color={colors.primaryForeground} />
          <Text style={styles.fabText}>Dodaj ręcznie</Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[
            styles.fabBtn,
            styles.fabSecondary,
            {
              backgroundColor: colors.card,
              borderColor: colors.border,
              borderRadius: colors.radius,
            },
          ]}
          onPress={() => {
            Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
            router.push("/scan");
          }}
          activeOpacity={0.85}
        >
          <Feather name="camera" size={22} color={colors.text} />
          <Text style={[styles.fabText, { color: colors.text }]}>
            Skanuj dokument
          </Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  list: {
    paddingHorizontal: 16,
    paddingTop: 16,
    gap: 0,
  },
  header: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    marginBottom: 14,
  },
  headerCopy: { flexShrink: 1, paddingRight: 8 },
  headerTitle: {
    fontSize: 22,
    fontWeight: "700",
    letterSpacing: -0.3,
  },
  headerSub: {
    fontSize: 13,
    marginTop: 2,
  },
  signOutBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
  },
  headerActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  iconBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
  },
  unreadBadge: {
    position: "absolute",
    top: -4,
    right: -4,
    minWidth: 17,
    height: 17,
    borderRadius: 9,
    paddingHorizontal: 4,
    alignItems: "center",
    justifyContent: "center",
  },
  unreadBadgeText: {
    fontSize: 9,
    lineHeight: 12,
    fontWeight: "700",
  },
  syncStatus: {
    minHeight: 48,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    gap: 9,
    flexDirection: "row",
    alignItems: "center",
    marginBottom: 12,
  },
  syncLabel: { fontSize: 13, fontWeight: "500", flex: 1 },
  syncButton: {
    minHeight: 36,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  syncButtonText: { fontSize: 12, fontWeight: "600" },
  disabled: { opacity: 0.45 },
  storageError: { fontSize: 13, lineHeight: 18, marginBottom: 12 },
  remoteError: { fontSize: 13, lineHeight: 18, marginBottom: 12 },
  loadingRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginBottom: 14,
  },
  emptyState: {
    alignItems: "center",
    paddingTop: 42,
    gap: 12,
  },
  emptyTitle: {
    fontSize: 18,
    fontWeight: "600",
  },
  emptyText: {
    fontSize: 14,
    textAlign: "center",
    lineHeight: 20,
    maxWidth: 280,
  },
  retryBtn: {
    paddingHorizontal: 20,
    paddingVertical: 10,
    marginTop: 4,
  },
  retryBtnText: {
    color: "#fff",
    fontWeight: "600",
    fontSize: 14,
  },
  pendingMeta: {
    borderWidth: 1,
    borderRadius: 10,
    padding: 12,
    marginTop: -8,
    marginBottom: 12,
    gap: 8,
  },
  pendingStatus: { flexDirection: "row", alignItems: "center", gap: 7 },
  pendingText: { fontSize: 12, fontWeight: "600" },
  pendingError: { fontSize: 12, lineHeight: 17 },
  pendingActions: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
  },
  actionButton: {
    minHeight: 38,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  actionText: { fontSize: 12, fontWeight: "600" },
  syncedStatus: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    marginTop: -7,
    marginBottom: 12,
    paddingHorizontal: 4,
  },
  syncedText: { fontSize: 11 },
  fab: {
    position: "absolute",
    left: 16,
    right: 16,
    gap: 10,
  },
  fabBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 14,
  },
  fabSecondary: {
    borderWidth: 1,
  },
  fabText: {
    color: "#fff",
    fontSize: 15,
    fontWeight: "600",
  },
});
