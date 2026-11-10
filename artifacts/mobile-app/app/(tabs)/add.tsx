import * as Haptics from "expo-haptics";
import { router } from "expo-router";
import React, { useRef, useState } from "react";
import {
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { TagPicker } from "@/components/TagPicker";
import { RecordLocationInput } from "@/components/RecordLocationInput";
import { useColors } from "@/hooks/useColors";
import { useOfflineRecords } from "@/lib/OfflineRecordsProvider";
import { useWorkspaceDraft } from "@/lib/useWorkspaceDraft";
import { ObjectForm, emptyObjectForm } from "@/components/ObjectForm";
import { validateValues } from "@workspace/api-client-react/forms";

export default function AddScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();

  const form = useWorkspaceDraft("new-record", { title: "", content: "", location: "", selectedTagIds: [] as number[], ...emptyObjectForm });
  const { title, content, location, selectedTagIds } = form.draft;
  const setTitle = (value: string) => form.setDraft((d) => ({ ...d, title: value }));
  const setContent = (value: string) => form.setDraft((d) => ({ ...d, content: value }));
  const setLocation = (value: string) => form.setDraft((d) => ({ ...d, location: value }));
  const setSelectedTagIds = (value: number[] | ((prev: number[]) => number[])) =>
    form.setDraft((d) => ({ ...d, selectedTagIds: typeof value === "function" ? value(d.selectedTagIds) : value }));
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);

  const { tags, ready, storageError, isOnline, enqueue } = useOfflineRecords();

  const toggleTag = (id: number) => {
    if (savingRef.current) return;
    setSelectedTagIds((prev) =>
      prev.includes(id) ? prev.filter((t) => t !== id) : [...prev, id]
    );
  };

  const handleSave = async () => {
    if (savingRef.current || !ready || storageError || !form.ready || form.error) return;
    if (!title.trim()) {
      setError("Tytuł jest wymagany");
      return;
    }
    if (form.draft.typedObject) {
      try {
        if (!form.draft.formDefinition) throw new Error("Brak definicji formularza. Połącz się z siecią.");
        validateValues(form.draft.formDefinition, form.draft.typedObject.values);
      } catch (error) { setError((error as Error).message); return; }
    }
    savingRef.current = true;
    setSaving(true);
    setError(null);
    try {
      await enqueue({
        title: title.trim(),
        content: content.trim(),
        location: location || null,
        source: "mobile",
        tagIds: selectedTagIds,
        ...(form.draft.typedObject ? { typedObject: form.draft.typedObject } : {}),
      });
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setTitle("");
      setContent("");
      setLocation("");
      setSelectedTagIds([]);
      form.setDraft({ title: "", content: "", location: "", selectedTagIds: [], ...emptyObjectForm });
      savingRef.current = false;
      setSaving(false);
      router.replace("/");
    } catch {
      setError("Nie udało się zapisać rekordu na tym urządzeniu. Twoje zmiany zostały zachowane — spróbuj ponownie.");
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      savingRef.current = false;
      setSaving(false);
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
      {(storageError || form.error) && (
        <View testID="offline-storage-error" style={[styles.errorBox, { backgroundColor: colors.destructive + "15" }]}>
          <Text style={[styles.errorText, { color: colors.destructive }]}>
            Nie można bezpiecznie zapisać danych offline: {storageError ?? form.error}
          </Text>
        </View>
      )}
      {error && (
        <View testID="add-error" style={[styles.errorBox, { backgroundColor: colors.destructive + "15" }]}>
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
          editable={!saving && form.ready && !form.error}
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
          editable={!saving && form.ready && !form.error}
          onChangeText={setContent}
          multiline
          textAlignVertical="top"
          returnKeyType="default"
        />
      </View>

      <ObjectForm value={form.draft} disabled={saving || !form.ready || !!form.error}
        onChange={(value) => form.setDraft((d) => ({ ...d, ...value }))}
        onAppend={(text) => setContent(content ? `${content}\n\n${text}` : text)} />
      <RecordLocationInput value={location} onChange={setLocation} disabled={saving || !form.ready || !!form.error} testID="add-location" />
      <View style={styles.section}>
        <Text style={[styles.label, { color: colors.mutedForeground }]}>Tagi</Text>
        {tags.length > 0 ? (
          <TagPicker
            tags={tags}
            selected={selectedTagIds}
            onToggle={toggleTag}
            disabled={saving || !form.ready || !!form.error}
          />
        ) : (
          <Text testID="add-tags-unavailable" style={[styles.tagHint, { color: colors.mutedForeground }]}>
            {isOnline === false
              ? "Tagi są niedostępne offline. Możesz zapisać rekord bez tagów."
              : "Brak dostępnych tagów. Możesz zapisać rekord bez tagów."}
          </Text>
        )}
      </View>

      <TouchableOpacity
        testID="add-save"
        style={[
          styles.saveButton,
          { backgroundColor: colors.primary },
          (saving || !ready || !!storageError || !form.ready || !!form.error) && styles.disabled,
        ]}
        onPress={handleSave}
        disabled={saving || !ready || !!storageError || !form.ready || !!form.error}
        activeOpacity={0.85}
        accessibilityRole="button"
        accessibilityState={{ disabled: saving || !ready || !!storageError, busy: saving }}
      >
        {saving ? (
          <Text style={styles.saveButtonText}>Zapisywanie…</Text>
        ) : (
          <Text style={styles.saveButtonText}>
            {isOnline === false ? "Zapisz offline" : "Zapisz rekord"}
          </Text>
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
  tagHint: {
    fontSize: 13,
    lineHeight: 19,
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
