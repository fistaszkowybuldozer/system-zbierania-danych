import { Feather } from "@expo/vector-icons";
import * as Crypto from "expo-crypto";
import * as Haptics from "expo-haptics";
import * as ImagePicker from "expo-image-picker";
import { Image } from "expo-image";
import { router } from "expo-router";
import { useAuth } from "@clerk/expo";
import { useWorkspace } from "@/lib/WorkspaceProvider";
import React, { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useColors } from "@/hooks/useColors";
import {
  getListOcrJobsQueryKey,
  getOcrJob,
  useExtractTextFromImage,
  useListOcrJobs,
  useRetryOcrJob,
  type OcrJobDetail,
  type OcrJobSummary,
} from "@workspace/api-client-react";

function remoteImageUri(jobId: string): string {
  const domain = process.env.EXPO_PUBLIC_DOMAIN;
  return domain ? `https://${domain}/api/ocr/jobs/${jobId}/image` : "";
}

function statusLabel(status: OcrJobSummary["status"]): string {
  switch (status) {
    case "pending": return "Oczekujące";
    case "processing": return "Przetwarzane";
    case "completed": return "Zakończone";
    case "retry_needed": return "Wymaga ponowienia";
  }
}

export default function ScanScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { userId } = useAuth();
  const { workspaceId } = useWorkspace();
  const extractText = useExtractTextFromImage();
  const retryOcr = useRetryOcrJob();
  const jobsQuery = useListOcrJobs({
    query: {
      enabled: !!userId,
      queryKey: [...getListOcrJobsQueryKey(), userId],
      refetchInterval: 5000,
    },
  });
  const ocrInFlight = useRef(false);
  const uploadIdempotencyKey = useRef<string | null>(null);
  const accountIdRef = useRef(userId);

  const [selectedImage, setSelectedImage] = useState<ImagePicker.ImagePickerAsset | null>(null);
  const [activeJob, setActiveJob] = useState<OcrJobSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (accountIdRef.current === userId) return;
    accountIdRef.current = userId;
    ocrInFlight.current = false;
    uploadIdempotencyKey.current = null;
    setSelectedImage(null);
    setActiveJob(null);
    setLoading(false);
    setProgress(null);
    setError(null);
  }, [userId]);

  const pickImage = async (useCamera: boolean) => {
    setError(null);
    setActiveJob(null);
    uploadIdempotencyKey.current = null;
    try {
      let result: ImagePicker.ImagePickerResult;

      if (useCamera) {
        const permission = await ImagePicker.requestCameraPermissionsAsync();
        if (!permission.granted) {
          setError("Brak uprawnień do kamery.");
          return;
        }
        result = await ImagePicker.launchCameraAsync({
          mediaTypes: ["images"],
          quality: 0.85,
          allowsEditing: true,
        });
      } else {
        const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
        if (!permission.granted) {
          setError("Brak uprawnień do galerii.");
          return;
        }
        result = await ImagePicker.launchImageLibraryAsync({
          mediaTypes: ["images"],
          quality: 0.85,
          allowsEditing: true,
        });
      }

      if (!result.canceled && result.assets[0]) {
        setSelectedImage(result.assets[0]);
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      }
    } catch {
      setError("Nie udało się wybrać zdjęcia.");
    }
  };

  const openReview = (job: OcrJobDetail, imageUri: string) => {
    if (!job.result) return;
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    router.push({
      pathname: "/verify",
      params: {
        workspaceId: String(workspaceId),
        accountId: userId ?? "",
        imageUri,
        ocrTitle: job.result.title,
        ocrContent: job.result.content,
        ocrSuggestedTags: JSON.stringify(job.result.suggestedTags),
        attachmentId: job.attachmentId,
        ocrJobId: job.id,
      },
    });
  };

  const waitForJob = async (jobId: string, imageUri: string) => {
    const accountAtStart = accountIdRef.current;
    setProgress("Zadanie OCR zostało zapisane. Oczekiwanie na wynik…");
    for (let attempt = 0; attempt < 80; attempt += 1) {
      const job = await getOcrJob(jobId);
      if (accountIdRef.current !== accountAtStart) return;
      setActiveJob(job);
      if (job.status === "completed" && job.result) {
        openReview(job, imageUri || remoteImageUri(job.id));
        return;
      }
      if (job.status === "retry_needed") {
        setProgress(null);
        setError(job.errorMessage ?? "Analiza nie powiodła się. Możesz ponowić próbę lub poprawić dane ręcznie.");
        return;
      }
      setProgress(
        job.status === "processing"
          ? "Trwa rozpoznawanie dokumentu…"
          : "Zadanie oczekuje na przetworzenie…",
      );
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
    setProgress("Zadanie nadal trwa. Możesz wrócić do niego z listy zadań OCR.");
  };

  const handleOcr = async () => {
    if ((!selectedImage && !activeJob) || ocrInFlight.current) return;
    ocrInFlight.current = true;
    setLoading(true);
    setError(null);
    setProgress("Przygotowywanie zadania OCR…");

    try {
      let job: OcrJobSummary;
      if (activeJob?.status === "retry_needed") {
        if (activeJob.attemptCount >= activeJob.maxAttempts) {
          setProgress(null);
          setError("Wykorzystano limit prób. Nadal możesz poprawić dane ręcznie.");
          return;
        }
        job = await retryOcr.mutateAsync({ jobId: activeJob.id });
      } else if (activeJob && (activeJob.status === "pending" || activeJob.status === "processing")) {
        job = activeJob;
      } else {
        if (!selectedImage) return;
        const filePayload = {
          uri: selectedImage.uri,
          type: selectedImage.mimeType ?? "image/jpeg",
          name: "scan.jpg",
        };
        let image: Blob;
        if (Platform.OS === "web") {
          const localImage = await fetch(selectedImage.uri);
          if (!localImage.ok) throw new Error("Nie udało się odczytać zdjęcia.");
          image = await localImage.blob();
        } else {
          image = filePayload as unknown as Blob;
        }
        const idempotencyKey = uploadIdempotencyKey.current ?? Crypto.randomUUID();
        uploadIdempotencyKey.current = idempotencyKey;
        job = await extractText.mutateAsync({
          data: { image, idempotencyKey },
        });
      }
      setActiveJob(job);
      await waitForJob(job.id, selectedImage?.uri ?? "");
    } catch (err) {
      setProgress(null);
      setError((err as Error).message ?? "Nie udało się uruchomić analizy. Zdjęcie pozostało na tym ekranie.");
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
    } finally {
      ocrInFlight.current = false;
      setLoading(false);
    }
  };

  const openSavedJob = async (job: OcrJobSummary) => {
    setError(null);
    try {
      const detail = await getOcrJob(job.id);
      if (detail.status === "completed" && detail.result) {
        openReview(detail, remoteImageUri(detail.id));
      } else if (detail.status === "pending" || detail.status === "processing") {
        setActiveJob(detail);
        setLoading(true);
        setError(null);
        try {
          await waitForJob(detail.id, remoteImageUri(detail.id));
        } finally {
          setLoading(false);
        }
      } else {
        setActiveJob(detail);
        setSelectedImage(null);
        setError(detail.errorMessage ?? "Analiza wymaga ponowienia albo ręcznej korekty.");
      }
    } catch (err) {
      setError((err as Error).message ?? "Nie udało się pobrać zadania OCR.");
    }
  };

  const retrySavedJob = async (job: OcrJobSummary) => {
    if (job.attemptCount >= job.maxAttempts || ocrInFlight.current) {
      setError("Wykorzystano limit prób. Możesz nadal poprawić dane ręcznie.");
      return;
    }
    ocrInFlight.current = true;
    setLoading(true);
    setSelectedImage(null);
    setActiveJob(job);
    setError(null);
    try {
      const retried = await retryOcr.mutateAsync({ jobId: job.id });
      setActiveJob(retried);
      await waitForJob(retried.id, remoteImageUri(retried.id));
    } catch (err) {
      setError((err as Error).message ?? "Nie udało się ponowić analizy. Oryginalne zdjęcie jest zachowane.");
    } finally {
      ocrInFlight.current = false;
      setLoading(false);
    }
  };

  const openManualReview = (job: OcrJobSummary) => {
    router.push({
      pathname: "/verify",
      params: {
        workspaceId: String(workspaceId),
        accountId: userId ?? "",
        imageUri: selectedImage?.uri ?? remoteImageUri(job.id),
        ocrTitle: "",
        ocrContent: "",
        ocrSuggestedTags: "[]",
        attachmentId: job.attachmentId,
        ocrJobId: job.id,
      },
    });
  };

  const renderJob = (job: OcrJobSummary) => (
    <View
      key={job.id}
      testID={`ocr-job-${job.id}`}
      style={[styles.jobCard, { backgroundColor: colors.card, borderColor: colors.border }]}
    >
      <View style={styles.jobInfo}>
        <Text style={[styles.jobStatus, { color: colors.text }]}>{statusLabel(job.status)}</Text>
        <Text style={[styles.jobMeta, { color: colors.mutedForeground }]}>
          Próby: {job.attemptCount}/{job.maxAttempts}
          {job.errorMessage ? ` · ${job.errorMessage}` : ""}
        </Text>
      </View>
      {job.status === "completed" ? (
        <TouchableOpacity
          testID={`ocr-job-open-${job.id}`}
          style={[styles.jobAction, { borderColor: colors.border }]}
          onPress={() => openSavedJob(job)}
          accessibilityRole="button"
          accessibilityLabel="Otwórz wynik OCR"
        >
          <Feather name="edit-3" size={15} color={colors.primary} />
          <Text style={[styles.jobActionText, { color: colors.primary }]}>Otwórz wynik</Text>
        </TouchableOpacity>
      ) : job.status === "retry_needed" ? (
        <View style={styles.jobButtons}>
          <TouchableOpacity
            testID={`ocr-job-retry-${job.id}`}
            style={[styles.jobAction, { borderColor: colors.border }]}
            onPress={() => retrySavedJob(job)}
            disabled={job.attemptCount >= job.maxAttempts || loading}
            accessibilityRole="button"
            accessibilityLabel="Ponów analizę OCR"
          >
            <Feather name="refresh-cw" size={15} color={colors.primary} />
            <Text style={[styles.jobActionText, { color: colors.primary }]}>Ponów</Text>
          </TouchableOpacity>
          <TouchableOpacity
            testID={`ocr-job-manual-${job.id}`}
            style={[styles.jobAction, { borderColor: colors.border }]}
            onPress={() => openManualReview(job)}
            accessibilityRole="button"
            accessibilityLabel="Popraw ręcznie"
          >
            <Feather name="edit-2" size={15} color={colors.text} />
            <Text style={[styles.jobActionText, { color: colors.text }]}>Popraw ręcznie</Text>
          </TouchableOpacity>
        </View>
      ) : (
        <TouchableOpacity
          testID={`ocr-job-resume-${job.id}`}
          style={[styles.jobAction, { borderColor: colors.border }]}
          onPress={() => openSavedJob(job)}
          accessibilityRole="button"
          accessibilityLabel="Wznów obserwowanie zadania OCR"
        >
          <Feather name="activity" size={15} color={colors.primary} />
          <Text style={[styles.jobActionText, { color: colors.primary }]}>Pokaż postęp</Text>
        </TouchableOpacity>
      )}
    </View>
  );

  return (
    <ScrollView
      style={[styles.container, { backgroundColor: colors.background }]}
      contentContainerStyle={{ paddingBottom: insets.bottom + 16 }}
      keyboardShouldPersistTaps="handled"
    >
      {!selectedImage ? (
        <View style={styles.pickArea}>
          <View style={[styles.iconCircle, { backgroundColor: colors.accent }]}>
            <Feather name="camera" size={40} color={colors.primary} />
          </View>
          <Text style={[styles.pickTitle, { color: colors.text }]}>Zeskanuj dokument</Text>
          <Text style={[styles.pickSub, { color: colors.mutedForeground }]}>
            Zrób zdjęcie lub wybierz ze galerii, aby wyodrębnić tekst.
          </Text>

          <View style={styles.pickButtons}>
            {Platform.OS !== "web" && (
              <TouchableOpacity
                style={[styles.pickBtn, { backgroundColor: colors.primary }]}
                onPress={() => pickImage(true)}
                activeOpacity={0.85}
              >
                <Feather name="camera" size={20} color="#fff" />
                <Text style={styles.pickBtnText}>Zrób zdjęcie</Text>
              </TouchableOpacity>
            )}
            <TouchableOpacity
              style={[
                styles.pickBtn,
                { backgroundColor: colors.secondary, borderWidth: 1, borderColor: colors.border },
              ]}
              onPress={() => pickImage(false)}
              activeOpacity={0.85}
            >
              <Feather name="image" size={20} color={colors.text} />
              <Text style={[styles.pickBtnText, { color: colors.text }]}>Wybierz z galerii</Text>
            </TouchableOpacity>
          </View>
        </View>
      ) : (
        <View style={styles.previewArea}>
          <Image
            source={{ uri: selectedImage.uri }}
            style={styles.previewImage}
            contentFit="contain"
          />
          <View style={styles.previewActions}>
            <TouchableOpacity
              style={[styles.actionBtn, { backgroundColor: colors.muted, borderColor: colors.border }]}
              onPress={() => {
                setSelectedImage(null);
                setActiveJob(null);
                uploadIdempotencyKey.current = null;
                setError(null);
              }}
              disabled={loading}
              accessibilityLabel="Zmień zdjęcie"
              testID="scan-change-image"
              activeOpacity={0.8}
            >
              <Feather name="x" size={18} color={colors.mutedForeground} />
              <Text style={[styles.actionBtnText, { color: colors.mutedForeground }]}>Zmień</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[
                styles.actionBtn,
                styles.ocrBtn,
                { backgroundColor: colors.primary },
                loading && styles.disabled,
              ]}
              onPress={() => handleOcr()}
              disabled={loading || (
                activeJob?.status === "retry_needed" &&
                activeJob.attemptCount >= activeJob.maxAttempts
              )}
              accessibilityLabel={activeJob?.status === "retry_needed" ? "Ponów analizę" : "Analizuj zdjęcie"}
              testID="scan-analyze"
              activeOpacity={0.85}
            >
              {loading ? (
                <ActivityIndicator color="#fff" size="small" />
              ) : (
                <>
                  <Feather
                    name={activeJob?.status === "retry_needed" ? "refresh-cw" : "zap"}
                    size={18}
                    color="#fff"
                  />
                  <Text style={styles.ocrBtnText}>
                    {activeJob?.status === "retry_needed" ? "Ponów analizę" : "Analizuj"}
                  </Text>
                </>
              )}
            </TouchableOpacity>
          </View>
        </View>
      )}

      {progress && (
        <View style={[styles.progressBox, { backgroundColor: colors.accent }]}>
          {loading && <ActivityIndicator color={colors.primary} size="small" />}
          <Text style={[styles.progressText, { color: colors.text }]}>{progress}</Text>
        </View>
      )}
      {error && (
        <View style={[styles.errorBox, { backgroundColor: colors.destructive + "15" }]}>
          <Feather name="alert-circle" size={14} color={colors.destructive} />
          <Text style={[styles.errorText, { color: colors.destructive }]}>{error}</Text>
          {activeJob?.status === "retry_needed" && (
            <TouchableOpacity
              testID="scan-manual-review"
              style={[styles.manualButton, { borderColor: colors.border }]}
              onPress={() => openManualReview(activeJob)}
              accessibilityRole="button"
              accessibilityLabel="Popraw dane ręcznie"
            >
              <Text style={[styles.jobActionText, { color: colors.text }]}>Popraw ręcznie</Text>
            </TouchableOpacity>
          )}
        </View>
      )}

      <View style={styles.jobsSection}>
        <Text style={[styles.jobsTitle, { color: colors.text }]}>Ostatnie zadania OCR</Text>
        {jobsQuery.isLoading ? (
          <ActivityIndicator color={colors.primary} size="small" />
        ) : jobsQuery.data?.length ? (
          jobsQuery.data.map(renderJob)
        ) : (
          <Text style={[styles.jobMeta, { color: colors.mutedForeground }]}>
            Zapisane zadania pojawią się tutaj.
          </Text>
        )}
        {jobsQuery.isError && (
          <Text style={[styles.jobMeta, { color: colors.destructive }]}>
            Nie udało się odświeżyć listy zadań. Wróć później, aby sprawdzić postęp.
          </Text>
        )}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, padding: 20 },
  pickArea: {
    minHeight: 330,
    alignItems: "center",
    justifyContent: "center",
    gap: 16,
  },
  iconCircle: {
    width: 96,
    height: 96,
    borderRadius: 48,
    alignItems: "center",
    justifyContent: "center",
  },
  pickTitle: { fontSize: 22, fontWeight: "700" },
  pickSub: {
    fontSize: 14,
    textAlign: "center",
    lineHeight: 20,
    maxWidth: 280,
  },
  pickButtons: { width: "100%", gap: 12, marginTop: 8 },
  pickBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    paddingVertical: 15,
    borderRadius: 12,
  },
  pickBtnText: { color: "#fff", fontSize: 15, fontWeight: "600" },
  previewArea: { gap: 16, marginBottom: 12 },
  previewImage: {
    height: 280,
    borderRadius: 12,
    backgroundColor: "#000",
  },
  previewActions: { flexDirection: "row", gap: 12 },
  actionBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 14,
    borderRadius: 12,
    borderWidth: 1,
  },
  actionBtnText: { fontSize: 14, fontWeight: "500" },
  ocrBtn: { flex: 2, borderWidth: 0 },
  ocrBtnText: { color: "#fff", fontSize: 15, fontWeight: "600" },
  disabled: { opacity: 0.7 },
  progressBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    padding: 12,
    borderRadius: 8,
    marginBottom: 12,
  },
  progressText: { flex: 1, fontSize: 13 },
  errorBox: {
    gap: 8,
    padding: 12,
    borderRadius: 8,
    marginBottom: 12,
  },
  errorText: { fontSize: 13 },
  manualButton: {
    minHeight: 44,
    borderWidth: 1,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 14,
  },
  jobsSection: { gap: 10, paddingTop: 10 },
  jobsTitle: { fontSize: 16, fontWeight: "700" },
  jobCard: {
    borderWidth: 1,
    borderRadius: 10,
    padding: 12,
    gap: 10,
  },
  jobInfo: { gap: 4 },
  jobStatus: { fontSize: 14, fontWeight: "600" },
  jobMeta: { fontSize: 12, lineHeight: 17 },
  jobButtons: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  jobAction: {
    minHeight: 40,
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
    paddingHorizontal: 12,
    borderWidth: 1,
    borderRadius: 9,
  },
  jobActionText: { fontSize: 13, fontWeight: "600" },
});
