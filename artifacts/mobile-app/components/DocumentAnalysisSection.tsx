import * as Crypto from "expo-crypto";
import {
  getGetDocumentAnalysisQueryKey,
  getListDocumentAnalysesQueryKey,
  useCreateDocumentAnalysis,
  useGetDocumentAnalysis,
  useListDocumentAnalyses,
  useRetryDocumentAnalysis,
  useSaveDocumentAnalysis,
  type DocumentAnalysisInputAnalysisType,
  type DocumentAnalysisSummary,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { useAuth } from "@clerk/expo";
import React, { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Text, TextInput, TouchableOpacity, View } from "react-native";
import { useColors } from "@/hooks/useColors";
import { useWorkspace } from "@/lib/WorkspaceProvider";
import { apiMessage } from "@/lib/cases";

export type AnalysisSourceOption = { recordId: number; title: string };

const types: Array<{ value: DocumentAnalysisInputAnalysisType; label: string }> = [
  { value: "summary", label: "Streszczenie" },
  { value: "compare", label: "Porównanie" },
  { value: "question", label: "Pytanie" },
  { value: "synthesis", label: "Synteza" },
];
const statuses: Record<DocumentAnalysisSummary["status"], string> = {
  pending: "Oczekuje",
  processing: "W trakcie",
  completed: "Zakończono",
  retry_needed: "Przerwano",
};

export function DocumentAnalysisSection({
  sources,
  caseId,
  canWrite,
}: {
  sources: AnalysisSourceOption[];
  caseId?: number;
  canWrite: boolean;
}) {
  const colors = useColors();
  const router = useRouter();
  const client = useQueryClient();
  const { userId } = useAuth();
  const { workspaceId } = useWorkspace();
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [analysisType, setAnalysisType] = useState<DocumentAnalysisInputAnalysisType>("summary");
  const [question, setQuestion] = useState("");
  const [saveTitle, setSaveTitle] = useState("Ustalenia z analizy dokumentów");
  const [jobId, setJobId] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const sourceKey = useMemo(() => sources.map((source) => `${source.recordId}:${source.title}`).join("|"), [sources]);
  const params = caseId ? { caseId, limit: 20 } : { recordId: sources[0]?.recordId, limit: 20 };
  const historyKey = getListDocumentAnalysesQueryKey(params);
  const history = useListDocumentAnalyses(params, {
    query: {
      enabled: sources.length > 0,
      queryKey: [...historyKey, userId ?? "anonymous", workspaceId ?? 0],
      refetchInterval: (query) => query.state.data?.some((item) => item.status === "pending" || item.status === "processing") ? 2000 : false,
    },
  });
  const activeJobId = jobId || history.data?.[0]?.id || "";
  const detail = useGetDocumentAnalysis(activeJobId, {
    query: {
      enabled: !!activeJobId,
      queryKey: [...getGetDocumentAnalysisQueryKey(activeJobId), userId ?? "anonymous", workspaceId ?? 0],
      refetchInterval: (query) => query.state.data?.status === "pending" || query.state.data?.status === "processing" ? 1200 : false,
      retry: false,
    },
  });
  const create = useCreateDocumentAnalysis();
  const retry = useRetryDocumentAnalysis();
  const save = useSaveDocumentAnalysis();
  const busy = detail.data?.status === "pending" || detail.data?.status === "processing";
  const card = { borderWidth: 1 as const, borderColor: colors.border, backgroundColor: colors.card, borderRadius: 10, padding: 14, gap: 12 };
  const action = (label: string, onPress: () => void, disabled = false, primary = false) => (
    <TouchableOpacity accessibilityRole="button" onPress={onPress} disabled={disabled}
      style={{ minHeight: 44, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 7, borderWidth: 1, borderColor: primary ? colors.primary : colors.border, backgroundColor: primary ? colors.primary : colors.background, justifyContent: "center", alignItems: "center", opacity: disabled ? 0.55 : 1 }}>
      <Text style={{ color: primary ? colors.background : colors.primary, fontWeight: "600", textAlign: "center" }}>{label}</Text>
    </TouchableOpacity>
  );

  useEffect(() => {
    setSelectedIds(sources.slice(0, 5).map((source) => source.recordId));
    setJobId("");
    setError("");
  }, [sourceKey]);

  const start = async () => {
    setError("");
    if (!selectedIds.length) return setError("Wybierz co najmniej jeden rekord.");
    if (analysisType === "compare" && selectedIds.length < 2) return setError("Porównanie wymaga dwóch źródeł.");
    if (analysisType === "question" && !question.trim()) return setError("Wpisz pytanie do źródeł.");
    try {
      const created = await create.mutateAsync({ data: {
        idempotencyKey: Crypto.randomUUID(),
        analysisType,
        sourceRecordIds: selectedIds,
        ...(caseId ? { caseId } : {}),
        ...(question.trim() ? { question: question.trim() } : {}),
      } });
      setJobId(created.id);
      await client.invalidateQueries({ queryKey: getListDocumentAnalysesQueryKey() });
    } catch (cause) {
      setError(apiMessage(cause));
    }
  };

  const retryJob = async () => {
    if (!activeJobId) return;
    setError("");
    try {
      await retry.mutateAsync({ jobId: activeJobId });
      await client.invalidateQueries({ queryKey: getGetDocumentAnalysisQueryKey(activeJobId) });
    } catch (cause) {
      setError(apiMessage(cause));
    }
  };

  const saveResult = async (kind: "record" | "case_note") => {
    if (!detail.data?.result) return;
    setSaving(true);
    setError("");
    try {
      const saved = await save.mutateAsync({
        jobId: detail.data.id,
        data: { kind, title: kind === "record" ? saveTitle.trim() : "" },
      });
      await client.invalidateQueries({ queryKey: getGetDocumentAnalysisQueryKey(detail.data.id) });
      await client.invalidateQueries({ queryKey: getListDocumentAnalysesQueryKey() });
      setError(saved.recordId
        ? `Utworzono nowy rekord #${saved.recordId}.`
        : "Dodano nowy wpis do dyskusji. Dotychczasowe notatki pozostały bez zmian.");
    } catch (cause) {
      setError(apiMessage(cause));
    } finally {
      setSaving(false);
    }
  };

  if (!sources.length) return null;
  const result = detail.data?.result;
  const citedTitle = (recordId: number) => detail.data?.sources.find((source) => source.recordId === recordId)?.title ?? "Źródło";

  return (
    <View style={card} testID="document-analysis-section">
      <Text accessibilityRole="header" style={{ color: colors.text, fontSize: 17, fontWeight: "700" }}>Analiza dokumentów</Text>
      <Text style={{ color: colors.mutedForeground, lineHeight: 20 }}>
        Analizujemy zapisany tekst rekordu oraz tekst PDF, jeśli jest dostępny. Załączniki są przypinane do wersji; wynik wymaga weryfikacji.
      </Text>
      <Text style={{ color: colors.text, fontWeight: "600" }}>Wybierz do 5 źródeł</Text>
      {sources.map((source) => {
        const checked = selectedIds.includes(source.recordId);
        return (
          <TouchableOpacity
            key={source.recordId}
            accessibilityRole="checkbox"
            accessibilityState={{ checked, disabled: !checked && selectedIds.length >= 5 }}
            onPress={() => setSelectedIds((current) => checked
              ? current.filter((record) => record !== source.recordId)
              : current.length < 5 ? [...current, source.recordId] : current)}
            style={{ minHeight: 44, flexDirection: "row", alignItems: "center", gap: 10 }}
          >
            <Text style={{ color: checked ? colors.primary : colors.mutedForeground, fontSize: 20 }}>{checked ? "☑" : "□"}</Text>
            <Text numberOfLines={1} style={{ color: colors.text, flex: 1 }}>{source.title}</Text>
          </TouchableOpacity>
        );
      })}
      <Text style={{ color: colors.text, fontWeight: "600" }}>Rodzaj analizy</Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {types.map((type) => action(type.label, () => setAnalysisType(type.value), false, analysisType === type.value))}
      </View>
      <TextInput
        value={question}
        onChangeText={setQuestion}
        maxLength={2000}
        multiline
        accessibilityLabel="Pytanie lub dodatkowy kierunek analizy"
        placeholder="Opcjonalnie: czego szukać w wybranych tekstach?"
        placeholderTextColor={colors.mutedForeground}
        style={{ color: colors.text, backgroundColor: colors.background, borderColor: colors.border, borderWidth: 1, borderRadius: 7, padding: 10, minHeight: 48, textAlignVertical: "top" }}
      />
      {action(create.isPending ? "Uruchamianie…" : "Uruchom analizę", () => void start(), create.isPending || selectedIds.length === 0, true)}
      {history.isError && <Text accessibilityRole="alert" style={{ color: colors.destructive }}>Nie udało się pobrać historii analiz.</Text>}
      {!!history.data?.length && <>
        <Text style={{ color: colors.text, fontWeight: "600" }}>Historia analiz</Text>
        <View style={{ gap: 7 }}>
          {history.data.map((job) => action(
            `${types.find((type) => type.value === job.analysisType)?.label ?? job.analysisType} · ${statuses[job.status]}`,
            () => setJobId(job.id),
            false,
            activeJobId === job.id,
          ))}
        </View>
      </>}
      {detail.isLoading && !!activeJobId && <ActivityIndicator color={colors.primary} />}
      {detail.isError && !!activeJobId && (
        <Text accessibilityRole="alert" style={{ color: colors.destructive }}>
          Wynik jest niedostępny. Dostęp do co najmniej jednego źródła mógł zostać odebrany.
        </Text>
      )}
      {detail.data && (
        <View style={{ gap: 10, borderTopWidth: 1, borderColor: colors.border, paddingTop: 12 }} accessibilityLiveRegion="polite">
          <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
            <Text style={{ color: colors.text, fontWeight: "700" }}>
              {types.find((type) => type.value === detail.data!.analysisType)?.label} · {statuses[detail.data.status]}
            </Text>
            {busy && <ActivityIndicator color={colors.primary} />}
            {detail.data.status === "retry_needed" && detail.data.attemptCount < detail.data.maxAttempts &&
              action(retry.isPending ? "Ponawianie…" : "Ponów", () => void retryJob(), retry.isPending)}
          </View>
          {detail.data.stale && (
            <Text accessibilityRole="alert" style={{ color: colors.destructive }}>
              Źródło zmieniło się albo wskazana wersja nie jest już najnowsza. Wynik dotyczy zachowanych wersji.
            </Text>
          )}
          {detail.data.sourceUnavailable && (
            <Text accessibilityRole="alert" style={{ color: colors.destructive }}>
              Przypięty plik źródłowy nie jest już dostępny. Wynik został ukryty; uruchom nową analizę na dostępnych źródłach.
            </Text>
          )}
          <Text style={{ color: colors.mutedForeground, fontWeight: "600" }}>Źródła i wersje</Text>
          {detail.data.sources.map((source) => (
            <TouchableOpacity
              key={source.recordId}
              accessibilityRole="link"
              onPress={() => router.push({ pathname: "/records/[id]", params: { id: String(source.recordId) } })}
            >
              <Text style={{ color: colors.primary, lineHeight: 20 }}>
                {source.title} · rekord v{source.recordVersion}
                {source.documentVersion === null ? " · bez załącznika" : ` · dokument v${source.documentVersion}${source.fileName ? ` · ${source.fileName}` : ""}`}
                {source.truncated ? " · tekst skrócony" : ""}
                {source.stale ? " · nieaktualne" : ""}
              </Text>
            </TouchableOpacity>
          ))}
          {detail.data.status === "retry_needed" && !!detail.data.errorMessage &&
            <Text accessibilityRole="alert" style={{ color: colors.destructive }}>{detail.data.errorMessage}</Text>}
          {result && <>
            {result.facts.length > 0 && <View style={{ gap: 8 }}>
              <Text style={{ color: colors.text, fontWeight: "700" }}>Fakty</Text>
              {result.facts.map((finding, index) => <View key={index} style={{ borderColor: colors.border, borderWidth: 1, borderRadius: 7, padding: 9, gap: 6 }}>
                <Text style={{ color: colors.text, lineHeight: 21 }}>{finding.text}</Text>
                {finding.citations.map((citation, citationIndex) => (
                  <TouchableOpacity key={citationIndex} accessibilityRole="link"
                    onPress={() => router.push({ pathname: "/records/[id]", params: { id: String(citation.sourceRecordId) } })}>
                    <Text selectable style={{ color: colors.mutedForeground, lineHeight: 19 }}>
                      {citedTitle(citation.sourceRecordId)} · „{citation.quote}”
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>)}
            </View>}
            {result.discrepancies.length > 0 && <View style={{ gap: 8 }}>
              <Text style={{ color: colors.text, fontWeight: "700" }}>Rozbieżności</Text>
              {result.discrepancies.map((finding, index) => <View key={index} style={{ borderColor: colors.border, borderWidth: 1, borderRadius: 7, padding: 9, gap: 6 }}>
                <Text style={{ color: colors.text, lineHeight: 21 }}>{finding.text}</Text>
                {finding.citations.map((citation, citationIndex) => (
                  <TouchableOpacity
                    key={citationIndex}
                    accessibilityRole="link"
                    onPress={() => router.push({ pathname: "/records/[id]", params: { id: String(citation.sourceRecordId) } })}
                  >
                    <Text selectable style={{ color: colors.mutedForeground, lineHeight: 19 }}>
                      {citedTitle(citation.sourceRecordId)} · „{citation.quote}”
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>)}
            </View>}
            {result.missingData.length > 0 && <View style={{ gap: 5 }}>
              <Text style={{ color: colors.text, fontWeight: "700" }}>Brakujące dane</Text>
              {result.missingData.map((item, index) => <Text key={index} style={{ color: colors.mutedForeground }}>• {item}</Text>)}
            </View>}
            {!!result.answer && <Text selectable style={{ color: colors.text, lineHeight: 22 }}>{result.answer}</Text>}
            {canWrite && (
              <View style={{ gap: 8, borderTopWidth: 1, borderColor: colors.border, paddingTop: 10 }}>
                {detail.data.savedRecordId || detail.data.savedCommentId
                  ? <Text style={{ color: colors.mutedForeground }}>Wynik został już świadomie zapisany.</Text>
                  : <>
                    <TextInput value={saveTitle} onChangeText={setSaveTitle} maxLength={200}
                      accessibilityLabel="Tytuł nowego rekordu z analizą"
                      style={{ color: colors.text, backgroundColor: colors.background, borderColor: colors.border, borderWidth: 1, borderRadius: 7, padding: 10, minHeight: 44 }} />
                    {action(saving ? "Zapisywanie…" : "Zapisz jako nowy rekord", () => void saveResult("record"), saving || !saveTitle.trim())}
                    {caseId && action(saving ? "Zapisywanie…" : "Dopisz nową notatkę do sprawy", () => void saveResult("case_note"), saving)}
                  </>}
              </View>
            )}
          </>}
        </View>
      )}
      {!!error && <Text accessibilityRole="alert" style={{ color: error.startsWith("Utworzono") || error.startsWith("Dodano") ? colors.primary : colors.destructive }}>{error}</Text>}
    </View>
  );
}
