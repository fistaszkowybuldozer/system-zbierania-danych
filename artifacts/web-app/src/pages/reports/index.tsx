import { useState } from "react";
import {
  getListTagsQueryKey,
  getListReportDefinitionsQueryKey,
  getRunReportDefinitionQueryKey,
  previewReportDefinition,
  runReportDefinition,
  useCreateReportDefinition,
  useDeleteReportDefinition,
  useListReportDefinitions,
  useListTags,
  useUpdateReportDefinition,
  useGetMe,
  getGetMeQueryKey,
} from "@workspace/api-client-react";
import type {
  ReportDefinition,
  ReportQueryConfig,
  ReportRunResultDataItem,
} from "@workspace/api-client-react";
import { useUser } from "@clerk/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  BarChart2,
  Edit2,
  History,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Save,
  Trash2,
  X,
} from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import {
  EntityHistoryDialog,
  type EntityHistorySelection,
} from "@/components/entity-history-dialog";

type ReportType = ReportQueryConfig["type"];
type EditorState = {
  name: string;
  description: string;
  type: ReportType;
  tagId: string;
};

const reportTypes: { value: ReportType; label: string }[] = [
  { value: "count_by_tag", label: "Liczba rekordów według tagu" },
  { value: "count_by_source", label: "Liczba rekordów według źródła" },
  { value: "count_by_month", label: "Liczba rekordów według miesiąca" },
  { value: "records_by_tag", label: "Rekordy z wybranym tagiem" },
];

const emptyEditor: EditorState = {
  name: "",
  description: "",
  type: "count_by_tag",
  tagId: "",
};

function toQueryConfig(form: EditorState): ReportQueryConfig | null {
  if (form.type !== "records_by_tag") return { type: form.type };
  const tagId = Number(form.tagId);
  return Number.isSafeInteger(tagId) && tagId > 0
    ? { type: "records_by_tag", tagId }
    : null;
}

