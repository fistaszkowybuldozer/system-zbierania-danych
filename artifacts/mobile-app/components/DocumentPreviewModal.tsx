import { Feather } from "@expo/vector-icons";
import {
  getGetDocumentPreviewQueryKey,
  getListPreviewFormatsQueryKey,
  useGetDocumentPreview,
  useListPreviewFormats,
  type DocumentPreview,
  type DocumentVersion,
} from "@workspace/api-client-react";
import { Image } from "expo-image";
import React, { useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";

import { useColors } from "@/hooks/useColors";
import { formatBytes, type AttachmentGroup } from "@/lib/attachments";

function resolveApiUrl(path: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  if (Platform.OS === "web") return path;
  const domain = process.env.EXPO_PUBLIC_DOMAIN;
  return domain ? `https://${domain}${path}` : path;
}

const SUPPORT_LABELS = {
  native: "Natywny podgląd",
  conversion: "Konwersja prywatna",
  download_only: "Tylko pobranie",
};

function stripHtmlToReadableText(html: string): string {
  return html
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "")
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<\/(p|div|h[1-6]|li|tr|br)>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function MobileFormatMatrixModal({
  visible,
  onClose,
}: {
  visible: boolean;
  onClose: () => void;
}) {
  const colors = useColors();
  const query = useListPreviewFormats({
    query: {
      enabled: visible,
      queryKey: getListPreviewFormatsQueryKey(),
      staleTime: 5 * 60_000,
    },
  });

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={[styles.screen, { backgroundColor: colors.background }]} testID="modal-format-matrix">
        <View style={[styles.topBar, { borderBottomColor: colors.border, backgroundColor: colors.card }]}>
          <Text style={[styles.topTitle, { color: colors.text }]}>Obsługiwane formaty</Text>
          <TouchableOpacity onPress={onClose} accessibilityRole="button" style={styles.iconBtn}>
            <Feather name="x" size={20} color={colors.text} />
          </TouchableOpacity>
        </View>
        {query.isLoading ? (
          <View style={styles.center}>
            <ActivityIndicator color={colors.primary} />
          </View>
        ) : (
          <ScrollView contentContainerStyle={styles.matrixList}>
            <Text style={[styles.metaSmall, { color: colors.mutedForeground }]}>
              Wszystkie podglądy działają prywatnie bez wysyłania plików do zewnętrznych usług. Formuły, makra i skrypty nie są wykonywane.
            </Text>
            {(query.data ?? []).map((entry) => (
              <View
                key={entry.id}
                style={[styles.matrixCard, { borderColor: colors.border, backgroundColor: colors.card }]}
              >
                <View style={styles.matrixRow}>
                  <Text style={[styles.matrixLabel, { color: colors.text }]}>{entry.label}</Text>
                  <View style={[styles.badge, { borderColor: colors.border }]}>
                    <Text style={[styles.badgeText, { color: colors.primary }]}>
                      {SUPPORT_LABELS[entry.support]}
                    </Text>
                  </View>
                </View>
                <Text style={[styles.monoSmall, { color: colors.mutedForeground }]}>
                  {entry.extensions.join(", ")}
                </Text>
                <Text style={[styles.metaSmall, { color: colors.mutedForeground }]}>{entry.notes}</Text>
              </View>
            ))}
          </ScrollView>
        )}
      </View>
    </Modal>
  );
}

