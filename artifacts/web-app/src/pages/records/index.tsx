import { useEffect, useRef, useState } from "react";
import {
  getGetRecordsSummaryQueryKey,
  getListBulkTagChangeJobsQueryKey,
  getListNotificationsQueryKey,
  getListRecordsQueryKey,
  getGetMeQueryKey,
  getListRecordViewsQueryKey,
  useBulkChangeRecordTag,
  useCreateRecordView,
  useDeleteRecordView,
  useGetMe,
  useListRecordViews,
  useListRecords,
  useListBulkTagChangeJobs,
  useListTags,
  useListAssignableMembers,
  useUpdateRecordView,
} from "@workspace/api-client-react";
import type { DeadlineStatus, RecordSource, RecordViewFilters, WorkPriority } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { format } from "date-fns";
import { Loader2, Pencil, Plus, Save, Trash2, X } from "lucide-react";
import { useUser } from "@clerk/react";
import { useToast } from "@/hooks/use-toast";
import { Checkbox } from "@/components/ui/checkbox";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { WorkBadges } from "@/components/work-fields";

const MAX_BULK_RECORDS = 200;
const MAX_BULK_TAGS = 50;

function sameViewFilters(left: RecordViewFilters, right: RecordViewFilters) {
  return (
    left.source === right.source &&
    left.tagId === right.tagId &&
    left.from === right.from &&
    left.to === right.to &&
    left.assigneeId === right.assigneeId &&
    left.priority === right.priority &&
    left.deadlineStatus === right.deadlineStatus
  );
}

