import { Feather } from "@expo/vector-icons";
import {
  useGetMyTasks,
  type WorkPriority,
} from "@workspace/api-client-react";
import { Stack, router } from "expo-router";
import React, { useState } from "react";
import {
  ActivityIndicator,
  RefreshControl,
  ScrollView,
  Text,
  TouchableOpacity,
  View,
} from "react-native";

import { useColors } from "@/hooks/useColors";
import { formatWorkDeadline, WORK_DEADLINE_LABELS, WORK_PRIORITY_LABELS } from "@/lib/work";

type DeadlineFilter = "all" | "overdue" | "due_soon" | "upcoming" | "none" | "closed";

export default function MyTasksScreen() {
  const colors = useColors();
  const [deadlineStatus, setDeadlineStatus] = useState<DeadlineFilter>("all");
  const [priority, setPriority] = useState<"all" | WorkPriority>("all");
  const [includeClosed, setIncludeClosed] = useState(false);
  const query = useGetMyTasks({
    entityType: "all",
    deadlineStatus,
    priority: priority === "all" ? undefined : priority,
    includeClosed,
  });
  const items = query.data?.items ?? [];

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <Stack.Screen options={{ title: "Moje zadania" }} />
      <ScrollView
        contentContainerStyle={{ padding: 16, paddingBottom: 36, gap: 12 }}
        refreshControl={
          <RefreshControl
            refreshing={query.isRefetching}
            onRefresh={() => void query.refetch()}
            tintColor={colors.primary}
          />
        }
      >
        <View style={{ gap: 4 }}>
          <Text style={{ color: colors.text, fontSize: 22, fontWeight: "700" }}>Moje zadania</Text>
          <Text style={{ color: colors.mutedForeground, lineHeight: 19 }}>
            Przypisane sprawy i rekordy, z terminami i priorytetami.
          </Text>
        </View>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {[
            ["Otwarte", query.data?.summary.total ?? 0, colors.primary],
            ["Po terminie", query.data?.summary.overdue ?? 0, colors.destructive],
            ["Zbliża się", query.data?.summary.dueSoon ?? 0, colors.warning],
          ].map(([label, count, color]) => (
            <View key={String(label)} style={{ minWidth: 95, flex: 1, padding: 11, borderWidth: 1, borderColor: colors.border, borderRadius: 10, backgroundColor: colors.card }}>
              <Text style={{ color: colors.mutedForeground, fontSize: 11 }}>{label}</Text>
              <Text style={{ color: String(color), fontWeight: "700", fontSize: 20 }}>{count}</Text>
            </View>
          ))}
        </View>

        <Text style={{ color: colors.mutedForeground, fontSize: 12 }}>Termin</Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {([
            ["all", "Wszystkie"],
            ["overdue", "Po terminie"],
            ["due_soon", "Zbliża się"],
            ["upcoming", "Zaplanowane"],
            ["none", "Bez terminu"],
          ] as const).map(([value, label]) => (
            <TouchableOpacity key={value} onPress={() => setDeadlineStatus(value)} style={{ borderWidth: 1, borderColor: deadlineStatus === value ? colors.primary : colors.border, backgroundColor: deadlineStatus === value ? colors.secondary : colors.card, borderRadius: 16, paddingHorizontal: 10, paddingVertical: 7 }} testID={`my-task-deadline-${value}`}>
              <Text style={{ color: deadlineStatus === value ? colors.primary : colors.text, fontSize: 12 }}>{label}</Text>
            </TouchableOpacity>
          ))}
        </View>

        <Text style={{ color: colors.mutedForeground, fontSize: 12 }}>Priorytet</Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {(["all", "urgent", "high", "normal", "low"] as const).map((value) => (
            <TouchableOpacity key={value} onPress={() => setPriority(value)} style={{ borderWidth: 1, borderColor: priority === value ? colors.primary : colors.border, backgroundColor: priority === value ? colors.secondary : colors.card, borderRadius: 16, paddingHorizontal: 10, paddingVertical: 7 }} testID={`my-task-priority-${value}`}>
              <Text style={{ color: priority === value ? colors.primary : colors.text, fontSize: 12 }}>{value === "all" ? "Wszystkie" : WORK_PRIORITY_LABELS[value]}</Text>
            </TouchableOpacity>
          ))}
        </View>
        <TouchableOpacity
          accessibilityRole="switch"
          accessibilityState={{ checked: includeClosed }}
          onPress={() => setIncludeClosed((current) => !current)}
          style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 6 }}
          testID="my-task-show-closed"
        >
          <Feather name={includeClosed ? "check-square" : "square"} size={18} color={colors.primary} />
          <Text style={{ color: colors.text }}>Pokaż zamknięte ({query.data?.summary.closed ?? 0})</Text>
        </TouchableOpacity>

        {query.isLoading ? (
          <View style={{ padding: 30, alignItems: "center" }}><ActivityIndicator color={colors.primary} /></View>
        ) : query.isError ? (
          <View style={{ gap: 8, alignItems: "center", padding: 24 }}>
            <Text accessibilityRole="alert" style={{ color: colors.destructive, textAlign: "center" }}>Nie udało się pobrać Twoich zadań.</Text>
            <TouchableOpacity onPress={() => void query.refetch()}><Text style={{ color: colors.primary }}>Spróbuj ponownie</Text></TouchableOpacity>
          </View>
        ) : !items.length ? (
          <View style={{ alignItems: "center", gap: 8, padding: 30 }}>
            <Feather name="inbox" size={30} color={colors.mutedForeground} />
            <Text style={{ color: colors.mutedForeground }}>Brak zadań pasujących do filtrów.</Text>
          </View>
        ) : items.map((item) => (
          <TouchableOpacity
            key={`${item.entityType}-${item.entityId}`}
            onPress={() => router.push(item.entityType === "case"
              ? { pathname: "/cases/[id]", params: { id: String(item.entityId) } }
              : { pathname: "/records/[id]", params: { id: String(item.entityId) } })}
            style={{ gap: 6, padding: 14, borderWidth: 1, borderColor: colors.border, borderRadius: 10, backgroundColor: colors.card }}
            testID={`my-task-${item.entityType}-${item.entityId}`}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <Feather name={item.entityType === "case" ? "briefcase" : "file-text"} size={16} color={colors.primary} />
              <Text style={{ flex: 1, color: colors.text, fontWeight: "700" }} numberOfLines={2}>{item.title}</Text>
              <Feather name="chevron-right" size={17} color={colors.mutedForeground} />
            </View>
            <Text style={{ color: colors.mutedForeground, fontSize: 12 }}>
              {item.entityType === "case" ? "Sprawa" : "Rekord"}
              {item.workflowStatusLabel ? ` · ${item.workflowStatusLabel}` : ""}
            </Text>
            {!!item.subtitle && <Text style={{ color: colors.mutedForeground, fontSize: 12 }} numberOfLines={2}>{item.subtitle}</Text>}
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              {!!item.priority && (
                <Text style={{ color: item.priority === "urgent" ? colors.destructive : colors.primary, fontSize: 12, fontWeight: "600" }}>
                  {WORK_PRIORITY_LABELS[item.priority]}
                </Text>
              )}
              <Text style={{ color: item.deadlineStatus === "overdue" ? colors.destructive : colors.mutedForeground, fontSize: 12 }}>
                {item.dueAt ? `${WORK_DEADLINE_LABELS[item.deadlineStatus]} · ${formatWorkDeadline(item.dueAt, item.dueTimezone)}` : WORK_DEADLINE_LABELS[item.deadlineStatus]}
              </Text>
            </View>
          </TouchableOpacity>
        ))}
      </ScrollView>
    </View>
  );
}
