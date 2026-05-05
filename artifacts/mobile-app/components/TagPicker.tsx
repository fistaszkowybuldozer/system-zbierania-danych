import { Feather } from "@expo/vector-icons";
import { StyleSheet, Text, TouchableOpacity, View } from "react-native";

import { useColors } from "@/hooks/useColors";

interface Tag {
  id: number;
  name: string;
  color: string;
}

interface TagPickerProps {
  tags: Tag[];
  selected: number[];
  onToggle: (id: number) => void;
}

export function TagPicker({ tags, selected, onToggle }: TagPickerProps) {
  const colors = useColors();

  if (tags.length === 0) {
    return (
      <Text style={[styles.empty, { color: colors.mutedForeground }]}>
        Brak dostępnych tagów
      </Text>
    );
  }

  return (
    <View style={styles.container}>
      {tags.map((tag) => {
        const isSelected = selected.includes(tag.id);
        return (
          <TouchableOpacity
            key={tag.id}
            style={[
              styles.chip,
              {
                backgroundColor: isSelected ? tag.color + "22" : colors.muted,
                borderColor: isSelected ? tag.color : colors.border,
              },
            ]}
            onPress={() => onToggle(tag.id)}
            activeOpacity={0.7}
          >
            {isSelected && (
              <Feather name="check" size={12} color={tag.color} />
            )}
            <Text
              style={[
                styles.chipText,
                { color: isSelected ? tag.color : colors.mutedForeground },
              ]}
            >
              {tag.name}
            </Text>
          </TouchableOpacity>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 20,
    borderWidth: 1,
  },
  chipText: {
    fontSize: 13,
    fontWeight: "500",
  },
  empty: {
    fontSize: 13,
    fontStyle: "italic",
  },
});
