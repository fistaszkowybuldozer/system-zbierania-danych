import { useState } from "react";
import { Link } from "wouter";
import {
  useGetMyTasks,
  useGetTeamWorkload,
  getGetTeamWorkloadQueryKey,
  type WorkPriority,
} from "@workspace/api-client-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  AlertTriangle,
  Briefcase,
  CalendarClock,
  CheckCircle2,
  Clock,
  FileText,
  Inbox,
  Users,
} from "lucide-react";
import { useWorkspace } from "@/lib/workspace-context";
import {
  DEADLINE_BADGE_CLASSES,
  DEADLINE_STATUS_LABELS,
  formatDueAt,
  PRIORITY_BADGE_CLASSES,
  PRIORITY_LABELS,
} from "@/lib/work";

const selectClass =
  "flex h-9 rounded-md border border-input bg-background px-3 py-1 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";

export default function MyTasksPage() {
  const { role } = useWorkspace();
  const isCoordinator = role === "administrator" || role === "operator";
  const [tab, setTab] = useState<"my" | "team">("my");

  // My tasks filters
  const [entityType, setEntityType] = useState<"all" | "record" | "case">("all");
  const [deadlineStatus, setDeadlineStatus] = useState<
    "all" | "overdue" | "due_soon" | "upcoming" | "none" | "closed"
  >("all");
  const [priority, setPriority] = useState<string>("all");
  const [includeClosed, setIncludeClosed] = useState(false);

  const myTasks = useGetMyTasks({
    entityType,
    deadlineStatus,
    priority: priority === "all" ? undefined : (priority as WorkPriority),
    includeClosed,
  });

  const workload = useGetTeamWorkload(
    {
      entityType,
      priority: priority === "all" ? undefined : (priority as WorkPriority),
      includeClosed,
    },
    {
      query: {
        enabled: isCoordinator && tab === "team",
        queryKey: getGetTeamWorkloadQueryKey({
          entityType,
          priority: priority === "all" ? undefined : (priority as WorkPriority),
          includeClosed,
        }),
      },
    },
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Moje zadania</h1>
          <p className="text-sm text-muted-foreground">
            Przypisane sprawy i rekordy wymagające działania, z uwzględnieniem terminów i priorytetów.
          </p>
        </div>
        {isCoordinator && (
          <div className="flex rounded-md border bg-background p-1" role="tablist">
            <Button
              type="button"
              size="sm"
              variant={tab === "my" ? "secondary" : "ghost"}
              onClick={() => setTab("my")}
              data-testid="tab-my-tasks"
            >
              Moje zadania
            </Button>
            <Button
              type="button"
              size="sm"
              variant={tab === "team" ? "secondary" : "ghost"}
              onClick={() => setTab("team")}
              data-testid="tab-team-workload"
            >
              <Users className="mr-1.5 h-4 w-4" />
              Obciążenie zespołu
            </Button>
          </div>
        )}
      </div>

      {/* Shared filter bar */}
      <Card>
        <CardContent className="flex flex-wrap items-end gap-4 pt-4">
          <div className="space-y-1">
            <Label className="text-xs text-muted-foreground">Typ</Label>
            <select
              className={selectClass}
              value={entityType}
              onChange={(e) => setEntityType(e.target.value as "all" | "record" | "case")}
              data-testid="filter-work-entity-type"
            >
              <option value="all">Sprawy i rekordy</option>
              <option value="case">Tylko sprawy</option>
              <option value="record">Tylko rekordy</option>
            </select>
          </div>

          {tab === "my" && (
            <div className="space-y-1">
              <Label className="text-xs text-muted-foreground">Termin</Label>
              <select
                className={selectClass}
                value={deadlineStatus}
                onChange={(e) =>
                  setDeadlineStatus(
                    e.target.value as
                      | "all"
                      | "overdue"
                      | "due_soon"
                      | "upcoming"
                      | "none"
                      | "closed",
                  )
                }
                data-testid="filter-work-deadline"
              >
                <option value="all">Wszystkie terminy</option>
                <option value="overdue">Opóźnione</option>
                <option value="due_soon">Zbliża się termin</option>
                <option value="upcoming">Zaplanowane</option>
                <option value="none">Bez terminu</option>
                {includeClosed && <option value="closed">Zamknięte</option>}
              </select>
            </div>
          )}

          <div className="space-y-1">
            <Label className="text-xs text-muted-foreground">Priorytet</Label>
            <select
              className={selectClass}
              value={priority}
              onChange={(e) => setPriority(e.target.value)}
              data-testid="filter-work-priority"
            >
              <option value="all">Wszystkie priorytety</option>
              <option value="urgent">Pilny</option>
              <option value="high">Wysoki</option>
              <option value="normal">Normalny</option>
              <option value="low">Niski</option>
            </select>
          </div>

          <label className="flex items-center gap-2 pb-1.5 text-sm text-muted-foreground">
            <Switch
              checked={includeClosed}
              onCheckedChange={setIncludeClosed}
              data-testid="switch-include-closed"
            />
            Pokaż zamknięte
          </label>
        </CardContent>
      </Card>

      {tab === "my" ? (
        <div className="space-y-4">
          {myTasks.isLoading ? (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {[0, 1, 2, 3].map((i) => (
                <Skeleton key={i} className="h-24 rounded-xl" />
              ))}
            </div>
          ) : myTasks.data ? (
            <>
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <Card
                  className="cursor-pointer transition-colors hover:border-primary/40"
                  onClick={() => setDeadlineStatus("all")}
                >
                  <CardHeader className="flex flex-row items-center justify-between pb-2">
                    <CardTitle className="text-sm font-medium">Otwarte przypisane</CardTitle>
                    <Clock className="h-4 w-4 text-muted-foreground" />
                  </CardHeader>
                  <CardContent>
                    <div className="text-2xl font-bold" data-testid="stat-my-open">
                      {myTasks.data.summary.total}
                    </div>
                  </CardContent>
                </Card>

                <Card
                  className="cursor-pointer transition-colors hover:border-destructive/50"
                  onClick={() => setDeadlineStatus("overdue")}
                >
                  <CardHeader className="flex flex-row items-center justify-between pb-2">
                    <CardTitle className="text-sm font-medium text-destructive">Opóźnione</CardTitle>
                    <AlertTriangle className="h-4 w-4 text-destructive" />
                  </CardHeader>
                  <CardContent>
                    <div className="text-2xl font-bold text-destructive" data-testid="stat-my-overdue">
                      {myTasks.data.summary.overdue}
                    </div>
                  </CardContent>
                </Card>

                <Card
                  className="cursor-pointer transition-colors hover:border-amber-400"
                  onClick={() => setDeadlineStatus("due_soon")}
                >
                  <CardHeader className="flex flex-row items-center justify-between pb-2">
                    <CardTitle className="text-sm font-medium text-amber-700">
                      Zbliża się termin
                    </CardTitle>
                    <CalendarClock className="h-4 w-4 text-amber-600" />
                  </CardHeader>
                  <CardContent>
                    <div className="text-2xl font-bold text-amber-700" data-testid="stat-my-due-soon">
                      {myTasks.data.summary.dueSoon}
                    </div>
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader className="flex flex-row items-center justify-between pb-2">
                    <CardTitle className="text-sm font-medium">Zamknięte</CardTitle>
                    <CheckCircle2 className="h-4 w-4 text-muted-foreground" />
                  </CardHeader>
                  <CardContent>
                    <div className="text-2xl font-bold" data-testid="stat-my-closed">
                      {myTasks.data.summary.closed}
                    </div>
                  </CardContent>
                </Card>
              </div>

              <Card>
                <CardHeader>
                  <CardTitle className="text-base">Lista przypisanych prac</CardTitle>
                  <CardDescription>
                    Zamknięte i zarchiwizowane sprawy nie są oznaczane jako opóźnione.
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  {myTasks.data.items.length === 0 ? (
                    <div className="flex flex-col items-center justify-center py-10 text-muted-foreground">
                      <Inbox className="mb-2 h-8 w-8 opacity-40" />
                      <p className="text-sm">Brak zadań pasujących do wybranych filtrów.</p>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {myTasks.data.items.map((item) => {
                        const href =
                          item.entityType === "case"
                            ? `/cases/${item.entityId}`
                            : `/records/${item.entityId}`;
                        return (
                          <Link key={`${item.entityType}-${item.entityId}`} href={href}>
                            <div
                              className="flex flex-wrap items-start justify-between gap-3 rounded-lg border px-4 py-3 transition-colors hover:bg-muted/50 cursor-pointer"
                              data-testid={`task-item-${item.entityType}-${item.entityId}`}
                            >
                              <div className="min-w-0 flex-1 space-y-1">
                                <div className="flex flex-wrap items-center gap-2">
                                  {item.entityType === "case" ? (
                                    <Briefcase className="h-4 w-4 shrink-0 text-primary" />
                                  ) : (
                                    <FileText className="h-4 w-4 shrink-0 text-muted-foreground" />
                                  )}
                                  <span className="font-medium text-sm truncate">{item.title}</span>
                                  <Badge variant="outline" className="text-[10px]">
                                    {item.entityType === "case" ? "Sprawa" : "Rekord"}
                                  </Badge>
                                  {item.workflowStatusLabel && (
                                    <Badge
                                      className="text-[10px]"
                                      style={
                                        item.workflowStatusColor
                                          ? { backgroundColor: item.workflowStatusColor, color: "#fff" }
                                          : undefined
                                      }
                                    >
                                      {item.workflowStatusLabel}
                                    </Badge>
                                  )}
                                  {item.archived && (
                                    <Badge variant="outline" className="text-[10px]">
                                      Archiwum
                                    </Badge>
                                  )}
                                </div>
                                {item.subtitle && (
                                  <p className="line-clamp-1 text-xs text-muted-foreground">
                                    {item.subtitle}
                                  </p>
                                )}
                              </div>
                              <div className="flex flex-wrap items-center gap-1.5">
                                {item.priority && (
                                  <Badge
                                    variant="outline"
                                    className={`text-[11px] ${PRIORITY_BADGE_CLASSES[item.priority]}`}
                                  >
                                    {PRIORITY_LABELS[item.priority]}
                                  </Badge>
                                )}
                                <Badge
                                  variant="outline"
                                  className={`text-[11px] ${DEADLINE_BADGE_CLASSES[item.deadlineStatus]}`}
                                >
                                  {item.dueAt
                                    ? `${DEADLINE_STATUS_LABELS[item.deadlineStatus]} · ${formatDueAt(item.dueAt, item.dueTimezone)}`
                                    : DEADLINE_STATUS_LABELS[item.deadlineStatus]}
                                </Badge>
                              </div>
                            </div>
                          </Link>
                        );
                      })}
                    </div>
                  )}
                </CardContent>
              </Card>
            </>
          ) : (
            <p role="alert" className="text-sm text-destructive">
              Nie udało się wczytać Twoich zadań.
            </p>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          {workload.isLoading ? (
            <Skeleton className="h-64 w-full rounded-xl" />
          ) : workload.data ? (
            <>
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <Card>
                  <CardHeader className="pb-2">
                    <CardTitle className="text-sm font-medium">Wszystkie otwarte</CardTitle>
                  </CardHeader>
                  <CardContent>
                    <div className="text-2xl font-bold" data-testid="stat-team-open">
                      {workload.data.summary.totalOpen}
                    </div>
                  </CardContent>
                </Card>
                <Card>
                  <CardHeader className="pb-2">
                    <CardTitle className="text-sm font-medium">Nieprzypisane</CardTitle>
                  </CardHeader>
                  <CardContent>
                    <div className="text-2xl font-bold" data-testid="stat-team-unassigned">
                      {workload.data.summary.unassigned}
                    </div>
                  </CardContent>
                </Card>
                <Card>
                  <CardHeader className="pb-2">
                    <CardTitle className="text-sm font-medium text-destructive">Opóźnione</CardTitle>
                  </CardHeader>
                  <CardContent>
                    <div className="text-2xl font-bold text-destructive" data-testid="stat-team-overdue">
                      {workload.data.summary.overdue}
                    </div>
                  </CardContent>
                </Card>
                <Card>
                  <CardHeader className="pb-2">
                    <CardTitle className="text-sm font-medium text-amber-700">
                      Zbliża się termin
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    <div className="text-2xl font-bold text-amber-700" data-testid="stat-team-due-soon">
                      {workload.data.summary.dueSoon}
                    </div>
                  </CardContent>
                </Card>
              </div>

              <Card>
                <CardHeader>
                  <CardTitle className="text-base">Obciążenie według osoby</CardTitle>
                  <CardDescription>
                    Zestawienie obejmuje wyłącznie sprawy i rekordy, do których masz uprawnienia w aktywnej przestrzeni.
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <div className="rounded-md border">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Osoba</TableHead>
                          <TableHead className="text-right">Otwarte</TableHead>
                          <TableHead className="text-right">Opóźnione</TableHead>
                          <TableHead className="text-right">Zbliża się</TableHead>
                          <TableHead className="text-right">Pilne / Wysokie</TableHead>
                          <TableHead>Według stanu</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {workload.data.byAssignee.map((row) => (
                          <TableRow key={row.assigneeId ?? "unassigned"}>
                            <TableCell>
                              <div className="font-medium text-sm">
                                {row.assigneeName}
                                {row.assigneeId && !row.active && (
                                  <Badge variant="outline" className="ml-2 text-[10px]">
                                    Były członek
                                  </Badge>
                                )}
                              </div>
                              {row.assigneeEmail && (
                                <div className="text-xs text-muted-foreground">
                                  {row.assigneeEmail}
                                </div>
                              )}
                            </TableCell>
                            <TableCell className="text-right font-medium">
                              {row.totalOpen}
                            </TableCell>
                            <TableCell className="text-right">
                              {row.overdue > 0 ? (
                                <Badge variant="outline" className={DEADLINE_BADGE_CLASSES.overdue}>
                                  {row.overdue}
                                </Badge>
                              ) : (
                                "0"
                              )}
                            </TableCell>
                            <TableCell className="text-right">
                              {row.dueSoon > 0 ? (
                                <Badge variant="outline" className={DEADLINE_BADGE_CLASSES.due_soon}>
                                  {row.dueSoon}
                                </Badge>
                              ) : (
                                "0"
                              )}
                            </TableCell>
                            <TableCell className="text-right text-sm">
                              {row.byPriority.urgent + row.byPriority.high}
                            </TableCell>
                            <TableCell>
                              <div className="flex flex-wrap gap-1">
                                {row.byStatus.length === 0 ? (
                                  <span className="text-xs text-muted-foreground">—</span>
                                ) : (
                                  row.byStatus.map((s) => (
                                    <Badge key={s.statusKey} variant="secondary" className="text-[11px]">
                                      {s.statusLabel}: {s.count}
                                    </Badge>
                                  ))
                                )}
                              </div>
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle className="text-base">Zestawienie według stanu procesu</CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="flex flex-wrap gap-2">
                    {workload.data.byStatus.map((status) => (
                      <div
                        key={status.statusKey}
                        className="flex items-center gap-2 rounded-md border px-3 py-2 text-sm"
                      >
                        <span className="font-medium">{status.statusLabel}</span>
                        <Badge variant="secondary">{status.count}</Badge>
                        {status.overdue > 0 && (
                          <Badge variant="outline" className={DEADLINE_BADGE_CLASSES.overdue}>
                            {status.overdue} opóźn.
                          </Badge>
                        )}
                      </div>
                    ))}
                    {workload.data.byStatus.length === 0 && (
                      <p className="text-sm text-muted-foreground">Brak widocznych prac.</p>
                    )}
                  </div>
                </CardContent>
              </Card>
            </>
          ) : (
            <p role="alert" className="text-sm text-destructive">
              Nie udało się wczytać zestawienia zespołu.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
