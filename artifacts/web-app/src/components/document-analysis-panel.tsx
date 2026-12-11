import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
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
import {
  AlertTriangle,
  BookOpenText,
  Check,
  Clock3,
  FileSearch,
  Loader2,
  RefreshCw,
  Save,
  Sparkles,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { useWorkspace } from "@/lib/workspace-context";
import { Link } from "wouter";

export type AnalysisSourceOption = { recordId: number; title: string };

const analysisLabels: Record<DocumentAnalysisInputAnalysisType, string> = {
  summary: "Streszczenie",
  compare: "Porównanie",
  question: "Odpowiedź na pytanie",
  synthesis: "Synteza ustaleń",
};

const statusLabels: Record<DocumentAnalysisSummary["status"], string> = {
  pending: "Oczekuje",
  processing: "W trakcie",
  completed: "Zakończono",
  retry_needed: "Przerwano",
};

function errorMessage(error: unknown, fallback: string) {
  const data = (error as { data?: { error?: string } } | null)?.data;
  return data?.error ?? (error instanceof Error ? error.message : fallback);
}

export function DocumentAnalysisPanel({
  sources,
  caseId,
  canWrite,
}: {
  sources: AnalysisSourceOption[];
  caseId?: number;
  canWrite: boolean;
}) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const { accountId, selectedId } = useWorkspace();
  const sourcesKey = useMemo(
    () => sources.map((source) => `${source.recordId}:${source.title}`).join("|"),
    [sources],
  );
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [analysisType, setAnalysisType] = useState<DocumentAnalysisInputAnalysisType>("summary");
  const [question, setQuestion] = useState("");
  const [saveTitle, setSaveTitle] = useState("Ustalenia z analizy dokumentów");
  const [jobId, setJobId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pendingSave, setPendingSave] = useState(false);
  const requestScope = caseId ? { caseId } : { recordId: sources[0]?.recordId };
  const historyKey = getListDocumentAnalysesQueryKey({ ...requestScope, limit: 20 });

  useEffect(() => {
    setSelectedIds(sources.slice(0, 5).map((source) => source.recordId));
    setJobId("");
    setError(null);
  }, [sourcesKey]);

  const history = useListDocumentAnalyses(
    { ...requestScope, limit: 20 },
    {
      query: {
        enabled: sources.length > 0,
        queryKey: [...historyKey, accountId ?? "anonymous", selectedId ?? 0],
        refetchInterval: (query) =>
          query.state.data?.some((item) => item.status === "pending" || item.status === "processing")
            ? 2000
            : false,
      },
    },
  );
  const currentJobId = jobId || history.data?.[0]?.id || "";
  const detail = useGetDocumentAnalysis(currentJobId, {
    query: {
      enabled: !!currentJobId,
      queryKey: [...getGetDocumentAnalysisQueryKey(currentJobId), accountId ?? "anonymous", selectedId ?? 0],
      refetchInterval: (query) =>
        query.state.data?.status === "pending" || query.state.data?.status === "processing"
          ? 1200
          : false,
      retry: false,
    },
  });
  const create = useCreateDocumentAnalysis();
  const retry = useRetryDocumentAnalysis();
  const save = useSaveDocumentAnalysis();
  const active = detail.data?.status === "pending" || detail.data?.status === "processing";

  const toggleSource = (recordId: number, checked: boolean) => {
    setSelectedIds((current) => {
      if (checked) {
        if (current.includes(recordId) || current.length >= 5) return current;
        return [...current, recordId];
      }
      return current.filter((item) => item !== recordId);
    });
  };

  const start = async () => {
    if (!selectedIds.length) return setError("Wybierz co najmniej jeden rekord.");
    if (analysisType === "compare" && selectedIds.length < 2) {
      return setError("Porównanie wymaga co najmniej dwóch rekordów.");
    }
    if (analysisType === "question" && !question.trim()) {
      return setError("Wpisz pytanie do wybranych źródeł.");
    }
    setError(null);
    try {
      const job = await create.mutateAsync({
        data: {
          idempotencyKey: crypto.randomUUID(),
          analysisType,
          sourceRecordIds: selectedIds,
          ...(caseId ? { caseId } : {}),
          ...(question.trim() ? { question: question.trim() } : {}),
        },
      });
      setJobId(job.id);
      await queryClient.invalidateQueries({ queryKey: getListDocumentAnalysesQueryKey() });
    } catch (cause) {
      setError(errorMessage(cause, "Nie udało się rozpocząć analizy."));
    }
  };

  const retryJob = async () => {
    if (!currentJobId) return;
    setError(null);
    try {
      await retry.mutateAsync({ jobId: currentJobId });
      await queryClient.invalidateQueries({ queryKey: getGetDocumentAnalysisQueryKey(currentJobId) });
    } catch (cause) {
      setError(errorMessage(cause, "Nie udało się ponowić analizy."));
    }
  };

  const saveResult = async (kind: "record" | "case_note") => {
    if (!detail.data || !detail.data.result) return;
    setPendingSave(true);
    setError(null);
    try {
      const saved = await save.mutateAsync({
        jobId: detail.data.id,
        data: {
          kind,
          title: kind === "record" ? saveTitle.trim() : "",
        },
      });
      await queryClient.invalidateQueries({ queryKey: getGetDocumentAnalysisQueryKey(detail.data.id) });
      await queryClient.invalidateQueries({ queryKey: getListDocumentAnalysesQueryKey() });
      toast({
        title: kind === "record" ? "Utworzono nowy rekord" : "Dodano notatkę do sprawy",
        description: saved.recordId ? `Rekord #${saved.recordId} zawiera kopię wyniku ze źródłami.` : "Wynik dodano jako nowy wpis; wcześniejsze notatki pozostały bez zmian.",
      });
    } catch (cause) {
      setError(errorMessage(cause, "Nie udało się zapisać wyniku."));
    } finally {
      setPendingSave(false);
    }
  };

  if (!sources.length) return null;
  const result = detail.data?.result;
  const selectedSources = detail.data?.sources ?? [];
  const selectedCount = selectedIds.length;

  return (
    <Card data-testid="document-analysis-panel" className="overflow-hidden border-[#c9d6d0] bg-[#fbfaf6] shadow-[0_8px_26px_-22px_rgba(23,57,49,0.5)]">
      <style>{`
        .dark [data-testid="document-analysis-panel"] [class*="bg-[#"],
        .dark [data-testid="document-analysis-panel"] [class*="bg-white/"] {
          background-color: #21332c !important;
        }
        .dark [data-testid="document-analysis-panel"] [class*="bg-[#e"],
        .dark [data-testid="document-analysis-panel"] [class*="bg-[#d"],
        .dark [data-testid="document-analysis-panel"] [class*="bg-[#f"] {
          background-color: #2a4037 !important;
        }
        .dark [data-testid="document-analysis-panel"] [class*="bg-[#fcf"],
        .dark [data-testid="document-analysis-panel"] [class*="bg-[#f7e"],
        .dark [data-testid="document-analysis-panel"] [class*="bg-[#f9e"] {
          background-color: #46352d !important;
        }
        .dark [data-testid="document-analysis-panel"] [class*="text-[#"] {
          color: #d8e5dc !important;
        }
        .dark [data-testid="document-analysis-panel"] [class*="text-[#7d"],
        .dark [data-testid="document-analysis-panel"] [class*="text-[#80"],
        .dark [data-testid="document-analysis-panel"] [class*="text-[#8a"],
        .dark [data-testid="document-analysis-panel"] [class*="text-[#a6"],
        .dark [data-testid="document-analysis-panel"] [class*="text-[#715"],
        .dark [data-testid="document-analysis-panel"] [class*="text-[#806"],
        .dark [data-testid="document-analysis-panel"] [class*="text-[#8b"] {
          color: #e2ae8d !important;
        }
        .dark [data-testid="document-analysis-panel"] [class*="border-[#"],
        .dark [data-testid="document-analysis-panel"] [class*="decoration-[#"] {
          border-color: #465d51 !important;
          text-decoration-color: #718e7e !important;
        }
        .dark [data-testid="document-analysis-panel"] [class*="hover:bg-[#"]:hover {
          background-color: #344d40 !important;
        }
        .dark [data-testid="document-analysis-panel"] [class*="hover:text-[#"]:hover {
          color: #f0f4ec !important;
        }
      `}</style>
      <CardHeader className="relative overflow-hidden border-b border-[#dce4df] bg-[#edf3ef] px-5 py-5 sm:px-6">
        <div className="absolute -right-8 -top-12 h-36 w-36 rounded-full border border-[#b8cbc2]/60" aria-hidden="true" />
        <div className="absolute -right-2 -top-6 h-24 w-24 rounded-full border border-[#b8cbc2]/50" aria-hidden="true" />
        <div className="relative flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <span className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#174b40] text-[#f4eee0] shadow-sm">
              <FileSearch className="h-5 w-5" aria-hidden="true" />
            </span>
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-semibold tracking-tight text-[#173b34]">Analiza dokumentów</h2>
                <span className="inline-flex items-center gap-1 rounded-full border border-[#b8cbc2] bg-[#f8fbf8] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.12em] text-[#315d51]">
                  <span className="h-1.5 w-1.5 rounded-full bg-[#3d7966]" />
                  Praca na źródłach
                </span>
              </div>
              <p className="max-w-2xl text-xs leading-relaxed text-[#52675f]">
                Analizujemy zapisany tekst rekordu i tekst załącznika, jeśli jest dostępny. Każdy wynik pozostaje przypięty do konkretnych wersji — sprawdź cytaty przed zapisem.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 rounded-lg border border-[#cad8d1] bg-[#f8fbf8] px-3 py-2 text-xs text-[#456057]">
            <BookOpenText className="h-4 w-4 text-[#477261]" aria-hidden="true" />
            <span className="font-medium">Dowody przed wnioskami</span>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-5 p-4 sm:p-6">
        <section className="rounded-xl border border-[#dce4df] bg-white/75 p-4 sm:p-5">
          <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
            <div>
              <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-[#6b8178]">01 / Zakres</p>
              <h3 className="mt-1 text-sm font-semibold text-[#213f37]">Wybierz materiały do analizy</h3>
            </div>
            <span className="rounded-md bg-[#eaf1ed] px-2.5 py-1 font-mono text-xs font-medium tabular-nums text-[#315d51]" aria-live="polite">
              {selectedCount} <span className="font-sans text-[#71847d]">/ 5 źródeł</span>
            </span>
          </div>
          <fieldset className="space-y-2">
            <legend className="sr-only">Wybierz od 1 do 5 źródeł</legend>
            <div className="max-h-52 space-y-1.5 overflow-auto rounded-lg border border-[#dce4df] bg-[#f8faf8] p-2">
              {sources.map((source, index) => {
                const isSelected = selectedIds.includes(source.recordId);
                const isLimitReached = !isSelected && selectedCount >= 5;
                return (
                  <label
                    key={source.recordId}
                    className={`group flex cursor-pointer items-center gap-3 rounded-md border px-3 py-2.5 text-sm transition-colors duration-150 ${
                      isSelected
                        ? "border-[#9cb9ac] bg-[#edf4ef] text-[#23483c]"
                        : "border-transparent bg-white text-[#4d6259] hover:border-[#c8d8cf] hover:bg-[#f1f6f2]"
                    } ${isLimitReached ? "cursor-not-allowed opacity-50" : ""}`}
                    data-testid={`row-analysis-source-${source.recordId}`}
                  >
                    <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-md font-mono text-[11px] ${isSelected ? "bg-[#174b40] text-[#f7f3e9]" : "bg-[#e9eeea] text-[#6b8178]"}`} aria-hidden="true">
                      {isSelected ? <Check className="h-3.5 w-3.5" /> : String(index + 1).padStart(2, "0")}
                    </span>
                    <Checkbox
                      checked={isSelected}
                      disabled={isLimitReached}
                      onCheckedChange={(checked) => toggleSource(source.recordId, checked === true)}
                      aria-label={`Wybierz źródło: ${source.title}`}
                      data-testid={`checkbox-analysis-source-${source.recordId}`}
                    />
                    <span className="min-w-0 flex-1 truncate font-medium">{source.title}</span>
                    <span className="hidden shrink-0 text-[10px] uppercase tracking-wide text-[#71847d] sm:inline">
                      {isSelected ? "Wybrane" : "Rekord"}
                    </span>
                  </label>
                );
              })}
            </div>
            <p className="text-[11px] leading-relaxed text-[#71817a]">Wybierz od 1 do 5 źródeł. Przy porównaniu potrzebne są co najmniej dwa rekordy.</p>
          </fieldset>
        </section>

        <section className="rounded-xl border border-[#dce4df] bg-white/75 p-4 sm:p-5">
          <div className="mb-4">
            <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-[#6b8178]">02 / Sposób pracy</p>
            <h3 className="mt-1 text-sm font-semibold text-[#213f37]">Określ cel analizy</h3>
          </div>
          <div className="grid gap-4 sm:grid-cols-[minmax(190px,0.8fr)_minmax(0,1.6fr)]">
            <div className="space-y-1.5">
              <Label htmlFor={`analysis-type-${caseId ?? sources[0]?.recordId}`} className="text-xs font-medium text-[#52675f]">Rodzaj analizy</Label>
              <select
                id={`analysis-type-${caseId ?? sources[0]?.recordId}`}
                className="h-10 w-full rounded-lg border border-[#cbd8d1] bg-[#fbfcfa] px-3 text-sm text-[#29463d] outline-none transition focus:border-[#477261] focus:ring-2 focus:ring-[#477261]/15"
                value={analysisType}
                onChange={(event) => setAnalysisType(event.target.value as DocumentAnalysisInputAnalysisType)}
                data-testid="select-document-analysis-type"
              >
                {Object.entries(analysisLabels).map(([value, label]) => (
                  <option key={value} value={value}>{label}</option>
                ))}
              </select>
            </div>
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor={`analysis-question-${caseId ?? sources[0]?.recordId}`} className="text-xs font-medium text-[#52675f]">
                  Pytanie lub dodatkowy kierunek
                </Label>
                <span className="font-mono text-[10px] tabular-nums text-[#87958e]">{question.length}/2000</span>
              </div>
              <Textarea
                id={`analysis-question-${caseId ?? sources[0]?.recordId}`}
                value={question}
                maxLength={2000}
                rows={2}
                onChange={(event) => setQuestion(event.target.value)}
                placeholder="Opcjonalnie: czego szukać w wybranych tekstach?"
                className="min-h-[84px] resize-y rounded-lg border-[#cbd8d1] bg-[#fbfcfa] text-sm placeholder:text-[#98a49e] focus-visible:ring-[#477261]/20"
                data-testid="textarea-document-analysis-question"
              />
            </div>
          </div>
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-[#e6ece8] pt-4">
            <p className="max-w-md text-[11px] leading-relaxed text-[#71817a]">Wynik wskaże cytowane fragmenty, rozbieżności i brakujące informacje. Zweryfikuj je w źródłach.</p>
            <Button
              onClick={() => void start()}
              disabled={create.isPending || !selectedIds.length}
              data-testid="button-start-document-analysis"
              className="h-10 rounded-lg bg-[#174b40] px-4 text-[#f7f3e9] shadow-sm transition duration-150 hover:-translate-y-0.5 hover:bg-[#103d34] active:translate-y-0"
            >
              {create.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Sparkles className="mr-2 h-4 w-4" />}
              {create.isPending ? "Uruchamianie…" : "Uruchom analizę"}
            </Button>
          </div>
        </section>

        <section className="space-y-3" aria-label="Historia analiz">
          <div className="flex items-center gap-2">
            <Clock3 className="h-4 w-4 text-[#668276]" aria-hidden="true" />
            <h3 className="text-xs font-semibold uppercase tracking-[0.12em] text-[#536b61]">Historia analiz</h3>
            {(history.data?.length ?? 0) > 0 && <span className="font-mono text-[10px] text-[#87958e]">{history.data?.length}</span>}
          </div>
          {history.isLoading ? (
            <div className="flex gap-2" role="status" aria-label="Pobieranie historii analiz">
              {[0, 1, 2].map((item) => <div key={item} className="h-8 w-32 animate-pulse rounded-lg bg-[#e8eeea]" />)}
            </div>
          ) : history.isError ? (
            <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#e5c7b7] bg-[#fcf2ec] px-3 py-2 text-sm text-[#7d4936]">
              <span>Nie udało się pobrać historii analiz.</span>
              <Button type="button" size="sm" variant="outline" onClick={() => void history.refetch()} className="h-8 border-[#d6b19c] bg-white text-[#704431] hover:bg-[#f9e9df]">
                <RefreshCw className="mr-1.5 h-3.5 w-3.5" /> Spróbuj ponownie
              </Button>
            </div>
          ) : (history.data?.length ?? 0) > 0 ? (
            <div className="flex gap-2 overflow-x-auto pb-1">
              {history.data?.map((item) => (
                <Button
                  key={item.id}
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setJobId(item.id)}
                  data-testid={`button-analysis-history-${item.id}`}
                  aria-pressed={currentJobId === item.id}
                  className={`h-auto min-h-10 shrink-0 justify-start gap-2 rounded-lg px-3 py-2 text-left transition-colors ${
                    currentJobId === item.id
                      ? "border-[#709786] bg-[#eaf2ed] text-[#23483c] shadow-[inset_0_0_0_1px_rgba(71,114,97,0.08)]"
                      : "border-[#dce4df] bg-white/70 text-[#61746b] hover:border-[#a9c0b4] hover:bg-[#f5f8f5]"
                  }`}
                >
                  <span className={`h-2 w-2 shrink-0 rounded-full ${item.status === "completed" ? "bg-[#56836e]" : item.status === "retry_needed" ? "bg-[#bd7753]" : "bg-[#bd9a4d]"}`} />
                  <span className="leading-tight">
                    <span className="block text-xs font-medium">{analysisLabels[item.analysisType]}</span>
                    <span className="mt-0.5 block text-[10px] opacity-75">{statusLabels[item.status]}</span>
                  </span>
                </Button>
              ))}
            </div>
          ) : (
            <div className="flex items-center gap-3 rounded-lg border border-dashed border-[#d7e1db] bg-white/45 px-3 py-3 text-xs text-[#788980]" data-testid="empty-document-analysis-history">
              <span className="flex h-8 w-8 items-center justify-center rounded-md bg-[#edf2ee] text-[#71887d]"><Clock3 className="h-4 w-4" /></span>
              <span>Nie ma jeszcze analiz dla tego zakresu. Uruchom analizę, aby rozpocząć historię.</span>
            </div>
          )}
        </section>

        {detail.isLoading && currentJobId && (
          <div role="status" className="space-y-3 rounded-xl border border-[#dce4df] bg-white/75 p-5" data-testid="loading-document-analysis-detail">
            <div className="flex items-center gap-3">
              <div className="h-9 w-9 animate-pulse rounded-lg bg-[#e7eee9]" />
              <div className="flex-1 space-y-2"><div className="h-3 w-40 animate-pulse rounded bg-[#e7eee9]" /><div className="h-2 w-64 max-w-full animate-pulse rounded bg-[#edf1ee]" /></div>
            </div>
            <div className="h-16 animate-pulse rounded-lg bg-[#f0f4f1]" />
            <p className="text-xs text-[#73847c]">Pobieranie wyniku…</p>
          </div>
        )}
        {detail.isError && currentJobId && (
          <div role="alert" className="flex items-start gap-3 rounded-xl border border-[#e5c7b7] bg-[#fcf2ec] p-4 text-sm text-[#7d4936]" data-testid="error-document-analysis-detail">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <div><p className="font-semibold">Wynik jest niedostępny</p><p className="mt-1 text-xs leading-relaxed">Dostęp do co najmniej jednego źródła mógł zostać odebrany. Wybierz inną pozycję z historii lub ponów analizę.</p></div>
          </div>
        )}
        {detail.data && (
          <div className="overflow-hidden rounded-xl border border-[#cbd9d1] bg-white shadow-[0_10px_30px_-28px_rgba(23,57,49,0.55)]" aria-live="polite" aria-busy={active} data-testid="document-analysis-result">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#dce4df] bg-[#f2f6f3] px-4 py-3.5 sm:px-5">
              <div className="flex min-w-0 items-center gap-3">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#e0ebe4] text-[#315d51]"><FileSearch className="h-4 w-4" aria-hidden="true" /></span>
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-[#24463b]">{analysisLabels[detail.data.analysisType]}</p>
                  <p className="mt-0.5 text-[11px] text-[#71817a]">
                    {detail.data.status === "completed" ? "Wynik gotowy do weryfikacji" : `Próba ${detail.data.attemptCount} z ${detail.data.maxAttempts}`}
                  </p>
                </div>
                <span className={`ml-1 inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[10px] font-semibold uppercase tracking-[0.08em] ${
                  detail.data.status === "completed" ? "bg-[#e1eee6] text-[#37654f]" :
                  detail.data.status === "retry_needed" ? "bg-[#f7e9df] text-[#8a5238]" :
                  "bg-[#f3eddb] text-[#806b32]"
                }`}>
                  {active && <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />}
                  {statusLabels[detail.data.status]}
                </span>
              </div>
              {detail.data.status === "retry_needed" && detail.data.attemptCount < detail.data.maxAttempts && (
                <Button size="sm" variant="outline" onClick={() => void retryJob()} disabled={retry.isPending} data-testid="button-retry-document-analysis" className="rounded-lg border-[#b8cbc1] bg-white text-[#315d51] hover:bg-[#eaf2ed]">
                  {retry.isPending ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="mr-1.5 h-3.5 w-3.5" />}
                  {retry.isPending ? "Ponawianie…" : "Ponów analizę"}
                </Button>
              )}
            </div>
            <div className="space-y-4 p-4 sm:p-5">
              {detail.data.stale && (
                <p role="status" className="flex gap-2.5 rounded-lg border border-[#e2cb91] bg-[#fbf6e7] p-3 text-xs leading-relaxed text-[#715c2b]" data-testid="notice-document-analysis-stale">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span><strong className="font-semibold">Źródło uległo zmianie.</strong> Co najmniej jeden rekord lub załącznik ma nowszą wersję. Wynik dotyczy zapisanych wersji wskazanych poniżej.</span>
                </p>
              )}
              {detail.data.sourceUnavailable && (
                <p role="alert" className="flex gap-2.5 rounded-lg border border-[#dfb5a5] bg-[#fcf0eb] p-3 text-xs leading-relaxed text-[#804835]" data-testid="notice-document-analysis-source-unavailable">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span><strong className="font-semibold">Przypięty plik źródłowy jest niedostępny.</strong> Wynik został ukryty; uruchom nową analizę na dostępnych źródłach.</span>
                </p>
              )}
              <section className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-[#72867c]">Ślad źródłowy</p>
                    <h3 className="mt-0.5 text-xs font-semibold text-[#345247]">Źródła i przypięte wersje</h3>
                  </div>
                  <span className="font-mono text-[10px] text-[#829188]">{selectedSources.length} pozycji</span>
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  {selectedSources.map((source) => (
                    <div key={source.recordId} className="min-w-0 rounded-lg border border-[#e0e8e3] bg-[#f8faf8] px-3 py-2.5" data-testid={`source-version-${source.recordId}`}>
                      <Link className="block truncate text-xs font-semibold text-[#315d51] underline decoration-[#b8cbc1] underline-offset-2 transition-colors hover:text-[#173b34]" href={`/records/${source.recordId}`} data-testid={`link-analysis-source-${source.recordId}`}>{source.title}</Link>
                      <p className="mt-1 truncate font-mono text-[10px] text-[#77877f]">
                        Rekord v{source.recordVersion}
                        {source.documentVersion !== null ? ` · plik v${source.documentVersion}${source.fileName ? ` · ${source.fileName}` : ""}` : " · bez załącznika"}
                      </p>
                      {(source.truncated || source.stale) && (
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          {source.truncated && <span className="rounded bg-[#f3eddb] px-1.5 py-0.5 text-[9px] font-medium text-[#806b32]">Tekst skrócony</span>}
                          {source.stale && <span className="rounded bg-[#f7e9df] px-1.5 py-0.5 text-[9px] font-medium text-[#8a5238]">Nieaktualne</span>}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </section>
              {detail.data.status === "retry_needed" && detail.data.errorMessage && (
                <p role="alert" className="rounded-lg border border-[#e5c7b7] bg-[#fcf2ec] px-3 py-2 text-xs text-[#7d4936]" data-testid="text-document-analysis-error">{detail.data.errorMessage}</p>
              )}
              {result && !detail.data.sourceUnavailable && (
                <div className="space-y-4 border-t border-[#e5ebe7] pt-4">
                  {result.answer && (
                    <section className="rounded-lg border-l-[3px] border-[#477261] bg-[#f2f6f3] px-4 py-3.5">
                      <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-[#6a8176]">Odpowiedź</p>
                      <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-[#29463d]">{result.answer}</p>
                    </section>
                  )}
                  {result.facts.length > 0 && (
                    <FindingsSection title="Ustalenia poparte źródłami" count={result.facts.length} kind="fact">
                      {result.facts.map((finding, index) => (
                        <FindingCard key={`fact-${index}`} text={finding.text} citations={finding.citations} sources={selectedSources} kind="fact" index={index} />
                      ))}
                    </FindingsSection>
                  )}
                  {result.discrepancies.length > 0 && (
                    <FindingsSection title="Rozbieżności do weryfikacji" count={result.discrepancies.length} kind="difference">
                      {result.discrepancies.map((finding, index) => (
                        <FindingCard key={`difference-${index}`} text={finding.text} citations={finding.citations} sources={selectedSources} kind="difference" index={index} />
                      ))}
                    </FindingsSection>
                  )}
                  {result.missingData.length > 0 && (
                    <section className="rounded-lg border border-dashed border-[#cbd8d1] bg-[#f9faf7] p-3.5" data-testid="section-missing-document-analysis-data">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-[10px] font-semibold text-[#8b7950]">04</span>
                        <h3 className="text-xs font-semibold text-[#52675f]">Brakujące dane</h3>
                        <span className="ml-auto rounded-full bg-[#f3eddb] px-2 py-0.5 font-mono text-[10px] text-[#806b32]">{result.missingData.length}</span>
                      </div>
                      <ul className="mt-2.5 space-y-1.5 text-xs leading-relaxed text-[#52675f]">
                        {result.missingData.map((item, index) => <li key={index} className="flex gap-2"><span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-[#aa9054]" />{item}</li>)}
                      </ul>
                    </section>
                  )}
                  {!result.answer && !result.facts.length && !result.discrepancies.length && !result.missingData.length && (
                    <div className="rounded-lg border border-dashed border-[#d6e0da] px-4 py-6 text-center text-xs text-[#75867d]" data-testid="empty-document-analysis-result">
                      Analiza nie zwróciła ustaleń ani brakujących danych.
                    </div>
                  )}
                  {canWrite && (
                    <div className="rounded-xl border border-[#d1ddd5] bg-[#f5f8f5] p-4">
                      <div className="mb-3 flex items-start gap-2.5">
                        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#e2ece5] text-[#477261]"><Save className="h-4 w-4" /></span>
                        <div>
                          <h3 className="text-xs font-semibold text-[#29463d]">Zapisz dopiero po weryfikacji</h3>
                          <p className="mt-0.5 text-[11px] leading-relaxed text-[#71817a]">Zapis utworzy nowy wpis. Nie zmieni ani nie nadpisze źródłowych rekordów.</p>
                        </div>
                      </div>
                      {detail.data.savedRecordId || detail.data.savedCommentId ? (
                        <p className="flex items-center gap-2 rounded-lg bg-[#e5f0e8] px-3 py-2 text-xs font-medium text-[#37654f]" role="status" data-testid="status-document-analysis-saved">
                          <Check className="h-4 w-4" /> Ten wynik został już świadomie zapisany.
                        </p>
                      ) : (
                        <div className="space-y-2.5">
                          <div className="flex flex-col gap-2 sm:flex-row">
                            <Input
                              value={saveTitle}
                              maxLength={200}
                              aria-label="Tytuł nowego rekordu z analizą"
                              onChange={(event) => setSaveTitle(event.target.value)}
                              className="h-10 min-w-0 flex-1 rounded-lg border-[#cbd8d1] bg-white text-sm"
                              data-testid="input-document-analysis-save-title"
                            />
                            <Button type="button" variant="outline" onClick={() => void saveResult("record")} disabled={pendingSave || !saveTitle.trim()} data-testid="button-save-analysis-as-record" className="h-10 rounded-lg border-[#9eb8aa] bg-white text-[#315d51] hover:bg-[#eaf2ed]">
                              {pendingSave ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Save className="mr-2 h-4 w-4" />}
                              Zapisz jako nowy rekord
                            </Button>
                          </div>
                          {caseId && (
                            <Button type="button" variant="outline" onClick={() => void saveResult("case_note")} disabled={pendingSave} data-testid="button-append-analysis-to-case" className="h-9 rounded-lg border-[#d0dcd5] bg-transparent text-xs text-[#52675f] hover:bg-white">
                              {pendingSave ? <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" /> : <BookOpenText className="mr-2 h-3.5 w-3.5" />}
                              Dopisz jako nową notatkę do sprawy
                            </Button>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
        {error && <p role="alert" className="rounded-lg border border-[#e5c7b7] bg-[#fcf2ec] px-3 py-2.5 text-sm text-[#7d4936]" data-testid="error-document-analysis-action">{error}</p>}
      </CardContent>
    </Card>
  );
}

function FindingsSection({
  title,
  count,
  kind,
  children,
}: {
  title: string;
  count: number;
  kind: "fact" | "difference";
  children: ReactNode;
}) {
  const number = kind === "fact" ? "02" : "03";
  return (
    <section className="space-y-2.5" data-testid={`section-document-analysis-${kind === "fact" ? "facts" : "discrepancies"}`}>
      <div className="flex items-center gap-2">
        <span className={`font-mono text-[10px] font-semibold ${kind === "fact" ? "text-[#668276]" : "text-[#a66b48]"}`}>{number}</span>
        <h3 className="text-xs font-semibold text-[#345247]">{title}</h3>
        <span className={`ml-auto rounded-full px-2 py-0.5 font-mono text-[10px] ${kind === "fact" ? "bg-[#e7f0e9] text-[#477261]" : "bg-[#f7e9df] text-[#8a5238]"}`}>{count}</span>
      </div>
      <div className="space-y-2">{children}</div>
    </section>
  );
}

function FindingCard({
  text,
  citations,
  sources,
  kind,
  index,
}: {
  text: string;
  citations: { sourceRecordId: number; quote: string }[];
  sources: DocumentAnalysisSummary["sources"];
  kind: "fact" | "difference";
  index: number;
}) {
  const titleColor = kind === "fact" ? "text-[#29463d]" : "text-[#654b36]";
  return (
    <article className={`rounded-lg border px-3.5 py-3 ${kind === "fact" ? "border-[#dce7df] bg-[#fbfcfa]" : "border-[#ead9ca] bg-[#fdf9f5]"}`} data-testid={`${kind === "fact" ? "fact" : "discrepancy"}-document-analysis-${index}`}>
      <p className={`text-xs font-medium leading-relaxed ${titleColor}`}>{text}</p>
      <div className="mt-2.5 space-y-1.5">
        {citations.map((citation, citationIndex) => {
          const source = sources.find((item) => item.recordId === citation.sourceRecordId);
          return (
            <div key={`${citation.sourceRecordId}-${citationIndex}`} className="grid gap-1 rounded-md bg-white/75 px-2.5 py-2 sm:grid-cols-[minmax(110px,0.72fr)_minmax(0,1.8fr)] sm:items-start">
              <Link href={`/records/${citation.sourceRecordId}`} className="inline-flex min-w-0 items-center gap-1.5 truncate text-[10px] font-semibold text-[#477261] underline decoration-[#bfd0c6] underline-offset-2 hover:text-[#173b34]" data-testid={`link-document-analysis-citation-${citation.sourceRecordId}-${index}-${citationIndex}`}>
                <BookOpenText className="h-3 w-3 shrink-0" aria-hidden="true" />
                <span className="truncate">{source?.title ?? "Źródło"}</span>
              </Link>
              <blockquote className="border-l-2 border-[#b9cbbf] pl-2 font-serif text-[12px] leading-relaxed text-[#5b655f]">
                „{citation.quote}”
              </blockquote>
            </div>
          );
        })}
      </div>
    </article>
  );
}
