import { useAuth } from "@clerk/expo";
import { Feather } from "@expo/vector-icons";
import { useQueryClient } from "@tanstack/react-query";
import {
  completeDocumentUpload,
  downloadDocumentVersion,
  getGetRecordHistoryQueryKey,
  getListDocumentVersionsQueryKey,
  requestDocumentUpload,
  useDeleteDocumentVersion,
  useListDocumentVersions,
  type DocumentUploadInputContentType,
  type DocumentVersion,
} from "@workspace/api-client-react";
import * as DocumentPicker from "expo-document-picker";
import { File as FsFile } from "expo-file-system";
import * as Sharing from "expo-sharing";
import React, { useState } from "react";
import {
  ActivityIndicator,
  Modal,
  Platform,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";

import { useColors } from "@/hooks/useColors";
import { DocumentPreviewModal, MobileFormatMatrixModal } from "@/components/DocumentPreviewModal";
import { FieldExtractionModal } from "@/components/FieldExtractionModal";
import {
  PICKER_TYPES,
  UploadError,
  clearRetryKey,
  downloadToCache,
  formatBytes,
  formatDate,
  groupVersions,
  newLocalId,
  obtainRetryKey,
  putToSignedUrl,
  resolveContentType,
  retryStorageKey,
  saveBlobInBrowser,
  sha256Of,
  validateAttachment,
  type PickedFile,
} from "@/lib/attachments";
import { apiMessage, apiStatus } from "@/lib/cases";
import { useWorkspace } from "@/lib/WorkspaceProvider";

function supportsFieldExtraction(version: DocumentVersion | null) {
  return !!version &&
    ["application/pdf", "image/jpeg", "image/png", "image/webp"].includes(version.contentType) &&
    version.size <= 8 * 1024 * 1024;
}

type UploadStage = "hashing" | "requesting" | "uploading" | "completing" | "done" | "failed";

interface UploadJob {
  localId: string;
  file: PickedFile;
  contentType: DocumentUploadInputContentType;
  attachmentId?: string;
  sha256?: string;
  storageKey?: string;
  retryKey?: string;
  versionId?: string;
  bytesSent?: boolean;
  stage: UploadStage;
  progress: number;
  error?: string;
  uncertain?: boolean;
  expired?: boolean;
}

const stageLabel: Record<UploadStage, string> = {
  hashing: "Liczenie sumy SHA-256",
  requesting: "Rezerwowanie miejsca",
  uploading: "Przesyłanie",
  completing: "Potwierdzanie",
  done: "Zapisano",
  failed: "Błąd",
};

export function RecordAttachments({
  recordId,
  canEdit,
  compact = false,
}: {
  recordId: number;
  canEdit: boolean;
  compact?: boolean;
}) {
  const colors = useColors();
  const qc = useQueryClient();
  const { userId, getToken } = useAuth();
  const { workspaceId } = useWorkspace();
  const query = useListDocumentVersions(recordId, {
    query: {
      enabled: recordId > 0,
      queryKey: getListDocumentVersionsQueryKey(recordId),
      staleTime: 15_000,
      refetchInterval: 45_000,
    },
  });
  const del = useDeleteDocumentVersion();

  const [jobs, setJobs] = useState<UploadJob[]>([]);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [confirmDelete, setConfirmDelete] = useState<DocumentVersion | null>(null);
  const [previewVersion, setPreviewVersion] = useState<DocumentVersion | null>(null);
  const [extractionVersion, setExtractionVersion] = useState<DocumentVersion | null>(null);
  const [showFormatMatrix, setShowFormatMatrix] = useState(false);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: getListDocumentVersionsQueryKey(recordId) });
    void qc.invalidateQueries({ queryKey: getGetRecordHistoryQueryKey(recordId) });
  };

  const patchJob = (localId: string, patch: Partial<UploadJob>) => {
    setJobs((prev) => prev.map((j) => (j.localId === localId ? { ...j, ...patch } : j)));
  };

  const runJob = async (initial: UploadJob) => {
    let job: UploadJob = { ...initial, error: undefined, uncertain: false, expired: false };
    const set = (patch: Partial<UploadJob>) => {
      job = { ...job, ...patch };
      patchJob(job.localId, patch);
    };

    try {
      if (!job.sha256) {
        set({ stage: "hashing", progress: 0 });
        const digest = await sha256Of(job.file, (f) => patchJob(job.localId, { progress: f }));
        set({ sha256: digest });
      }

      const storageKey =
        job.storageKey ??
        retryStorageKey(userId ?? "anon", workspaceId, recordId, job.attachmentId, job.sha256!, job.file.size);
      const retryKey = job.retryKey ?? (await obtainRetryKey(storageKey));
      set({ storageKey, retryKey });

      if (job.bytesSent && job.versionId) {
        set({ stage: "completing", progress: 1 });
        try {
          await completeDocumentUpload(recordId, job.versionId);
          set({ stage: "done" });
          await clearRetryKey(storageKey);
          invalidate();
          return;
        } catch (err) {
          const status = apiStatus(err);
          if (status == null || status >= 500) {
            throw new UploadError(
              "Nie wiadomo, czy serwer potwierdził plik. Ponów, aby dokończyć bez tworzenia duplikatu.",
              true,
            );
          }
          set({ bytesSent: false });
        }
      }

      set({ stage: "requesting", progress: 0 });
      let reservation;
      try {
        reservation = await requestDocumentUpload(recordId, {
          retryKey,
          ...(job.attachmentId ? { attachmentId: job.attachmentId } : {}),
          fileName: job.file.name,
          contentType: job.contentType,
          size: job.file.size,
          sha256: job.sha256!,
        });
      } catch (err) {
        const status = apiStatus(err);
        if (status == null || status >= 500) {
          throw new UploadError(
            "Nie wiadomo, czy serwer przyjął rezerwację. Ponów bez tworzenia duplikatu.",
            true,
          );
        }
        if (status === 409 || status === 410) {
          await clearRetryKey(storageKey);
          set({
            stage: "failed",
            expired: true,
            retryKey: undefined,
            versionId: undefined,
            bytesSent: false,
            error: "Poprzednia rezerwacja tego pliku wygasła. Rozpocznij nowe przesyłanie.",
          });
          invalidate();
          return;
        }
        throw err;
      }

      set({ versionId: reservation.versionId });
      if (reservation.ready) {
        set({ stage: "done", progress: 1, bytesSent: true });
        await clearRetryKey(storageKey);
        invalidate();
        return;
      }

      if (reservation.uploadUrl) {
        set({ stage: "uploading", progress: 0 });
        await putToSignedUrl(reservation.uploadUrl, job.file, job.contentType, (f) =>
          patchJob(job.localId, { progress: f }),
        );
      }

      set({ bytesSent: true, stage: "completing", progress: 1 });
      try {
        await completeDocumentUpload(recordId, reservation.versionId);
      } catch (err) {
        const status = apiStatus(err);
        if (status == null || status >= 500) {
          throw new UploadError(
            "Nie wiadomo, czy serwer potwierdził plik. Ponów, aby dokończyć bez tworzenia duplikatu.",
            true,
          );
        }
        throw err;
      }

      set({ stage: "done" });
      await clearRetryKey(storageKey);
      invalidate();
    } catch (err) {
      const uncertain = err instanceof UploadError && err.uncertain;
      set({
        stage: "failed",
        uncertain,
        error:
          err instanceof UploadError
            ? err.message
            : apiMessage(err, "Nie udało się przesłać pliku."),
      });
      invalidate();
    }
  };

  const pickFiles = async (attachmentId?: string) => {
    setActionError(null);
    setNotice(null);
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: PICKER_TYPES,
        multiple: !attachmentId,
        copyToCacheDirectory: true,
      });
      if (result.canceled || !result.assets?.length) return;

      const rejected: string[] = [];
      const created: UploadJob[] = [];

      for (const asset of result.assets) {
        const blob = (asset as { file?: Blob }).file;
        let size = asset.size ?? blob?.size ?? 0;
        if (!size && Platform.OS !== "web" && asset.uri) {
          try {
            size = new FsFile(asset.uri).size ?? 0;
          } catch {
            size = 0;
          }
        }
        const name = asset.name || "dokument";
        const mime = asset.mimeType ?? blob?.type ?? null;
        const problem = validateAttachment(name, mime, size);
        const contentType = resolveContentType(name, mime);
        if (problem || !contentType) {
          rejected.push(`${name}: ${problem}`);
          continue;
        }
        created.push({
          localId: newLocalId(),
          file: { uri: asset.uri, name, mimeType: mime, size, blob },
          contentType,
          attachmentId,
          stage: "hashing",
          progress: 0,
        });
      }

      if (rejected.length) {
        setActionError(`Pominięto pliki:\n${rejected.join("\n")}`);
      }
      if (!created.length) return;

      setJobs((prev) => [...created, ...prev]);
      void created.reduce<Promise<void>>((chain, job) => chain.then(() => runJob(job)), Promise.resolve());
    } catch (err) {
      setActionError(apiMessage(err, "Nie udało się wybrać pliku."));
    }
  };

  const dismissJob = async (job: UploadJob) => {
    if (job.storageKey) await clearRetryKey(job.storageKey);
    setJobs((prev) => prev.filter((j) => j.localId !== job.localId));
  };

  const startFreshJob = async (job: UploadJob) => {
    if (job.storageKey) await clearRetryKey(job.storageKey);
    void runJob({
      ...job,
      retryKey: undefined,
      versionId: undefined,
      bytesSent: false,
      expired: false,
    });
  };

  const downloadVersion = async (version: DocumentVersion) => {
    setActionError(null);
    setNotice(null);
    setDownloadingId(version.id);
    try {
      if (Platform.OS === "web") {
        const blob = await downloadDocumentVersion(recordId, version.id, { cache: "no-store" });
        saveBlobInBrowser(blob, version.fileName);
        return;
      }
      const token = await getToken();
      if (!token) throw new Error("Brak aktywnej sesji logowania.");
      const url = `https://${process.env.EXPO_PUBLIC_DOMAIN}/api/records/${recordId}/attachments/${version.id}`;
      const localUri = await downloadToCache(
        url,
        { Authorization: `Bearer ${token}`, "X-Workspace-Id": String(workspaceId ?? 0) },
        version,
      );
      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(localUri, {
          mimeType: version.contentType,
          dialogTitle: version.fileName,
        });
      } else {
        setNotice(`Pobrano plik: ${version.fileName}`);
      }
    } catch (err) {
      setActionError(apiMessage(err, "Nie udało się pobrać pliku."));
    } finally {
      setDownloadingId(null);
    }
  };

  const handleConfirmDelete = () => {
    if (!confirmDelete) return;
    const target = confirmDelete;
    setActionError(null);
    del.mutate(
      { id: recordId, versionId: target.id },
      {
        onSuccess: () => {
          setConfirmDelete(null);
          setNotice(`Usunięto wersję v${target.version} pliku „${target.fileName}”.`);
          invalidate();
        },
        onError: (err) => {
          setActionError(apiMessage(err, "Nie udało się usunąć wersji pliku."));
          invalidate();
        },
      },
    );
  };

  const groups = groupVersions(query.data ?? []);
  const activeJobs = jobs.filter((j) => j.stage !== "done");
  const toggleGroup = (id: string) => setExpanded((prev) => ({ ...prev, [id]: !prev[id] }));

  return (
    <View
      style={[
        styles.container,
        !compact && { borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 14, marginTop: 14 },
      ]}
      testID={`section-attachments-${recordId}`}
    >
      <View style={styles.headerRow}>
        <View style={styles.headerTitle}>
          <Feather name="paperclip" size={14} color={colors.mutedForeground} />
          <Text style={[styles.label, { color: colors.mutedForeground }]}>
            ZAŁĄCZNIKI{groups.length > 0 ? ` (${groups.length})` : ""}
          </Text>
        </View>
        <View style={styles.headerActions}>
          <TouchableOpacity
            onPress={() => setShowFormatMatrix(true)}
            accessibilityRole="button"
            accessibilityLabel="Obsługiwane formaty"
            testID={`button-format-matrix-${recordId}`}
            style={[styles.iconButton, { borderColor: colors.border }]}
          >
            <Feather name="info" size={15} color={colors.text} />
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() => void query.refetch()}
            disabled={query.isFetching}
            accessibilityRole="button"
            accessibilityLabel="Odśwież załączniki"
            testID={`button-refresh-attachments-${recordId}`}
            style={[styles.iconButton, { borderColor: colors.border }]}
          >
            {query.isFetching ? (
              <ActivityIndicator size="small" color={colors.primary} />
            ) : (
              <Feather name="refresh-cw" size={15} color={colors.text} />
            )}
          </TouchableOpacity>
          {canEdit && (
            <TouchableOpacity
              onPress={() => void pickFiles()}
              accessibilityRole="button"
              accessibilityLabel="Dodaj pliki"
              testID={`button-add-attachments-${recordId}`}
              style={[styles.addButton, { borderColor: colors.border, backgroundColor: colors.card }]}
            >
              <Feather name="upload" size={14} color={colors.primary} />
              <Text style={[styles.addButtonText, { color: colors.primary }]}>Dodaj pliki</Text>
            </TouchableOpacity>
          )}
        </View>
      </View>

      {!!notice && (
        <Text style={[styles.noticeText, { color: colors.text }]} testID={`attachments-notice-${recordId}`}>
          {notice}
        </Text>
      )}
      {!!actionError && (
        <Text accessibilityRole="alert" style={[styles.errorText, { color: colors.destructive }]}>
          {actionError}
        </Text>
      )}

      {activeJobs.length > 0 && (
        <View style={styles.jobsList} testID={`list-upload-jobs-${recordId}`}>
          {activeJobs.map((job) => (
            <View
              key={job.localId}
              style={[
                styles.jobCard,
                {
                  borderColor: job.stage === "failed" ? colors.destructive : colors.border,
                  backgroundColor: colors.muted,
                },
              ]}
              testID={`row-upload-${job.localId}`}
            >
              <View style={styles.jobRow}>
                {job.stage === "failed" ? (
                  <Feather name="alert-circle" size={16} color={colors.destructive} />
                ) : (
                  <ActivityIndicator size="small" color={colors.primary} />
                )}
                <Text numberOfLines={1} style={[styles.jobName, { color: colors.text }]}>
                  {job.file.name}
                  {job.attachmentId ? " · nowa wersja" : ""}
                </Text>
                <Text style={[styles.jobStage, { color: colors.mutedForeground }]}>
                  {stageLabel[job.stage]}
                  {job.stage === "hashing" || job.stage === "uploading"
                    ? ` ${Math.round(job.progress * 100)}%`
                    : ""}
                </Text>
              </View>
              {(job.stage === "hashing" || job.stage === "uploading") && (
                <View style={[styles.progressTrack, { backgroundColor: colors.border }]}>
                  <View
                    style={[
                      styles.progressBar,
                      {
                        backgroundColor: colors.primary,
                        width: `${Math.max(4, Math.round(job.progress * 100))}%`,
                      },
                    ]}
                  />
                </View>
              )}
              {!!job.error && (
                <Text accessibilityRole="alert" style={[styles.errorText, { color: colors.destructive }]}>
                  {job.error}
                </Text>
              )}
              {job.stage === "failed" && (
                <View style={styles.jobActions}>
                  {job.expired ? (
                    <TouchableOpacity
                      onPress={() => void startFreshJob(job)}
                      accessibilityRole="button"
                      testID={`button-new-transfer-${job.localId}`}
                      style={[styles.smallBtn, { borderColor: colors.border, backgroundColor: colors.card }]}
                    >
                      <Feather name="upload" size={13} color={colors.primary} />
                      <Text style={[styles.smallBtnText, { color: colors.primary }]}>Nowe przesyłanie</Text>
                    </TouchableOpacity>
                  ) : (
                    <TouchableOpacity
                      onPress={() => void runJob(job)}
                      accessibilityRole="button"
                      testID={`button-retry-upload-${job.localId}`}
                      style={[styles.smallBtn, { borderColor: colors.border, backgroundColor: colors.card }]}
                    >
                      <Feather name="refresh-cw" size={13} color={colors.primary} />
                      <Text style={[styles.smallBtnText, { color: colors.primary }]}>Ponów</Text>
                    </TouchableOpacity>
                  )}
                  <TouchableOpacity
                    onPress={() => void dismissJob(job)}
                    accessibilityRole="button"
                    accessibilityLabel="Odrzuć"
                    testID={`button-dismiss-upload-${job.localId}`}
                    style={[styles.smallBtn, { borderColor: colors.border, backgroundColor: colors.card }]}
                  >
                    <Feather name="x" size={13} color={colors.mutedForeground} />
                    <Text style={[styles.smallBtnText, { color: colors.mutedForeground }]}>Odrzuć</Text>
                  </TouchableOpacity>
                </View>
              )}
            </View>
          ))}
        </View>
      )}

      {query.isLoading ? (
        <View style={styles.loadingRow} testID={`loading-attachments-${recordId}`}>
          <ActivityIndicator size="small" color={colors.primary} />
          <Text style={[styles.meta, { color: colors.mutedForeground }]}>Wczytywanie załączników...</Text>
        </View>
      ) : query.isError ? (
        <View style={[styles.errorBox, { borderColor: colors.destructive }]}>
          <Text accessibilityRole="alert" style={[styles.errorText, { color: colors.destructive }]}>
            Nie udało się wczytać załączników. {apiMessage(query.error, "")}
          </Text>
          <TouchableOpacity
            onPress={() => void query.refetch()}
            accessibilityRole="button"
            testID={`button-retry-attachments-${recordId}`}
            style={[styles.smallBtn, { borderColor: colors.border, backgroundColor: colors.card }]}
          >
            <Text style={[styles.smallBtnText, { color: colors.primary }]}>Spróbuj ponownie</Text>
          </TouchableOpacity>
        </View>
      ) : groups.length === 0 ? (
        <View
          style={[styles.emptyBox, { borderColor: colors.border }]}
          testID={`empty-attachments-${recordId}`}
        >
          <Text style={[styles.meta, { color: colors.mutedForeground }]}>Brak załączników.</Text>
          {canEdit && (
            <Text style={[styles.metaSmall, { color: colors.mutedForeground }]}>
              PDF, JPEG, PNG, WebP, MP3, WAV, OGG, MP4, WebM do 512 MiB.
            </Text>
          )}
        </View>
      ) : (
        <View style={styles.groupList} testID={`list-attachments-${recordId}`}>
          {groups.map((group) => {
            const isOpen = !!expanded[group.attachmentId];
            const versionCountLabel =
              group.versions.length === 1
                ? "wersja"
                : group.versions.length < 5
                  ? "wersje"
                  : "wersji";
            return (
              <View
                key={group.attachmentId}
                style={[styles.groupCard, { borderColor: colors.border, backgroundColor: colors.background }]}
                testID={`row-attachment-${group.attachmentId}`}
              >
                <TouchableOpacity
                  onPress={() => toggleGroup(group.attachmentId)}
                  accessibilityRole="button"
                  accessibilityState={{ expanded: isOpen }}
                  testID={`button-toggle-versions-${group.attachmentId}`}
                  style={styles.groupHeader}
                >
                  <Feather
                    name={isOpen ? "chevron-down" : "chevron-right"}
                    size={16}
                    color={colors.mutedForeground}
                  />
                  <View style={styles.groupTitleWrap}>
                    <View style={styles.groupTitleLine}>
                      <Text numberOfLines={1} style={[styles.fileName, { color: colors.text }]}>
                        {group.latest.fileName}
                      </Text>
                      <View style={[styles.badge, { borderColor: colors.border }]}>
                        <Text style={[styles.badgeText, { color: colors.text }]}>v{group.latest.version}</Text>
                      </View>
                      {group.latest.legacy && (
                        <View style={[styles.badge, { backgroundColor: colors.muted, borderColor: colors.border }]}>
                          <Text style={[styles.badgeText, { color: colors.mutedForeground }]}>OCR</Text>
                        </View>
                      )}
                    </View>
                    <Text style={[styles.metaSmall, { color: colors.mutedForeground }]}>
                      {formatBytes(group.latest.size)} · {group.versions.length} {versionCountLabel}
                    </Text>
                  </View>
                </TouchableOpacity>

                <View style={styles.groupQuickActions}>
                  <TouchableOpacity
                    onPress={() => setPreviewVersion(group.latest)}
                    accessibilityRole="button"
                    accessibilityLabel={`Podgląd ${group.latest.fileName}`}
                    testID={`button-preview-latest-${group.attachmentId}`}
                    style={[styles.smallBtn, { borderColor: colors.border, backgroundColor: colors.card }]}
                  >
                    <Feather name="eye" size={14} color={colors.primary} />
                    <Text style={[styles.smallBtnText, { color: colors.text }]}>Podgląd</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    disabled={downloadingId === group.latest.id}
                    onPress={() => void downloadVersion(group.latest)}
                    accessibilityRole="button"
                    accessibilityLabel={`Pobierz ${group.latest.fileName}`}
                    testID={`button-download-latest-${group.attachmentId}`}
                    style={[styles.smallBtn, { borderColor: colors.border, backgroundColor: colors.card }]}
                  >
                    {downloadingId === group.latest.id ? (
                      <ActivityIndicator size="small" color={colors.primary} />
                    ) : (
                      <Feather name="download" size={14} color={colors.primary} />
                    )}
                    <Text style={[styles.smallBtnText, { color: colors.text }]}>Pobierz</Text>
                  </TouchableOpacity>
                  {canEdit && (
                    <TouchableOpacity
                      onPress={() => void pickFiles(group.attachmentId)}
                      accessibilityRole="button"
                      testID={`button-new-version-${group.attachmentId}`}
                      style={[styles.smallBtn, { borderColor: colors.border, backgroundColor: colors.card }]}
                    >
                      <Feather name="file-plus" size={14} color={colors.primary} />
                      <Text style={[styles.smallBtnText, { color: colors.primary }]}>Nowa wersja</Text>
                    </TouchableOpacity>
                  )}
                </View>

                {isOpen && (
                  <View
                    style={[styles.versionsList, { borderLeftColor: colors.border }]}
                    testID={`list-versions-${group.attachmentId}`}
                  >
                    {group.versions.map((v) => (
                      <View
                        key={v.id}
                        style={[styles.versionItem, { borderTopColor: colors.border }]}
                        testID={`row-version-${v.id}`}
                      >
                        <View style={styles.versionTop}>
                          <Text style={[styles.versionNum, { color: colors.text }]}>v{v.version}</Text>
                          <Text numberOfLines={1} style={[styles.versionName, { color: colors.text }]}>
                            {v.fileName}
                          </Text>
                        </View>
                        <Text style={[styles.metaSmall, { color: colors.mutedForeground }]}>
                          {v.contentType} · {formatBytes(v.size)} · {formatDate(v.createdAt)}
                        </Text>
                        <Text selectable style={[styles.shaText, { color: colors.mutedForeground }]}>
                          SHA-256: {v.sha256 ?? "brak (plik historyczny)"}
                        </Text>
                        <View style={styles.versionActions}>
                          <TouchableOpacity
                            onPress={() => setPreviewVersion(v)}
                            accessibilityRole="button"
                            testID={`button-preview-${v.id}`}
                            style={[styles.smallBtn, { borderColor: colors.border, backgroundColor: colors.card }]}
                          >
                            <Feather name="eye" size={13} color={colors.primary} />
                            <Text style={[styles.smallBtnText, { color: colors.text }]}>Podgląd</Text>
                          </TouchableOpacity>
                          <TouchableOpacity
                            disabled={downloadingId === v.id}
                            onPress={() => void downloadVersion(v)}
                            accessibilityRole="button"
                            testID={`button-download-${v.id}`}
                            style={[styles.smallBtn, { borderColor: colors.border, backgroundColor: colors.card }]}
                          >
                            {downloadingId === v.id ? (
                              <ActivityIndicator size="small" color={colors.primary} />
                            ) : (
                              <Feather name="download" size={13} color={colors.primary} />
                            )}
                            <Text style={[styles.smallBtnText, { color: colors.text }]}>Pobierz oryginał</Text>
                          </TouchableOpacity>
                          {canEdit &&
                            (v.legacy ? (
                              <Text style={[styles.metaSmall, { color: colors.mutedForeground, flex: 1 }]}>
                                Plik powiązany z OCR nie może zostać usunięty osobno.
                              </Text>
                            ) : (
                              <TouchableOpacity
                                onPress={() => setConfirmDelete(v)}
                                accessibilityRole="button"
                                testID={`button-delete-version-${v.id}`}
                                style={[styles.smallBtn, { borderColor: colors.destructive, backgroundColor: colors.card }]}
                              >
                                <Feather name="trash-2" size={13} color={colors.destructive} />
                                <Text style={[styles.smallBtnText, { color: colors.destructive }]}>Usuń</Text>
                              </TouchableOpacity>
                            ))}
                        </View>
                      </View>
                    ))}
                  </View>
                )}
              </View>
            );
          })}
        </View>
      )}

      <Modal
        visible={!!confirmDelete}
        transparent
        animationType="fade"
        onRequestClose={() => {
          if (!del.isPending) setConfirmDelete(null);
        }}
      >
        <View style={styles.modalBackdrop}>
          <View
            style={[
              styles.modalCard,
              { backgroundColor: colors.card, borderColor: colors.border, borderRadius: colors.radius },
            ]}
          >
            <Text style={[styles.modalTitle, { color: colors.text }]}>Usunąć wersję pliku?</Text>
            {confirmDelete && (
              <Text style={[styles.modalBody, { color: colors.mutedForeground }]}>
                Wersja v{confirmDelete.version} pliku „{confirmDelete.fileName}” zostanie trwale usunięta.
                Pozostałe wersje pozostaną bez zmian. Rekord może być powiązany z wieloma sprawami — zmiana
                będzie widoczna we wszystkich.
              </Text>
            )}
            <View style={styles.modalActions}>
              <TouchableOpacity
                disabled={del.isPending}
                onPress={() => setConfirmDelete(null)}
                accessibilityRole="button"
                testID="button-cancel-delete-version"
                style={[styles.modalBtn, { borderColor: colors.border, backgroundColor: colors.background }]}
              >
                <Text style={{ color: colors.text, fontWeight: "600" }}>Anuluj</Text>
              </TouchableOpacity>
              <TouchableOpacity
                disabled={del.isPending}
                onPress={handleConfirmDelete}
                accessibilityRole="button"
                testID="button-confirm-delete-version"
                style={[styles.modalBtn, { borderColor: colors.destructive, backgroundColor: colors.destructive }]}
              >
                {del.isPending ? (
                  <ActivityIndicator size="small" color={colors.primaryForeground} />
                ) : (
                  <Text style={{ color: colors.primaryForeground, fontWeight: "600" }}>Usuń</Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      <DocumentPreviewModal
        recordId={recordId}
        groups={groups}
        activeVersion={previewVersion}
        onSelectVersion={setPreviewVersion}
        onClose={() => setPreviewVersion(null)}
        onDownload={(v) => void downloadVersion(v)}
        downloadingId={downloadingId}
        onOpenFormatMatrix={() => setShowFormatMatrix(true)}
        onExtractFields={canEdit && supportsFieldExtraction(previewVersion)
          ? () => {
              setExtractionVersion(previewVersion);
              setPreviewVersion(null);
            }
          : undefined}
      />

      <FieldExtractionModal
        visible={!!extractionVersion}
        onClose={() => setExtractionVersion(null)}
        recordId={recordId}
        documentVersion={extractionVersion}
      />

      <MobileFormatMatrixModal
        visible={showFormatMatrix}
        onClose={() => setShowFormatMatrix(false)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { gap: 10 },
  headerRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  headerTitle: { flexDirection: "row", alignItems: "center", gap: 6 },
  headerActions: { flexDirection: "row", alignItems: "center", gap: 6 },
  label: { fontSize: 11, fontWeight: "700", letterSpacing: 0.7 },
  iconButton: {
    minWidth: 36,
    minHeight: 36,
    borderWidth: 1,
    borderRadius: 6,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 8,
  },
  addButton: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minHeight: 36,
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 10,
  },
  addButtonText: { fontSize: 13, fontWeight: "600" },
  noticeText: { fontSize: 13 },
  errorText: { fontSize: 12, lineHeight: 17 },
  jobsList: { gap: 8 },
  jobCard: { borderWidth: 1, borderRadius: 6, padding: 10, gap: 6 },
  jobRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  jobName: { flex: 1, fontSize: 13, fontWeight: "600" },
  jobStage: { fontSize: 11 },
  progressTrack: { height: 4, borderRadius: 2, overflow: "hidden" },
  progressBar: { height: "100%" },
  jobActions: { flexDirection: "row", gap: 8, flexWrap: "wrap" },
  loadingRow: { flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 6 },
  errorBox: { borderWidth: 1, borderRadius: 6, padding: 10, gap: 8 },
  emptyBox: { borderWidth: 1, borderStyle: "dashed", borderRadius: 6, padding: 12, gap: 4, alignItems: "center" },
  groupList: { gap: 8 },
  groupCard: { borderWidth: 1, borderRadius: 6, padding: 10, gap: 8 },
  groupHeader: { flexDirection: "row", alignItems: "center", gap: 8 },
  groupTitleWrap: { flex: 1, gap: 2 },
  groupTitleLine: { flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" },
  fileName: { fontSize: 14, fontWeight: "600", flexShrink: 1 },
  badge: { borderWidth: 1, borderRadius: 4, paddingHorizontal: 5, paddingVertical: 1 },
  badgeText: { fontSize: 10, fontWeight: "700" },
  groupQuickActions: { flexDirection: "row", gap: 8, flexWrap: "wrap" },
  smallBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    minHeight: 34,
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 10,
  },
  smallBtnText: { fontSize: 12, fontWeight: "600" },
  versionsList: { borderLeftWidth: 2, paddingLeft: 10, marginLeft: 6, gap: 8 },
  versionItem: { borderTopWidth: 1, paddingTop: 8, gap: 4 },
  versionTop: { flexDirection: "row", alignItems: "center", gap: 6 },
  versionNum: { fontSize: 12, fontWeight: "700" },
  versionName: { flex: 1, fontSize: 13, fontWeight: "500" },
  meta: { fontSize: 13 },
  metaSmall: { fontSize: 11, lineHeight: 16 },
  shaText: { fontSize: 10, fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace" },
  versionActions: { flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap", marginTop: 4 },
  modalBackdrop: {
    flex: 1,
    backgroundColor: "rgba(15,23,41,0.45)",
    justifyContent: "center",
    padding: 20,
  },
  modalCard: { borderWidth: 1, padding: 18, gap: 12 },
  modalTitle: { fontSize: 17, fontWeight: "700" },
  modalBody: { fontSize: 14, lineHeight: 20 },
  modalActions: { flexDirection: "row", justifyContent: "flex-end", gap: 10, marginTop: 4 },
  modalBtn: {
    minHeight: 40,
    minWidth: 84,
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 14,
    alignItems: "center",
    justifyContent: "center",
  },
});
