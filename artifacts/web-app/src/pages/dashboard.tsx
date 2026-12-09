import { useGetMyTasks, useGetRecordsSummary, useListRecords } from "@workspace/api-client-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, LineChart, Line } from "recharts";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { Database, Tag, Activity, FileText, AlertTriangle, Clock } from "lucide-react";
import { format } from "date-fns";
import { Link } from "wouter";

export default function Dashboard() {
  const { data: summary, isLoading: summaryLoading } = useGetRecordsSummary();
  const { data: recentData, isLoading: recentLoading } = useListRecords({ limit: 5, offset: 0 });
  const { data: myTasks } = useGetMyTasks();

  const isLoading = summaryLoading || recentLoading;

  if (isLoading) {
    return (
      <div className="space-y-4">
        <h1 className="text-2xl font-bold tracking-tight">Pulpit</h1>
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          <Skeleton className="h-[120px] rounded-xl" />
          <Skeleton className="h-[120px] rounded-xl" />
          <Skeleton className="h-[120px] rounded-xl" />
        </div>
        <div className="grid gap-4 md:grid-cols-2">
          <Skeleton className="h-[300px] rounded-xl" />
          <Skeleton className="h-[300px] rounded-xl" />
        </div>
        <Skeleton className="h-[300px] rounded-xl" />
        <Skeleton className="h-[240px] rounded-xl" />
      </div>
    );
  }

  const sourceLabelMap: Record<string, string> = {
    web_form: "Formularz",
    mobile: "Mobile",
    api: "API",
  };

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold tracking-tight">Pulpit</h1>

      {/* Stat cards */}
      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Wszystkie rekordy</CardTitle>
            <Database className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-3xl font-bold">{summary?.total ?? 0}</div>
            <p className="text-xs text-muted-foreground mt-1">łączna liczba w systemie</p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Aktywne tagi</CardTitle>
            <Tag className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-3xl font-bold">{summary?.byTag?.length ?? 0}</div>
            <p className="text-xs text-muted-foreground mt-1">tagi z przypisanymi rekordami</p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Źródła danych</CardTitle>
            <Activity className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-3xl font-bold">{summary?.bySource?.length ?? 0}</div>
            <p className="text-xs text-muted-foreground mt-1">aktywne źródła zbierania danych</p>
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-4 md:grid-cols-3">
        <Link href="/my-tasks">
          <Card className="cursor-pointer transition-colors hover:border-primary/50">
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
              <CardTitle className="text-sm font-medium">Moje otwarte zadania</CardTitle>
              <Clock className="h-4 w-4 text-muted-foreground" />
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold">{myTasks?.summary.total ?? 0}</div>
              <p className="mt-1 text-xs text-muted-foreground">Przypisane sprawy i rekordy</p>
            </CardContent>
          </Card>
        </Link>
        <Link href="/my-tasks">
          <Card className="cursor-pointer transition-colors hover:border-destructive/50">
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
              <CardTitle className="text-sm font-medium text-destructive">Zadania po terminie</CardTitle>
              <AlertTriangle className="h-4 w-4 text-destructive" />
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold text-destructive">{myTasks?.summary.overdue ?? 0}</div>
              <p className="mt-1 text-xs text-muted-foreground">Otwórz Moje zadania, aby je przejrzeć</p>
            </CardContent>
          </Card>
        </Link>
        <Link href="/my-tasks">
          <Card className="cursor-pointer transition-colors hover:border-amber-400">
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
              <CardTitle className="text-sm font-medium text-amber-700">Terminy zbliżające się</CardTitle>
              <Clock className="h-4 w-4 text-amber-600" />
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold text-amber-700">{myTasks?.summary.dueSoon ?? 0}</div>
              <p className="mt-1 text-xs text-muted-foreground">Sprawy i rekordy przypisane do Ciebie</p>
            </CardContent>
          </Card>
        </Link>
      </div>

      {/* Charts */}
      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Rekordy w czasie</CardTitle>
            <CardDescription>Liczba dodanych rekordów per miesiąc</CardDescription>
          </CardHeader>
          <CardContent className="h-[280px]">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={summary?.byMonth ?? []} margin={{ top: 5, right: 20, bottom: 5, left: 0 }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} />
                <XAxis dataKey="month" axisLine={false} tickLine={false} tick={{ fontSize: 12 }} />
                <YAxis axisLine={false} tickLine={false} tick={{ fontSize: 12 }} />
                <Tooltip />
                <Line type="monotone" dataKey="count" stroke="hsl(212, 100%, 48%)" strokeWidth={2} dot={{ r: 4 }} />
              </LineChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Podział według źródła</CardTitle>
            <CardDescription>Skąd pochodzą dane</CardDescription>
          </CardHeader>
          <CardContent className="h-[280px]">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={(summary?.bySource ?? []).map((s) => ({
                  ...s,
                  source: sourceLabelMap[s.source] ?? s.source,
                }))}
                margin={{ top: 5, right: 20, bottom: 5, left: 0 }}
              >
                <CartesianGrid strokeDasharray="3 3" vertical={false} />
                <XAxis dataKey="source" axisLine={false} tickLine={false} tick={{ fontSize: 12 }} />
                <YAxis axisLine={false} tickLine={false} tick={{ fontSize: 12 }} />
                <Tooltip />
                <Bar dataKey="count" fill="hsl(212, 100%, 48%)" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>
      </div>

      {/* By tag chart */}
      {(summary?.byTag?.length ?? 0) > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Podział według tagów</CardTitle>
            <CardDescription>Rekordy przypisane do poszczególnych tagów</CardDescription>
          </CardHeader>
          <CardContent className="h-[280px]">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={summary?.byTag ?? []}
                margin={{ top: 5, right: 20, bottom: 5, left: 0 }}
              >
                <CartesianGrid strokeDasharray="3 3" vertical={false} />
                <XAxis dataKey="tagName" axisLine={false} tickLine={false} tick={{ fontSize: 12 }} />
                <YAxis axisLine={false} tickLine={false} tick={{ fontSize: 12 }} />
                <Tooltip />
                <Bar
                  dataKey="count"
                  radius={[4, 4, 0, 0]}
                  fill="hsl(212, 100%, 48%)"
                />
              </BarChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>
      )}

      {/* Recent records */}
      <Card>
        <CardHeader className="flex flex-row items-center justify-between">
          <div>
            <CardTitle>Ostatnio dodane rekordy</CardTitle>
            <CardDescription>5 najnowszych wpisów w systemie</CardDescription>
          </div>
          <Link href="/records">
            <span className="text-sm text-primary hover:underline cursor-pointer">
              Pokaż wszystkie
            </span>
          </Link>
        </CardHeader>
        <CardContent>
          {(recentData?.records?.length ?? 0) === 0 ? (
            <div className="flex flex-col items-center justify-center py-8 text-muted-foreground">
              <FileText className="h-8 w-8 mb-2 opacity-40" />
              <p className="text-sm">Brak rekordów</p>
            </div>
          ) : (
            <div className="space-y-3">
              {recentData?.records?.map((record) => (
                <Link key={record.id} href={`/records/${record.id}`}>
                  <div className="flex items-start justify-between rounded-lg border px-4 py-3 hover:bg-muted/50 cursor-pointer transition-colors">
                    <div className="space-y-1 min-w-0 flex-1">
                      <p className="text-sm font-medium leading-none truncate">{record.title}</p>
                      <p className="text-xs text-muted-foreground line-clamp-1">{record.content}</p>
                      <div className="flex flex-wrap gap-1 pt-1">
                        {record.tags.map((tag) => (
                          <Badge
                            key={tag.id}
                            style={{ backgroundColor: tag.color, color: "white" }}
                            className="text-[10px] px-1.5 py-0"
                          >
                            {tag.name}
                          </Badge>
                        ))}
                      </div>
                    </div>
                    <div className="text-xs text-muted-foreground ml-4 shrink-0 pt-0.5">
                      {format(new Date(record.createdAt), "dd.MM.yyyy")}
                    </div>
                  </div>
                </Link>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
