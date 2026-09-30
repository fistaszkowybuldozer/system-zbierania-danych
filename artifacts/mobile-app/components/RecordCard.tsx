import { Feather } from "@expo/vector-icons";
import { StyleSheet, Text, TouchableOpacity, View } from "react-native";

import { useColors } from "@/hooks/useColors";

interface Tag {
  id: number;
  name: string;
  color: string;
}

interface RecordCardProps {
  title: string;
  content: string;
  source: string;
  createdAt: string;
  tags: Tag[];
  onPress?: () => void;
}

const sourceLabels: Record<string, string> = {
  mobile: "Mobilna",
  web_form: "Formularz",
  api: "API",
};

const sourceIcons: Record<string, keyof typeof Feather.glyphMap> = {
  mobile: "smartphone",
  web_form: "globe",
  api: "code",
};

export function RecordCard({ title, content, source, createdAt, tags, onPress }: RecordCardProps) {
  const colors = useColors();

  return (
    <TouchableOpacity
      style={[
        styles.container,
        {
          backgroundColor: colors.card,
          borderColor: colors.border,
          borderRadius: colors.radius,
        },
      ]}
      onPress={onPress}
      activeOpacity={0.75}
      accessibilityRole={onPress ? "button" : undefined}
      accessibilityLabel={onPress ? `Otwórz rekord: ${title}` : undefined}
    >
      <View style={styles.header}>
        <Text style={[styles.title, { color: colors.text }]} numberOfLines={1}>
          {title}
        </Text>
        <View style={[styles.sourceBadge, { backgroundColor: colors.accent }]}>
          <Feather name={sourceIcons[source] ?? "file"} size={10} color={colors.accentForeground} />
          <Text style={[styles.sourceText, { color: colors.accentForeground }]}>
            {sourceLabels[source] ?? source}
          </Text>
        </View>
      </View>
      <Text style={[styles.content, { color: colors.mutedForeground }]} numberOfLines={2}>
        {content}
      </Text>
      <View style={styles.footer}>
        <View style={styles.tags}>
          {tags.slice(0, 3).map((tag) => (
            <View key={tag.id} style={[styles.tag, { backgroundColor: tag.color + "22" }]}>
              <Text style={[styles.tagText, { color: tag.color }]}>{tag.name}</Text>
            </View>
          ))}
          {tags.length > 3 && (
            <Text style={[styles.moreTags, { color: colors.mutedForeground }]}>+{tags.length - 3}</Text>
          )}
        </View>
        <Text style={[styles.date, { color: colors.mutedForeground }]}>
          {new Date(createdAt).toLocaleDateString("pl-PL", { day: "numeric", month: "short" })}
        </Text>
      </View>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  container: {
    padding: 16,
    marginBottom: 12,
    borderWidth: 1,
    gap: 8,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  title: {
    fontSize: 15,
    fontWeight: "600",
    flex: 1,
  },
  sourceBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 20,
  },
  sourceText: {
    fontSize: 11,
    fontWeight: "500",
  },
  content: {
    fontSize: 13,
    lineHeight: 19,
  },
  footer: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  tags: {
    flexDirection: "row",
    gap: 4,
    flex: 1,
    flexWrap: "wrap",
  },
  tag: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 20,
  },
  tagText: {
    fontSize: 11,
    fontWeight: "500",
  },
  moreTags: {
    fontSize: 11,
    marginLeft: 2,
  },
  date: {
    fontSize: 12,
  },
});
