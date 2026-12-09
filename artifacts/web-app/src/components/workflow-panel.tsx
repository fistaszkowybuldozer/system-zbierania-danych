import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  getGetCaseQueryKey,
  getGetEntityWorkflowQueryKey,
  getGetRecordHistoryQueryKey,
  getGetRecordQueryKey,
  getListCasesQueryKey,
  getListRecordsQueryKey,
  useAssignEntityWorkflow,
  useExecuteEntityWorkflowTransition,
  useGetEntityWorkflow,
  useMigrateEntityWorkflowVersion,
  type AvailableWorkflowTransition,
  type WorkflowUnmetCondition,
} from "@workspace/api-client-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { nativeSelectClass } from "@/components/typed-form";
import { format } from "date-fns";
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  GitBranch,
  History,
  Loader2,
  Play,
  RefreshCw,
  ShieldCheck,
  XCircle,
} from "lucide-react";

function extractWorkflowError(e: unknown): {
  status?: number;
  message: string;
  code?: string;
  unmetConditions?: WorkflowUnmetCondition[];
} {
  const err = e as {
    status?: number;
    data?: { error?: string; message?: string; code?: string; unmetConditions?: WorkflowUnmetCondition[] };
  };
  return {
    status: err?.status,
    message: err?.data?.error || err?.data?.message || (e instanceof Error ? e.message : "Operacja nie powiodła się."),
    code: err?.data?.code,
    unmetConditions: err?.data?.unmetConditions,
  };
}