export default function RecordsList() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [sourceFilter, setSourceFilter] = useState<string>("all");
  const [tagFilter, setTagFilter] = useState<string>("all");
  const [dateFrom, setDateFrom] = useState<string>("");
  const [dateTo, setDateTo] = useState<string>("");
  const [assigneeFilter, setAssigneeFilter] = useState("all");
  const [priorityFilter, setPriorityFilter] = useState("all");
  const [deadlineFilter, setDeadlineFilter] = useState("all");
  const [page, setPage] = useState(1);
  const [selectedViewId, setSelectedViewId] = useState<number | null>(null);
  const [viewEditorMode, setViewEditorMode] = useState<"save" | "rename" | null>(null);
  const [viewName, setViewName] = useState("");
  const [selectedRecordIds, setSelectedRecordIds] = useState<number[]>([]);
  const [allMatchingSelected, setAllMatchingSelected] = useState(false);
  const [excludedRecordIds, setExcludedRecordIds] = useState<number[]>([]);
  const [bulkTagIds, setBulkTagIds] = useState<number[]>([]);
  const handledBulkJobIds = useRef(new Set<string>());
  const bulkJobsInitialized = useRef(false);
  const limit = 20;

  const { user } = useUser();
  const { data: me } = useGetMe({ query: { enabled: !!user, queryKey: getGetMeQueryKey() } });
  const { data: tags } = useListTags();
  const { data: assignableMembers = [] } = useListAssignableMembers();
  const bulkChangeTag = useBulkChangeRecordTag();
  const bulkJobsQuery = useListBulkTagChangeJobs({
    query: {
      enabled: !!user,
      queryKey: [...getListBulkTagChangeJobsQueryKey(), user?.id ?? "anonymous"],
      refetchInterval: (query) =>
        query.state.data?.some((job) =>
          job.status === "pending" || job.status === "processing"
        )
          ? 1000
          : false,
    },
  });
  const bulkJobs = bulkJobsQuery.data ?? [];
  const latestBulkJob = bulkJobs[0];
  const hasActiveBulkJob = bulkJobs.some((job) =>
    job.status === "pending" || job.status === "processing"
  );
  const busyBulkTags = bulkChangeTag.isPending || hasActiveBulkJob;
  const { data: savedViews = [], isLoading: viewsLoading } = useListRecordViews({
    query: { enabled: !!user, queryKey: getListRecordViewsQueryKey() },
  });

  useEffect(() => {
    if (!bulkJobsQuery.data) return;
    const terminalStatuses = new Set(["completed", "partial_failure"]);
    if (!bulkJobsInitialized.current) {
      for (const job of bulkJobsQuery.data) {
        if (terminalStatuses.has(job.status)) handledBulkJobIds.current.add(job.id);
      }
      bulkJobsInitialized.current = true;
      return;
    }
    for (const job of bulkJobsQuery.data) {
      if (!terminalStatuses.has(job.status) || handledBulkJobIds.current.has(job.id)) continue;
      handledBulkJobIds.current.add(job.id);
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: getListRecordsQueryKey() }),
        queryClient.invalidateQueries({ queryKey: getGetRecordsSummaryQueryKey() }),
        queryClient.invalidateQueries({ queryKey: getListNotificationsQueryKey() }),
        queryClient.invalidateQueries({
          predicate: (query) =>
            typeof query.queryKey[0] === "string" &&
            query.queryKey[0].startsWith("/api/records/"),
        }),
      ]);
      toast({
        title: job.status === "completed"
          ? (job.action === "add" ? "Tagi zostały dodane." : "Tagi zostały usunięte.")
          : "Zmiana tagów została przerwana.",
        description: job.status === "completed"
          ? `Serwer przetworzył ${job.requestedCount} rekordów: zmieniono ${job.changedCount}, bez zmian ${job.unchangedCount}.`
          : `Przetworzono ${job.requestedCount} z ${job.targetCount} rekordów; zmieniono ${job.changedCount}, bez zmian ${job.unchangedCount}. ${job.errorMessage ?? ""}`,
        variant: job.status === "completed" ? undefined : "destructive",
      });
    }
  }, [bulkJobsQuery.data, queryClient, toast]);

  const refreshSavedViews = () =>
    queryClient.invalidateQueries({ queryKey: getListRecordViewsQueryKey() });
  const createView = useCreateRecordView({
    mutation: {
      onSuccess: async () => {
        await refreshSavedViews();
        setViewEditorMode(null);
        setViewName("");
        toast({ title: "Widok został zapisany." });
      },
      onError: () => toast({ title: "Nie udało się zapisać widoku.", variant: "destructive" }),
    },
  });
  const updateView = useUpdateRecordView({
    mutation: {
      onSuccess: async () => {
        await refreshSavedViews();
        setViewEditorMode(null);
        setViewName("");
        toast({ title: "Widok został zaktualizowany." });
      },
      onError: () => toast({ title: "Nie udało się zaktualizować widoku.", variant: "destructive" }),
    },
  });
  const deleteView = useDeleteRecordView({
    mutation: {
      onSuccess: async () => {
        await refreshSavedViews();
        setSelectedViewId(null);
        toast({ title: "Widok został usunięty." });
      },
      onError: () => toast({ title: "Nie udało się usunąć widoku.", variant: "destructive" }),
    },
  });

  const { data, isLoading } = useListRecords({
    source: sourceFilter === "all" ? undefined : (sourceFilter as RecordSource),
    tagId: tagFilter === "all" ? undefined : Number(tagFilter),
    from: dateFrom || undefined,
    to: dateTo || undefined,
    assigneeId: assigneeFilter === "all" ? undefined : assigneeFilter,
    priority: priorityFilter === "all" ? undefined : priorityFilter as WorkPriority,
    deadlineStatus: deadlineFilter === "all" ? undefined : deadlineFilter as DeadlineStatus,
    limit,
    offset: (page - 1) * limit,
  });

  const canEdit = me?.role === "administrator" || me?.role === "operator";
  const visibleRecords = data?.records ?? [];
  const selectedVisibleCount = visibleRecords.filter((record) =>
    allMatchingSelected
      ? !excludedRecordIds.includes(record.id)
      : selectedRecordIds.includes(record.id),
  ).length;
  const selectedCount = allMatchingSelected
    ? Math.max(0, (data?.total ?? 0) - excludedRecordIds.length)
    : selectedRecordIds.length;
  const allVisibleSelected =
    visibleRecords.length > 0 && selectedVisibleCount === visibleRecords.length;
  const someVisibleSelected =
    selectedVisibleCount > 0 && selectedVisibleCount < visibleRecords.length;

  const hasActiveFilters =
    sourceFilter !== "all" || tagFilter !== "all" || dateFrom !== "" || dateTo !== "" ||
    assigneeFilter !== "all" || priorityFilter !== "all" || deadlineFilter !== "all";
  const selectedView = savedViews.find((view) => view.id === selectedViewId);
  const mutationPending = createView.isPending || updateView.isPending || deleteView.isPending;
  const staleTagId =
    tagFilter !== "all" && tags && !tags.some((tag) => tag.id.toString() === tagFilter)
      ? Number(tagFilter)
      : null;

  const currentFilters = (): RecordViewFilters => ({
    ...(sourceFilter !== "all" ? { source: sourceFilter as RecordSource } : {}),
    ...(tagFilter !== "all" ? { tagId: Number(tagFilter) } : {}),
    ...(dateFrom ? { from: dateFrom } : {}),
    ...(dateTo ? { to: dateTo } : {}),
    ...(assigneeFilter !== "all" ? { assigneeId: assigneeFilter } : {}),
    ...(priorityFilter !== "all" ? { priority: priorityFilter as WorkPriority } : {}),
    ...(deadlineFilter !== "all" ? { deadlineStatus: deadlineFilter as DeadlineStatus } : {}),
  });

  const clearSelection = () => {
    setSelectedRecordIds([]);
    setAllMatchingSelected(false);
    setExcludedRecordIds([]);
  };

  const updateFilter = (update: () => void) => {
    update();
    setPage(1);
    clearSelection();
  };

  const applySavedView = (value: string) => {
    if (value === "none") {
      setSelectedViewId(null);
      clearSelection();
      return;
    }
    const view = savedViews.find((item) => item.id === Number(value));
    if (!view) return;
    setSourceFilter(view.filters.source ?? "all");
    setTagFilter(view.filters.tagId?.toString() ?? "all");
    setDateFrom(view.filters.from ?? "");
    setDateTo(view.filters.to ?? "");
    setAssigneeFilter(view.filters.assigneeId ?? "all");
    setPriorityFilter(view.filters.priority ?? "all");
    setDeadlineFilter(view.filters.deadlineStatus ?? "all");
    setSelectedViewId(view.id);
    setPage(1);
    clearSelection();
  };

  const saveCurrentView = () => {
    const name = viewName.trim();
    if (!name) return;
    if (viewEditorMode === "rename" && selectedView) {
      updateView.mutate({ id: selectedView.id, data: { name } });
    } else if (viewEditorMode === "save") {
      createView.mutate({ data: { name, filters: currentFilters() } });
    }
  };

  const saveSelectedViewFilters = () => {
    if (!selectedView) return;
    updateView.mutate({
      id: selectedView.id,
      data: { filters: currentFilters() },
    });
  };

  const clearFilters = () => {
    setSourceFilter("all");
    setTagFilter("all");
    setDateFrom("");
    setDateTo("");
    setAssigneeFilter("all");
    setPriorityFilter("all");
    setDeadlineFilter("all");
    setSelectedViewId(null);
    setPage(1);
    clearSelection();
  };

  const selectAllMatching = () => {
    setSelectedRecordIds([]);
    setExcludedRecordIds([]);
    setAllMatchingSelected(true);
  };

  const toggleRecordSelection = (recordId: number, checked: boolean | "indeterminate") => {
    const shouldSelect = checked === true;
    if (allMatchingSelected) {
      if (shouldSelect) {
        setExcludedRecordIds((current) => current.filter((id) => id !== recordId));
      } else {
        if (
          !excludedRecordIds.includes(recordId) &&
          excludedRecordIds.length >= MAX_BULK_RECORDS
        ) {
          toast({
            title: "Nie można pominąć kolejnego rekordu.",
            description: "Można wykluczyć najwyżej 200 rekordów z zaznaczonego zestawu.",
            variant: "destructive",
          });
          return;
        }
        setExcludedRecordIds((current) => {
          if (current.includes(recordId)) return current;
          return [...current, recordId];
        });
      }
      return;
    }

    setSelectedRecordIds((current) => {
      if (shouldSelect) {
        if (current.includes(recordId)) return current;
        if (current.length >= MAX_BULK_RECORDS) return current;
        return [...current, recordId];
      }
      return current.filter((id) => id !== recordId);
    });
  };

  const toggleVisibleRecords = (checked: boolean | "indeterminate") => {
    const visibleIds = visibleRecords.map((record) => record.id);
    if (allMatchingSelected) {
      if (checked === true) {
        setExcludedRecordIds((current) => current.filter((id) => !visibleIds.includes(id)));
        return;
      }
      const newIds = visibleIds.filter((id) => !excludedRecordIds.includes(id));
      if (excludedRecordIds.length + newIds.length > MAX_BULK_RECORDS) {
        toast({
          title: "Nie można pominąć wszystkich widocznych rekordów.",
          description: "Można wykluczyć najwyżej 200 rekordów z zaznaczonego zestawu.",
          variant: "destructive",
        });
        return;
      }
      setExcludedRecordIds([...excludedRecordIds, ...newIds]);
      return;
    }

    if (checked === true) {
      const newIds = visibleIds.filter((id) => !selectedRecordIds.includes(id));
      if (selectedRecordIds.length + newIds.length > MAX_BULK_RECORDS) {
        setSelectedRecordIds(visibleIds);
        setExcludedRecordIds([]);
        toast({
          title: "Zaznaczono widoczne rekordy.",
          description: "Pozostałe zaznaczenie wyczyszczono, aby nie przekroczyć limitu 200 rekordów.",
        });
        return;
      }
      setSelectedRecordIds([...selectedRecordIds, ...newIds]);
      return;
    }
    setSelectedRecordIds((current) =>
      current.filter((id) => !visibleIds.includes(id)),
    );
  };

  const changeSelectedTag = async (action: "add" | "remove") => {
    if (bulkTagIds.length === 0 || selectedCount === 0) return;
    const recordIds = selectedRecordIds;
    const selection = allMatchingSelected
      ? { filters: currentFilters(), excludedRecordIds }
      : { recordIds };
    try {
      await bulkChangeTag.mutateAsync({
        data: { selection, tagIds: bulkTagIds, action },
      });
      await queryClient.invalidateQueries({ queryKey: getListBulkTagChangeJobsQueryKey() });
      clearSelection();
      setBulkTagIds([]);
      toast({
        title: "Zmiana tagów została dodana do kolejki.",
        description: "Postęp i końcowe liczniki pojawią się tutaj. Każda porcja jest atomowa; po błędzie wcześniej zakończone porcje pozostają zapisane.",
      });
    } catch {
      toast({
        title: "Nie udało się zmienić tagów.",
        description: "Nie udało się potwierdzić wyniku. Odśwież listę i sprawdź tagi przed ponowną próbą.",
        variant: "destructive",
      });
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold tracking-tight">Rekordy</h1>
        {canEdit && (
          <div className="flex gap-2">
            <Link href="/records/import">
              <Button variant="outline">Importuj CSV</Button>
            </Link>
            <Link href="/records/new">
              <Button>
                <Plus className="mr-2 h-4 w-4" />
                Dodaj rekord
              </Button>
            </Link>
          </div>
        )}
      </div>

      {latestBulkJob && (
        <Card>
          <CardContent
            className="space-y-2 p-4"
            role="status"
            aria-live="polite"
            aria-busy={hasActiveBulkJob}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="flex items-center gap-2 text-sm font-medium">
                {hasActiveBulkJob && (
                  <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden="true" />
                )}
                {latestBulkJob.action === "add" ? "Dodawanie tagów" : "Usuwanie tagów"}
                {" · "}
                {latestBulkJob.status === "pending"
                  ? "oczekuje"
                  : latestBulkJob.status === "processing"
                    ? "w trakcie"
                    : latestBulkJob.status === "completed"
                      ? "zakończono"
                      : "częściowo wykonano"}
              </p>
              <p className="text-sm text-muted-foreground">
                Przetworzono {latestBulkJob.requestedCount} z {latestBulkJob.targetCount}
              </p>
            </div>
            <div
              className="h-2 overflow-hidden rounded-full bg-primary/20"
              role="progressbar"
              aria-label="Postęp zmiany tagów"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={
                latestBulkJob.status === "completed"
                  ? 100
                  : latestBulkJob.targetCount === 0
                    ? 0
                    : Math.min(
                        100,
                        Math.floor(
                          (latestBulkJob.requestedCount / latestBulkJob.targetCount) * 100,
                        ),
                      )
              }
            >
              <div
                className="h-full rounded-full bg-primary transition-[width]"
                style={{
                  width: `${
                    latestBulkJob.status === "completed"
                      ? 100
                      : latestBulkJob.targetCount === 0
                        ? 0
                        : Math.min(
                            100,
                            (latestBulkJob.requestedCount / latestBulkJob.targetCount) * 100,
                          )
                  }%`,
                }}
              />
            </div>
            <p className="text-xs text-muted-foreground">
              Zmieniono {latestBulkJob.changedCount}; bez zmian {latestBulkJob.unchangedCount}.
              {" "}Każda porcja jest atomowa. Jeśli zadanie zostanie przerwane, wcześniej zapisane porcje pozostają wykonane.
            </p>
            {latestBulkJob.errorMessage && (
              <p className="text-sm text-destructive">{latestBulkJob.errorMessage}</p>
            )}
            <p className="text-xs text-muted-foreground">
              Wyniki zakończonych i częściowo wykonanych zadań są dostępne przez 30 dni
              od zakończenia. Po tym czasie są automatycznie usuwane.
              Rekordy i wprowadzone zmiany tagów pozostają bez zmian.
            </p>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-end gap-4">
            <div className="space-y-1">
              <Label className="text-xs text-muted-foreground">Zapisane widoki</Label>
              <Select
                value={selectedViewId?.toString() ?? "none"}
                onValueChange={applySavedView}
                disabled={viewsLoading}
              >
                <SelectTrigger className="w-[220px]">
                  <SelectValue placeholder="Wybierz zapisany widok" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">Bieżące filtry</SelectItem>
                  {savedViews.map((view) => (
                    <SelectItem key={view.id} value={view.id.toString()}>
                      {view.name}
                      {tags &&
                        view.filters.tagId !== undefined &&
                        !tags.some((tag) => tag.id === view.filters.tagId) &&
                        " · usunięty tag"}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {viewEditorMode ? (
              <div className="flex items-end gap-2">
                <div className="space-y-1">
                  <Label htmlFor="record-view-name" className="text-xs text-muted-foreground">
                    {viewEditorMode === "rename" ? "Nowa nazwa" : "Nazwa widoku"}
                  </Label>
                  <Input
                    id="record-view-name"
                    value={viewName}
                    onChange={(event) => setViewName(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") saveCurrentView();
                      if (event.key === "Escape") setViewEditorMode(null);
                    }}
                    maxLength={100}
                    className="w-[180px]"
                    autoFocus
                  />
                </div>
                <Button onClick={saveCurrentView} disabled={!viewName.trim() || mutationPending}>
                  <Save className="mr-2 h-4 w-4" />
                  Zapisz
                </Button>
                <Button variant="ghost" onClick={() => setViewEditorMode(null)} disabled={mutationPending}>
                  Anuluj
                </Button>
              </div>
            ) : (
              <div className="flex items-end gap-2">
                <Button
                  variant="outline"
                  onClick={() => {
                    setViewName("");
                    setViewEditorMode("save");
                  }}
                  disabled={!user}
                >
                  <Save className="mr-2 h-4 w-4" />
                  Zapisz widok
                </Button>
                {selectedView && (
                  <>
                    {!sameViewFilters(currentFilters(), selectedView.filters) && (
                      <Button
                        variant="outline"
                        onClick={saveSelectedViewFilters}
                        disabled={mutationPending}
                      >
                        <Save className="mr-2 h-4 w-4" />
                        Zapisz filtry
                      </Button>
                    )}
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label="Zmień nazwę widoku"
                      onClick={() => {
                        setViewName(selectedView.name);
                        setViewEditorMode("rename");
                      }}
                    >
                      <Pencil className="h-4 w-4" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label="Usuń widok"
                      onClick={() => deleteView.mutate({ id: selectedView.id })}
                      disabled={mutationPending}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </>
                )}
              </div>
            )}

            <div className="space-y-1">
              <Label className="text-xs text-muted-foreground">Źródło</Label>
              <Select
                value={sourceFilter}
                onValueChange={(v) => updateFilter(() => setSourceFilter(v))}
              >
                <SelectTrigger className="w-[160px]">
                  <SelectValue placeholder="Wszystkie źródła" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Wszystkie źródła</SelectItem>
                  <SelectItem value="web_form">Formularz</SelectItem>
                  <SelectItem value="mobile">Mobile</SelectItem>
                  <SelectItem value="api">API</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1">
              <Label className="text-xs text-muted-foreground">Tag</Label>
              <Select
                value={tagFilter}
                onValueChange={(v) => updateFilter(() => setTagFilter(v))}
              >
                <SelectTrigger className="w-[160px]">
                  <SelectValue placeholder="Wszystkie tagi" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Wszystkie tagi</SelectItem>
                  {staleTagId !== null && (
                    <SelectItem value={staleTagId.toString()}>
                      Usunięty tag (ID: {staleTagId})
                    </SelectItem>
                  )}
                  {tags?.map((tag) => (
                    <SelectItem key={tag.id} value={tag.id.toString()}>
                      {tag.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {staleTagId !== null && (
                <p className="max-w-[220px] text-xs text-destructive" role="status">
                  Ten tag został usunięty. Wybierz inny tag albo „Wszystkie tagi”, aby naprawić filtr.
                </p>
              )}
            </div>

            <div className="space-y-1">
              <Label className="text-xs text-muted-foreground">Data od</Label>
              <Input
                type="date"
                value={dateFrom}
                onChange={(e) => updateFilter(() => setDateFrom(e.target.value))}
                className="w-[150px]"
              />
            </div>

            <div className="space-y-1">
              <Label className="text-xs text-muted-foreground">Data do</Label>
              <Input
                type="date"
                value={dateTo}
                onChange={(e) => updateFilter(() => setDateTo(e.target.value))}
                className="w-[150px]"
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs text-muted-foreground">Odpowiedzialny</Label>
              <Select value={assigneeFilter} onValueChange={(v) => updateFilter(() => setAssigneeFilter(v))}>
                <SelectTrigger className="w-[180px]"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Wszystkie osoby</SelectItem>
                  <SelectItem value="me">Przypisane do mnie</SelectItem>
                  <SelectItem value="unassigned">Nieprzypisane</SelectItem>
                  {assignableMembers.map((m) => <SelectItem key={m.userId} value={m.userId}>{m.displayName}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label className="text-xs text-muted-foreground">Termin</Label>
              <Select value={deadlineFilter} onValueChange={(v) => updateFilter(() => setDeadlineFilter(v))}>
                <SelectTrigger className="w-[170px]"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Wszystkie terminy</SelectItem>
                  <SelectItem value="overdue">Opóźnione</SelectItem>
                  <SelectItem value="due_soon">Zbliża się termin</SelectItem>
                  <SelectItem value="upcoming">Zaplanowane</SelectItem>
                  <SelectItem value="none">Bez terminu</SelectItem>
                  <SelectItem value="closed">Zamknięte</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label className="text-xs text-muted-foreground">Priorytet</Label>
              <Select value={priorityFilter} onValueChange={(v) => updateFilter(() => setPriorityFilter(v))}>
                <SelectTrigger className="w-[150px]"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Wszystkie</SelectItem>
                  <SelectItem value="urgent">Pilny</SelectItem>
                  <SelectItem value="high">Wysoki</SelectItem>
                  <SelectItem value="normal">Normalny</SelectItem>
                  <SelectItem value="low">Niski</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {hasActiveFilters && (
              <Button variant="ghost" size="sm" onClick={clearFilters} className="self-end text-muted-foreground">
                <X className="mr-1 h-3 w-3" />
                Wyczyść
              </Button>
            )}
          </div>
        </CardHeader>
        <CardContent>
          {canEdit && (data?.total ?? 0) > 0 && (
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm text-muted-foreground">
                {allMatchingSelected
                  ? excludedRecordIds.length === 0
                    ? `Zaznaczono cały zestaw: ${data?.total ?? 0} rekordów pasujących do filtrów.`
                    : `Zaznaczono ${selectedCount} z ${data?.total ?? 0} rekordów pasujących do filtrów; pominięto ${excludedRecordIds.length}.`
                  : "Zaznaczenie pola w tabeli obejmuje tylko widoczne rekordy."}
              </p>
              {allMatchingSelected ? (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={clearSelection}
                  disabled={busyBulkTags}
                >
                  Odznacz cały zestaw
                </Button>
              ) : (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={selectAllMatching}
                  disabled={busyBulkTags}
                >
                  Zaznacz wszystkie {data?.total ?? 0} pasujące rekordy
                </Button>
              )}
            </div>
          )}
          {canEdit && selectedCount > 0 && (
            <div className="mb-4 flex flex-wrap items-end gap-3 rounded-md border bg-muted/30 p-3">
              <p className="mr-auto self-center text-sm font-medium" aria-live="polite">
                Zaznaczono: {selectedCount}
                {allMatchingSelected && (
                  <span className="ml-2 text-xs font-normal text-muted-foreground">
                    {excludedRecordIds.length === 0
                      ? "Cały wynik filtrowania"
                      : `Wynik z wyjątkami (${excludedRecordIds.length} pominięto)`}
                  </span>
                )}
                {!allMatchingSelected && selectedRecordIds.length === MAX_BULK_RECORDS && (
                  <span className="ml-2 text-xs font-normal text-muted-foreground">
                    Maksymalnie 200 rekordów naraz.
                  </span>
                )}
              </p>
              <div className="space-y-1">
                <Label id="bulk-tags-label" className="text-xs text-muted-foreground">
                  Tagi
                </Label>
                <Popover>
                  <PopoverTrigger asChild>
                    <Button
                      id="bulk-tags"
                      type="button"
                      variant="outline"
                      className="w-[220px] justify-between font-normal"
                      aria-labelledby="bulk-tags-label"
                      aria-label={`Wybierz tagi. Wybrano: ${bulkTagIds.length}`}
                      disabled={busyBulkTags}
                    >
                      {bulkTagIds.length === 0
                        ? "Wybierz tagi"
                        : `Wybrano tagów: ${bulkTagIds.length}`}
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent align="start" className="w-[260px] p-2">
                    <div className="max-h-64 space-y-1 overflow-y-auto">
                      {tags?.map((tag) => (
                        <label
                          key={tag.id}
                          className="flex cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-sm hover:bg-accent"
                        >
                          <Checkbox
                            checked={bulkTagIds.includes(tag.id)}
                            disabled={
                              !bulkTagIds.includes(tag.id) &&
                              bulkTagIds.length >= MAX_BULK_TAGS
                            }
                            onCheckedChange={(checked) =>
                              setBulkTagIds((current) =>
                                checked === true
                                  ? [...current, tag.id]
                                  : current.filter((id) => id !== tag.id),
                              )
                            }
                          />
                          <span className="truncate">{tag.name}</span>
                        </label>
                      ))}
                      {(!tags || tags.length === 0) && (
                        <p className="px-2 py-1.5 text-sm text-muted-foreground">
                          Brak dostępnych tagów.
                        </p>
                      )}
                    </div>
                    <p className="px-2 pt-2 text-xs text-muted-foreground">
                      Można wybrać do {MAX_BULK_TAGS} tagów.
                    </p>
                  </PopoverContent>
                </Popover>
              </div>
              <Button
                variant="outline"
                onClick={() => void changeSelectedTag("add")}
                disabled={bulkTagIds.length === 0 || busyBulkTags}
              >
                {busyBulkTags && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                Dodaj tagi
              </Button>
              <Button
                variant="outline"
                onClick={() => void changeSelectedTag("remove")}
                disabled={bulkTagIds.length === 0 || busyBulkTags}
              >
                Usuń tagi
              </Button>
            </div>
          )}
          {isLoading ? (
            <div className="space-y-2">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
            </div>
          ) : (
            <div className="rounded-md border">
              <Table>
                <TableHeader>
                  <TableRow>
                    {canEdit && (
                      <TableHead className="w-10">
                        <Checkbox
                          aria-label="Zaznacz wszystkie widoczne rekordy"
                          checked={
                            allVisibleSelected
                              ? true
                              : someVisibleSelected
                                ? "indeterminate"
                                : false
                          }
                          onCheckedChange={toggleVisibleRecords}
                          disabled={
                            visibleRecords.length === 0 ||
                            busyBulkTags ||
                            (allMatchingSelected &&
                              excludedRecordIds.length + visibleRecords.filter(
                                (record) => !excludedRecordIds.includes(record.id),
                              ).length > MAX_BULK_RECORDS &&
                              !allVisibleSelected)
                          }
                        />
                      </TableHead>
                    )}
                    <TableHead>Tytuł</TableHead>
                    <TableHead>Źródło</TableHead>
                    <TableHead>Tagi</TableHead>
                    <TableHead>Data utworzenia</TableHead>
                    <TableHead className="text-right">Akcje</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(data?.records?.length ?? 0) === 0 ? (
                    <TableRow>
                      <TableCell colSpan={canEdit ? 6 : 5} className="text-center text-muted-foreground h-24">
                        Brak rekordów
                      </TableCell>
                    </TableRow>
                  ) : (
                    data?.records.map((record) => (
                      <TableRow key={record.id}>
                        {canEdit && (
                          <TableCell>
                            <Checkbox
                              aria-label={`Zaznacz rekord: ${record.title}`}
                              checked={
                                allMatchingSelected
                                  ? !excludedRecordIds.includes(record.id)
                                  : selectedRecordIds.includes(record.id)
                              }
                              onCheckedChange={(checked) =>
                                toggleRecordSelection(record.id, checked)
                              }
                              disabled={
                                busyBulkTags ||
                                (allMatchingSelected
                                  ? !excludedRecordIds.includes(record.id) &&
                                    excludedRecordIds.length >= MAX_BULK_RECORDS
                                  : !selectedRecordIds.includes(record.id) &&
                                  selectedRecordIds.length >= MAX_BULK_RECORDS)
                              }
                            />
                          </TableCell>
                        )}
                        <TableCell className="font-medium">
                          <div>{record.title}</div>
                          <WorkBadges
                            assigneeName={record.assigneeName}
                            assigneeActive={record.assigneeActive}
                            priority={record.priority}
                            dueAt={record.dueAt}
                            dueTimezone={record.dueTimezone}
                            deadlineStatus={record.deadlineStatus}
                          />
                          {record.hasSourceDocument && (
                            <span className="text-xs font-normal text-muted-foreground">
                              Oryginał dostępny
                            </span>
                          )}
                        </TableCell>
                        <TableCell>
                          <Badge variant="outline">{record.source}</Badge>
                        </TableCell>
                        <TableCell>
                          <div className="flex flex-wrap gap-1">
                            {record.tags.map((tag) => (
                              <Badge
                                key={tag.id}
                                style={{ backgroundColor: tag.color, color: "white" }}
                                variant="secondary"
                              >
                                {tag.name}
                              </Badge>
                            ))}
                          </div>
                        </TableCell>
                        <TableCell>{format(new Date(record.createdAt), "yyyy-MM-dd HH:mm")}</TableCell>
                        <TableCell className="text-right">
                          <Link href={`/records/${record.id}`}>
                            <Button variant="ghost" size="sm">
                              {canEdit ? "Edytuj" : "Szczegóły"}
                            </Button>
                          </Link>
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </div>
          )}

          {(data?.total ?? 0) > limit && (
            <div className="flex items-center justify-between mt-4">
              <p className="text-sm text-muted-foreground">
                Pokazano {(page - 1) * limit + 1}–{Math.min(page * limit, data?.total ?? 0)} z {data?.total} rekordów
              </p>
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setPage((p) => p - 1)}
                  disabled={page === 1}
                >
                  Poprzednia
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setPage((p) => p + 1)}
                  disabled={page * limit >= (data?.total ?? 0)}
                >
                  Następna
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