function MobilePreviewContent({
  preview,
  onDownload,
  downloading,
}: {
  preview: DocumentPreview;
  onDownload: () => void;
  downloading: boolean;
}) {
  const colors = useColors();
  const [zoom, setZoom] = useState(1);
  const [page, setPage] = useState(1);
  const [activeSheet, setActiveSheet] = useState(0);
  const [activeSlide, setActiveSlide] = useState(0);
  const [showSource, setShowSource] = useState(false);
  const [mediaError, setMediaError] = useState<string | null>(null);

  useEffect(() => {
    setZoom(1);
    setPage(1);
    setActiveSheet(0);
    setActiveSlide(0);
    setShowSource(false);
    setMediaError(null);
  }, [preview.fileName, preview.renderer, preview.status, preview.streamUrl, preview.pageUrlTemplate]);

  const svgDataUri = useMemo(() => {
    if (preview.renderer !== "svg" || !preview.sanitizedSvg) return null;
    return `data:image/svg+xml;utf8,${encodeURIComponent(preview.sanitizedSvg)}`;
  }, [preview.renderer, preview.sanitizedSvg]);

  if (preview.status !== "ready") {
    const title =
      preview.status === "encrypted"
        ? "Plik jest zaszyfrowany"
        : preview.status === "too_large"
          ? "Plik przekracza limit podglądu"
          : preview.status === "corrupted"
            ? "Plik jest uszkodzony"
            : "Podgląd niedostępny";
    return (
      <View style={styles.center} testID={`preview-status-${preview.status}`}>
        <Feather name={preview.status === "encrypted" ? "lock" : "alert-triangle"} size={32} color={colors.destructive} />
        <Text style={[styles.stateTitle, { color: colors.text }]}>{title}</Text>
        <Text style={[styles.stateBody, { color: colors.mutedForeground }]}>
          {preview.errorMessage ?? "Pobierz oryginał, aby otworzyć plik lokalnie."}
        </Text>
        <TouchableOpacity
          onPress={onDownload}
          disabled={downloading}
          accessibilityRole="button"
          style={[styles.primaryBtn, { backgroundColor: colors.primary }]}
        >
          <Feather name="download" size={16} color={colors.primaryForeground} />
          <Text style={[styles.primaryBtnText, { color: colors.primaryForeground }]}>
            Pobierz oryginał ({formatBytes(preview.size)})
          </Text>
        </TouchableOpacity>
      </View>
    );
  }

  const zoomControls = (
    <View style={styles.toolbarRow}>
      <TouchableOpacity
        onPress={() => setZoom((z) => Math.max(0.5, Number((z - 0.25).toFixed(2))))}
        style={[styles.toolBtn, { borderColor: colors.border, backgroundColor: colors.card }]}
      >
        <Feather name="zoom-out" size={15} color={colors.text} />
      </TouchableOpacity>
      <TouchableOpacity
        onPress={() => setZoom(1)}
        style={[styles.toolBtn, { borderColor: colors.border, backgroundColor: colors.card }]}
      >
        <Text style={[styles.toolBtnText, { color: colors.text }]}>{Math.round(zoom * 100)}%</Text>
      </TouchableOpacity>
      <TouchableOpacity
        onPress={() => setZoom((z) => Math.min(3, Number((z + 0.25).toFixed(2))))}
        style={[styles.toolBtn, { borderColor: colors.border, backgroundColor: colors.card }]}
      >
        <Feather name="zoom-in" size={15} color={colors.text} />
      </TouchableOpacity>
    </View>
  );

  if (preview.renderer === "image" && preview.streamUrl) {
    const uri = resolveApiUrl(preview.streamUrl);
    return (
      <View style={styles.fill}>
        {zoomControls}
        <ScrollView style={styles.fill} contentContainerStyle={styles.imageStage} horizontal>
          <ScrollView contentContainerStyle={styles.imageStage}>
            <Image
              source={{ uri }}
              style={{ width: 340 * zoom, height: 420 * zoom, backgroundColor: colors.muted, borderRadius: 8 }}
              contentFit="contain"
              accessibilityLabel={preview.fileName}
            />
          </ScrollView>
        </ScrollView>
      </View>
    );
  }

  if (preview.renderer === "svg") {
    return (
      <View style={styles.fill}>
        <View style={styles.toolbarRow}>
          <TouchableOpacity
            onPress={() => setShowSource(false)}
            style={[
              styles.toolBtn,
              {
                borderColor: colors.border,
                backgroundColor: !showSource ? colors.primary : colors.card,
              },
            ]}
          >
            <Text style={[styles.toolBtnText, { color: !showSource ? colors.primaryForeground : colors.text }]}>
              Podgląd
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() => setShowSource(true)}
            style={[
              styles.toolBtn,
              {
                borderColor: colors.border,
                backgroundColor: showSource ? colors.primary : colors.card,
              },
            ]}
          >
            <Text style={[styles.toolBtnText, { color: showSource ? colors.primaryForeground : colors.text }]}>
              Źródło SVG
            </Text>
          </TouchableOpacity>
        </View>
        {showSource || !svgDataUri ? (
          <ScrollView contentContainerStyle={styles.textPad}>
            <Text selectable style={[styles.codeText, { color: colors.text }]}>
              {preview.text ?? preview.sanitizedSvg ?? ""}
            </Text>
          </ScrollView>
        ) : (
          <>
            {zoomControls}
            <ScrollView style={styles.fill} contentContainerStyle={styles.imageStage} horizontal>
              <Image
                source={{ uri: svgDataUri }}
                style={{ width: 340 * zoom, height: 340 * zoom, backgroundColor: colors.muted, borderRadius: 8 }}
                contentFit="contain"
              />
            </ScrollView>
          </>
        )}
      </View>
    );
  }

  if ((preview.renderer === "pdf" || preview.renderer === "tiff") && preview.pageUrlTemplate && preview.pageCount) {
    const uri = resolveApiUrl(preview.pageUrlTemplate.replace("{page}", String(page)));
    return (
      <View style={styles.fill}>
        <View style={styles.toolbarRow}>
          <TouchableOpacity
            disabled={page <= 1}
            onPress={() => setPage((p) => Math.max(1, p - 1))}
            style={[styles.toolBtn, { borderColor: colors.border, opacity: page <= 1 ? 0.4 : 1 }]}
          >
            <Feather name="chevron-left" size={16} color={colors.text} />
          </TouchableOpacity>
          <Text style={[styles.toolBtnText, { color: colors.text }]}>
            Strona {page} / {preview.pageCount}
          </Text>
          <TouchableOpacity
            disabled={page >= preview.pageCount}
            onPress={() => setPage((p) => Math.min(preview.pageCount!, p + 1))}
            style={[styles.toolBtn, { borderColor: colors.border, opacity: page >= preview.pageCount ? 0.4 : 1 }]}
          >
            <Feather name="chevron-right" size={16} color={colors.text} />
          </TouchableOpacity>
        </View>
        {zoomControls}
        <ScrollView style={styles.fill} contentContainerStyle={styles.imageStage} horizontal>
          <ScrollView contentContainerStyle={styles.imageStage}>
            <Image
              source={{ uri }}
              style={{ width: 340 * zoom, height: 480 * zoom, backgroundColor: colors.muted, borderRadius: 8 }}
              contentFit="contain"
            />
          </ScrollView>
        </ScrollView>
      </View>
    );
  }

  if (preview.renderer === "text" || preview.renderer === "markdown" || preview.renderer === "code") {
    return (
      <ScrollView style={styles.fill} contentContainerStyle={styles.textPad}>
        {preview.language && (
          <Text style={[styles.monoSmall, { color: colors.mutedForeground, marginBottom: 6 }]}>
            Język: {preview.language}
          </Text>
        )}
        <Text selectable style={[styles.codeText, { color: colors.text }]}>
          {preview.text ?? ""}
        </Text>
      </ScrollView>
    );
  }

  if (preview.renderer === "html") {
    return (
      <View style={styles.fill}>
        <View style={styles.toolbarRow}>
          <TouchableOpacity
            onPress={() => setShowSource(false)}
            style={[
              styles.toolBtn,
              {
                borderColor: colors.border,
                backgroundColor: !showSource ? colors.primary : colors.card,
              },
            ]}
          >
            <Text style={[styles.toolBtnText, { color: !showSource ? colors.primaryForeground : colors.text }]}>
              Izolowany tekst
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() => setShowSource(true)}
            style={[
              styles.toolBtn,
              {
                borderColor: colors.border,
                backgroundColor: showSource ? colors.primary : colors.card,
              },
            ]}
          >
            <Text style={[styles.toolBtnText, { color: showSource ? colors.primaryForeground : colors.text }]}>
              Źródło HTML
            </Text>
          </TouchableOpacity>
        </View>
        <ScrollView style={styles.fill} contentContainerStyle={styles.textPad}>
          <Text style={[styles.metaSmall, { color: colors.mutedForeground, marginBottom: 8 }]}>
            Aktywna zawartość (skrypty, zdarzenia, formularze, zasoby zewnętrzne) została usunięta.
          </Text>
          <Text selectable style={[showSource ? styles.codeText : styles.docParagraph, { color: colors.text }]}>
            {showSource ? (preview.text ?? "") : stripHtmlToReadableText(preview.sanitizedHtml ?? "")}
          </Text>
        </ScrollView>
      </View>
    );
  }

  if (preview.renderer === "spreadsheet" && preview.sheets && preview.sheets.length > 0) {
    const sheet = preview.sheets[Math.min(activeSheet, preview.sheets.length - 1)]!;
    const maxCols = sheet.rows.reduce((m, r) => Math.max(m, r.length), 0);
    return (
      <View style={styles.fill}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.sheetTabs} contentContainerStyle={styles.sheetTabsInner}>
          {preview.sheets.map((s, idx) => (
            <TouchableOpacity
              key={`${s.name}-${idx}`}
              onPress={() => setActiveSheet(idx)}
              style={[
                styles.toolBtn,
                {
                  borderColor: colors.border,
                  backgroundColor: idx === activeSheet ? colors.primary : colors.card,
                },
              ]}
            >
              <Text style={[styles.toolBtnText, { color: idx === activeSheet ? colors.primaryForeground : colors.text }]}>
                {s.name}
              </Text>
            </TouchableOpacity>
          ))}
        </ScrollView>
        <Text style={[styles.metaSmall, { color: colors.mutedForeground, paddingHorizontal: 14, paddingBottom: 6 }]}>
          {sheet.rows.length} z {sheet.totalRows} wierszy · Formuły i makra nie są wykonywane
        </Text>
        <ScrollView style={styles.fill} horizontal>
          <ScrollView contentContainerStyle={styles.tableWrap}>
            {sheet.rows.map((row, ri) => (
              <View
                key={ri}
                style={[
                  styles.tableRow,
                  {
                    borderBottomColor: colors.border,
                    backgroundColor: ri === 0 ? colors.muted : colors.background,
                  },
                ]}
              >
                {Array.from({ length: maxCols }, (_, ci) => (
                  <Text
                    key={ci}
                    numberOfLines={3}
                    style={[
                      styles.tableCell,
                      {
                        borderRightColor: colors.border,
                        color: colors.text,
                        fontWeight: ri === 0 ? "700" : "400",
                      },
                    ]}
                  >
                    {row[ci] ?? ""}
                  </Text>
                ))}
              </View>
            ))}
          </ScrollView>
        </ScrollView>
      </View>
    );
  }

  if (preview.renderer === "document" && preview.blocks) {
    return (
      <ScrollView style={styles.fill} contentContainerStyle={styles.docPad}>
        {preview.blocks.length === 0 ? (
          <Text style={[styles.metaSmall, { color: colors.mutedForeground }]}>Brak wyodrębnialnego tekstu.</Text>
        ) : (
          preview.blocks.map((block, idx) => {
            if (block.type === "heading") {
              return (
                <Text key={idx} style={[styles.docHeading, { color: colors.text }]}>
                  {block.text}
                </Text>
              );
            }
            if (block.type === "list_item") {
              return (
                <Text key={idx} style={[styles.docParagraph, { color: colors.text }]}>
                  • {block.text}
                </Text>
              );
            }
            if (block.type === "table" && block.rows) {
              return (
                <View key={idx} style={[styles.docTable, { borderColor: colors.border }]}>
                  {block.rows.map((r, ri) => (
                    <Text key={ri} style={[styles.metaSmall, { color: colors.text, padding: 4 }]}>
                      {r.join(" | ")}
                    </Text>
                  ))}
                </View>
              );
            }
            return (
              <Text key={idx} style={[styles.docParagraph, { color: colors.text }]}>
                {block.text}
              </Text>
            );
          })
        )}
      </ScrollView>
    );
  }

  if (preview.renderer === "slides" && preview.slides && preview.slides.length > 0) {
    const slide = preview.slides[Math.min(activeSlide, preview.slides.length - 1)]!;
    return (
      <View style={styles.fill}>
        <View style={styles.toolbarRow}>
          <TouchableOpacity
            disabled={activeSlide <= 0}
            onPress={() => setActiveSlide((s) => Math.max(0, s - 1))}
            style={[styles.toolBtn, { borderColor: colors.border, opacity: activeSlide <= 0 ? 0.4 : 1 }]}
          >
            <Feather name="chevron-left" size={16} color={colors.text} />
          </TouchableOpacity>
          <Text style={[styles.toolBtnText, { color: colors.text }]}>
            Slajd {activeSlide + 1} / {preview.slides.length}
          </Text>
          <TouchableOpacity
            disabled={activeSlide >= preview.slides.length - 1}
            onPress={() => setActiveSlide((s) => Math.min(preview.slides!.length - 1, s + 1))}
            style={[styles.toolBtn, { borderColor: colors.border, opacity: activeSlide >= preview.slides.length - 1 ? 0.4 : 1 }]}
          >
            <Feather name="chevron-right" size={16} color={colors.text} />
          </TouchableOpacity>
        </View>
        <ScrollView contentContainerStyle={styles.docPad}>
          <View style={[styles.slideCard, { borderColor: colors.border, backgroundColor: colors.card }]}>
            <Text style={[styles.docHeading, { color: colors.text }]}>{slide.title}</Text>
            {slide.blocks.map((b, bi) => (
              <Text key={bi} style={[styles.docParagraph, { color: colors.text }]}>
                • {b.text}
              </Text>
            ))}
          </View>
        </ScrollView>
      </View>
    );
  }

  if ((preview.renderer === "audio" || preview.renderer === "video") && preview.streamUrl) {
    const mediaSrc = resolveApiUrl(preview.streamUrl);
    if (Platform.OS === "web") {
      return (
        <View style={styles.center}>
          {mediaError ? (
            <>
              <Feather name="alert-triangle" size={30} color={colors.destructive} />
              <Text style={[styles.stateTitle, { color: colors.text }]}>Nieobsługiwany kodek</Text>
              <Text style={[styles.stateBody, { color: colors.mutedForeground }]}>{mediaError}</Text>
              <TouchableOpacity
                onPress={onDownload}
                style={[styles.primaryBtn, { backgroundColor: colors.primary }]}
              >
                <Feather name="download" size={16} color={colors.primaryForeground} />
                <Text style={[styles.primaryBtnText, { color: colors.primaryForeground }]}>Pobierz oryginał</Text>
              </TouchableOpacity>
            </>
          ) : preview.renderer === "audio" ? (
            React.createElement("audio", {
              controls: true,
              preload: "metadata",
              src: mediaSrc,
              style: { width: "100%", maxWidth: 420 },
              onError: () => setMediaError("Przeglądarka nie obsługuje kodeka tego pliku audio. Pobierz oryginał."),
            })
          ) : (
            React.createElement("video", {
              controls: true,
              preload: "metadata",
              src: mediaSrc,
              style: { width: "100%", maxHeight: 420, backgroundColor: "#000", borderRadius: 8 },
              onError: () => setMediaError("Przeglądarka nie obsługuje kodeka tego pliku wideo. Pobierz oryginał."),
            })
          )}
          <Text style={[styles.metaSmall, { color: colors.mutedForeground }]}>
            Autoryzowany dostęp zakresowy (HTTP Range) · {preview.verifiedContentType}
          </Text>
        </View>
      );
    }
    return (
      <View style={styles.center}>
        <Feather name={preview.renderer === "audio" ? "volume-2" : "film"} size={36} color={colors.primary} />
        <Text style={[styles.stateTitle, { color: colors.text }]}>{preview.fileName}</Text>
        <Text style={[styles.stateBody, { color: colors.mutedForeground }]}>
          Plik multimedialny ({preview.verifiedContentType}) gotowy do odtworzenia lokalnie z autoryzowanego pobrania.
        </Text>
        <TouchableOpacity
          onPress={onDownload}
          disabled={downloading}
          style={[styles.primaryBtn, { backgroundColor: colors.primary }]}
        >
          <Feather name="download" size={16} color={colors.primaryForeground} />
          <Text style={[styles.primaryBtnText, { color: colors.primaryForeground }]}>
            Pobierz i otwórz ({formatBytes(preview.size)})
          </Text>
        </TouchableOpacity>
      </View>
    );
  }

  return null;
}

