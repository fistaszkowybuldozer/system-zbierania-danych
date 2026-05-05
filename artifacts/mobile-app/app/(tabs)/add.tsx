import * as Haptics from "expo-haptics";
import { router } from "expo-router";
import React, { useState } from "react";
import {
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { TagPicker } from "@/components/TagPicker";
import { useColors } from "@/hooks/useColors";
import { useCreateRecord, useListTags } from "@workspace/api-client-react";

export default function AddScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();

  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [selectedTagIds, setSelectedTagIds] = useState<number[]>([]);
  const [error, setError] = useState<string | null>(null);

  const { data: tags = [], isLoading: tagsLoading } = useListTags();
  const createRecord = useCreateRecord();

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
      setTitle("");
      setContent("");
      setSelectedTagIds([]);
      router.replace("/");
    } catch {
      setError("Nie udało się zapisać rekordu. Spróbuj ponownie.");
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
    }
  };

  return (
    <KeyboardAwareScrollView
      style={[styles.flex, { backgroundColor: colors.background }]}
      contentContainerStyle={[
        styles.content,
        { paddingBottom: insets.bottom + 24 },
      ]}
      keyboardShouldPersistTaps="handled"
      bottomOffset={16}
    >
      {error && (
        <View style={[styles.errorBox, { backgroundColor: colors.destructive + "15" }]}>
          <Text style={[styles.errorText, { color: colors.destructive }]}>{error}</Text>
        </View>
      )}

      <View style={styles.section}>
        <Text style={[styles.label, { color: colors.mutedForeground }]}>Tytuł *</Text>
        <TextInput
          style={[
            styles.input,
            { backgroundColor: colors.card, borderColor: colors.border, color: colors.text },
          ]}
          placeholder="Nazwa rekordu..."
          placeholderTextColor={colors.mutedForeground}
          value={title}
          onChangeText={setTitle}
          returnKeyType="next"
        />
      </View>

      <View style={styles.section}>
        <Text style={[styles.label, { color: colors.mutedForeground }]}>Treść</Text>
        <TextInput
          style={[
            styles.input,
            styles.multiline,
            { backgroundColor: colors.card, borderColor: colors.border, color: colors.text },
          ]}
          placeholder="Wprowadź treść rekordu..."
          placeholderTextColor={colors.mutedForeground}
          value={content}
          onChangeText={setContent}
          multiline
          textAlignVertical="top"
          returnKeyType="default"
        />
      </View>

      <View style={styles.section}>
        <Text style={[styles.label, { color: colors.mutedForeground }]}>Tagi</Text>
        {tagsLoading ? (
          <ActivityIndicator color={colors.primary} size="small" />
        ) : (
          <TagPicker
            tags={tags}
            selected={selectedTagIds}
            onToggle={toggleTag}
          />
        )}
      </View>

      <TouchableOpacity
        style={[
          styles.saveButton,
          { backgroundColor: colors.primary },
          createRecord.isPending && styles.disabled,
        ]}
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
    gap: 20,
  },
  errorBox: {
    padding: 12,
    borderRadius: 8,
  },
  errorText: {
    fontSize: 13,
  },
  section: {
    gap: 8,
  },
  label: {
    fontSize: 13,
    fontWeight: "500",
    textTransform: "uppercase",
    letterSpacing: 0.5,
  },
  input: {
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 15,
  },
  multiline: {
    minHeight: 120,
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