function displayValue(value: unknown) {
  if (value === null || value === undefined) return "—";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function ResultsTable({ rows }: { rows: ReportRunResultDataItem[] }) {
  if (rows.length === 0) {
    return <p className="py-8 text-center text-sm text-muted-foreground">Brak danych do wyświetlenia.</p>;
  }
  const columns = Object.keys(rows[0]);
  return (
    <div className="overflow-auto rounded-md border">
      <Table>
        <TableHeader>
          <TableRow>
            {columns.map((column) => <TableHead key={column}>{column}</TableHead>)}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row, rowIndex) => (
            <TableRow key={rowIndex}>
              {columns.map((column) => (
                <TableCell key={column}>{displayValue(row[column])}</TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

export default function ReportsList() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { user } = useUser();
  const { data: me } = useGetMe({
    query: { enabled: !!user, queryKey: getGetMeQueryKey() },
  });
  const isAdmin = me?.role === "administrator";
  const { data: reports, isLoading } = useListReportDefinitions();
  const { data: tags } = useListTags({
    query: { enabled: isAdmin, queryKey: getListTagsQueryKey() },
  });
  const createReport = useCreateReportDefinition();
  const updateReport = useUpdateReportDefinition();
  const deleteReport = useDeleteReportDefinition();
  const [activeReportId, setActiveReportId] = useState<number | null>(null);
  const [runKey, setRunKey] = useState(0);
  const [historySelection, setHistorySelection] =
    useState<EntityHistorySelection | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingReport, setEditingReport] = useState<ReportDefinition | null>(null);
  const [form, setForm] = useState<EditorState>(emptyEditor);
  const [previewRows, setPreviewRows] = useState<ReportRunResultDataItem[] | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const { data: runResult, isFetching: isRunning, error: runError } = useQuery({
    queryKey: [...getRunReportDefinitionQueryKey(activeReportId as number), runKey],
    queryFn: () => runReportDefinition(activeReportId as number),
    enabled: activeReportId !== null,
  });

  const config = toQueryConfig(form);
  const formIsValid = !!form.name.trim() && !!config;
  const anyMutationPending =
    createReport.isPending || updateReport.isPending || deleteReport.isPending;

  const updateForm = (patch: Partial<EditorState>) => {
    setForm((current) => ({ ...current, ...patch }));
    setPreviewRows(null);
    setPreviewError(null);
  };

  const openCreate = () => {
    setEditingReport(null);
    setForm(emptyEditor);
    setPreviewRows(null);
    setPreviewError(null);
    setEditorOpen(true);
  };

  const openEdit = (report: ReportDefinition) => {
    const queryConfig = report.queryConfig;
    const type = reportTypes.some((entry) => entry.value === queryConfig.type)
      ? queryConfig.type as ReportType
      : "count_by_tag";
    setEditingReport(report);
    setForm({
      name: report.name,
      description: report.description ?? "",
      type,
      tagId: queryConfig.type === "records_by_tag"
        ? String(queryConfig.tagId)
        : "",
    });
    setPreviewRows(null);
    setPreviewError(null);
    setEditorOpen(true);
  };

  const closeEditor = () => {
    setEditorOpen(false);
    setEditingReport(null);
    setPreviewRows(null);
    setPreviewError(null);
  };

  const handlePreview = async () => {
    if (!config) return;
    setPreviewRows(null);
    setPreviewError(null);
    try {
      const result = await previewReportDefinition({ queryConfig: config });
      setPreviewRows(result.data as ReportRunResultDataItem[]);
    } catch {
      setPreviewError("Nie udało się wyświetlić podglądu. Sprawdź konfigurację i spróbuj ponownie.");
    }
  };

  const refreshReportLists = async (reportId?: number) => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: getListReportDefinitionsQueryKey() }),
      queryClient.invalidateQueries({ queryKey: ["entity-history", "report_definition"] }),
      ...(reportId === undefined
        ? []
        : [queryClient.invalidateQueries({ queryKey: getRunReportDefinitionQueryKey(reportId) })]),
    ]);
  };

  const handleSave = async () => {
    if (!formIsValid || !config) return;
    const data = {
      name: form.name.trim(),
      description: form.description.trim(),
      queryConfig: config,
    };
    try {
      if (editingReport) {
        await updateReport.mutateAsync({ id: editingReport.id, data });
        await refreshReportLists(editingReport.id);
        toast({ title: "Sukces", description: "Definicja raportu została zaktualizowana." });
      } else {
        await createReport.mutateAsync({ data });
        await refreshReportLists();
        toast({ title: "Sukces", description: "Definicja raportu została utworzona." });
      }
      closeEditor();
    } catch {
      toast({
        title: "Błąd",
        description: "Nie udało się zapisać definicji raportu.",
        variant: "destructive",
      });
    }
  };

  const handleDelete = async (report: ReportDefinition) => {
    try {
      await deleteReport.mutateAsync({ id: report.id });
      await refreshReportLists(report.id);
      if (activeReportId === report.id) setActiveReportId(null);
      toast({ title: "Sukces", description: "Definicja raportu została usunięta." });
    } catch {
      toast({
        title: "Błąd",
        description: "Nie udało się usunąć definicji raportu.",
        variant: "destructive",
      });
    }
  };

  const handleRunReport = (id: number) => {
    if (id === activeReportId) setRunKey((key) => key + 1);
    else {
      setActiveReportId(id);
      setRunKey(0);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Raporty</h1>
          <p className="mt-1 text-muted-foreground">Dostępne definicje raportów w systemie</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {isAdmin && (
            <Button onClick={openCreate}>
              <Plus className="mr-2 h-4 w-4" />
              Nowy raport
            </Button>
          )}
          <Button variant="outline" onClick={() => setHistorySelection({ kind: "all" })}>
            <History className="mr-2 h-4 w-4" />
            Historia zmian
          </Button>
        </div>
      </div>

      {isAdmin && editorOpen && (
        <Card>
          <CardHeader>
            <CardTitle>{editingReport ? "Edytuj raport" : "Nowa definicja raportu"}</CardTitle>
            <CardDescription>
              Wybierz jeden z obsługiwanych raportów. Podgląd nie zapisuje zmian.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-4 md:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="report-name">Nazwa</Label>
                <Input
                  id="report-name"
                  value={form.name}
                  maxLength={200}
                  onChange={(event) => updateForm({ name: event.target.value })}
                  placeholder="np. Rekordy według źródła"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="report-type">Typ raportu</Label>
                <Select
                  value={form.type}
                  onValueChange={(value: ReportType) =>
                    updateForm({ type: value, tagId: value === "records_by_tag" ? form.tagId : "" })
                  }
                >
                  <SelectTrigger id="report-type"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {reportTypes.map((type) => (
                      <SelectItem key={type.value} value={type.value}>{type.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2 md:col-span-2">
                <Label htmlFor="report-description">Opis</Label>
                <Textarea
                  id="report-description"
                  value={form.description}
                  onChange={(event) => updateForm({ description: event.target.value })}
                  placeholder="Opcjonalny opis raportu"
                />
              </div>
              {form.type === "records_by_tag" && (
                <div className="space-y-2 md:col-span-2">
                  <Label htmlFor="report-tag">Tag</Label>
                  <Select
                    value={form.tagId}
                    onValueChange={(value) => updateForm({ tagId: value })}
                  >
                    <SelectTrigger id="report-tag"><SelectValue placeholder="Wybierz tag" /></SelectTrigger>
                    <SelectContent>
                      {(tags ?? []).map((tag) => (
                        <SelectItem key={tag.id} value={String(tag.id)}>{tag.name}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {(tags?.length ?? 0) === 0 && (
                    <p className="text-sm text-muted-foreground">Najpierw dodaj tag, aby użyć tego typu raportu.</p>
                  )}
                </div>
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={!config || !form.name.trim() || anyMutationPending}
                onClick={handlePreview}
              >
                <BarChart2 className="mr-2 h-4 w-4" />
                Podgląd wyniku
              </Button>
              <Button
                type="button"
                disabled={!formIsValid || anyMutationPending}
                onClick={handleSave}
              >
                {anyMutationPending
                  ? <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  : <Save className="mr-2 h-4 w-4" />}
                {editingReport ? "Zapisz zmiany" : "Utwórz raport"}
              </Button>
              <Button type="button" variant="ghost" onClick={closeEditor} disabled={anyMutationPending}>
                <X className="mr-2 h-4 w-4" />
                Anuluj
              </Button>
            </div>
            {previewError && <p role="alert" className="text-sm text-destructive">{previewError}</p>}
            {previewRows && (
              <div className="space-y-2">
                <h3 className="text-sm font-medium">Podgląd ({previewRows.length} wierszy)</h3>
                <ResultsTable rows={previewRows} />
              </div>
            )}
          </CardContent>
        </Card>
      )}

      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
        {isLoading ? (
          <><Skeleton className="h-32" /><Skeleton className="h-32" /><Skeleton className="h-32" /></>
        ) : (
          reports?.map((report) => (
            <Card key={report.id} className={activeReportId === report.id ? "border-primary" : ""}>
              <CardHeader className="pb-3">
                <CardTitle className="text-lg">{report.name}</CardTitle>
                <CardDescription>{report.description || "Brak opisu"}</CardDescription>
              </CardHeader>
              <CardContent>
                <Button
                  onClick={() => handleRunReport(report.id)}
                  variant={activeReportId === report.id ? "default" : "outline"}
                  disabled={isRunning && activeReportId === report.id}
                  className="w-full"
                >
                  {isRunning && activeReportId === report.id
                    ? <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    : activeReportId === report.id
                      ? <RefreshCw className="mr-2 h-4 w-4" />
                      : <Play className="mr-2 h-4 w-4" />}
                  {activeReportId === report.id ? "Odśwież" : "Uruchom"}
                </Button>
                {isAdmin && (
                  <div className="mt-2 flex gap-2">
                    <Button className="flex-1" variant="outline" onClick={() => openEdit(report)}>
                      <Edit2 className="mr-2 h-4 w-4" />
                      Edytuj
                    </Button>
                    <AlertDialog>
                      <AlertDialogTrigger asChild>
                        <Button variant="outline" size="icon" aria-label={`Usuń raport ${report.name}`}>
                          <Trash2 className="h-4 w-4 text-destructive" />
                        </Button>
                      </AlertDialogTrigger>
                      <AlertDialogContent>
                        <AlertDialogHeader>
                          <AlertDialogTitle>Usunąć raport „{report.name}”?</AlertDialogTitle>
                          <AlertDialogDescription>
                            Ta definicja zostanie usunięta. Zdarzenie pozostanie w historii zmian.
                          </AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                          <AlertDialogCancel>Anuluj</AlertDialogCancel>
                          <AlertDialogAction
                            className="bg-destructive text-destructive-foreground"
                            onClick={() => handleDelete(report)}
                          >
                            Usuń
                          </AlertDialogAction>
                        </AlertDialogFooter>
                      </AlertDialogContent>
                    </AlertDialog>
                  </div>
                )}
                <Button
                  className="mt-2 w-full"
                  variant="ghost"
                  onClick={() => setHistorySelection({ kind: "entity", id: report.id, name: report.name })}
                >
                  <History className="mr-2 h-4 w-4" />
                  Historia raportu
                </Button>
              </CardContent>
            </Card>
          ))
        )}
        {!isLoading && (reports?.length ?? 0) === 0 && (
          <p className="col-span-full py-10 text-center text-muted-foreground">Brak zdefiniowanych raportów.</p>
        )}
      </div>

      {activeReportId !== null && (
        <Card className="mt-8">
          <CardHeader>
            <CardTitle>Wyniki: {runResult?.report?.name ?? "Raport"}</CardTitle>
          </CardHeader>
          <CardContent>
            {isRunning ? (
              <div className="flex justify-center p-12"><Loader2 className="h-8 w-8 animate-spin text-primary" /></div>
            ) : runError ? (
              <p role="alert" className="text-center text-sm text-destructive">Nie udało się uruchomić raportu.</p>
            ) : runResult?.data ? (
              <ResultsTable rows={runResult.data} />
            ) : (
              <div className="p-12 text-center text-muted-foreground">Brak danych do wyświetlenia.</div>
            )}
          </CardContent>
        </Card>
      )}

      <EntityHistoryDialog
        entityType="report_definition"
        selection={historySelection}
        onClose={() => setHistorySelection(null)}
        onShowAll={() => setHistorySelection({ kind: "all" })}
        onSelectEntity={(entry) => setHistorySelection({ kind: "entity", id: entry.entityId, name: entry.entityName })}
      />
    </div>
  );
}