export function DocumentPreviewModal({
  recordId,
  groups,
  activeVersion,
  onSelectVersion,
  onClose,
  onDownload,
  downloadingId,
  onOpenFormatMatrix,
  onExtractFields,
}: {
  recordId: number;
  groups: AttachmentGroup[];
  activeVersion: DocumentVersion | null;
  onSelectVersion: (v: DocumentVersion) => void;
  onClose: () => void;
  onDownload: (v: DocumentVersion) => void;
  downloadingId: string | null;
  onOpenFormatMatrix: () => void;
  onExtractFields?: () => void;
}) {
  const colors = useColors();
  const visible = !!activeVersion;
  const groupIdx = useMemo(
    () => (activeVersion ? groups.findIndex((g) => g.attachmentId === activeVersion.attachmentId) : -1),
    [activeVersion, groups],
  );
  const activeGroup = groupIdx >= 0 ? groups[groupIdx] : null;

  const previewQuery = useGetDocumentPreview(recordId, activeVersion?.id ?? "", {
    query: {
      enabled: visible && recordId > 0 && !!activeVersion?.id,
      queryKey: getGetDocumentPreviewQueryKey(recordId, activeVersion?.id ?? ""),
      staleTime: 60_000,
      retry: false,
    },
  });

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={[styles.screen, { backgroundColor: colors.background }]} testID="modal-document-preview">
        <View style={[styles.topBar, { borderBottomColor: colors.border, backgroundColor: colors.card }]}>
          <View style={styles.topMeta}>
            <Text numberOfLines={1} style={[styles.topTitle, { color: colors.text }]}>
              {activeVersion?.fileName ?? "Podgląd"}
            </Text>
            {activeVersion && (
              <Text style={[styles.metaSmall, { color: colors.mutedForeground }]}>
                v{activeVersion.version} · {formatBytes(activeVersion.size)} · {previewQuery.data?.verifiedContentType ?? activeVersion.contentType}
              </Text>
            )}
          </View>
          <TouchableOpacity onPress={onOpenFormatMatrix} accessibilityRole="button" style={styles.iconBtn}>
            <Feather name="info" size={18} color={colors.text} />
          </TouchableOpacity>
          {activeVersion && (
            <TouchableOpacity
              onPress={() => onDownload(activeVersion)}
              disabled={downloadingId === activeVersion.id}
              accessibilityRole="button"
              style={styles.iconBtn}
            >
              <Feather name="download" size={18} color={colors.primary} />
            </TouchableOpacity>
          )}
          {activeVersion && onExtractFields && (
            <TouchableOpacity
              onPress={onExtractFields}
              accessibilityRole="button"
              accessibilityLabel="Wyodrębnij pola z dokumentu"
              testID="preview-extract-fields"
              style={styles.iconBtn}
            >
              <Feather name="zap" size={18} color={colors.primary} />
            </TouchableOpacity>
          )}
          <TouchableOpacity onPress={onClose} accessibilityRole="button" style={styles.iconBtn}>
            <Feather name="x" size={20} color={colors.text} />
          </TouchableOpacity>
        </View>

        {(groups.length > 1 || (activeGroup && activeGroup.versions.length > 1)) && (
          <View style={[styles.navBar, { borderBottomColor: colors.border, backgroundColor: colors.card }]}>
            {groups.length > 1 && (
              <View style={styles.navCluster}>
                <TouchableOpacity
                  disabled={groupIdx <= 0}
                  onPress={() => { if (groupIdx > 0) onSelectVersion(groups[groupIdx - 1]!.latest); }}
                  style={[styles.toolBtn, { borderColor: colors.border, opacity: groupIdx <= 0 ? 0.4 : 1 }]}
                >
                  <Feather name="chevron-left" size={15} color={colors.text} />
                </TouchableOpacity>
                <Text style={[styles.metaSmall, { color: colors.mutedForeground }]}>
                  Plik {groupIdx + 1}/{groups.length}
                </Text>
                <TouchableOpacity
                  disabled={groupIdx < 0 || groupIdx >= groups.length - 1}
                  onPress={() => { if (groupIdx >= 0 && groupIdx < groups.length - 1) onSelectVersion(groups[groupIdx + 1]!.latest); }}
                  style={[styles.toolBtn, { borderColor: colors.border, opacity: groupIdx >= groups.length - 1 ? 0.4 : 1 }]}
                >
                  <Feather name="chevron-right" size={15} color={colors.text} />
                </TouchableOpacity>
              </View>
            )}
            {activeGroup && activeGroup.versions.length > 1 && activeVersion && (
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.navCluster}>
                {activeGroup.versions.map((v) => (
                  <TouchableOpacity
                    key={v.id}
                    onPress={() => onSelectVersion(v)}
                    style={[
                      styles.toolBtn,
                      {
                        borderColor: colors.border,
                        backgroundColor: v.id === activeVersion.id ? colors.primary : colors.background,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.toolBtnText,
                        { color: v.id === activeVersion.id ? colors.primaryForeground : colors.text },
                      ]}
                    >
                      v{v.version}
                    </Text>
                  </TouchableOpacity>
                ))}
              </ScrollView>
            )}
          </View>
        )}

        {previewQuery.data && previewQuery.data.warnings.length > 0 && (
          <View style={[styles.warningBar, { borderBottomColor: colors.border, backgroundColor: colors.muted }]}>
            {previewQuery.data.warnings.map((w, i) => (
              <Text key={i} style={[styles.metaSmall, { color: colors.text }]}>
                {w}
              </Text>
            ))}
          </View>
        )}

        <View style={styles.fill}>
          {previewQuery.isLoading ? (
            <View style={styles.center}>
              <ActivityIndicator color={colors.primary} />
              <Text style={[styles.metaSmall, { color: colors.mutedForeground }]}>Przygotowywanie podglądu...</Text>
            </View>
          ) : previewQuery.isError ? (
            <View style={styles.center}>
              <Feather name="alert-circle" size={30} color={colors.destructive} />
              <Text style={[styles.stateBody, { color: colors.destructive }]}>
                Nie udało się wczytać podglądu pliku.
              </Text>
              <TouchableOpacity
                onPress={() => void previewQuery.refetch()}
                style={[styles.toolBtn, { borderColor: colors.border }]}
              >
                <Text style={[styles.toolBtnText, { color: colors.primary }]}>Spróbuj ponownie</Text>
              </TouchableOpacity>
            </View>
          ) : previewQuery.data && activeVersion ? (
            <MobilePreviewContent
              preview={previewQuery.data}
              onDownload={() => onDownload(activeVersion)}
              downloading={downloadingId === activeVersion.id}
            />
          ) : null}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, paddingTop: Platform.OS === "ios" ? 48 : 16 },
  fill: { flex: 1 },
  topBar: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 14, paddingVertical: 10, borderBottomWidth: 1 },
  topMeta: { flex: 1, minWidth: 0 },
  topTitle: { fontSize: 16, fontWeight: "700" },
  iconBtn: { padding: 8 },
  navBar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, paddingHorizontal: 14, paddingVertical: 8, borderBottomWidth: 1 },
  navCluster: { flexDirection: "row", alignItems: "center", gap: 6 },
  warningBar: { paddingHorizontal: 14, paddingVertical: 8, borderBottomWidth: 1, gap: 4 },
  toolbarRow: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, padding: 10 },
  toolBtn: { borderWidth: 1, borderRadius: 6, paddingHorizontal: 10, paddingVertical: 6, flexDirection: "row", alignItems: "center", gap: 4 },
  toolBtnText: { fontSize: 12, fontWeight: "600" },
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 12 },
  stateTitle: { fontSize: 16, fontWeight: "700", textAlign: "center" },
  stateBody: { fontSize: 13, lineHeight: 19, textAlign: "center" },
  primaryBtn: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 16, paddingVertical: 10, borderRadius: 8 },
  primaryBtnText: { fontSize: 13, fontWeight: "600" },
  imageStage: { flexGrow: 1, alignItems: "center", justifyContent: "center", padding: 12 },
  textPad: { padding: 14 },
  codeText: { fontFamily: Platform.select({ ios: "Menlo", android: "monospace", default: "monospace" }), fontSize: 12, lineHeight: 18 },
  docPad: { padding: 16, gap: 10 },
  docHeading: { fontSize: 18, fontWeight: "700", marginTop: 4 },
  docParagraph: { fontSize: 14, lineHeight: 21 },
  docTable: { borderWidth: 1, borderRadius: 6, padding: 6 },
  slideCard: { borderWidth: 1, borderRadius: 10, padding: 16, gap: 10 },
  sheetTabs: { maxHeight: 46 },
  sheetTabsInner: { paddingHorizontal: 14, paddingVertical: 8, gap: 6, alignItems: "center" },
  tableWrap: { paddingHorizontal: 14, paddingBottom: 20 },
  tableRow: { flexDirection: "row", borderBottomWidth: 1 },
  tableCell: { width: 130, padding: 8, fontSize: 12, borderRightWidth: 1 },
  matrixList: { padding: 14, gap: 10, paddingBottom: 32 },
  matrixCard: { borderWidth: 1, borderRadius: 8, padding: 12, gap: 4 },
  matrixRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  matrixLabel: { fontSize: 14, fontWeight: "700", flex: 1 },
  badge: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 8, paddingVertical: 2 },
  badgeText: { fontSize: 10, fontWeight: "600" },
  metaSmall: { fontSize: 12, lineHeight: 17 },
  monoSmall: { fontFamily: Platform.select({ ios: "Menlo", android: "monospace", default: "monospace" }), fontSize: 11 },
});
