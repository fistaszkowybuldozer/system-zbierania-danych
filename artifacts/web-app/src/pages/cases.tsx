import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useParams } from "wouter";
import {
  useListFolders, useCreateFolder, useUpdateFolder, useDeleteFolder,
  useListCases, useCreateCase, useGetCase, useUpdateCase, useDeleteCase,
  useSaveCaseLink, useRemoveCaseLink, useListObjectTypes,
  getGetCaseQueryKey,
  type Case, type CaseDetail, type Folder, type ObjectType,
} from "@workspace/api-client-react";
import { renderTemplate, validateValues, defaultValues, type FormDefinition, type FormValues } from "@workspace/api-client-react/forms";
import { Button } from "@/components/ui/button";
import { RecordAttachments } from "@/components/record-attachments";
import { DocumentAnalysisPanel } from "@/components/document-analysis-panel";
import { CaseWorkingNoteSection, DiscussionSection } from "@/components/discussion-section";
import { WorkflowPanel } from "@/components/workflow-panel";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import { useWorkspace } from "@/lib/workspace-context";
import { useListAssignableMembers } from "@workspace/api-client-react";
import { apiMessage, apiStatus, flattenFolderTree, folderAndDescendants, folderDestinations, folderPath, nextTemplateDescription } from "@/lib/cases";
import { ImpactConfirmDialog, RecordPickerDialog, useInvalidateOrganization, type ImpactTarget } from "@/components/case-shared";
import { TemplatePanel, TypedFieldsForm, VersionBadge, appendText, nativeSelectClass, pickKnownValues } from "@/components/typed-form";
import {
  Archive, ArchiveRestore, ArrowLeft, Briefcase, FileText, Folder as FolderIcon, FolderOpen, FolderPlus, Inbox,
  Layers, Link2, Loader2, Lock, MoreHorizontal, Pencil, Plus, RefreshCw, Search, Trash2, X,
  Paperclip,
} from "lucide-react";
import { WorkFieldsSection, WorkBadges, type WorkFieldsValue } from "@/components/work-fields";

type FolderFilter = "all" | "none" | number;

export default function CasesPage() {
  const { scopeKey } = useWorkspace();
  // Keyed by workspace scope: switching workspace drops all local form state.
  return <CasesWorkspace key={scopeKey} />;
}

