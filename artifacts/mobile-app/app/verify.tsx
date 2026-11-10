import { Feather } from "@expo/vector-icons";
import { useAuth } from "@clerk/expo";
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
import { RecordLocationInput } from "@/components/RecordLocationInput";
import { useColors } from "@/hooks/useColors";
import { useOfflineRecords } from "@/lib/OfflineRecordsProvider";
import { useWorkspace } from "@/lib/WorkspaceProvider";
import { useWorkspaceDraft } from "@/lib/useWorkspaceDraft";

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
  const { workspaceId } = useWorkspace();
  const { userId } = useAuth();
  const origin = useLocalSearchParams<{ workspaceId?: string | string[]; accountId?: string | string[] }>();
  const correctWorkspace = Number(first(origin.workspaceId) ?? "1") === workspaceId;
  const correctAccount = !first(origin.accountId) || first(origin.accountId) === userId;
  if (!correctWorkspace || !correctAccount) return (
    <View style={{ padding: 24, gap: 20 }}>
      <Text>Ten szkic należy do innego konta lub przestrzeni. Wróć do właściwej przestrzeni, aby kontynuować.</Text>
      <TouchableOpacity accessibilityRole="button" onPress={() => { router.dismissAll(); router.replace("/"); }}>
        <Text>Wróć do listy</Text>
      </TouchableOpacity>
    </View>
  );
  return <VerifyForm />;
}

