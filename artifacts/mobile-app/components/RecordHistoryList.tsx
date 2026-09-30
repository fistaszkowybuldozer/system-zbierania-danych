import { Feather } from "@expo/vector-icons";
import type { RecordHistoryEntry } from "@workspace/api-client-react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";

import { useColors } from "@/hooks/useColors";
import {
  formatHistoryDate,
  historyActionLabel,
  historyActorName,
  historyChangeDetails,
} from "@/lib/record-history";

interface RecordHistoryListProps {
  entries: RecordHistoryEntry[];
  isLoading: boolean;
  isError: boolean;
}

export function RecordHistoryList({
  entries,
  isLoading,
  isError,
}: RecordHistoryListProps) {
  const colors = useColors();

  if (isLoading) {
    return (
      <View style={styles.state}>
        <ActivityIndicator color={colors.primary} />
      </View>
    );
  }

  if (isError) {
    return (
      <Text style={[styles.stateText, { color: colors.destructive }]}>
        Nie udało się załadować historii zmian.
      </Text>
    );
  }

  if (entries.length === 0) {
    return (
      <Text style={[styles.stateText, { color: colors.mutedForeground }]}>
        Brak odnotowanych zmian.
      </Text>
    );
  }

  return (
    <View style={styles.list}>
      {entries.map((entry) => {
        const details = historyChangeDetails(entry);
        return (
          <View key={entry.id} style={styles.row}>
            <View style={styles.timeline}>
              <View style={[styles.dot, { backgroundColor: colors.primary }]} />
              <View style={[styles.line, { backgroundColor: colors.border }]} />
            </View>
            <View style={styles.entry}>
              <Text style={[styles.action, { color: colors.text }]}>
                {historyActionLabel(entry)} przez {historyActorName(entry)}
              </Text>
              <Text style={[styles.date, { color: colors.mutedForeground }]}>
                {formatHistoryDate(entry.createdAt)}
              </Text>
              {details.map((detail, index) => (
                <Text
                  key={`${entry.id}-${index}`}
                  style={[styles.detail, { color: colors.mutedForeground }]}
                >
                  {detail}
                </Text>
              ))}
            </View>
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  state: {
    alignItems: "center",
    paddingVertical: 20,
  },
  stateText: {
    fontSize: 14,
    lineHeight: 20,
    paddingVertical: 8,
  },
  list: {
    gap: 2,
  },
  row: {
    flexDirection: "row",
    gap: 12,
  },
  timeline: {
    alignItems: "center",
    width: 10,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    marginTop: 5,
  },
  line: {
    flex: 1,
    width: 1,
    marginTop: 4,
  },
  entry: {
    flex: 1,
    paddingBottom: 16,
    gap: 3,
  },
  action: {
    fontSize: 14,
    fontWeight: "600",
    lineHeight: 20,
  },
  date: {
    fontSize: 12,
  },
  detail: {
    fontSize: 13,
    lineHeight: 18,
  },
});