import { useState } from "react";
import { useListRecords, useListTags, useGetMe, getGetMeQueryKey } from "@workspace/api-client-react";
import type { RecordSource } from "@workspace/api-client-react";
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
import { Plus, X } from "lucide-react";
import { useUser } from "@clerk/react";

export default function RecordsList() {
  const [sourceFilter, setSourceFilter] = useState<string>("all");
  const [tagFilter, setTagFilter] = useState<string>("all");
  const [dateFrom, setDateFrom] = useState<string>("");
  const [dateTo, setDateTo] = useState<string>("");
  const [page, setPage] = useState(1);
  const limit = 20;

  const { user } = useUser();
  const { data: me } = useGetMe({ query: { enabled: !!user, queryKey: getGetMeQueryKey() } });
  const { data: tags } = useListTags();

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

  const clearFilters = () => {
    setSourceFilter("all");
    setTagFilter("all");
    setDateFrom("");
    setDateTo("");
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
              <Label className="text-xs text-muted-foreground">Źródło</Label>
              <Select
                value={sourceFilter}
                onValueChange={(v) => { setSourceFilter(v); setPage(1); }}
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
                onValueChange={(v) => { setTagFilter(v); setPage(1); }}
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
                onChange={(e) => { setDateFrom(e.target.value); setPage(1); }}
                className="w-[150px]"
              />
            </div>

            <div className="space-y-1">
              <Label className="text-xs text-muted-foreground">Data do</Label>
              <Input
                type="date"
                value={dateTo}
                onChange={(e) => { setDateTo(e.target.value); setPage(1); }}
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