export function WorkflowPanel({
  entityType,
  entityId,
}: {
  entityType: "case" | "record";
  entityId: number;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const query = useGetEntityWorkflow(entityType, entityId, {
    query: {
      enabled: entityId > 0,
      queryKey: getGetEntityWorkflowQueryKey(entityType, entityId),
    },
  });
  const assign = useAssignEntityWorkflow();
  const execute = useExecuteEntityWorkflowTransition();
  const migrate = useMigrateEntityWorkflowVersion();

  const [activeTransition, setActiveTransition] = useState<AvailableWorkflowTransition | null>(null);
  const [reason, setReason] = useState("");
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [serverUnmet, setServerUnmet] = useState<WorkflowUnmetCondition[]>([]);

  const [migrateOpen, setMigrateOpen] = useState(false);
  const [migrateStatusKey, setMigrateStatusKey] = useState("");
  const [migrateReason, setMigrateReason] = useState("");
  const [migrateError, setMigrateError] = useState<string | null>(null);

  const invalidateAll = () => {
    void qc.invalidateQueries({ queryKey: getGetEntityWorkflowQueryKey(entityType, entityId) });
    if (entityType === "case") {
      void qc.invalidateQueries({ queryKey: getGetCaseQueryKey(entityId) });
      void qc.invalidateQueries({ queryKey: getListCasesQueryKey() });
    } else {
      void qc.invalidateQueries({ queryKey: getGetRecordQueryKey(entityId) });
      void qc.invalidateQueries({ queryKey: getListRecordsQueryKey() });
      void qc.invalidateQueries({ queryKey: getGetRecordHistoryQueryKey(entityId) });
    }
  };

  if (query.isLoading) {
    return (
      <Card>
        <CardContent className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          Wczytywanie statusu procesu...
        </CardContent>
      </Card>
    );
  }

  if (query.isError || !query.data) {
    return (
      <Card>
        <CardContent className="flex items-center justify-between py-4 text-sm text-destructive">
          <span>Nie udało się pobrać statusu procesu zatwierdzania.</span>
          <Button size="sm" variant="outline" onClick={() => void query.refetch()}>
            <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
            Ponów
          </Button>
        </CardContent>
      </Card>
    );
  }

  const data = query.data;
  const state = data.state;

  if (!state && !data.availableWorkflowToAssign && data.history.length === 0) {
    return null;
  }

  const handleAssign = async () => {
    try {
      await assign.mutateAsync({
        entityType,
        entityId,
        data: { expectedVersion: data.entityVersion },
      });
      invalidateAll();
      toast({ title: "Uruchomiono proces zatwierdzania" });
    } catch (e) {
      const parsed = extractWorkflowError(e);
      invalidateAll();
      toast({ title: "Nie uruchomiono procesu", description: parsed.message, variant: "destructive" });
    }
  };

  const openTransition = (t: AvailableWorkflowTransition) => {
    setActiveTransition(t);
    setReason("");
    setDialogError(null);
    setServerUnmet([]);
  };

  const submitTransition = async () => {
    if (!activeTransition) return;
    setDialogError(null);
    setServerUnmet([]);
    try {
      await execute.mutateAsync({
        entityType,
        entityId,
        data: {
          transitionKey: activeTransition.key,
          expectedVersion: data.entityVersion,
          ...(reason.trim() ? { reason: reason.trim() } : {}),
        },
      });
      setActiveTransition(null);
      invalidateAll();
      toast({ title: `Zmieniono status na: ${activeTransition.toStatusLabel}` });
    } catch (e) {
      const parsed = extractWorkflowError(e);
      if (parsed.status === 409) {
        invalidateAll();
        setDialogError(parsed.message);
        return;
      }
      if (parsed.unmetConditions?.length) {
        setServerUnmet(parsed.unmetConditions);
      } else {
        setDialogError(parsed.message);
      }
    }
  };

  const openMigrate = () => {
    if (!data.newerPublishedVersion) return;
    const sameStatus = data.newerPublishedVersion.statuses.find((s) => s.key === state?.statusKey);
    const initialStatus = data.newerPublishedVersion.statuses.find((s) => s.isInitial);
    setMigrateStatusKey(sameStatus?.key ?? initialStatus?.key ?? data.newerPublishedVersion.statuses[0]?.key ?? "");
    setMigrateReason("");
    setMigrateError(null);
    setMigrateOpen(true);
  };

  const submitMigrate = async () => {
    if (!data.newerPublishedVersion || !migrateStatusKey) return;
    setMigrateError(null);
    try {
      await migrate.mutateAsync({
        entityType,
        entityId,
        data: {
          targetVersion: data.newerPublishedVersion.version,
          targetStatusKey: migrateStatusKey,
          expectedVersion: data.entityVersion,
          ...(migrateReason.trim() ? { reason: migrateReason.trim() } : {}),
        },
      });
      setMigrateOpen(false);
      invalidateAll();
      toast({ title: `Przeniesiono do wersji procesu v${data.newerPublishedVersion.version}` });
    } catch (e) {
      const parsed = extractWorkflowError(e);
      if (parsed.status === 409) invalidateAll();
      setMigrateError(parsed.message);
    }
  };

  const combinedUnmet = activeTransition
    ? serverUnmet.length > 0
      ? serverUnmet
      : activeTransition.unmetConditions
    : [];

  return (
    <Card data-testid="card-workflow-panel">
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="flex items-center gap-2 text-base">
            <GitBranch className="h-4 w-4 text-primary" />
            Proces zatwierdzania
          </CardTitle>
          {state && (
            <div className="flex flex-wrap items-center gap-1.5">
              {data.workflowName && (
                <span className="text-xs text-muted-foreground">
                  {data.workflowName} · v{state.workflowVersion}
                </span>
              )}
              <Badge
                data-testid="badge-workflow-status"
                style={state.statusColor ? { backgroundColor: state.statusColor, color: "#fff" } : undefined}
              >
                {state.statusLabel}
              </Badge>
              {state.isFinal && (
                <Badge variant="outline" className="text-[11px]">
                  Status końcowy
                </Badge>
              )}
            </div>
          )}
        </div>
      </CardHeader>

      <CardContent className="space-y-4">
        {!state && data.availableWorkflowToAssign && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-dashed p-3">
            <div className="text-sm">
              <p className="font-medium">Brak aktywnego procesu</p>
              <p className="text-xs text-muted-foreground">
                Dostępny proces: {data.availableWorkflowToAssign.workflowName} (v{data.availableWorkflowToAssign.version}, status startowy: {data.availableWorkflowToAssign.initialStatusLabel}).
              </p>
            </div>
            <Button size="sm" onClick={() => void handleAssign()} disabled={assign.isPending} data-testid="button-assign-workflow">
              {assign.isPending ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Play className="mr-1.5 h-3.5 w-3.5" />}
              Uruchom proces
            </Button>
          </div>
        )}

        {state?.approval && (
          <div className="flex items-start gap-2.5 rounded-md border border-emerald-200 bg-emerald-50/70 p-3 text-sm text-emerald-950" data-testid="box-workflow-approval">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
            <div className="space-y-0.5">
              <p className="font-medium">
                Zatwierdzono ({state.approval.statusLabel}) — wersja treści v{state.approval.approvedVersion}
              </p>
              <p className="text-xs text-emerald-800">
                Autor: {state.approval.approvedByName} · {format(new Date(state.approval.approvedAt), "dd.MM.yyyy HH:mm")}
              </p>
              {data.entityVersion > state.approval.approvedVersion && (
                <p className="text-xs text-amber-800">
                  Uwaga: treść była edytowana po zatwierdzeniu (aktualna wersja: v{data.entityVersion}).
                </p>
              )}
            </div>
          </div>
        )}

        {state && state.lastTransitionKind === "reject" && state.lastReason && (
          <Alert variant="destructive" data-testid="alert-workflow-rejection">
            <XCircle className="h-4 w-4" />
            <AlertTitle>Ostatnie odrzucenie</AlertTitle>
            <AlertDescription>{state.lastReason}</AlertDescription>
          </Alert>
        )}

        {state && data.availableTransitions.length > 0 && (
          <div className="space-y-2">
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Dozwolone działania</p>
            <div className="flex flex-wrap gap-2">
              {data.availableTransitions.map((t) => (
                <Button
                  key={t.key}
                  type="button"
                  size="sm"
                  variant={t.kind === "approve" ? "default" : t.kind === "reject" ? "destructive" : "outline"}
                  onClick={() => openTransition(t)}
                  data-testid={`button-wf-transition-${t.key}`}
                >
                  {t.kind === "approve" && <CheckCircle2 className="mr-1.5 h-3.5 w-3.5" />}
                  {t.kind === "reject" && <XCircle className="mr-1.5 h-3.5 w-3.5" />}
                  {t.label}
                  {t.unmetConditions.length > 0 && (
                    <span className="ml-1.5 rounded-full bg-background/20 px-1.5 text-[10px]">
                      {t.unmetConditions.length}
                    </span>
                  )}
                </Button>
              ))}
            </div>
          </div>
        )}

        {state && data.newerPublishedVersion && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-300 bg-amber-50/70 p-3 text-xs text-amber-950">
            <span>
              Opublikowano nowszą wersję procesu (v{data.newerPublishedVersion.version}). Ten element pozostaje na v{state.workflowVersion} do czasu jawnej decyzji.
            </span>
            <Button size="sm" variant="outline" onClick={openMigrate} data-testid="button-open-wf-migrate">
              Przenieś na v{data.newerPublishedVersion.version}
            </Button>
          </div>
        )}

        {data.history.length > 0 && (
          <div className="space-y-2 border-t pt-3">
            <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              <History className="h-3.5 w-3.5" />
              Historia przejść
            </p>
            <ol className="space-y-2.5" data-testid="list-workflow-history">
              {data.history.map((h) => (
                <li key={h.id} className="relative border-l-2 pl-3 text-xs">
                  <div className="flex flex-wrap items-center gap-1.5 font-medium text-foreground">
                    <span>{h.transitionLabel}</span>
                    {h.fromStatusLabel ? (
                      <span className="inline-flex items-center gap-1 text-muted-foreground font-normal">
                        ({h.fromStatusLabel} <ArrowRight className="h-3 w-3" /> {h.toStatusLabel})
                      </span>
                    ) : (
                      <span className="text-muted-foreground font-normal">({h.toStatusLabel})</span>
                    )}
                    {h.transitionKind === "approve" && (
                      <Badge variant="secondary" className="text-[10px]">Zatwierdzenie · v{h.contentVersion}</Badge>
                    )}
                    {h.transitionKind === "reject" && (
                      <Badge variant="destructive" className="text-[10px]">Odrzucenie</Badge>
                    )}
                  </div>
                  <p className="text-muted-foreground">
                    {h.actorName} · {format(new Date(h.createdAt), "dd.MM.yyyy HH:mm")} · wersja v{h.contentVersion}
                  </p>
                  {h.reason && (
                    <p className="mt-1 rounded bg-muted/60 px-2 py-1 text-foreground whitespace-pre-wrap">
                      {h.transitionKind === "reject" ? "Przyczyna odrzucenia: " : "Uzasadnienie: "}
                      {h.reason}
                    </p>
                  )}
                </li>
              ))}
            </ol>
          </div>
        )}
      </CardContent>

      <Dialog open={!!activeTransition} onOpenChange={(o) => { if (!o) setActiveTransition(null); }}>
        <DialogContent data-testid="dialog-wf-transition">
          <DialogHeader>
            <DialogTitle>{activeTransition?.label}</DialogTitle>
            <DialogDescription>
              Status zmieni się na: <span className="font-medium text-foreground">{activeTransition?.toStatusLabel}</span>.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3">
            {combinedUnmet.length > 0 && (
              <Alert variant="destructive" data-testid="alert-wf-unmet-conditions">
                <AlertCircle className="h-4 w-4" />
                <AlertTitle>Niespełnione warunki przejścia</AlertTitle>
                <AlertDescription>
                  <ul className="list-disc pl-4 space-y-1 mt-1">
                    {combinedUnmet.map((u, idx) => (
                      <li key={idx}>{u.message}</li>
                    ))}
                  </ul>
                </AlertDescription>
              </Alert>
            )}

            <div className="space-y-1.5">
              <Label htmlFor="wf-reason">
                {activeTransition?.kind === "reject" ? "Przyczyna odrzucenia" : "Uzasadnienie"}
                {activeTransition?.requireReason ? " *" : " (opcjonalnie)"}
              </Label>
              <Textarea
                id="wf-reason"
                value={reason}
                maxLength={2000}
                onChange={(e) => setReason(e.target.value)}
                placeholder={
                  activeTransition?.kind === "reject"
                    ? "Opisz, co wymaga poprawy..."
                    : "Dodaj komentarz do zmiany statusu..."
                }
                data-testid="input-wf-reason"
              />
            </div>

            {dialogError && (
              <p role="alert" className="text-sm text-destructive" data-testid="text-wf-dialog-error">
                {dialogError}
              </p>
            )}
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setActiveTransition(null)}>
              Anuluj
            </Button>
            <Button
              type="button"
              variant={activeTransition?.kind === "reject" ? "destructive" : "default"}
              disabled={execute.isPending}
              onClick={() => void submitTransition()}
              data-testid="button-confirm-wf-transition"
            >
              {execute.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
              Potwierdź
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={migrateOpen} onOpenChange={setMigrateOpen}>
        <DialogContent data-testid="dialog-wf-migrate">
          <DialogHeader>
            <DialogTitle>Przenieś na wersję v{data.newerPublishedVersion?.version}</DialogTitle>
            <DialogDescription>
              Wybierz docelowy status w nowej wersji procesu. Zmiana zostanie zapisana w historii.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="wf-migrate-status">Docelowy status</Label>
              <select
                id="wf-migrate-status"
                className={nativeSelectClass}
                value={migrateStatusKey}
                onChange={(e) => setMigrateStatusKey(e.target.value)}
                data-testid="select-wf-migrate-status"
              >
                {(data.newerPublishedVersion?.statuses ?? []).map((s) => (
                  <option key={s.key} value={s.key}>
                    {s.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="wf-migrate-reason">Powód migracji (opcjonalnie)</Label>
              <Textarea
                id="wf-migrate-reason"
                value={migrateReason}
                maxLength={2000}
                onChange={(e) => setMigrateReason(e.target.value)}
              />
            </div>
            {migrateError && <p role="alert" className="text-sm text-destructive">{migrateError}</p>}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setMigrateOpen(false)}>
              Anuluj
            </Button>
            <Button type="button" disabled={migrate.isPending} onClick={() => void submitMigrate()} data-testid="button-confirm-wf-migrate">
              {migrate.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
              Przenieś
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