function CasesWorkspace() {
  const params = useParams<{ id?: string }>();
  const [location, setLocation] = useLocation();
  const isNew = location.endsWith("/cases/new");
  const caseId = !isNew && params.id ? Number(params.id) : null;
  const { role, accountId } = useWorkspace();
  const canEdit = role === "administrator" || role === "operator";

  const folders = useListFolders();
  const cases = useListCases();
  const [filter, setFilter] = useState<FolderFilter>("all");
  const [showArchived, setShowArchived] = useState(false);
  const [search, setSearch] = useState("");
  const [assigneeFilter, setAssigneeFilter] = useState("all");
  const [deadlineFilter, setDeadlineFilter] = useState("all");
  const [priorityFilter, setPriorityFilter] = useState("all");
  const { data: assignableMembers = [] } = useListAssignableMembers();

  const folderList = folders.data ?? [];
  const visibleCases = useMemo(() => {
    const s = search.trim().toLowerCase();
    return (cases.data ?? [])
      .filter((c) => showArchived || !c.archived)
      .filter((c) => filter === "all" ? true : filter === "none" ? c.folderId == null : c.folderId === filter)
      .filter((c) => !s || c.subject.toLowerCase().includes(s) || c.description.toLowerCase().includes(s))
      .filter((c) => assigneeFilter === "all" || (assigneeFilter === "me" ? c.assigneeId === accountId : assigneeFilter === "unassigned" ? !c.assigneeId : c.assigneeId === assigneeFilter))
      .filter((c) => deadlineFilter === "all" || c.deadlineStatus === deadlineFilter)
      .filter((c) => priorityFilter === "all" || c.priority === priorityFilter)
      .sort((a, b) => Number(a.archived) - Number(b.archived) || b.id - a.id);
  }, [cases.data, filter, showArchived, search, assigneeFilter, deadlineFilter, priorityFilter, accountId]);

  const detailOpen = isNew || caseId != null;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Sprawy</h1>
          <p className="text-sm text-muted-foreground">Foldery i sprawy porządkują rekordy bez kopiowania plików. Jeden rekord może należeć do wielu spraw.</p>
        </div>
        <div className="flex items-center gap-2">
          {!canEdit && <Badge variant="outline" className="gap-1"><Lock className="h-3 w-3" />Tylko odczyt</Badge>}
          {canEdit && <Button onClick={() => setLocation("/cases/new")} data-testid="button-new-case"><Plus className="mr-2 h-4 w-4" />Nowa sprawa</Button>}
        </div>
      </div>

      <div className={cn("grid gap-4", detailOpen ? "lg:grid-cols-[240px_300px_1fr]" : "lg:grid-cols-[260px_1fr]")}>
        <FolderPane folders={folders} filter={filter} setFilter={setFilter} showArchived={showArchived} canEdit={canEdit} className={cn(detailOpen && "hidden lg:block")} />

        <section className={cn("space-y-3", detailOpen && "hidden lg:block")} aria-label="Lista spraw">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-0 flex-1">
              <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Szukaj w sprawach" className="pl-8" aria-label="Szukaj spraw" data-testid="input-search-cases" />
            </div>
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              <Switch checked={showArchived} onCheckedChange={setShowArchived} aria-label="Pokaż zarchiwizowane" data-testid="switch-show-archived" />Archiwum
            </label>
          </div>
          <div className="flex flex-wrap gap-2">
            <select className={nativeSelectClass} aria-label="Filtr osoby odpowiedzialnej" value={assigneeFilter} onChange={(e) => setAssigneeFilter(e.target.value)} data-testid="filter-case-assignee">
              <option value="all">Wszystkie osoby</option>
              <option value="me">Przypisane do mnie</option>
              <option value="unassigned">Nieprzypisane</option>
              {assignableMembers.map((m) => <option key={m.userId} value={m.userId}>{m.displayName}</option>)}
            </select>
            <select className={nativeSelectClass} aria-label="Filtr terminu" value={deadlineFilter} onChange={(e) => setDeadlineFilter(e.target.value)} data-testid="filter-case-deadline">
              <option value="all">Wszystkie terminy</option>
              <option value="overdue">Opóźnione</option>
              <option value="due_soon">Zbliża się termin</option>
              <option value="upcoming">Zaplanowane</option>
              <option value="none">Bez terminu</option>
              <option value="closed">Zamknięte</option>
            </select>
            <select className={nativeSelectClass} aria-label="Filtr priorytetu" value={priorityFilter} onChange={(e) => setPriorityFilter(e.target.value)} data-testid="filter-case-priority">
              <option value="all">Wszystkie priorytety</option>
              <option value="urgent">Pilny</option>
              <option value="high">Wysoki</option>
              <option value="normal">Normalny</option>
              <option value="low">Niski</option>
            </select>
          </div>
          {cases.isLoading ? <div className="space-y-2">{Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-16 w-full" />)}</div>
            : cases.isError ? <ErrorBox text="Nie udało się pobrać spraw." onRetry={() => void cases.refetch()} />
            : !visibleCases.length ? (
              <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed px-6 py-12 text-center" data-testid="empty-cases">
                <Inbox className="h-8 w-8 text-muted-foreground" />
                <p className="font-medium">Brak spraw w tym widoku</p>
                <p className="text-sm text-muted-foreground">{canEdit ? "Utwórz sprawę i powiąż z nią istniejące rekordy." : "Nie ma tu widocznych spraw."}</p>
              </div>
            ) : (
              <ul className="space-y-1.5">
                {visibleCases.map((c) => (
                  <li key={c.id}>
                    <Link href={`/cases/${c.id}`} data-testid={`card-case-${c.id}`}
                      className={cn("block rounded-lg border bg-card px-3 py-2.5 transition-colors hover:border-primary/40", caseId === c.id && "border-primary bg-primary/5", c.archived && "opacity-70")}>
                      <div className="flex items-start justify-between gap-2">
                        <p className="line-clamp-2 text-sm font-medium">{c.subject}</p>
                        <div className="flex shrink-0 items-center gap-1">
                          {c.workflowState && (
                            <Badge
                              className="text-[10px]"
                              style={c.workflowState.statusColor ? { backgroundColor: c.workflowState.statusColor, color: "#fff" } : undefined}
                            >
                              {c.workflowState.statusLabel}
                            </Badge>
                          )}
                          {c.archived && <Badge variant="outline" className="text-[10px]">Archiwum</Badge>}
                        </div>
                      </div>
                      <p className="mt-0.5 flex items-center gap-1 truncate text-xs text-muted-foreground">
                        <FolderIcon className="h-3 w-3 shrink-0" />{c.folderId == null ? "Bez folderu" : folderPath(folderList, c.folderId).join(" / ")}
                        {c.typedObject && <><span className="mx-1">·</span><Layers className="h-3 w-3" />v{c.typedObject.schemaVersion}</>}
                      </p>
                      <WorkBadges
                        assigneeName={c.assigneeName}
                        assigneeActive={c.assigneeActive}
                        priority={c.priority}
                        dueAt={c.dueAt}
                        dueTimezone={c.dueTimezone}
                        deadlineStatus={c.deadlineStatus}
                      />
                    </Link>
                  </li>
                ))}
              </ul>
            )}
        </section>

        {detailOpen && (
          <section aria-label="Szczegóły sprawy">
            <Button variant="ghost" size="sm" className="mb-2 lg:hidden" onClick={() => setLocation("/cases")}><ArrowLeft className="mr-1 h-4 w-4" />Lista spraw</Button>
            {isNew ? (canEdit ? <CaseEditor key="new" mode="new" folders={folderList} defaultFolderId={typeof filter === "number" ? filter : null} canEdit /> : <p className="text-sm text-muted-foreground">Odbiorca nie może tworzyć spraw.</p>)
              : caseId != null && Number.isSafeInteger(caseId) && caseId > 0 ? <CaseDetailLoader caseId={caseId} folders={folderList} canEdit={canEdit} />
              : <p className="text-sm text-muted-foreground">Nieprawidłowy identyfikator sprawy.</p>}
          </section>
        )}
      </div>
    </div>
  );
}

