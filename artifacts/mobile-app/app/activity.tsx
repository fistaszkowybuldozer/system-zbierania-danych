import { Feather } from "@expo/vector-icons";
import {
  getListNotificationsQueryKey,
  useListNotifications,
  useMarkNotificationsRead,
} from "@workspace/api-client-react";
import { useFocusEffect, router } from "expo-router";
import { useQueryClient } from "@tanstack/react-query";
import React, { useCallback } from "react";
import {
  ActivityIndicator,
  FlatList,
  RefreshControl,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";

import { useColors } from "@/hooks/useColors";
import {
  formatHistoryDate,
  historyActionLabel,
  historyActorName,
  historyChangeDetails,
} from "@/lib/record-history";

function unreadLabel(count: number): string {
  if (count === 1) return "1 nieprzeczytana zmiana";
  const lastTwoDigits = count % 100;
  const lastDigit = count % 10;
  if (lastTwoDigits < 12 || lastTwoDigits > 14) {
    if (lastDigit >= 2 && lastDigit <= 4) {
      return `${count} nieprzeczytane zmiany`;
    }
  }
  return `${count} nieprzeczytanych zmian`;
}

export default function ActivityScreen() {
  const colors = useColors();
  const queryClient = useQueryClient();
  const {
    data,
    isLoading,
    isError,
    isRefetching,
    refetch,
  } = useListNotifications();
  const {
    mutate: markNotificationsRead,
    isError: markReadError,
    isPending: isMarkingRead,
  } = useMarkNotificationsRead();

  useFocusEffect(
    useCallback(() => {
      let isActive = true;
      void refetch().then((result) => {
        if (isActive && !result.isError && result.data && result.data.unreadCount > 0) {
          markNotificationsRead({ data: { readThrough: result.data.readThrough } }, {
            onSuccess: () => {
              void queryClient.invalidateQueries({
                queryKey: getListNotificationsQueryKey(),
              });
            },
          });
        }
      });
      return () => {
        isActive = false;
      };
    }, [markNotificationsRead, queryClient, refetch]),
  );

  const entries = data?.entries ?? [];
  const mentions = data?.mentions ?? [];
  const unreadCount = data?.unreadCount ?? 0;

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      {isLoading && entries.length === 0 ? (
        <View style={styles.center}>
          <ActivityIndicator color={colors.primary} />
        </View>
      ) : (
        <FlatList
          data={entries}
          keyExtractor={(item) => String(item.id)}
          contentContainerStyle={styles.list}
          refreshControl={
            <RefreshControl
              refreshing={isRefetching}
              onRefresh={() => void refetch()}
              tintColor={colors.primary}
            />
          }
          ListHeaderComponent={
            <View style={styles.header}>
              <Text style={[styles.title, { color: colors.text }]}>
                Ostatnia aktywność
              </Text>
              <Text style={[styles.subtitle, { color: colors.mutedForeground }]}>
                {unreadCount > 0
                  ? unreadLabel(unreadCount)
                  : "Wszystkie zmiany zostały przeczytane"}
              </Text>
              <TouchableOpacity
                onPress={() => router.push("/notification-settings")}
                accessibilityRole="button"
                testID="open-notification-settings"
              >
                <Text style={[styles.retryText, { color: colors.primary }]}>
                  Preferencje powiadomień
                </Text>
              </TouchableOpacity>
              {(data?.reminders?.length ?? 0) > 0 && (
                <View style={{ gap: 8, marginTop: 8 }}>
                  <Text style={{ color: colors.text, fontSize: 15, fontWeight: "700" }}>Przypomnienia o zadaniach</Text>
                  {data?.reminders?.map((reminder) => (
                    <TouchableOpacity
                      key={`reminder-${reminder.id}`}
                      onPress={() => router.push(reminder.entityType === "case"
                        ? { pathname: "/cases/[id]", params: { id: String(reminder.entityId) } }
                        : { pathname: "/records/[id]", params: { id: String(reminder.entityId) } })}
                      style={{ padding: 12, borderWidth: 1, borderColor: colors.border, borderRadius: 10, backgroundColor: colors.card, gap: 4 }}
                      testID={`activity-reminder-${reminder.id}`}
                    >
                      <Text style={{ color: colors.text, fontWeight: "600" }}>{reminder.entityTitle}</Text>
                      <Text style={{ color: colors.primary, fontSize: 12 }}>{reminder.message}</Text>
                      {!!reminder.workflowStatusLabel && <Text style={{ color: colors.mutedForeground, fontSize: 11 }}>{reminder.workflowStatusLabel}</Text>}
                      <Text style={{ color: colors.mutedForeground, fontSize: 11 }}>{formatHistoryDate(reminder.createdAt)}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
              )}
              {mentions.length > 0 && (
                <View style={{ gap: 8, marginTop: 8 }}>
                  <Text style={{ color: colors.text, fontSize: 15, fontWeight: "700" }}>Wzmianki</Text>
                  {mentions.map((mention) => (
                    <TouchableOpacity
                      key={`mention-${mention.id}`}
                      onPress={() => router.push(mention.entityType === "case"
                        ? { pathname: "/cases/[id]", params: { id: String(mention.entityId) } }
                        : { pathname: "/records/[id]", params: { id: String(mention.entityId) } })}
                      style={{ padding: 12, borderWidth: 1, borderColor: colors.border, borderRadius: 10, backgroundColor: colors.card, gap: 4 }}
                      testID={`activity-mention-${mention.id}`}
                    >
                      <Text style={{ color: colors.text, fontWeight: "600" }}>{mention.entityTitle}</Text>
                      <Text style={{ color: colors.primary, fontSize: 12 }}>{mention.actorName} oznaczył(a) Cię w dyskusji</Text>
                      <Text style={{ color: colors.mutedForeground, fontSize: 11 }}>{formatHistoryDate(mention.createdAt)}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
              )}
              {markReadError && data && (
                <TouchableOpacity
                  onPress={() =>
                    markNotificationsRead({ data: { readThrough: data.readThrough } }, {
                      onSuccess: () => {
                        void queryClient.invalidateQueries({
                          queryKey: getListNotificationsQueryKey(),
                        });
                      },
                    })
                  }
                  accessibilityRole="button"
                  testID="retry-mark-read"
                >
                  <Text style={[styles.retryText, { color: colors.destructive }]}>
                    Nie udało się oznaczyć jako przeczytane. Spróbuj ponownie.
                  </Text>
                </TouchableOpacity>
              )}
              {isError && (
                <TouchableOpacity
                  onPress={() => void refetch()}
                  accessibilityRole="button"
                  testID="retry-activity"
                >
                  <Text style={[styles.retryText, { color: colors.destructive }]}>
                    Nie udało się pobrać aktywności. Dotknij, aby spróbować ponownie.
                  </Text>
                </TouchableOpacity>
              )}
            </View>
          }
          ListEmptyComponent={
            mentions.length > 0 || (data?.reminders?.length ?? 0) > 0 ? null : (
            <View style={styles.empty}>
              <Feather
                name={isError ? "alert-circle" : "check-circle"}
                size={34}
                color={isError ? colors.destructive : colors.mutedForeground}
              />
              <Text style={[styles.emptyTitle, { color: colors.text }]}>
                {isError ? "Brak połączenia" : "Brak aktywności"}
              </Text>
              <Text style={[styles.emptyText, { color: colors.mutedForeground }]}>
                {isError
                  ? "Nie udało się załadować ostatnich zmian."
                  : "Tutaj pojawią się zmiany wprowadzone przez innych użytkowników."}
              </Text>
            </View>
            )
          }
          renderItem={({ item }) => {
            const details = historyChangeDetails(item);
            const rowContent = (
              <View
                style={[
                  styles.activityCard,
                  {
                    backgroundColor: colors.card,
                    borderColor: colors.border,
                    borderRadius: colors.radius,
                  },
                ]}
              >
                <View
                  style={[
                    styles.activityIcon,
                    { backgroundColor: colors.accent },
                  ]}
                >
                  <Feather
                    name={
                      item.action === "created"
                        ? "plus"
                        : item.action === "deleted"
                          ? "trash-2"
                          : "edit-2"
                    }
                    size={16}
                    color={item.action === "deleted" ? colors.destructive : colors.primary}
                  />
                </View>
                <View style={styles.activityBody}>
                  <Text
                    style={[styles.recordTitle, { color: colors.text }]}
                    numberOfLines={2}
                  >
                    {item.recordTitle}
                  </Text>
                  <Text style={[styles.action, { color: colors.mutedForeground }]}>
                    {historyActionLabel(item)} przez {historyActorName(item)}
                  </Text>
                  {details.map((detail, index) => (
                    <Text
                      key={`${item.id}-${index}`}
                      style={[styles.detail, { color: colors.mutedForeground }]}
                    >
                      {detail}
                    </Text>
                  ))}
                  <Text style={[styles.date, { color: colors.mutedForeground }]}>
                    {formatHistoryDate(item.createdAt)}
                  </Text>
                </View>
                {item.action !== "deleted" && (
                  <Feather name="chevron-right" size={18} color={colors.mutedForeground} />
                )}
              </View>
            );

            if (item.action === "deleted") {
              return <View style={styles.row}>{rowContent}</View>;
            }

            return (
              <TouchableOpacity
                style={styles.row}
                onPress={() =>
                  router.push({
                    pathname: "/records/[id]",
                    params: { id: String(item.recordId) },
                  })
                }
                activeOpacity={0.75}
                accessibilityRole="button"
                accessibilityLabel={`Otwórz rekord ${item.recordTitle}`}
                testID={`activity-record-${item.recordId}`}
              >
                {rowContent}
              </TouchableOpacity>
            );
          }}
        />
      )}
      {isMarkingRead && (
        <View style={styles.marking}>
          <ActivityIndicator size="small" color={colors.primary} />
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  center: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  list: {
    padding: 16,
    paddingBottom: 32,
    gap: 10,
    flexGrow: 1,
  },
  header: {
    gap: 4,
    marginBottom: 8,
  },
  title: {
    fontSize: 21,
    fontWeight: "700",
  },
  subtitle: {
    fontSize: 13,
    lineHeight: 19,
  },
  retryText: {
    fontSize: 13,
    lineHeight: 19,
    paddingVertical: 6,
  },
  empty: {
    alignItems: "center",
    justifyContent: "center",
    paddingTop: 54,
    gap: 10,
  },
  emptyTitle: {
    fontSize: 17,
    fontWeight: "600",
  },
  emptyText: {
    maxWidth: 290,
    fontSize: 14,
    lineHeight: 20,
    textAlign: "center",
  },
  row: {
    marginBottom: 10,
  },
  activityCard: {
    width: "100%",
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
    borderWidth: 1,
    padding: 14,
  },
  activityIcon: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: "center",
    justifyContent: "center",
  },
  activityBody: {
    flex: 1,
    gap: 3,
  },
  recordTitle: {
    fontSize: 15,
    fontWeight: "600",
    lineHeight: 20,
  },
  action: {
    fontSize: 12,
    lineHeight: 17,
  },
  detail: {
    fontSize: 12,
    lineHeight: 17,
  },
  date: {
    fontSize: 11,
    marginTop: 3,
  },
  marking: {
    position: "absolute",
    right: 18,
    top: 16,
  },
});