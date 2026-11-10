import React, { useRef, useState } from "react";
import { ActivityIndicator, KeyboardAvoidingView, Modal, Platform, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { CreateRecordBody, Tag } from "@workspace/api-client-react";
import { TagPicker } from "@/components/TagPicker";
import { RecordLocationInput } from "@/components/RecordLocationInput";
import { useColors } from "@/hooks/useColors";
import type { OfflineRecord } from "@/lib/offline-queue";
import { ObjectForm, type ObjectFormDraft } from "@/components/ObjectForm";
import { validateValues } from "@workspace/api-client-react/forms";

type Props = {
  record: OfflineRecord;
  tags: Tag[];
  tagsError: boolean;
  tagsLoading: boolean;
  retryTags(): Promise<void>;
  edit(id: string, data: CreateRecordBody): Promise<void>;
  onClose(): void;
};

// Mounted only while editing. Cancelling discards the draft, never the queue entry.
export function FailedRecordEditor({ record, tags, tagsError, tagsLoading, retryTags, edit, onClose }: Props) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const [title, setTitle] = useState(record.data.title);
  const [content, setContent] = useState(record.data.content ?? "");
  const [location, setLocation] = useState(record.data.location ?? "");
  const [selected, setSelected] = useState<number[]>([...(record.data.tagIds ?? [])]);
  const [objectForm, setObjectForm] = useState<ObjectFormDraft>({ typedObject: record.data.typedObject ?? null, formDefinition: null });
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const missingTags = selected.filter((id) => !tags.some((tag) => tag.id === id));
  const close = () => { if (!savingRef.current) onClose(); };
  const toggle = (id: number) => {
    if (!savingRef.current) setSelected((ids) => ids.includes(id) ? ids.filter((value) => value !== id) : [...ids, id]);
  };
  const save = async () => {
    if (savingRef.current) return;
    if (!title.trim()) { setError("Tytuł jest wymagany."); return; }
    if (objectForm.typedObject && objectForm.formDefinition) {
      try { validateValues(objectForm.formDefinition, objectForm.typedObject.values); }
      catch (error) { setError((error as Error).message); return; }
    }
    savingRef.current = true;
    setSaving(true);
    setError(null);
    try {
      await edit(record.id, { ...record.data, title, content, ...(location === (record.data.location ?? "") ? {} : { location: location || null }), tagIds: selected,
        ...(objectForm.typedObject ? { typedObject: objectForm.typedObject } : {}),
      });
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Nie udało się zapisać zmian. Spróbuj ponownie.");
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };
  const inputStyle = [styles.input, { color: colors.text, backgroundColor: colors.card, borderColor: colors.border, borderRadius: colors.radius }];
  return (
    <Modal visible animationType="slide" onRequestClose={close}>
      <KeyboardAvoidingView style={[styles.flex, { backgroundColor: colors.background }]} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <ScrollView testID="offline-edit-form" keyboardShouldPersistTaps="handled" contentContainerStyle={[styles.body, { paddingTop: insets.top + 16, paddingBottom: insets.bottom + 24 }]}>
          <Text style={[styles.heading, { color: colors.text }]}>Popraw rekord</Text>
          <Text style={[styles.help, { color: colors.mutedForeground }]}>Zmiany zapisz na tym urządzeniu. Następnie wybierz „Ponów”, aby zsynchronizować rekord.</Text>
          <Text style={[styles.label, { color: colors.text }]}>Tytuł *</Text>
          <TextInput testID="offline-edit-title" accessibilityLabel="Tytuł rekordu" value={title} onChangeText={setTitle} editable={!saving} style={inputStyle} />
          <Text style={[styles.label, { color: colors.text }]}>Treść</Text>
          <TextInput testID="offline-edit-content" accessibilityLabel="Treść rekordu" value={content} onChangeText={setContent} editable={!saving} multiline textAlignVertical="top" style={[inputStyle, styles.content]} />
          <RecordLocationInput value={location} onChange={setLocation} disabled={saving} testID="offline-edit-location" />
          {record.data.typedObject && <ObjectForm value={objectForm} pinned disabled={saving} onChange={setObjectForm}
            onAppend={(text) => setContent(content ? `${content}\n\n${text}` : text)} />}
          <Text style={[styles.label, { color: colors.text }]}>Tagi</Text>
          {(tagsError || tagsLoading || missingTags.length > 0) && (
            <View style={styles.section}>
              <Text style={[styles.help, { color: colors.mutedForeground }]}>{tagsLoading ? "Odświeżanie tagów…" : tagsError ? "Nie udało się odświeżyć tagów. Zachowano zapisane wybory." : "Możesz odświeżyć listę przed zmianą tagów."}</Text>
              <TouchableOpacity testID="offline-edit-refresh-tags" onPress={() => { void retryTags().catch(() => setError("Nie udało się odświeżyć tagów.")); }} disabled={tagsLoading || saving} accessibilityRole="button">
                <Text style={{ color: colors.primary }}>Odśwież tagi</Text>
              </TouchableOpacity>
            </View>
          )}
          <TagPicker tags={tags} selected={selected} onToggle={toggle} disabled={saving} />
          {missingTags.length > 0 && (
            <View style={styles.section}>
              <Text style={[styles.help, { color: colors.mutedForeground }]}>Te tagi nie są dostępne na obecnej liście (mogły zostać usunięte). Usuń je lub odśwież listę. Nie usuniemy ich automatycznie.</Text>
              {missingTags.map((id) => (
                <TouchableOpacity key={id} testID={`offline-edit-remove-tag-${id}`} disabled={saving} onPress={() => toggle(id)} accessibilityRole="button" accessibilityLabel={`Usuń niedostępny tag ${id}`} style={[styles.button, { borderColor: colors.border, borderRadius: colors.radius }]}>
                  <Text style={{ color: colors.destructive }}>Usuń niedostępny tag #{id}</Text>
                </TouchableOpacity>
              ))}
            </View>
          )}
          {error && <Text testID="offline-edit-error" accessibilityRole="alert" style={{ color: colors.destructive }}>{error} Twoje zmiany pozostają w formularzu.</Text>}
          <TouchableOpacity testID="offline-edit-save" disabled={saving} onPress={() => { void save(); }} accessibilityRole="button" style={[styles.button, { backgroundColor: colors.primary, borderColor: colors.primary, borderRadius: colors.radius }]}>
            {saving ? <ActivityIndicator color={colors.primaryForeground} /> : <Text style={{ color: colors.primaryForeground }}>Zapisz zmiany lokalnie</Text>}
          </TouchableOpacity>
          <TouchableOpacity testID="offline-edit-cancel" disabled={saving} onPress={close} accessibilityRole="button" style={[styles.button, { borderColor: colors.border, borderRadius: colors.radius }]}>
            <Text style={{ color: colors.text }}>Anuluj</Text>
          </TouchableOpacity>
        </ScrollView>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  body: { paddingHorizontal: 20, gap: 14 },
  heading: { fontSize: 22, fontWeight: "700" },
  help: { fontSize: 14, lineHeight: 20 },
  label: { fontSize: 14, fontWeight: "600" },
  input: { borderWidth: 1, padding: 12, fontSize: 16, minHeight: 48 },
  content: { minHeight: 160 },
  section: { gap: 10 },
  button: { minHeight: 46, borderWidth: 1, padding: 12, alignItems: "center", justifyContent: "center" },
});