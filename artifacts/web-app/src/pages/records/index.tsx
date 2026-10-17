import { useState } from "react";
import {
  getGetMeQueryKey,
  getListRecordViewsQueryKey,
  useCreateRecordView,
  useDeleteRecordView,
  useGetMe,
  useListRecordViews,
  useListRecords,
  useListTags,
  useRenameRecordView,
} from "@workspace/api-client-react";
import type { RecordSource, RecordViewFilters } from "@workspace/api-client-react";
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
import { Pencil, Plus, Save, Trash2, X } from "lucide-react";
import { useUser } from "@clerk/react";
import { useToast } from "@/hooks/use-toast";

export default function RecordsList() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [sourceFilter, setSourceFilter] = useState<string>("all");
  const [tagFilter, setTagFilter] = useState<string>("all");
  const [dateFrom, setDateFrom] = useState<string>("");
  const [dateTo, setDateTo] = useState<string>("");
  const [page, setPage] = useState(1);
  const [selectedViewId, setSelectedViewId] = useState<number | null>(null);
  const [viewEditorMode, setViewEditorMode] = useState<"save" | "rename" | null>(null);
  const [viewName, setViewName] = useState("");
  const limit = 20;

  const { user } = useUser();
  const { data: me } = useGetMe({ query: { enabled: !!user, queryKey: getGetMeQueryKey() } });
  const { data: tags } = useListTags();
  const { data: savedViews = [], isLoading: viewsLoading } = useListRecordViews({
    query: { enabled: !!user, queryKey: getListRecordViewsQueryKey() },
  });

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
  const renameView = useRenameRecordView({
    mutation: {
      onSuccess: async () => {
        await refreshSavedViews();
        setViewEditorMode(null);
        setViewName("");
        toast({ title: "Nazwa widoku została zmieniona." });
      },
      onError: () => toast({ title: "Nie udało się zmienić nazwy widoku.", variant: "destructive" }),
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
    limit,
    offset: (page - 1) * limit,
  });

  const canEdit = me?.role === "administrator" || me?.role === "operator";

  const hasActiveFilters =
    sourceFilter !== "all" || tagFilter !== "all" || dateFrom !== "" || dateTo !== "";
  const selectedView = savedViews.find((view) => view.id === selectedViewId);
  const mutationPending = createView.isPending || renameView.isPending || deleteView.isPending;

  const currentFilters = (): RecordViewFilters => ({
    ...(sourceFilter !== "all" ? { source: sourceFilter as RecordSource } : {}),
    ...(tagFilter !== "all" ? { tagId: Number(tagFilter) } : {}),
    ...(dateFrom ? { from: dateFrom } : {}),
    ...(dateTo ? { to: dateTo } : {}),
  });

  const updateFilter = (update: () => void) => {
    update();
    setSelectedViewId(null);
    setPage(1);
  };

  const applySavedView = (value: string) => {
    if (value === "none") {
      setSelectedViewId(null);
      return;
    }
    const view = savedViews.find((item) => item.id === Number(value));
    if (!view) return;
    setSourceFilter(view.filters.source ?? "all");
    setTagFilter(view.filters.tagId?.toString() ?? "all");
    setDateFrom(view.filters.from ?? "");
    setDateTo(view.filters.to ?? "");
    setSelectedViewId(view.id);
    setPage(1);
  };

  const saveCurrentView = () => {
    const name = viewName.trim();
    if (!name) return;
    if (viewEditorMode === "rename" && selectedView) {
      renameView.mutate({ id: selectedView.id, data: { name } });
    } else if (viewEditorMode === "save") {
      createView.mutate({ data: { name, filters: currentFilters() } });
    }
  };

  const clearFilters = () => {
    setSourceFilter("all");
    setTagFilter("all");
    setDateFrom("");
    setDateTo("");
    setSelectedViewId(null);
    setPage(1);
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
                  {tags?.map((tag) => (
                    <SelectItem key={tag.id} value={tag.id.toString()}>
                      {tag.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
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

            {hasActiveFilters && (
              <Button variant="ghost" size="sm" onClick={clearFilters} className="self-end text-muted-foreground">
                <X className="mr-1 h-3 w-3" />
                Wyczyść
              </Button>
            )}
          </div>
        </CardHeader>
        <CardContent>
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
                      <TableCell colSpan={5} className="text-center text-muted-foreground h-24">
                        Brak rekordów
                      </TableCell>
                    </TableRow>
                  ) : (
                    data?.records.map((record) => (
                      <TableRow key={record.id}>
                        <TableCell className="font-medium">
                          <div>{record.title}</div>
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
