import { useAuth } from "@clerk/expo";
import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { router } from "expo-router";
import React, { useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  RefreshControl,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { RecordCard } from "@/components/RecordCard";
import { useColors } from "@/hooks/useColors";
import {
  useListRecords,
  useListNotifications,
} from "@workspace/api-client-react";

export default function HomeScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { signOut } = useAuth();
  const [refreshing, setRefreshing] = useState(false);

  const { data, isLoading, isError, refetch } = useListRecords({ source: "mobile", limit: 50 });
  const {
    data: notificationData,
    refetch: refetchNotifications,
  } = useListNotifications();

  const records = data?.records ?? [];
  const unreadCount = notificationData?.unreadCount ?? 0;

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await Promise.all([refetch(), refetchNotifications()]);
    } finally {
      setRefreshing(false);
    }
  };

  const handleSignOut = async () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    await signOut();
  };

  if (isLoading) {
    return (
      <View style={[styles.center, { backgroundColor: colors.background }]}>
        <ActivityIndicator color={colors.primary} />
      </View>
    );
  }

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      <FlatList
        data={records}
        keyExtractor={(item) => String(item.id)}
        contentContainerStyle={[
          styles.list,
          { paddingBottom: insets.bottom + 100 },
        ]}
        scrollEnabled={!!records.length}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={handleRefresh}
            tintColor={colors.primary}
          />
        }
        ListHeaderComponent={
          <View style={styles.header}>
            <View>
              <Text style={[styles.headerTitle, { color: colors.text }]}>
                Moje rekordy
              </Text>
              <Text style={[styles.headerSub, { color: colors.mutedForeground }]}>
                {records.length} rekord{records.length === 1 ? "" : records.length < 5 ? "y" : "ów"} z aplikacji mobilnej
              </Text>
            </View>
            <View style={styles.headerActions}>
              <TouchableOpacity
                onPress={() => router.push("/activity")}
                style={[styles.iconBtn, { backgroundColor: colors.card, borderColor: colors.border }]}
                accessibilityRole="button"
                accessibilityLabel="Otwórz aktywność"
                testID="open-activity"
              >
                <Feather name="bell" size={18} color={colors.text} />
                {unreadCount > 0 && (
                  <View style={[styles.unreadBadge, { backgroundColor: colors.destructive }]}>
                    <Text style={[styles.unreadBadgeText, { color: colors.destructiveForeground }]}>
                      {unreadCount > 9 ? "9+" : unreadCount}
                    </Text>
                  </View>
                )}
              </TouchableOpacity>
              <TouchableOpacity
                onPress={handleSignOut}
                style={[styles.signOutBtn, { backgroundColor: colors.muted, borderColor: colors.border }]}
                accessibilityRole="button"
                accessibilityLabel="Wyloguj się"
              >
                <Feather name="log-out" size={16} color={colors.mutedForeground} />
              </TouchableOpacity>
            </View>
          </View>
        }
        ListEmptyComponent={
          isError ? (
            <View style={styles.emptyState}>
              <Feather name="alert-circle" size={40} color={colors.destructive} />
              <Text style={[styles.emptyTitle, { color: colors.text }]}>
                Błąd ładowania
              </Text>
              <Text style={[styles.emptyText, { color: colors.mutedForeground }]}>
                Nie udało się załadować rekordów. Sprawdź połączenie.
              </Text>
              <TouchableOpacity
                style={[
                  styles.retryBtn,
                  { backgroundColor: colors.primary, borderRadius: colors.radius },
                ]}
                onPress={() => refetch()}
              >
                <Text style={styles.retryBtnText}>Spróbuj ponownie</Text>
              </TouchableOpacity>
            </View>
          ) : (
            <View style={styles.emptyState}>
              <Feather name="inbox" size={40} color={colors.mutedForeground} />
              <Text style={[styles.emptyTitle, { color: colors.text }]}>
                Brak rekordów
              </Text>
              <Text style={[styles.emptyText, { color: colors.mutedForeground }]}>
                Dodaj pierwszy rekord ręcznie lub zeskanuj dokument.
              </Text>
            </View>
          )
        }
        renderItem={({ item }) => (
          <RecordCard
            title={item.title}
            content={item.content}
            source={item.source}
            createdAt={item.createdAt}
            tags={item.tags}
            onPress={() =>
              router.push({
                pathname: "/records/[id]",
                params: { id: String(item.id) },
              })
            }
          />
        )}
      />

      <View
        style={[
          styles.fab,
          { bottom: insets.bottom + 80 },
        ]}
      >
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
          <Text style={[styles.fabText, { color: colors.text }]}>Skanuj dokument</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  list: {
    paddingHorizontal: 16,
    paddingTop: 16,
    gap: 0,
  },
  header: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    marginBottom: 20,
  },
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
  emptyState: {
    alignItems: "center",
    paddingTop: 60,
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
    maxWidth: 260,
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
