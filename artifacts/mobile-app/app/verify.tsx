import * as Haptics from "expo-haptics";
import { router, useLocalSearchParams } from "expo-router";
import React, { useEffect, useState } from "react";
import {
  ActivityIndicator,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
} from "react-native";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { TagPicker } from "@/components/TagPicker";
import { useColors } from "@/hooks/useColors";
import { useCreateRecord, useListTags } from "@workspace/api-client-react";

export default function VerifyScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{
    ocrTitle: string;
    ocrContent: string;
    ocrSuggestedTags: string;
  }>();

  const suggestedTagNames: string[] = JSON.parse(params.ocrSuggestedTags ?? "[]");

  const [title, setTitle] = useState(params.ocrTitle ?? "");
  const [content, setContent] = useState(params.ocrContent ?? "");
  const [selectedTagIds, setSelectedTagIds] = useState<number[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [tagsAutoSelected, setTagsAutoSelected] = useState(false);

  const { data: tags = [], isLoading: tagsLoading } = useListTags();
  const createRecord = useCreateRecord();

  useEffect(() => {
    if (!tagsAutoSelected && tags.length > 0 && suggestedTagNames.length > 0) {
      const matched = tags
        .filter((t) =>
          suggestedTagNames.some(
            (s) => s.toLowerCase() === t.name.toLowerCase()
          )
        )
        .map((t) => t.id);
      setSelectedTagIds(matched);
      setTagsAutoSelected(true);
    }
  }, [tags, tagsAutoSelected]);

  const toggleTag = (id: number) => {
    setSelectedTagIds((prev) =>
      prev.includes(id) ? prev.filter((t) => t !== id) : [...prev, id]
    );
  };

  const handleSave = async () => {
    if (!title.trim()) {
      setError("Tytuł jest wymagany");
      return;
    }
    setError(null);
    try {
      await createRecord.mutateAsync({
        data: {
          title: title.trim(),
          content: content.trim(),
          source: "mobile",
          tagIds: selectedTagIds,
        },
      });
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      router.dismissAll();
      router.replace("/");
    } catch {
      setError("Nie udało się zapisać rekordu. Spróbuj ponownie.");
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
    }
  };

  return (
    <KeyboardAwareScrollView
      style={[styles.flex, { backgroundColor: colors.background }]}
      contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 24 }]}
      keyboardShouldPersistTaps="handled"
      bottomOffset={16}
    >
      <Text style={[styles.ocrBadge, { backgroundColor: colors.accent, color: colors.accentForeground }]}>
        Tekst rozpoznany przez AI — zweryfikuj i zapisz
      </Text>

      {suggestedTagNames.length > 0 && (
        <Text style={[styles.suggestBox, { backgroundColor: colors.muted, color: colors.mutedForeground }]}>
          Sugerowane tagi: {suggestedTagNames.join(", ")}
        </Text>
      )}

      {error != null && (
        <Text style={[styles.errorBox, { backgroundColor: colors.destructive + "15", color: colors.destructive }]}>
          {error}
        </Text>
      )}

      <Text style={[styles.label, { color: colors.mutedForeground }]}>Tytuł *</Text>
      <TextInput
        style={[styles.input, { backgroundColor: colors.card, borderColor: colors.border, color: colors.text }]}
        value={title}
        onChangeText={setTitle}
        returnKeyType="next"
        placeholder="Tytuł dokumentu..."
        placeholderTextColor={colors.mutedForeground}
      />

      <Text style={[styles.label, { color: colors.mutedForeground }]}>Treść</Text>
      <TextInput
        style={[
          styles.input,
          styles.multiline,
          { backgroundColor: colors.card, borderColor: colors.border, color: colors.text },
        ]}
        value={content}
        onChangeText={setContent}
        multiline
        textAlignVertical="top"
        placeholder="Rozpoznany tekst..."
        placeholderTextColor={colors.mutedForeground}
      />

      <Text style={[styles.label, { color: colors.mutedForeground }]}>Tagi</Text>
      {tagsLoading ? (
        <ActivityIndicator color={colors.primary} size="small" />
      ) : (
        <TagPicker tags={tags} selected={selectedTagIds} onToggle={toggleTag} />
      )}

      <TouchableOpacity
        style={[styles.saveButton, { backgroundColor: colors.primary }, createRecord.isPending && styles.disabled]}
        onPress={handleSave}
        disabled={createRecord.isPending}
        activeOpacity={0.85}
      >
        {createRecord.isPending ? (
          <ActivityIndicator color="#fff" size="small" />
        ) : (
          <Text style={styles.saveButtonText}>Zapisz rekord</Text>
        )}
      </TouchableOpacity>
    </KeyboardAwareScrollView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: {
    padding: 20,
    gap: 16,
  },
  ocrBadge: {
    padding: 12,
    borderRadius: 8,
    fontSize: 13,
    fontWeight: "500",
    textAlign: "center",
    overflow: "hidden",
  },
  suggestBox: {
    padding: 12,
    borderRadius: 8,
    fontSize: 13,
    overflow: "hidden",
  },
  errorBox: {
    padding: 12,
    borderRadius: 8,
    fontSize: 13,
    overflow: "hidden",
  },
  label: {
    fontSize: 13,
    fontWeight: "500",
    textTransform: "uppercase",
    letterSpacing: 0.5,
    marginBottom: -8,
  },
  input: {
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 15,
  },
  multiline: {
    minHeight: 160,
    paddingTop: 12,
  },
  saveButton: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 15,
    borderRadius: 12,
    marginTop: 8,
  },
  disabled: {
    opacity: 0.7,
  },
  saveButtonText: {
    color: "#fff",
    fontSize: 16,
    fontWeight: "600",
  },
});