function ErrorBox({ text, onRetry }: { text: string; onRetry: () => void }) {
  return (
    <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-3 text-sm text-destructive">
      {text}<Button size="sm" variant="ghost" onClick={onRetry}><RefreshCw className="mr-1 h-3.5 w-3.5" />Ponów</Button>
    </div>
  );
}

/* ---------------- Folders ---------------- */

type FolderDialog = { mode: "create"; parentId: number | null } | { mode: "edit"; folder: Folder };

function FolderPane({ folders, filter, setFilter, showArchived, canEdit, className }: {
  folders: { data?: Folder[]; isLoading: boolean; isError: boolean; refetch: () => unknown }; filter: FolderFilter; setFilter: (f: FolderFilter) => void; showArchived: boolean; canEdit: boolean; className?: string;
}) {
  const { toast } = useToast();
  const invalidate = useInvalidateOrganization();
  const [dialog, setDialog] = useState<FolderDialog | null>(null);
  const [impact, setImpact] = useState<ImpactTarget | null>(null);
  const [impactError, setImpactError] = useState<string | null>(null);
  const list = folders.data ?? [];
  const tree = flattenFolderTree(list, showArchived);

  const update = useUpdateFolder();
  const del = useDeleteFolder();

  const restore = (f: Folder) => update.mutate({ id: f.id, data: { name: f.name, parentId: f.parentId, archived: false, expectedVersion: f.version } }, {
    onSuccess: () => { invalidate(); toast({ title: "Przywrócono folder" }); },
    onError: (e) => { invalidate(); toast({ title: "Nie przywrócono folderu", description: apiMessage(e), variant: "destructive" }); },
  });

  const confirmImpact = (version: number) => {
    if (!impact) return;
    const f = list.find((x) => x.id === impact.id);
    const done = { onSuccess: () => { invalidate(); setImpact(null); toast({ title: impact.action === "archive" ? "Zarchiwizowano folder" : "Usunięto folder" }); if (impact.action === "delete" && filter === impact.id) setFilter("all"); },
      onError: (e: unknown) => { invalidate(); setImpactError(apiMessage(e)); } };
    setImpactError(null);
    if (impact.action === "delete") del.mutate({ id: impact.id, params: { expectedVersion: version } }, done);
    else if (f) update.mutate({ id: f.id, data: { name: f.name, parentId: f.parentId, archived: true, expectedVersion: version } }, done);
  };

  const item = (key: FolderFilter, label: string, icon: React.ReactNode, depth = 0, extra?: React.ReactNode) => (
    <div className={cn("group flex items-center rounded-md", filter === key ? "bg-primary/10 text-primary" : "hover:bg-muted")} style={{ paddingLeft: depth * 14 }}>
      <button type="button" onClick={() => setFilter(key)} className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left text-sm" aria-current={filter === key} data-testid={`button-folder-${key}`}>
        {icon}<span className="truncate">{label}</span>
      </button>
      {extra}
    </div>
  );

  return (
    <aside className={cn("space-y-2 rounded-lg border bg-card p-2 h-fit", className)} aria-label="Foldery">
      <div className="flex items-center justify-between px-2 pt-1">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Foldery</p>
        {canEdit && <Button size="icon" variant="ghost" className="h-7 w-7" aria-label="Nowy folder" onClick={() => setDialog({ mode: "create", parentId: null })} data-testid="button-new-folder"><FolderPlus className="h-4 w-4" /></Button>}
      </div>
      {item("all", "Wszystkie sprawy", <Briefcase className="h-4 w-4 shrink-0" />)}
      {item("none", "Bez folderu", <Inbox className="h-4 w-4 shrink-0" />)}
      <div className="my-1 h-px bg-border" />
      {folders.isLoading ? <div className="space-y-1.5 p-1">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-7 w-full" />)}</div>
        : folders.isError ? <ErrorBox text="Nie udało się pobrać folderów." onRetry={() => void folders.refetch()} />
        : !tree.length ? <p className="px-2 py-3 text-xs text-muted-foreground">Brak folderów.{canEdit ? " Dodaj pierwszy przyciskiem powyżej." : ""}</p>
        : tree.map(({ folder: f, depth }) => (
          <div key={f.id} className={cn(f.archived && "opacity-60")}>
            {item(f.id, f.name, filter === f.id ? <FolderOpen className="h-4 w-4 shrink-0" /> : <FolderIcon className="h-4 w-4 shrink-0" />, depth,
              <>
                {f.archived && <Badge variant="outline" className="mr-1 text-[10px]">Archiwum</Badge>}
                {canEdit && (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button size="icon" variant="ghost" className="h-7 w-7 shrink-0 opacity-70 group-hover:opacity-100" aria-label={`Akcje folderu ${f.name}`} data-testid={`button-folder-actions-${f.id}`}><MoreHorizontal className="h-4 w-4" /></Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      {!f.archived && <DropdownMenuItem onClick={() => setDialog({ mode: "create", parentId: f.id })}><FolderPlus className="mr-2 h-4 w-4" />Nowy podfolder</DropdownMenuItem>}
                      <DropdownMenuItem onClick={() => setDialog({ mode: "edit", folder: f })} data-testid={`button-edit-folder-${f.id}`}><Pencil className="mr-2 h-4 w-4" />Zmień nazwę lub przenieś</DropdownMenuItem>
                      {f.archived
                        ? <DropdownMenuItem onClick={() => restore(f)} data-testid={`button-restore-folder-${f.id}`}><ArchiveRestore className="mr-2 h-4 w-4" />Przywróć</DropdownMenuItem>
                        : <DropdownMenuItem onClick={() => { setImpactError(null); setImpact({ entity: "folder", id: f.id, name: f.name, action: "archive" }); }} data-testid={`button-archive-folder-${f.id}`}><Archive className="mr-2 h-4 w-4" />Archiwizuj</DropdownMenuItem>}
                      <DropdownMenuSeparator />
                      <DropdownMenuItem className="text-destructive" onClick={() => { setImpactError(null); setImpact({ entity: "folder", id: f.id, name: f.name, action: "delete" }); }} data-testid={`button-delete-folder-${f.id}`}><Trash2 className="mr-2 h-4 w-4" />Usuń pusty folder</DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
              </>)}
          </div>
        ))}
      {dialog && <FolderFormDialog key={dialog.mode === "edit" ? `e${dialog.folder.id}:${dialog.folder.version}` : `c${dialog.parentId}`} dialog={dialog} folders={list} onClose={() => setDialog(null)} />}
      <ImpactConfirmDialog target={impact} currentVersion={impact ? list.find((x) => x.id === impact.id)?.version : undefined} onClose={() => setImpact(null)} onConfirm={confirmImpact} pending={update.isPending || del.isPending} error={impactError} />
    </aside>
  );
}

function FolderFormDialog({ dialog, folders, onClose }: { dialog: FolderDialog; folders: Folder[]; onClose: () => void }) {
  const { toast } = useToast();
  const invalidate = useInvalidateOrganization();
  const editing = dialog.mode === "edit" ? dialog.folder : null;
  const [name, setName] = useState(editing?.name ?? "");
  const [parentId, setParentId] = useState<number | null>(editing ? editing.parentId : dialog.mode === "create" ? dialog.parentId : null);
  const [error, setError] = useState<string | null>(null);
  const create = useCreateFolder({ mutation: {
    onSuccess: () => { invalidate(); toast({ title: "Utworzono folder" }); onClose(); },
    onError: (e) => setError(apiMessage(e)),
  } });
  const update = useUpdateFolder();
  const excluded = editing ? folderAndDescendants(folders, editing.id) : new Set<number>();
  const targets = folderDestinations(folders, excluded);
  const pending = create.isPending || update.isPending;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return setError("Podaj nazwę folderu.");
    setError(null);
    if (!editing) return create.mutate({ data: { name: trimmed, parentId } });
    update.mutate({ id: editing.id, data: { name: trimmed, parentId, archived: editing.archived, expectedVersion: editing.version } }, {
      onSuccess: () => { invalidate(); toast({ title: "Zapisano folder" }); onClose(); },
      onError: (err) => {
        invalidate();
        setError(apiStatus(err) === 409 ? "Folder został zmieniony przez kogoś innego. Zamknij okno i otwórz je ponownie, aby wczytać aktualną wersję." : apiMessage(err));
      },
    });
  };

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent data-testid="dialog-folder">
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>{editing ? "Edytuj folder" : "Nowy folder"}</DialogTitle>
            <DialogDescription>Foldery porządkują sprawy. Przeniesienie folderu przenosi całą jego zawartość.</DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="folder-name">Nazwa</Label>
            <Input id="folder-name" value={name} maxLength={200} onChange={(e) => setName(e.target.value)} autoFocus data-testid="input-folder-name" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="folder-parent">Folder nadrzędny</Label>
            <select id="folder-parent" className={nativeSelectClass} value={parentId ?? ""} onChange={(e) => setParentId(e.target.value ? Number(e.target.value) : null)} data-testid="select-folder-parent">
              <option value="">Poziom główny</option>
              {parentId != null && !targets.some((t) => t.folder.id === parentId) && <option value={parentId}>{folderPath(folders, parentId).join(" / ")}</option>}
              {targets.map(({ folder, depth }) => <option key={folder.id} value={folder.id}>{"\u00A0\u00A0".repeat(depth)}{folder.name}</option>)}
            </select>
          </div>
          {error && <p role="alert" className="text-sm text-destructive" data-testid="text-folder-error">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Anuluj</Button>
            <Button type="submit" disabled={pending} data-testid="button-save-folder">{pending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Zapisz</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/* ---------------- Case detail / editor ---------------- */

function CaseDetailLoader({ caseId, folders, canEdit }: { caseId: number; folders: Folder[]; canEdit: boolean }) {
  const q = useGetCase(caseId, { query: { enabled: caseId > 0, queryKey: getGetCaseQueryKey(caseId) } });
  const [epoch, setEpoch] = useState(0);
  if (q.isLoading) return <div className="space-y-3 rounded-lg border bg-card p-5"><Skeleton className="h-7 w-2/3" /><Skeleton className="h-24 w-full" /><Skeleton className="h-40 w-full" /></div>;
  if (q.isError || !q.data) {
    return apiStatus(q.error) === 404 || apiStatus(q.error) === 403
      ? <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">Sprawa nie istnieje lub nie masz do niej dostępu. <Link href="/cases" className="text-primary">Wróć do listy</Link></div>
      : <ErrorBox text="Nie udało się pobrać sprawy." onRetry={() => void q.refetch()} />;
  }
  return <CaseEditor key={`${caseId}:${epoch}`} mode="edit" detail={q.data} folders={folders} canEdit={canEdit}
    onConflict={async () => { await q.refetch(); setEpoch((e) => e + 1); }} />;
}

type TypedState = { typeId: number; schemaVersion: number; typeName: string; values: FormValues; definition: FormDefinition | null };

function latestPublished(t: ObjectType) {
  return [...t.versions].filter((v) => v.status === "published").sort((a, b) => b.version - a.version)[0];
}

function CaseEditor({ mode, detail, folders, defaultFolderId = null, canEdit, onConflict }: {
  mode: "new" | "edit"; detail?: CaseDetail; folders: Folder[]; defaultFolderId?: number | null; canEdit: boolean; onConflict?: () => Promise<void>;
}) {
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const invalidate = useInvalidateOrganization();
  const types = useListObjectTypes();
  const c: Case | undefined = detail?.case;
  const readOnly = !canEdit;

  const [subject, setSubject] = useState(c?.subject ?? "");
  const [description, setDescription] = useState(c?.description ?? "");
  const [notes, setNotes] = useState(c?.notes ?? "");
  const [folderId, setFolderId] = useState<number | null>(c ? c.folderId : defaultFolderId);
  const [workFields, setWorkFields] = useState<WorkFieldsValue>({
    assigneeId: c?.assigneeId ?? null,
    dueAt: c?.dueAt ?? null,
    dueTimezone: c?.dueTimezone ?? null,
    priority: c?.priority ?? null,
  });
  const [typed, setTyped] = useState<TypedState | null>(c?.typedObject ? { ...c.typedObject, typeName: "", definition: null } : null);
  const [showErrors, setShowErrors] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [templateBlocked, setTemplateBlocked] = useState(false);
  const lastAuto = useRef<string | null>(null);
  // Snapshot the form was initialised from; its version is the one we submit.
  const baseCase = useRef<Case | undefined>(c);
  const [outdated, setOutdated] = useState(false);

  const typeList = types.data ?? [];
  const pinnedType = typed ? typeList.find((t) => t.id === typed.typeId) : undefined;
  const definition = typed?.definition ?? pinnedType?.versions.find((v) => v.version === typed?.schemaVersion)?.definition ?? null;
  const pinnedStatus = pinnedType?.versions.find((v) => v.version === typed?.schemaVersion)?.status;
  const activeTypes = typeList.filter((t) => !t.retired && latestPublished(t)).sort((a, b) => a.position - b.position);

  const applyTemplate = (def: FormDefinition | null, values: FormValues) => {
    if (mode !== "new" || !def?.caseTemplate) return;
    let rendered: string;
    try { rendered = renderTemplate(def, values, "case"); } catch { return; }
    setDescription((cur) => {
      const r = nextTemplateDescription(cur, lastAuto.current, rendered);
      lastAuto.current = r.lastAuto;
      setTemplateBlocked(r.blocked);
      return r.description;
    });
  };

  const chooseType = (raw: string) => {
    if (!raw) { setTyped(null); setTemplateBlocked(false); return; }
    const t = activeTypes.find((x) => String(x.id) === raw);
    const v = t && latestPublished(t);
    if (!t || !v) return;
    const values = defaultValues(v.definition);
    setTyped({ typeId: t.id, schemaVersion: v.version, typeName: t.name, values, definition: v.definition });
    applyTemplate(v.definition, values);
  };

  const create = useCreateCase();
  const update = useUpdateCase();
  const del = useDeleteCase();
  const [impact, setImpact] = useState<ImpactTarget | null>(null);
  const [impactError, setImpactError] = useState<string | null>(null);

  const buildTypedObject = () => {
    if (!typed) return undefined;
    if (!definition) return { typeId: typed.typeId, schemaVersion: typed.schemaVersion, values: typed.values };
    const values = validateValues(definition, pickKnownValues(definition, typed.values));
    return { typeId: typed.typeId, schemaVersion: typed.schemaVersion, values };
  };

  const handleError = (e: unknown) => {
    invalidate({ caseId: c?.id });
    if (apiStatus(e) === 409 && onConflict) {
      toast({ title: "Konflikt wersji", description: "Sprawa została zmieniona przez kogoś innego. Wczytano aktualną wersję formularza.", variant: "destructive" });
      void onConflict();
      return;
    }
    setFormError(apiMessage(e));
  };

  const save = (e: React.FormEvent) => {
    e.preventDefault();
    setShowErrors(true);
    setFormError(null);
    if (!subject.trim()) return setFormError("Podaj temat sprawy.");
    let typedObject;
    try { typedObject = buildTypedObject(); } catch (err) { return setFormError(err instanceof Error ? err.message : "Popraw pola formularza."); }
    const base = { subject: subject.trim(), description, notes, folderId, ...workFields, ...(typedObject ? { typedObject } : {}) };
    if (mode === "new") {
      create.mutate({ data: base }, {
        onSuccess: (created) => { invalidate(); toast({ title: "Utworzono sprawę" }); setLocation(`/cases/${created.id}`); },
        onError: handleError,
      });
    } else if (c) {
      update.mutate({ id: c.id, data: { ...base, archived: c.archived, expectedVersion: baseCase.current?.version ?? c.version } }, {
        onSuccess: (updated) => { baseCase.current = updated; invalidate({ caseId: c.id, recordIds: detail?.links.map((l) => l.recordId) }); toast({ title: "Zapisano sprawę" }); },
        onError: handleError,
      });
    }
  };

  const setArchived = (archived: boolean, version: number) => {
    if (!c) return;
    let typedObject;
    try { typedObject = c.typedObject ?? undefined; } catch { typedObject = undefined; }
    update.mutate({ id: c.id, data: { subject: c.subject, description: c.description, notes: c.notes, folderId: c.folderId, assigneeId: c.assigneeId ?? null, dueAt: c.dueAt ?? null, dueTimezone: c.dueTimezone ?? null, priority: c.priority ?? null, ...(typedObject ? { typedObject } : {}), archived, expectedVersion: version } }, {
      onSuccess: () => { invalidate({ caseId: c.id, recordIds: detail?.links.map((l) => l.recordId) }); setImpact(null); toast({ title: archived ? "Zarchiwizowano sprawę" : "Przywrócono sprawę" }); },
      onError: (e) => { invalidate({ caseId: c.id }); if (impact) setImpactError(apiMessage(e)); else handleError(e); },
    });
  };

  const confirmImpact = (version: number) => {
    if (!c || !impact) return;
    setImpactError(null);
    if (impact.action === "archive") return setArchived(true, version);
    del.mutate({ id: c.id, params: { expectedVersion: version } }, {
      onSuccess: () => { invalidate({ recordIds: detail?.links.map((l) => l.recordId) }); setImpact(null); toast({ title: "Usunięto sprawę" }); setLocation("/cases"); },
      onError: (e) => { invalidate({ caseId: c.id }); setImpactError(apiMessage(e)); },
    });
  };

  const pending = create.isPending || update.isPending;
  const folderTargets = folderDestinations(folders);
  const b = baseCase.current;
  const dirty = mode === "new" || !!b && (subject !== b.subject || description !== b.description || notes !== b.notes || folderId !== b.folderId || JSON.stringify(workFields) !== JSON.stringify({ assigneeId: b.assigneeId ?? null, dueAt: b.dueAt ?? null, dueTimezone: b.dueTimezone ?? null, priority: b.priority ?? null }) || JSON.stringify(typed?.values ?? null) !== JSON.stringify(b.typedObject?.values ?? null));
  const loadFresh = () => {
    if (!c) return;
    baseCase.current = c;
    setSubject(c.subject); setDescription(c.description); setNotes(c.notes); setFolderId(c.folderId);
    setTyped(c.typedObject ? { ...c.typedObject, typeName: "", definition: null } : null);
    setWorkFields({
      assigneeId: c.assigneeId ?? null,
      dueAt: c.dueAt ?? null,
      dueTimezone: c.dueTimezone ?? null,
      priority: c.priority ?? null,
    });
    setOutdated(false); setFormError(null);
  };
  // Refetched detail (e.g. link changes bump version): re-init when clean, otherwise warn.
  useEffect(() => {
    if (!c || !baseCase.current || c.version === baseCase.current.version) return;
    if (dirty) setOutdated(true); else loadFresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [c?.version]);

  return (
    <div className="space-y-4">
      {c && <WorkflowPanel entityType="case" entityId={c.id} />}
      <form onSubmit={save} className="space-y-5 rounded-lg border bg-card p-5" data-testid="form-case">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-center gap-2">
            <div className="flex h-9 w-9 items-center justify-center rounded-md bg-primary/10 text-primary"><Briefcase className="h-4 w-4" /></div>
            <div>
              <p className="text-xs uppercase tracking-wide text-muted-foreground">{mode === "new" ? "Nowa sprawa" : `Sprawa #${c?.id} · wersja ${c?.version}`}</p>
              <p className="font-semibold leading-tight">{mode === "new" ? "Utwórz sprawę" : c?.subject}</p>
            </div>
          </div>
          {c && (
            <div className="flex items-center gap-1.5">
              {c.archived && <Badge variant="outline" data-testid="status-case-archived">Zarchiwizowana</Badge>}
              {canEdit && (c.archived
                ? <Button type="button" size="sm" variant="outline" disabled={update.isPending} onClick={() => setArchived(false, c.version)} data-testid="button-restore-case"><ArchiveRestore className="mr-1.5 h-4 w-4" />Przywróć</Button>
                : <Button type="button" size="sm" variant="outline" onClick={() => { setImpactError(null); setImpact({ entity: "case", id: c.id, name: c.subject, action: "archive" }); }} data-testid="button-archive-case"><Archive className="mr-1.5 h-4 w-4" />Archiwizuj</Button>)}
              {canEdit && <Button type="button" size="sm" variant="ghost" className="text-destructive" aria-label="Usuń sprawę" onClick={() => { setImpactError(null); setImpact({ entity: "case", id: c.id, name: c.subject, action: "delete" }); }} data-testid="button-delete-case"><Trash2 className="h-4 w-4" /></Button>}
            </div>
          )}
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="case-subject">Temat</Label>
          <Input id="case-subject" value={subject} maxLength={500} readOnly={readOnly} onChange={(e) => setSubject(e.target.value)} data-testid="input-case-subject" />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="case-folder">Folder</Label>
          <select id="case-folder" className={nativeSelectClass} disabled={readOnly} value={folderId ?? ""} onChange={(e) => setFolderId(e.target.value ? Number(e.target.value) : null)} data-testid="select-case-folder">
            <option value="">Bez folderu</option>
            {folderId != null && !folderTargets.some((t) => t.folder.id === folderId) && <option value={folderId}>{folderPath(folders, folderId).join(" / ")} (zarchiwizowany lub niedostępny)</option>}
            {folderTargets.map(({ folder, depth }) => <option key={folder.id} value={folder.id}>{"\u00A0\u00A0".repeat(depth)}{folder.name}</option>)}
          </select>
        </div>
        <WorkFieldsSection
          value={workFields}
          onChange={setWorkFields}
          existingAssigneeName={c?.assigneeName}
          existingAssigneeActive={c?.assigneeActive}
          deadlineStatus={c?.deadlineStatus}
          disabled={readOnly}
        />

        <section className="space-y-3 rounded-md border bg-gradient-to-b from-primary/[0.03] to-transparent p-3" data-testid="section-case-typed">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="flex items-center gap-1.5 text-sm font-semibold"><Layers className="h-4 w-4 text-primary" />Formularz sprawy</p>
            {typed && <span className="flex items-center gap-1.5 text-xs">{mode === "edit" && <Lock className="h-3 w-3 text-muted-foreground" />}{typed.typeName || pinnedType?.name || `Typ #${typed.typeId}`}<span className="rounded bg-muted px-1.5 py-0.5 font-mono">v{typed.schemaVersion}</span>{pinnedStatus && <VersionBadge status={pinnedStatus} />}</span>}
          </div>
          {types.isError && <p role="alert" className="text-xs text-destructive">Nie udało się pobrać typów obiektów. <button type="button" className="underline" onClick={() => void types.refetch()}>Ponów</button></p>}
          {mode === "new" && (types.isLoading ? <Skeleton className="h-9 w-full" /> : (
            <select aria-label="Typ obiektu sprawy" className={nativeSelectClass} value={typed ? String(typed.typeId) : ""} onChange={(e) => chooseType(e.target.value)} data-testid="select-case-type">
              <option value="">Bez formularza</option>
              {activeTypes.map((t) => <option key={t.id} value={t.id}>{t.name} — v{latestPublished(t)!.version}</option>)}
            </select>
          ))}
          {mode === "edit" && !typed && <p className="text-xs text-muted-foreground">Sprawa nie ma formularza.</p>}
          {mode === "edit" && typed && <p className="text-xs text-muted-foreground">Sprawa pozostaje przypięta do tej wersji formularza, również wycofanej; pola można nadal edytować.</p>}
          {typed && !definition && (types.isLoading ? <Skeleton className="h-9 w-full" /> : <p className="text-xs text-muted-foreground">Definicja wersji v{typed.schemaVersion} jest niedostępna. Wartości zostaną zachowane bez zmian.</p>)}
          {typed && definition && (
            <>
              <TypedFieldsForm definition={definition} values={typed.values} showErrors={showErrors} disabled={readOnly} idPrefix="case"
                onChange={(values) => { setTyped({ ...typed, values, definition }); applyTemplate(definition, values); }} />
              {!readOnly && <TemplatePanel definition={definition} values={typed.values} initialTarget="case" onAppendCase={(t) => { setDescription((d) => appendText(d, t)); setTemplateBlocked(false); }} />}
            </>
          )}
        </section>

        <div className="space-y-1.5">
          <Label htmlFor="case-description">Opis</Label>
          <Textarea id="case-description" rows={6} value={description} maxLength={50000} readOnly={readOnly} onChange={(e) => setDescription(e.target.value)} data-testid="input-case-description" />
          {templateBlocked && <p className="text-xs text-amber-700" data-testid="text-template-blocked">Opis wpisano ręcznie, więc szablon go nie zastępuje. Użyj przycisku dopisania w podglądzie szablonu.</p>}
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="case-notes">Notatki</Label>
          <Textarea id="case-notes" rows={4} value={notes} maxLength={50000} readOnly={readOnly} onChange={(e) => setNotes(e.target.value)} data-testid="input-case-notes" />
        </div>

        {outdated && <div role="alert" className="flex flex-wrap items-center gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900" data-testid="text-case-outdated">Sprawa zmieniła się na serwerze (wersja {c?.version}). Zapis Twoich zmian zostanie odrzucony jako konflikt.<Button type="button" size="sm" variant="outline" onClick={loadFresh} data-testid="button-load-fresh">Wczytaj aktualną wersję</Button></div>}
        {formError && <p role="alert" className="text-sm text-destructive" data-testid="text-case-error">{formError}</p>}
        {canEdit && (
          <div className="flex justify-end gap-2">
            {mode === "new" && <Button type="button" variant="outline" onClick={() => setLocation("/cases")}>Anuluj</Button>}
            <Button type="submit" disabled={pending || !dirty} data-testid="button-save-case">{pending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}{mode === "new" ? "Utwórz sprawę" : "Zapisz zmiany"}</Button>
          </div>
        )}
      </form>

      {detail && c && <CaseWorkingNoteSection caseId={c.id} />}
      {detail && c && <DiscussionSection entityType="case" entityId={c.id} />}
      {detail && c && <CaseLinks detail={detail} canEdit={canEdit} />}
      {detail && c && (
        <DocumentAnalysisPanel
          caseId={c.id}
          sources={detail.links.filter((link) => link.kind === "document").map((link) => ({
            recordId: link.recordId,
            title: link.title,
          }))}
          canWrite={canEdit}
        />
      )}
      <ImpactConfirmDialog target={impact} currentVersion={c?.version} onClose={() => setImpact(null)} onConfirm={confirmImpact} pending={update.isPending || del.isPending} error={impactError} />
    </div>
  );
}

function CaseLinks({ detail, canEdit }: { detail: CaseDetail; canEdit: boolean }) {
  const { toast } = useToast();
  const invalidate = useInvalidateOrganization();
  const [picker, setPicker] = useState(false);
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const save = useSaveCaseLink();
  const remove = useRemoveCaseLink();
  const caseId = detail.case.id;
  const [openFiles, setOpenFiles] = useState<Set<number>>(new Set());
  const linked = new Set(detail.links.map((l) => `${l.recordId}:${l.kind}`));

  const run = (kind: "document" | "object", recordId: number, op: "save" | "remove") => {
    const key = `${recordId}:${kind}`;
    setPendingKey(key);
    const m = op === "save" ? save : remove;
    m.mutate({ id: caseId, data: { recordId, kind } }, {
      onSuccess: () => { invalidate({ caseId, recordIds: [recordId] }); toast({ title: op === "save" ? "Powiązano rekord" : "Usunięto powiązanie" }); },
      onError: (e) => { invalidate({ caseId, recordIds: [recordId] }); toast({ title: "Operacja nie powiodła się", description: apiMessage(e), variant: "destructive" }); },
      onSettled: () => setPendingKey(null),
    });
  };

  return (
    <section className="space-y-3 rounded-lg border bg-card p-5" data-testid="section-case-links">
      <div className="flex items-center justify-between gap-2">
        <div>
          <p className="flex items-center gap-1.5 font-semibold"><Link2 className="h-4 w-4 text-primary" />Powiązane rekordy</p>
          <p className="text-xs text-muted-foreground">Pokazano powiązania widoczne dla Ciebie. Rekordy nie są kopiowane.</p>
        </div>
        {canEdit && <Button size="sm" variant="outline" onClick={() => setPicker(true)} data-testid="button-add-link"><Plus className="mr-1.5 h-4 w-4" />Powiąż rekord</Button>}
      </div>
      {!detail.links.length ? (
        <p className="rounded-md border border-dashed px-4 py-6 text-center text-sm text-muted-foreground" data-testid="empty-links">Brak widocznych powiązań.</p>
      ) : (
        <ul className="divide-y">
          {detail.links.map((l) => (
            <li key={`${l.recordId}:${l.kind}`} className="py-2" data-testid={`row-link-${l.recordId}-${l.kind}`}>
              <div className="flex items-center gap-3">
              {l.kind === "document" ? <FileText className="h-4 w-4 shrink-0 text-muted-foreground" /> : <Layers className="h-4 w-4 shrink-0 text-primary" />}
              <Link href={`/records/${l.recordId}`} className="min-w-0 flex-1 truncate text-sm hover:text-primary" data-testid={`link-case-record-${l.recordId}`}>{l.title}</Link>
              <Badge variant="outline" className="text-[10px]">{l.kind === "document" ? "Dokument" : "Obiekt"}</Badge>
              {l.kind === "document" && (
                <Button size="sm" variant="ghost" className="h-7" aria-expanded={openFiles.has(l.recordId)}
                  onClick={() => setOpenFiles((prev) => { const n = new Set(prev); if (n.has(l.recordId)) n.delete(l.recordId); else n.add(l.recordId); return n; })}
                  data-testid={`button-toggle-files-${l.recordId}`}>
                  <Paperclip className="mr-1 h-3.5 w-3.5" /> Pliki
                </Button>
              )}
              {canEdit && (
                <Button size="icon" variant="ghost" className="h-7 w-7" disabled={pendingKey !== null} aria-label={`Usuń powiązanie z ${l.title}`}
                  onClick={() => run(l.kind, l.recordId, "remove")} data-testid={`button-remove-link-${l.recordId}-${l.kind}`}>
                  {pendingKey === `${l.recordId}:${l.kind}` ? <Loader2 className="h-4 w-4 animate-spin" /> : <X className="h-4 w-4" />}
                </Button>
              )}
              </div>
              {l.kind === "document" && openFiles.has(l.recordId) && (
                <div className="mt-2 ml-7 rounded-md bg-muted/30 p-3"><RecordAttachments recordId={l.recordId} canEdit={canEdit} compact /></div>
              )}
            </li>
          ))}
        </ul>
      )}
      {canEdit && <RecordPickerDialog open={picker} onClose={() => setPicker(false)} linked={linked} pendingKey={pendingKey} onPick={(r, kind) => run(kind, r.id, "save")} />}
    </section>
  );
}