function VerifyForm() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const params = useLocalSearchParams<{
    ocrTitle?: string | string[];
    ocrContent?: string | string[];
    ocrSuggestedTags?: string | string[];
    imageUri?: string | string[];
    attachmentId?: string | string[];
    ocrJobId?: string | string[];
  }>();

  const imageUri = first(params.imageUri);
  const attachmentId = first(params.attachmentId);
  const ocrJobId = first(params.ocrJobId);
  const rawSuggested = first(params.ocrSuggestedTags);
  const suggestedTagNames = useMemo(() => parseSuggested(rawSuggested), [rawSuggested]);
  const wide = width >= 700;

  const { workspaceId } = useWorkspace();
  const savedDraft = useWorkspaceDraft(`scan:${ocrJobId ?? attachmentId ?? "manual"}`, {
    title: first(params.ocrTitle) ?? "", content: first(params.ocrContent) ?? "", location: "", selectedTagIds: [] as number[],
  });
  const { title, content, location, selectedTagIds } = savedDraft.draft;
  const setTitle = (value: string) => savedDraft.setDraft((d) => ({ ...d, title: value }));
  const setContent = (value: string) => savedDraft.setDraft((d) => ({ ...d, content: value }));
  const setLocation = (value: string) => savedDraft.setDraft((d) => ({ ...d, location: value }));
  const setSelectedTagIds = (value: number[] | ((prev: number[]) => number[])) =>
    savedDraft.setDraft((d) => ({ ...d, selectedTagIds: typeof value === "function" ? value(d.selectedTagIds) : value }));
  const [error, setError] = useState<string | null>(null);
  const [imageFailed, setImageFailed] = useState(false);
  const [imageToken, setImageToken] = useState<string | null>(null);
  const [zoom, setZoom] = useState(false);
  const [savePending, setSavePending] = useState(false);
  const autoSelected = useRef(false);
  const saving = useRef(false);
  const { getToken } = useAuth();
  const requiresImageToken = Boolean(imageUri?.includes("/api/ocr/jobs/"));
  const canShowImage = Boolean(
    imageUri && !imageFailed && (!requiresImageToken || imageToken),
  );
  const waitingForImageToken = Boolean(
    imageUri && requiresImageToken && !imageToken && !imageFailed,
  );
  const imageSource = {
    uri: imageUri ?? "",
    ...(requiresImageToken && imageToken
      ? { headers: { Authorization: `Bearer ${imageToken}`, "X-Workspace-Id": String(workspaceId) } }
      : {}),
  };

  const {
    tags,
    tagsError,
    tagsLoading,
    retryTags,
    ready,
    storageError,
    isOnline,
    enqueue,
  } = useOfflineRecords();
  const pending = savePending;

  useEffect(() => {
    let cancelled = false;
    setImageToken(null);
    setImageFailed(false);
    setZoom(false);
    if (!requiresImageToken) return () => { cancelled = true; };
    void getToken().then((token) => {
      if (!token) throw new Error("Missing authorization for the saved scan.");
      if (!cancelled) setImageToken(token);
    }).catch(() => {
      if (!cancelled) setImageFailed(true);
    });
    return () => { cancelled = true; };
  }, [getToken, imageUri, ocrJobId, requiresImageToken]);

  useEffect(() => {
    if (!savedDraft.ready || autoSelected.current || tags.length === 0) return;
    autoSelected.current = true;
    if (suggestedTagNames.length === 0) return;
    const names = suggestedTagNames.map((s) => s.toLowerCase());
    const matched = tags.filter((t) => names.includes(t.name.toLowerCase())).map((t) => t.id);
    if (matched.length > 0) {
      setSelectedTagIds((prev) => Array.from(new Set([...prev, ...matched])));
    }
  }, [tags, suggestedTagNames, savedDraft.ready]);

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
    if (saving.current || !ready || storageError || !savedDraft.ready || savedDraft.error) return;
    if (!title.trim()) {
      setError("Tytuł jest wymagany");
      return;
    }
    saving.current = true;
    setSavePending(true);
    setError(null);
    try {
      await enqueue({
        title: title.trim(),
        content: content.trim(),
        location: location || null,
        source: "mobile",
        tagIds: selectedTagIds,
        ...(attachmentId ? { attachmentId } : {}),
      });
      await savedDraft.clear();
    } catch {
      saving.current = false;
      setSavePending(false);
      setError("Nie udało się zapisać rekordu na tym urządzeniu. Twoje zmiany zostały zachowane — spróbuj ponownie.");
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      return;
    }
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
      {canShowImage ? (
        <>
          <Image
            testID="verify-photo"
            source={imageSource}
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
      ) : waitingForImageToken ? (
        <View style={styles.photoEmpty} testID="verify-photo-loading">
          <ActivityIndicator color={colors.primary} />
          <Text style={[styles.hint, { color: colors.mutedForeground }]}>
            Ładowanie zabezpieczonego zdjęcia…
          </Text>
        </View>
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
      {(storageError || savedDraft.error) && (
        <Text
          testID="verify-storage-error"
          accessibilityRole="alert"
          style={[styles.errorBox, { backgroundColor: colors.destructive + "15", color: colors.destructive }]}
        >
          Nie można bezpiecznie zapisać danych offline: {storageError ?? savedDraft.error}
        </Text>
      )}

      {suggestedTagNames.length > 0 && unmatched.length > 0 && tags.length > 0 && (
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
        editable={!pending && savedDraft.ready && !savedDraft.error}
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
        editable={!pending && savedDraft.ready && !savedDraft.error}
        multiline
        textAlignVertical="top"
        placeholder="Rozpoznany tekst..."
        placeholderTextColor={colors.mutedForeground}
      />

      <RecordLocationInput value={location} onChange={setLocation} disabled={pending} testID="verify-location" />
      <Text style={[styles.label, { color: colors.mutedForeground }]}>Tagi</Text>
      {tagsError && (
        <View style={styles.tagErrorContainer}>
          <Text
            testID="verify-tags-error"
            accessibilityRole="alert"
            style={[styles.hint, { color: colors.destructive }]}
          >
            Nie udało się pobrać tagów. Możesz spróbować ponownie; dostępne tagi i pozostałe zmiany są zachowane.
          </Text>
          <TouchableOpacity
            testID="verify-tags-retry"
            style={[
              styles.retryBtn,
              { backgroundColor: colors.card, borderColor: colors.border },
              tagsLoading && styles.disabled,
            ]}
            onPress={() => void retryTags()}
            disabled={tagsLoading}
            activeOpacity={0.8}
            accessibilityRole="button"
            accessibilityLabel="Ponów pobieranie tagów"
            accessibilityState={{ disabled: tagsLoading, busy: tagsLoading }}
          >
            <Text style={{ color: colors.text }}>
              {tagsLoading ? "Ponawianie..." : "Ponów"}
            </Text>
          </TouchableOpacity>
        </View>
      )}
      {tags.length > 0 ? (
        <TagPicker tags={tags} selected={selectedTagIds} onToggle={toggleTag} disabled={pending} />
      ) : (
        <Text testID="verify-tags-unavailable" style={[styles.hint, { color: colors.mutedForeground }]}>
          {isOnline === false
            ? "Tagi są niedostępne offline. Rekord zostanie zapisany bez tagów."
            : "Brak dostępnych tagów. Rekord zostanie zapisany bez tagów."}
        </Text>
      )}

      <TouchableOpacity
        testID="verify-save"
        style={[styles.saveButton, { backgroundColor: colors.primary }, (pending || !ready || !!storageError) && styles.disabled]}
        onPress={handleSave}
        disabled={pending || !ready || !!storageError}
        activeOpacity={0.85}
        accessibilityRole="button"
        accessibilityLabel="Zapisz rekord"
        accessibilityState={{ disabled: pending || !ready || !!storageError, busy: pending }}
      >
        {pending ? (
          <ActivityIndicator color="#fff" size="small" />
        ) : (
          <Text style={styles.saveButtonText}>
            {isOnline === false ? "Zapisz offline" : "Zapisz rekord"}
          </Text>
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
            {canShowImage ? (
              <Image
                testID="verify-zoom-photo"
                source={imageSource}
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
  tagErrorContainer: { gap: 8 },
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
