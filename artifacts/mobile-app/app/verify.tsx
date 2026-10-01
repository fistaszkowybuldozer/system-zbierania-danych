import { Feather } from "@expo/vector-icons";
import { useQueryClient } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import { router, useLocalSearchParams } from "expo-router";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Image,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { KeyboardAwareScrollViewCompat } from "@/components/KeyboardAwareScrollViewCompat";
import { TagPicker } from "@/components/TagPicker";
import { useColors } from "@/hooks/useColors";
import {
  getListRecordsQueryKey,
  useCreateRecord,
  useListTags,
} from "@workspace/api-client-react";

function first(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[0] : v;
}

function parseSuggested(raw: string | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((x): x is string => typeof x === "string")
      .map((x) => x.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

export default function VerifyScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const queryClient = useQueryClient();
  const params = useLocalSearchParams<{
    ocrTitle?: string | string[];
    ocrContent?: string | string[];
    ocrSuggestedTags?: string | string[];
    imageUri?: string | string[];
  }>();

  const imageUri = first(params.imageUri);
  const rawSuggested = first(params.ocrSuggestedTags);
  const suggestedTagNames = useMemo(() => parseSuggested(rawSuggested), [rawSuggested]);
  const wide = width >= 700;

  const [title, setTitle] = useState(first(params.ocrTitle) ?? "");
  const [content, setContent] = useState(first(params.ocrContent) ?? "");
  const [selectedTagIds, setSelectedTagIds] = useState<number[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [imageFailed, setImageFailed] = useState(false);
  const [zoom, setZoom] = useState(false);
  const [savePending, setSavePending] = useState(false);
  const autoSelected = useRef(false);
  const saving = useRef(false);

  const { data, isLoading: tagsLoading, isError: tagsError, refetch } = useListTags();
  const tags = useMemo(() => (Array.isArray(data) ? data : []), [data]);
  const createRecord = useCreateRecord();
  const pending = savePending || createRecord.isPending;

  useEffect(() => {
    if (autoSelected.current || tagsLoading || tagsError || !Array.isArray(data)) return;
    autoSelected.current = true;
    if (suggestedTagNames.length === 0) return;
    const names = suggestedTagNames.map((s) => s.toLowerCase());
    const matched = tags.filter((t) => names.includes(t.name.toLowerCase())).map((t) => t.id);
    if (matched.length > 0) {
      setSelectedTagIds((prev) => Array.from(new Set([...prev, ...matched])));
    }
  }, [data, tags, tagsLoading, tagsError, suggestedTagNames]);

  const unmatched = useMemo(() => {
    if (!autoSelected.current && tags.length === 0) return suggestedTagNames;
    const existing = tags.map((t) => t.name.toLowerCase());
    return suggestedTagNames.filter((s) => !existing.includes(s.toLowerCase()));
  }, [tags, suggestedTagNames]);

  const toggleTag = useCallback((id: number) => {
    if (saving.current) return;
    setSelectedTagIds((prev) =>
      prev.includes(id) ? prev.filter((t) => t !== id) : [...prev, id]
    );
  }, []);

  const handleSave = async () => {
    if (saving.current) return;
    if (!title.trim()) {
      setError("Tytuł jest wymagany");
      return;
    }
    saving.current = true;
    setSavePending(true);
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
    } catch {
      saving.current = false;
      setSavePending(false);
      setError("Nie udało się zapisać rekordu. Twoje zmiany zostały zachowane — spróbuj ponownie.");
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      return;
    }
    // Refresh failures must not present an already-created record as unsaved.
    void queryClient.invalidateQueries({ queryKey: getListRecordsQueryKey() }).catch(() => {});
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    router.dismissAll();
    router.replace("/");
  };

  const photo = (
    <View
      style={[
        styles.photoBox,
        { backgroundColor: colors.muted, borderColor: colors.border },
        wide && styles.photoWide,
      ]}
    >
      {imageUri && !imageFailed ? (
        <>
          <Image
            testID="verify-photo"
            source={{ uri: imageUri }}
            style={styles.photo}
            resizeMode="contain"
            accessibilityLabel="Oryginalne zdjęcie dokumentu"
            onError={() => setImageFailed(true)}
          />
          <TouchableOpacity
            testID="verify-photo-zoom"
            style={[styles.zoomBtn, { backgroundColor: colors.card, borderColor: colors.border }]}
            onPress={() => setZoom(true)}
            accessibilityRole="button"
            accessibilityLabel="Powiększ zdjęcie"
          >
            <Feather name="maximize-2" size={14} color={colors.text} />
            <Text style={[styles.zoomText, { color: colors.text }]}>Powiększ</Text>
          </TouchableOpacity>
        </>
      ) : (
        <View style={styles.photoEmpty} testID="verify-photo-missing">
          <Feather name="image" size={24} color={colors.mutedForeground} />
          <Text style={[styles.hint, { color: colors.mutedForeground, textAlign: "center" }]}>
            {imageUri
              ? "Nie udało się wczytać zdjęcia. Możesz nadal poprawić tekst."
              : "Brak zdjęcia oryginału do porównania."}
          </Text>
        </View>
      )}
    </View>
  );

  const inputStyle = [
    styles.input,
    { backgroundColor: colors.card, borderColor: colors.border, color: colors.text },
    pending && styles.disabled,
  ];

  const form = (
    <View style={[styles.form, wide && styles.formWide]}>
      {suggestedTagNames.length > 0 && unmatched.length > 0 && !tagsLoading && !tagsError && (
        <Text
          testID="verify-unmatched"
          style={[styles.suggestBox, { backgroundColor: colors.muted, color: colors.mutedForeground }]}
        >
          Sugestie AI bez dopasowania: {unmatched.join(", ")}. To tylko sugestie — nowe tagi nie
          zostaną utworzone. Wybierz spośród istniejących.
        </Text>
      )}

      {error != null && (
        <Text
          testID="verify-error"
          accessibilityRole="alert"
          style={[styles.errorBox, { backgroundColor: colors.destructive + "15", color: colors.destructive }]}
        >
          {error}
        </Text>
      )}

      <Text style={[styles.label, { color: colors.mutedForeground }]}>Tytuł *</Text>
      <TextInput
        testID="verify-title"
        accessibilityLabel="Tytuł dokumentu"
        style={inputStyle}
        value={title}
        onChangeText={setTitle}
        editable={!pending}
        returnKeyType="next"
        placeholder="Tytuł dokumentu..."
        placeholderTextColor={colors.mutedForeground}
      />

      <Text style={[styles.label, { color: colors.mutedForeground }]}>Treść</Text>
      <TextInput
        testID="verify-content"
        accessibilityLabel="Treść dokumentu"
        style={[inputStyle, styles.multiline]}
        value={content}
        onChangeText={setContent}
        editable={!pending}
        multiline
        textAlignVertical="top"
        placeholder="Rozpoznany tekst..."
        placeholderTextColor={colors.mutedForeground}
      />

      <Text style={[styles.label, { color: colors.mutedForeground }]}>Tagi</Text>
      {tagsLoading ? (
        <ActivityIndicator color={colors.primary} size="small" />
      ) : tagsError ? (
        <View style={styles.retryRow}>
          <Text style={[styles.hint, { color: colors.destructive, flex: 1 }]}>
            Nie udało się wczytać tagów.
          </Text>
          <TouchableOpacity
            testID="verify-tags-retry"
            style={[styles.retryBtn, { borderColor: colors.border, backgroundColor: colors.card }]}
            onPress={() => refetch()}
            accessibilityRole="button"
            accessibilityLabel="Ponów wczytywanie tagów"
          >
            <Text style={{ color: colors.text, fontWeight: "600", fontSize: 14 }}>Ponów</Text>
          </TouchableOpacity>
        </View>
      ) : (
        <TagPicker tags={tags} selected={selectedTagIds} onToggle={toggleTag} disabled={pending} />
      )}

      <TouchableOpacity
        testID="verify-save"
        style={[styles.saveButton, { backgroundColor: colors.primary }, pending && styles.disabled]}
        onPress={handleSave}
        disabled={pending}
        activeOpacity={0.85}
        accessibilityRole="button"
        accessibilityLabel="Zapisz rekord"
        accessibilityState={{ disabled: pending, busy: pending }}
      >
        {pending ? (
          <ActivityIndicator color="#fff" size="small" />
        ) : (
          <Text style={styles.saveButtonText}>Zapisz rekord</Text>
        )}
      </TouchableOpacity>
    </View>
  );

  return (
    <>
      <KeyboardAwareScrollViewCompat
        style={[styles.flex, { backgroundColor: colors.background }]}
        contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 24 }]}
        keyboardShouldPersistTaps="handled"
        bottomOffset={16}
      >
        <Text style={[styles.ocrBadge, { backgroundColor: colors.accent, color: colors.accentForeground }]}>
          Tekst rozpoznany przez AI — porównaj ze zdjęciem, zweryfikuj i zapisz
        </Text>
        <View style={wide ? styles.row : styles.column}>
          {photo}
          {form}
        </View>
      </KeyboardAwareScrollViewCompat>

      <Modal visible={zoom} transparent animationType="fade" onRequestClose={() => setZoom(false)}>
        <View style={[styles.modal, { paddingTop: insets.top + 12 }]}>
          <TouchableOpacity
            testID="verify-zoom-close"
            style={styles.closeBtn}
            onPress={() => setZoom(false)}
            accessibilityRole="button"
            accessibilityLabel="Zamknij powiększenie"
          >
            <Feather name="x" size={22} color="#fff" />
          </TouchableOpacity>
          <ScrollView
            style={styles.flex}
            contentContainerStyle={styles.zoomContent}
            maximumZoomScale={4}
            minimumZoomScale={1}
            centerContent
          >
            {imageUri ? (
              <Image
                source={{ uri: imageUri }}
                style={{ width, height: width * 1.4 }}
                resizeMode="contain"
                accessibilityLabel="Powiększone zdjęcie dokumentu"
              />
            ) : null}
          </ScrollView>
        </View>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { padding: 20, gap: 16 },
  row: { flexDirection: "row", gap: 16, alignItems: "flex-start" },
  column: { gap: 16 },
  ocrBadge: {
    padding: 12,
    borderRadius: 8,
    fontSize: 13,
    fontWeight: "500",
    textAlign: "center",
    overflow: "hidden",
  },
  photoBox: {
    borderWidth: 1,
    borderRadius: 10,
    overflow: "hidden",
    height: 240,
    justifyContent: "center",
  },
  photoWide: { flex: 1, height: 480 },
  photo: { width: "100%", height: "100%" },
  photoEmpty: { alignItems: "center", gap: 8, padding: 16 },
  zoomBtn: {
    position: "absolute",
    right: 8,
    bottom: 8,
    minHeight: 44,
    paddingHorizontal: 14,
    borderRadius: 22,
    borderWidth: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  zoomText: { fontSize: 13, fontWeight: "600" },
  form: { gap: 16 },
  formWide: { flex: 1 },
  hint: { fontSize: 13 },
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
    minHeight: 44,
  },
  multiline: { minHeight: 160, paddingTop: 12 },
  retryRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  retryBtn: {
    minHeight: 44,
    paddingHorizontal: 16,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  saveButton: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 15,
    minHeight: 48,
    borderRadius: 12,
    marginTop: 8,
  },
  disabled: { opacity: 0.7 },
  saveButtonText: { color: "#fff", fontSize: 16, fontWeight: "600" },
  modal: { flex: 1, backgroundColor: "rgba(15,23,41,0.96)" },
  closeBtn: {
    alignSelf: "flex-end",
    width: 44,
    height: 44,
    marginRight: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  zoomContent: { flexGrow: 1, justifyContent: "center" },
});
