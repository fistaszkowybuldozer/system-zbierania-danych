import { useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  createRecordFieldExtraction,
  getGetFieldExtractionJobQueryKey,
  getGetRecordQueryKey,
  getListObjectTypesQueryKey,
  getGetRecordHistoryQueryKey,
  getGetRecordsSummaryQueryKey,
  getListRecordsQueryKey,
  retryFieldExtractionJob,
  updateRecord,
  useGetFieldExtractionJob,
  useGetRecord,
  useListObjectTypes,
  type DocumentVersion,
  type FieldExtractionJobSummary,
  type FormVersion,
} from "@workspace/api-client-react";
import { defaultValues, validateValues, type FormDefinition, type FormValues, type TypedObject } from "@workspace/api-client-react/forms";
import { Loader2, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { TypedFieldsForm } from "@/components/typed-form";
import { useToast } from "@/hooks/use-toast";
import { useWorkspace } from "@/lib/workspace-context";

function latestPublished(versions: FormVersion[]) {
  return [...versions].filter((version) => version.status === "published")
    .sort((a, b) => b.version - a.version)[0];
}

function errorMessage(error: unknown, fallback: string) {
  const data = (error as { data?: { error?: string } } | null)?.data;
  return data?.error ?? (error instanceof Error ? error.message : fallback);
}

export function FieldExtractionDialog({
  open,
  onOpenChange,
  recordId,
  documentVersion,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  recordId: number;
  documentVersion: DocumentVersion | null;
}) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const { accountId, selectedId } = useWorkspace();
  const recordQuery = useGetRecord(recordId, {
    query: { enabled: open && recordId > 0, queryKey: getGetRecordQueryKey(recordId) },
  });
  const typesQuery = useListObjectTypes({
    query: { enabled: open, queryKey: getListObjectTypesQueryKey() },
  });
  const [objectTypeId, setObjectTypeId] = useState("");
  const [schemaVersion, setSchemaVersion] = useState("");
  const [job, setJob] = useState<FieldExtractionJobSummary | null>(null);
  const [values, setValues] = useState<FormValues>({});
  const [accepted, setAccepted] = useState<Record<string, boolean>>({});
  const startKeyRef = useRef<{ scope: string; key: string } | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const types = typesQuery.data ?? [];
  const record = recordQuery.data;
  const existing = record?.typedObject ?? null;
  const selectedType = types.find((type) => String(type.id) === objectTypeId);
  const publishedVersions = (selectedType?.versions ?? []).filter((version) => version.status === "published");
  const selectedFormVersion = publishedVersions.find((version) => String(version.version) === schemaVersion);
  const definition = selectedFormVersion?.definition as FormDefinition | undefined;
  const baseValues = useMemo(() => {
    if (!definition) return {};
    if (existing && existing.typeId === selectedType?.id && existing.schemaVersion === selectedFormVersion?.version) {
      return { ...defaultValues(definition), ...existing.values };
    }
    return defaultValues(definition);
  }, [definition, existing, selectedFormVersion?.version, selectedType?.id]);
  const jobQuery = useGetFieldExtractionJob(job?.id ?? "", {
    query: {
      enabled: open && !!job?.id,
      queryKey: [...getGetFieldExtractionJobQueryKey(job?.id ?? ""), accountId ?? "anonymous", selectedId ?? 0],
      refetchInterval: (query) => {
        const status = query.state.data?.status;
        return status === "pending" || status === "processing" ? 1500 : false;
      },
      retry: false,
    },
  });
  const detail = jobQuery.data;
  const isActive = detail?.status === "pending" || detail?.status === "processing";
  const isPinned = !!existing;
  const saveTyped = async () => {
    if (!detail || detail.status !== "completed" || !definition || !selectedType || !selectedFormVersion) return;
    try {
      const validated = validateValues(definition, values);
      const typedObject: TypedObject = {
        typeId: selectedType.id,
        schemaVersion: selectedFormVersion.version,
        values: validated,
      };
      setPending(true);
      setError(null);
      await updateRecord(recordId, {
        expectedVersion: detail.recordVersion,
        typedObject,
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: getGetRecordQueryKey(recordId) }),
        queryClient.invalidateQueries({ queryKey: getGetRecordHistoryQueryKey(recordId) }),
        queryClient.invalidateQueries({ queryKey: getListRecordsQueryKey() }),
        queryClient.invalidateQueries({ queryKey: getGetRecordsSummaryQueryKey() }),
      ]);
      toast({ title: "Pola dokumentu zapisano", description: "Wartości zostały zweryfikowane i zapisane do historii rekordu." });
      onOpenChange(false);
    } catch (cause) {
      setError(errorMessage(cause, "Nie udało się zapisać pól. Sprawdź wymagane wartości i spróbuj ponownie."));
    } finally {
      setPending(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    setJob(null);
    setError(null);
    setAccepted({});
    if (existing) {
      setObjectTypeId(String(existing.typeId));
      setSchemaVersion(String(existing.schemaVersion));
    } else {
      const first = types.find((type) => !type.retired && latestPublished(type.versions));
      const version = first && latestPublished(first.versions);
      setObjectTypeId(first ? String(first.id) : "");
      setSchemaVersion(version ? String(version.version) : "");
    }
  }, [open, documentVersion?.id, recordId, existing?.typeId, existing?.schemaVersion, typesQuery.data]);

  useEffect(() => {
    if (!open || !definition) return;
    setValues(baseValues);
    setAccepted({});
  }, [open, objectTypeId, schemaVersion, definition, record?.version]);

  const start = async () => {
    if (!documentVersion || !selectedType || !selectedFormVersion) return;
    if (selectedFormVersion.definition.fields.length > 30) {
      setError("Analiza obsługuje formularze zawierające maksymalnie 30 pól.");
      return;
    }
    setPending(true);
    setError(null);
    const scope = `${recordId}:${documentVersion.id}:${selectedType.id}:${selectedFormVersion.version}`;
    if (startKeyRef.current?.scope !== scope) {
      startKeyRef.current = { scope, key: crypto.randomUUID() };
    }
    const key = startKeyRef.current.key;
    try {
      const created = await createRecordFieldExtraction(recordId, documentVersion.id, {
        idempotencyKey: key,
        objectTypeId: selectedType.id,
        schemaVersion: selectedFormVersion.version,
      }, {
        headers: { "Idempotency-Key": key, "X-Workspace-Id": String(selectedId ?? "") },
      });
      setJob(created);
      startKeyRef.current = null;
    } catch (cause) {
      setError(errorMessage(cause, "Nie udało się rozpocząć analizy tego dokumentu."));
    } finally {
      setPending(false);
    }
  };

  const retry = async () => {
    if (!job) return;
    setPending(true);
    setError(null);
    try {
      setJob(await retryFieldExtractionJob(job.id, {
        headers: { "X-Workspace-Id": String(selectedId ?? "") },
      }));
      await queryClient.invalidateQueries({ queryKey: getGetFieldExtractionJobQueryKey(job.id) });
    } catch (cause) {
      setError(errorMessage(cause, "Nie udało się ponowić analizy."));
    } finally {
      setPending(false);
    }
  };

  const applyProposal = (key: string, shouldAccept: boolean) => {
    const proposal = detail?.result?.proposals.find((item) => item.key === key);
    if (!proposal) return;
    setAccepted((previous) => ({ ...previous, [key]: shouldAccept }));
    setValues((previous) => ({
      ...previous,
      [key]: shouldAccept ? proposal.value : (baseValues[key] ?? null),
    }));
  };

  const acceptAll = () => {
    if (!detail?.result) return;
    const nextAccepted: Record<string, boolean> = {};
    const nextValues = { ...values };
    for (const proposal of detail.result.proposals) {
      const canAccept = proposal.value !== null;
      nextAccepted[proposal.key] = canAccept;
      if (canAccept) nextValues[proposal.key] = proposal.value;
    }
    setAccepted(nextAccepted);
    setValues(nextValues);
  };

  const activeTypes = types.filter((type) => !type.retired && latestPublished(type.versions));
  const formError = typesQuery.isError || recordQuery.isError || jobQuery.isError;
  const suggestions = detail?.result?.proposals ?? [];

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!pending) onOpenChange(next); }}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto" data-testid="dialog-field-extraction">
        <DialogHeader>
          <DialogTitle>Wyodrębnij pola z dokumentu</DialogTitle>
          <DialogDescription>
            {documentVersion
              ? `${documentVersion.fileName} · wersja dokumentu ${documentVersion.version}. Wynik wymaga Twojej weryfikacji.`
              : "Wybierz dokument i formularz."}
          </DialogDescription>
        </DialogHeader>

        {!job && (
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="extract-object-type">Typ obiektu</Label>
              <select
                id="extract-object-type"
                className="h-10 w-full rounded-md border bg-background px-3 text-sm"
                value={objectTypeId}
                disabled={pending || typesQuery.isLoading || isPinned}
                onChange={(event) => {
                  const type = activeTypes.find((candidate) => String(candidate.id) === event.target.value);
                  const latest = type && latestPublished(type.versions);
                  setObjectTypeId(event.target.value);
                  setSchemaVersion(latest ? String(latest.version) : "");
                }}
              >
                <option value="">Wybierz typ formularza</option>
                {activeTypes.map((type) => <option key={type.id} value={type.id}>{type.name}</option>)}
              </select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="extract-form-version">Opublikowana wersja formularza</Label>
              <select
                id="extract-form-version"
                className="h-10 w-full rounded-md border bg-background px-3 text-sm"
                value={schemaVersion}
                disabled={pending || !publishedVersions.length || isPinned}
                onChange={(event) => setSchemaVersion(event.target.value)}
              >
                <option value="">Wybierz wersję</option>
                {publishedVersions.sort((a, b) => b.version - a.version).map((version) =>
                  <option key={version.version} value={version.version}>Wersja {version.version}</option>)}
              </select>
            </div>
            {isPinned && <p className="text-xs text-muted-foreground">Rekord pozostaje przypięty do istniejącego typu i wersji. Ekstrakcja nie zmieni schematu.</p>}
            {selectedFormVersion && selectedFormVersion.definition.fields.length > 30 && (
              <p className="text-sm text-destructive">Ten formularz ma ponad 30 pól i nie mieści się w limicie analizy.</p>
            )}
            <p className="text-xs text-muted-foreground">Analiza obejmuje maksymalnie 8 MB pliku i pierwsze 4 strony PDF. AI otrzymuje wyłącznie wybraną wersję dokumentu.</p>
            <Button type="button" onClick={() => void start()} disabled={pending || !record || !documentVersion || !selectedType || !selectedFormVersion || formError || (selectedFormVersion?.definition.fields.length ?? 0) > 30}>
              {pending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Sparkles className="mr-2 h-4 w-4" />}
              Rozpocznij analizę
            </Button>
          </div>
        )}

        {!!job && (
          <div className="space-y-4">
            {jobQuery.isLoading || isActive ? (
              <div className="flex items-center gap-2 rounded-md border p-4 text-sm">
                <Loader2 className="h-4 w-4 animate-spin" />
                {detail?.status === "processing" ? "AI analizuje wybrany dokument…" : "Zadanie oczekuje na analizę…"}
              </div>
            ) : null}
            {(detail?.status === "retry_needed" || jobQuery.isError) && (
              <div className="space-y-3 rounded-md border border-destructive/40 bg-destructive/5 p-4 text-sm">
                <p role="alert">{detail?.errorMessage ?? "Nie można pobrać wyniku analizy."}</p>
                <Button type="button" variant="outline" disabled={pending || job.attemptCount >= job.maxAttempts} onClick={() => void retry()}>
                  {pending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}Ponów analizę
                </Button>
              </div>
            )}
            {detail?.status === "completed" && detail.result && definition && (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-muted p-3 text-sm">
                  <span>Typ: {selectedType?.name ?? `#${detail.objectTypeId}`} · formularz v{detail.schemaVersion}</span>
                  <Button type="button" size="sm" variant="outline" onClick={acceptAll}>Przyjmij dostępne propozycje</Button>
                </div>
                {detail.result.truncated && <p className="text-sm text-amber-700">Przeanalizowano tylko pierwsze {detail.result.processedPages.length} strony. Późniejsze strony nie były wysyłane do AI.</p>}
                <div className="space-y-3">
                  {suggestions.map((proposal) => (
                    <div key={proposal.key} className="rounded-md border p-3" data-testid={`field-proposal-${proposal.key}`}>
                      <div className="flex items-start gap-2">
                        <Checkbox
                          id={`proposal-${proposal.key}`}
                          checked={!!accepted[proposal.key]}
                          disabled={pending || proposal.value === null}
                          onCheckedChange={(checked) => applyProposal(proposal.key, checked === true)}
                        />
                        <div className="min-w-0 flex-1 space-y-1">
                          <Label htmlFor={`proposal-${proposal.key}`} className="cursor-pointer font-medium">
                            {definition.fields.find((field) => field.key === proposal.key)?.label ?? proposal.key}
                            {proposal.value === null ? " · brak danych" : ""}
                          </Label>
                          {proposal.quote && <blockquote className="border-l-2 pl-2 text-sm text-muted-foreground">„{proposal.quote}”{proposal.page ? ` · strona ${proposal.page}` : ""}</blockquote>}
                          {proposal.value === null
                            ? <p className="text-xs text-muted-foreground">{proposal.missingReason ?? "Nie znaleziono wartości w dokumencie."}</p>
                            : <p className="text-xs text-muted-foreground">Pewność modelu: {Math.round((proposal.confidence ?? 0) * 100)}%</p>}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
                <section className="space-y-3 rounded-md border p-4">
                  <h3 className="font-semibold">Sprawdź wartości formularza</h3>
                  <TypedFieldsForm definition={definition} values={values} onChange={setValues} showErrors idPrefix="extraction" />
                </section>
                {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
                <DialogFooter>
                  <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>Anuluj</Button>
                  <Button type="button" onClick={() => void saveTyped()} disabled={pending || !record || !definition}>
                    {pending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}Zapisz zweryfikowane pola
                  </Button>
                </DialogFooter>
              </>
            )}
            {error && detail?.status !== "completed" && <p role="alert" className="text-sm text-destructive">{error}</p>}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
