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
  disabled?: boolean;
}

export function TagPicker({ tags, selected, onToggle, disabled = false }: TagPickerProps) {
  const colors = useColors();

  if (tags.length === 0) {
    return (
      <Text style={[styles.empty, { color: colors.mutedForeground }]}>
        Brak dostępnych tagów
      </Text>
    );
  }

  return (
    <View style={styles.container} accessibilityRole="list">
      {tags.map((tag) => {
        const isSelected = selected.includes(tag.id);
        return (
          <TouchableOpacity
            key={tag.id}
            testID={`tag-chip-${tag.id}`}
            style={[
              styles.chip,
              {
                backgroundColor: isSelected ? tag.color + "22" : colors.muted,
                borderColor: isSelected ? tag.color : colors.border,
                borderWidth: isSelected ? 2 : 1,
              },
              disabled && styles.disabled,
            ]}
            onPress={() => onToggle(tag.id)}
            disabled={disabled}
            activeOpacity={0.7}
            accessibilityRole="checkbox"
            accessibilityLabel={`Tag ${tag.name}`}
            accessibilityState={{ checked: isSelected, disabled }}
          >
            {isSelected && <Feather name="check" size={14} color={tag.color} />}
            <Text
              style={[
                styles.chipText,
                { color: isSelected ? tag.color : colors.mutedForeground },
                isSelected && styles.chipTextSelected,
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
    justifyContent: "center",
    gap: 6,
    minHeight: 44,
    minWidth: 44,
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 22,
  },
  disabled: {
    opacity: 0.55,
  },
  chipText: {
    fontSize: 14,
    fontWeight: "500",
  },
  chipTextSelected: {
    fontWeight: "700",
  },
  empty: {
    fontSize: 13,
    fontStyle: "italic",
  },
});
