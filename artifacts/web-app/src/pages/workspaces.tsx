import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  useCreateWorkspace,
  useRenameWorkspace,
  useListWorkspaceMembers,
  getListWorkspaceMembersQueryKey,
  useSaveWorkspaceMember,
  useRemoveWorkspaceMember,
  useListWorkspaceGroups,
  getListWorkspaceGroupsQueryKey,
  useCreateWorkspaceGroup,
  useUpdateWorkspaceGroup,
  useDeleteWorkspaceGroup,
  useListWorkspaceAccessRules,
  getListWorkspaceAccessRulesQueryKey,
  useCreateWorkspaceAccessRule,
  useUpdateWorkspaceAccessRule,
  useDeleteWorkspaceAccessRule,
  getListWorkspacesQueryKey,
} from "@workspace/api-client-react";
import type {
  WorkspaceMember,
  WorkspaceGroup,
  WorkspaceAccessRule,
  WorkspaceAccessGrant,
  WorkspaceMemberInputRole,
} from "@workspace/api-client-react";
import {
  Building2,
  Plus,
  Pencil,
  Trash2,
  UserPlus,
  Users,
  ShieldCheck,
  Lock,
  AlertCircle,
  RefreshCw,
  Loader2,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useToast } from "@/hooks/use-toast";
import { useWorkspace, workspaceRoleLabel } from "@/lib/workspace-context";

const ROLES: WorkspaceMemberInputRole[] = ["administrator", "operator", "viewer"];

function errorMessage(err: unknown, fallback: string): string {
  if (err && typeof err === "object") {
    const data = (err as { data?: unknown }).data;
    if (data && typeof data === "object" && "error" in data && typeof (data as { error: unknown }).error === "string") {
      return (data as { error: string }).error;
    }
    const msg = (err as { message?: unknown }).message;
    if (typeof msg === "string" && msg) return msg;
  }
  return fallback;
}

function InlineError({ text }: { text: string | null }) {
  if (!text) return null;
  return (
    <div className="flex items-start gap-2 rounded border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">
      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
      <span>{text}</span>
    </div>
  );
}

function ListSkeleton() {
  return (
    <div className="space-y-2">
      {[0, 1, 2].map((i) => (
        <Skeleton key={i} className="h-12 w-full" />
      ))}
    </div>
  );
}

function LoadError({ onRetry, label }: { onRetry: () => void; label: string }) {
  return (
    <div className="flex flex-col items-center gap-3 rounded border border-dashed p-8 text-center text-sm">
      <AlertCircle className="h-6 w-6 text-destructive" />
      <span>Nie udało się wczytać: {label}.</span>
      <Button variant="outline" size="sm" onClick={onRetry}>
        <RefreshCw className="mr-2 h-4 w-4" /> Spróbuj ponownie
      </Button>
    </div>
  );
}

function EmptyState({ icon: Icon, title, body }: { icon: typeof Users; title: string; body: string }) {
  return (
    <div className="flex flex-col items-center rounded border border-dashed p-10 text-center">
      <Icon className="mb-3 h-8 w-8 text-muted-foreground" />
      <div className="font-medium">{title}</div>
      <p className="mt-1 max-w-sm text-sm text-muted-foreground">{body}</p>
    </div>
  );
}

function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  pending,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  title: string;
  description: string;
  confirmLabel: string;
  pending: boolean;
  onConfirm: () => void;
}) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Anuluj</AlertDialogCancel>
          <AlertDialogAction
            className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            disabled={pending}
            onClick={(e) => {
              e.preventDefault();
              onConfirm();
            }}
            data-testid="button-confirm-delete"
          >
            {pending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {confirmLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/* ------------------------------ Create / rename ------------------------------ */

function CreateWorkspaceCard() {
  const ws = useWorkspace();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const create = useCreateWorkspace();

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return setError("Podaj nazwę przestrzeni.");
    setError(null);
    create.mutate(
      { data: { name: trimmed } },
      {
        onSuccess: async (created) => {
          setName("");
          toast({ title: "Utworzono przestrzeń", description: created.name });
          await qc.invalidateQueries({ queryKey: getListWorkspacesQueryKey() });
          ws.refetch();
          ws.selectWorkspace(created.id);
        },
        onError: (err) => setError(errorMessage(err, "Nie udało się utworzyć przestrzeni.")),
      },
    );
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Plus className="h-4 w-4" /> Nowa przestrzeń robocza
        </CardTitle>
        <CardDescription>Dostępne tylko dla administratora globalnego. Po utworzeniu przestrzeń zostanie wybrana.</CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={submit} className="flex flex-col gap-3 sm:flex-row sm:items-start">
          <Input
            value={name}
            maxLength={200}
            onChange={(e) => setName(e.target.value)}
            placeholder="np. Dział kadr - Kraków"
            data-testid="input-new-workspace-name"
          />
          <Button type="submit" disabled={create.isPending} data-testid="button-create-workspace">
            {create.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Utwórz
          </Button>
        </form>
        <div className="mt-3">
          <InlineError text={error} />
        </div>
      </CardContent>
    </Card>
  );
}

function RenameWorkspace({ workspaceId, currentName }: { workspaceId: number; currentName: string }) {
  const qc = useQueryClient();
  const ws = useWorkspace();
  const { toast } = useToast();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(currentName);
  const [error, setError] = useState<string | null>(null);
  const rename = useRenameWorkspace();

  if (!editing) {
    return (
      <div className="flex items-center gap-3">
        <h1 className="text-2xl font-bold tracking-tight" data-testid="text-workspace-name">{currentName}</h1>
        <Button variant="ghost" size="sm" onClick={() => { setName(currentName); setError(null); setEditing(true); }} data-testid="button-rename-workspace">
          <Pencil className="mr-1 h-4 w-4" /> Zmień nazwę
        </Button>
      </div>
    );
  }

  return (
    <form
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        const trimmed = name.trim();
        if (!trimmed) return setError("Nazwa nie może być pusta.");
        rename.mutate(
          { workspaceId, data: { name: trimmed } },
          {
            onSuccess: () => {
              toast({ title: "Zmieniono nazwę przestrzeni" });
              setEditing(false);
              void qc.invalidateQueries({ queryKey: getListWorkspacesQueryKey() });
              ws.refetch();
            },
            onError: (err) => setError(errorMessage(err, "Nie udało się zmienić nazwy.")),
          },
        );
      }}
    >
      <div className="flex flex-col gap-2 sm:flex-row">
        <Input value={name} maxLength={200} onChange={(e) => setName(e.target.value)} autoFocus className="sm:max-w-sm" data-testid="input-rename-workspace" />
        <div className="flex gap-2">
          <Button type="submit" disabled={rename.isPending} data-testid="button-save-rename">
            {rename.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Zapisz
          </Button>
          <Button type="button" variant="ghost" onClick={() => setEditing(false)}>Anuluj</Button>
        </div>
      </div>
      <InlineError text={error} />
    </form>
  );
}

/* ---------------------------------- Members --------------------------------- */

function useInvalidateWorkspace(workspaceId: number) {
  const qc = useQueryClient();
  const ws = useWorkspace();
  return (opts?: { membership?: boolean }) => {
    ws.refetch();
    void qc.invalidateQueries({ queryKey: getListWorkspaceMembersQueryKey(workspaceId) });
    void qc.invalidateQueries({ queryKey: getListWorkspaceGroupsQueryKey(workspaceId) });
    void qc.invalidateQueries({ queryKey: getListWorkspaceAccessRulesQueryKey(workspaceId) });
    void qc.invalidateQueries({ queryKey: getListWorkspacesQueryKey() });
    if (opts?.membership) {
      // Membership affects visibility of every scoped resource (records, reports, notifications).
      void qc.invalidateQueries({ predicate: (q) => q.queryKey[0] !== getListWorkspacesQueryKey()[0] });
    } else {
      void qc.invalidateQueries({ predicate: (q) => typeof q.queryKey[0] === "string" && (q.queryKey[0] as string).startsWith("/api/records") });
    }
  };
}

function MembersPanel({ workspaceId, members, isLoading, isError, refetch }: {
  workspaceId: number;
  members: WorkspaceMember[] | undefined;
  isLoading: boolean;
  isError: boolean;
  refetch: () => void;
}) {
  const { toast } = useToast();
  const ws = useWorkspace();
  const invalidate = useInvalidateWorkspace(workspaceId);
  const save = useSaveWorkspaceMember();
  const remove = useRemoveWorkspaceMember();
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<WorkspaceMemberInputRole>("viewer");
  const [formError, setFormError] = useState<string | null>(null);
  const [rowError, setRowError] = useState<{ userId: string; text: string } | null>(null);
  const [pendingRow, setPendingRow] = useState<string | null>(null);
  const [toRemove, setToRemove] = useState<WorkspaceMember | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);

  const add = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = email.trim().toLowerCase();
    if (!/^\S+@\S+\.\S+$/.test(trimmed)) return setFormError("Podaj poprawny adres e-mail.");
    setFormError(null);
    save.mutate(
      { workspaceId, data: { email: trimmed, role } },
      {
        onSuccess: () => {
          toast({ title: "Zapisano członka", description: `${trimmed} - ${workspaceRoleLabel[role]}` });
          setEmail("");
          invalidate({ membership: true });
        },
        onError: (err) =>
          setFormError(
            errorMessage(err, "Nie udało się dodać członka.") +
              " Użytkownik musi wcześniej przynajmniej raz zalogować się do aplikacji.",
          ),
      },
    );
  };

  const changeRole = (m: WorkspaceMember, next: WorkspaceMemberInputRole) => {
    if (next === m.role) return;
    setRowError(null);
    setPendingRow(m.userId);
    save.mutate(
      { workspaceId, data: { email: m.email, role: next } },
      {
        onSuccess: () => {
          toast({ title: "Zmieniono rolę", description: `${m.email}: ${workspaceRoleLabel[next]}` });
          invalidate({ membership: true });
          if (m.userId === ws.accountId) ws.resetScopedData();
        },
        onError: (err) => {
          const text = errorMessage(err, "Nie udało się zmienić roli.");
          setRowError({ userId: m.userId, text });
          toast({ variant: "destructive", title: "Zmiana roli odrzucona", description: text });
        },
        onSettled: () => setPendingRow(null),
      },
    );
  };

  const confirmRemove = () => {
    if (!toRemove) return;
    const target = toRemove;
    remove.mutate(
      { workspaceId, userId: target.userId },
      {
        onSuccess: () => {
          toast({ title: "Usunięto członka", description: target.email });
          setToRemove(null);
          invalidate({ membership: true });
          if (target.userId === ws.accountId) ws.resetScopedData();
        },
        onError: (err) => setRemoveError(errorMessage(err, "Nie udało się usunąć członka.")),
      },
    );
  };

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base"><UserPlus className="h-4 w-4" /> Dodaj lub zaktualizuj członka</CardTitle>
          <CardDescription>
            Wpisz adres e-mail osoby, która przynajmniej raz zalogowała się do aplikacji. Zapis istniejącego adresu zmienia rolę.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={add} className="grid gap-3 sm:grid-cols-[1fr_180px_auto]">
            <Input type="email" placeholder="adres@firma.pl" value={email} onChange={(e) => setEmail(e.target.value)} data-testid="input-member-email" />
            <Select value={role} onValueChange={(v) => setRole(v as WorkspaceMemberInputRole)}>
              <SelectTrigger data-testid="select-member-role"><SelectValue /></SelectTrigger>
              <SelectContent>
                {ROLES.map((r) => <SelectItem key={r} value={r}>{workspaceRoleLabel[r]}</SelectItem>)}
              </SelectContent>
            </Select>
            <Button type="submit" disabled={save.isPending && !pendingRow} data-testid="button-add-member">
              {save.isPending && !pendingRow && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Zapisz
            </Button>
          </form>
          <div className="mt-3"><InlineError text={formError} /></div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Członkowie</CardTitle>
          <CardDescription>Administratorzy zarządzają przestrzenią i omijają reguły dostępu. Operatorzy edytują rekordy, przeglądający tylko czytają.</CardDescription>
        </CardHeader>
        <CardContent>
          {isLoading ? <ListSkeleton /> : isError ? <LoadError onRetry={refetch} label="członkowie" /> : !members?.length ? (
            <EmptyState icon={Users} title="Brak członków" body="Dodaj pierwszą osobę formularzem powyżej." />
          ) : (
            <ul className="divide-y rounded border" data-testid="list-members">
              {members.map((m) => (
                <li key={m.userId} className="px-3 py-3" data-testid={`row-member-${m.userId}`}>
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-medium">{m.email}</div>
                      {m.userId === ws.accountId && <div className="text-xs text-muted-foreground">To Ty</div>}
                    </div>
                    <div className="flex items-center gap-2">
                      {pendingRow === m.userId && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
                      <Select value={m.role} onValueChange={(v) => changeRole(m, v as WorkspaceMemberInputRole)} disabled={pendingRow === m.userId}>
                        <SelectTrigger className="w-44" data-testid={`select-role-${m.userId}`}><SelectValue /></SelectTrigger>
                        <SelectContent>
                          {ROLES.map((r) => <SelectItem key={r} value={r}>{workspaceRoleLabel[r]}</SelectItem>)}
                        </SelectContent>
                      </Select>
                      <Button variant="ghost" size="icon" onClick={() => { setRemoveError(null); setToRemove(m); }} aria-label="Usuń członka" data-testid={`button-remove-member-${m.userId}`}>
                        <Trash2 className="h-4 w-4 text-destructive" />
                      </Button>
                    </div>
                  </div>
                  {rowError?.userId === m.userId && <div className="mt-2"><InlineError text={rowError.text} /></div>}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <AlertDialog open={!!toRemove} onOpenChange={(o) => { if (!o && !remove.isPending) setToRemove(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Usunąć członka?</AlertDialogTitle>
            <AlertDialogDescription>
              {toRemove?.email} straci dostęp do wszystkich danych tej przestrzeni oraz zostanie usunięty z jej grup.
              {toRemove?.userId === ws.accountId && " Usuwasz samego siebie - stracisz dostęp do tej przestrzeni."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <InlineError text={removeError} />
          <AlertDialogFooter>
            <AlertDialogCancel disabled={remove.isPending}>Anuluj</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              disabled={remove.isPending}
              onClick={(e) => { e.preventDefault(); confirmRemove(); }}
              data-testid="button-confirm-remove-member"
            >
              {remove.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Usuń
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/* ---------------------------------- Groups ---------------------------------- */

function GroupDialog({ open, onOpenChange, workspaceId, members, group }: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  workspaceId: number;
  members: WorkspaceMember[];
  group: WorkspaceGroup | null;
}) {
  const { toast } = useToast();
  const invalidate = useInvalidateWorkspace(workspaceId);
  const create = useCreateWorkspaceGroup();
  const update = useUpdateWorkspaceGroup();
  const [name, setName] = useState(group?.name ?? "");
  const [selected, setSelected] = useState<string[]>(group?.userIds ?? []);
  const [error, setError] = useState<string | null>(null);
  const pending = create.isPending || update.isPending;
  const memberIds = new Set(members.map((m) => m.userId));
  const stale = selected.filter((id) => !memberIds.has(id));

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return setError("Podaj nazwę grupy.");
    const data = { name: trimmed, userIds: selected.filter((id) => memberIds.has(id)) };
    const handlers = {
      onSuccess: () => {
        toast({ title: group ? "Zapisano grupę" : "Utworzono grupę", description: trimmed });
        invalidate();
        onOpenChange(false);
      },
      onError: (err: unknown) => setError(errorMessage(err, "Nie udało się zapisać grupy.")),
    };
    if (group) update.mutate({ workspaceId, groupId: group.id, data }, handlers);
    else create.mutate({ workspaceId, data }, handlers);
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !pending && onOpenChange(o)}>
      <DialogContent className="max-w-lg">
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>{group ? "Edytuj grupę" : "Nowa grupa"}</DialogTitle>
            <DialogDescription>Grupy łączą istniejących członków, aby nadawać im wspólne uprawnienia w regułach.</DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="group-name">Nazwa</Label>
            <Input id="group-name" value={name} maxLength={200} onChange={(e) => setName(e.target.value)} data-testid="input-group-name" />
          </div>
          <div className="space-y-2">
            <Label>Członkowie grupy ({selected.length - stale.length})</Label>
            {members.length === 0 ? (
              <p className="text-sm text-muted-foreground">Najpierw dodaj członków przestrzeni.</p>
            ) : (
              <div className="max-h-64 space-y-1 overflow-auto rounded border p-2">
                {members.map((m) => (
                  <label key={m.userId} className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 hover:bg-muted">
                    <Checkbox
                      checked={selected.includes(m.userId)}
                      onCheckedChange={(c) => setSelected((s) => (c ? [...s, m.userId] : s.filter((x) => x !== m.userId)))}
                      data-testid={`checkbox-group-member-${m.userId}`}
                    />
                    <span className="flex-1 truncate text-sm">{m.email}</span>
                    <span className="text-xs text-muted-foreground">{workspaceRoleLabel[m.role]}</span>
                  </label>
                ))}
              </div>
            )}
            {stale.length > 0 && <p className="text-xs text-muted-foreground">{stale.length} osób nie jest już członkami i zostanie usuniętych z grupy przy zapisie.</p>}
          </div>
          <InlineError text={error} />
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} disabled={pending}>Anuluj</Button>
            <Button type="submit" disabled={pending} data-testid="button-save-group">
              {pending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Zapisz
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function GroupsPanel({ workspaceId, members }: { workspaceId: number; members: WorkspaceMember[] }) {
  const { toast } = useToast();
  const invalidate = useInvalidateWorkspace(workspaceId);
  const groups = useListWorkspaceGroups(workspaceId, {
    query: { queryKey: getListWorkspaceGroupsQueryKey(workspaceId), enabled: !!workspaceId },
  });
  const del = useDeleteWorkspaceGroup();
  const [dialog, setDialog] = useState<{ group: WorkspaceGroup | null; n: number } | null>(null);
  const [toDelete, setToDelete] = useState<WorkspaceGroup | null>(null);
  const emailById = useMemo(() => new Map(members.map((m) => [m.userId, m.email])), [members]);

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-4 space-y-0">
        <div>
          <CardTitle className="text-base">Grupy</CardTitle>
          <CardDescription>Zestawy członków używane w regułach dostępu.</CardDescription>
        </div>
        <Button size="sm" onClick={() => setDialog({ group: null, n: Date.now() })} data-testid="button-new-group">
          <Plus className="mr-1 h-4 w-4" /> Nowa grupa
        </Button>
      </CardHeader>
      <CardContent>
        {groups.isLoading ? <ListSkeleton /> : groups.isError ? <LoadError onRetry={() => groups.refetch()} label="grupy" /> : !groups.data?.length ? (
          <EmptyState icon={Users} title="Brak grup" body="Utwórz grupę, aby nadawać uprawnienia wielu osobom naraz." />
        ) : (
          <ul className="divide-y rounded border">
            {groups.data.map((g) => (
              <li key={g.id} className="flex flex-col gap-2 px-3 py-3 sm:flex-row sm:items-center" data-testid={`row-group-${g.id}`}>
                <div className="min-w-0 flex-1">
                  <div className="font-medium">{g.name}</div>
                  <div className="mt-1 flex flex-wrap gap-1">
                    {g.userIds.length === 0 ? <span className="text-xs text-muted-foreground">Pusta grupa</span> : g.userIds.map((id) => (
                      <Badge key={id} variant="secondary" className="font-normal">{emailById.get(id) ?? "była osoba"}</Badge>
                    ))}
                  </div>
                </div>
                <div className="flex gap-1">
                  <Button variant="ghost" size="icon" onClick={() => setDialog({ group: g, n: Date.now() })} aria-label="Edytuj grupę" data-testid={`button-edit-group-${g.id}`}>
                    <Pencil className="h-4 w-4" />
                  </Button>
                  <Button variant="ghost" size="icon" onClick={() => setToDelete(g)} aria-label="Usuń grupę" data-testid={`button-delete-group-${g.id}`}>
                    <Trash2 className="h-4 w-4 text-destructive" />
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
      {dialog && (
        <GroupDialog key={dialog.n} open onOpenChange={(o) => !o && setDialog(null)} workspaceId={workspaceId} members={members} group={dialog.group} />
      )}
      <ConfirmDialog
        open={!!toDelete}
        onOpenChange={(o) => !o && setToDelete(null)}
        title="Usunąć grupę?"
        description={`Grupa "${toDelete?.name ?? ""}" zostanie usunięta, a jej uprawnienia znikną z reguł dostępu. Zasoby objęte regułami mogą stać się dostępne tylko dla administratorów.`}
        confirmLabel="Usuń grupę"
        pending={del.isPending}
        onConfirm={() => {
          if (!toDelete) return;
          del.mutate(
            { workspaceId, groupId: toDelete.id },
            {
              onSuccess: () => { toast({ title: "Usunięto grupę" }); setToDelete(null); invalidate(); },
              onError: (err) => toast({ variant: "destructive", title: "Nie usunięto grupy", description: errorMessage(err, "Spróbuj ponownie.") }),
            },
          );
        }}
      />
    </Card>
  );
}

/* ------------------------------- Access rules ------------------------------- */

function parseIds(text: string): number[] | null {
  const parts = text.split(/[\s,;]+/).filter(Boolean);
  const out: number[] = [];
  for (const p of parts) {
    const n = Number(p);
    if (!Number.isInteger(n) || n < 1) return null;
    if (!out.includes(n)) out.push(n);
  }
  return out;
}

function RuleDialog({ open, onOpenChange, workspaceId, members, groups, rule }: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  workspaceId: number;
  members: WorkspaceMember[];
  groups: WorkspaceGroup[];
  rule: WorkspaceAccessRule | null;
}) {
  const { toast } = useToast();
  const invalidate = useInvalidateWorkspace(workspaceId);
  const create = useCreateWorkspaceAccessRule();
  const update = useUpdateWorkspaceAccessRule();
  const pending = create.isPending || update.isPending;
  const [name, setName] = useState(rule?.name ?? "");
  const [targetType, setTargetType] = useState<"record" | "collection">(rule?.targetType ?? "record");
  const [recordId, setRecordId] = useState(rule?.targetType === "record" ? String(rule.targetId) : "");
  const [collectionIds, setCollectionIds] = useState(rule?.targetType === "collection" ? rule.recordIds.join(", ") : "");
  const [grants, setGrants] = useState<WorkspaceAccessGrant[]>(rule?.grants ?? []);
  const [error, setError] = useState<string | null>(null);

  const options = (kind: "user" | "group") =>
    kind === "user" ? members.map((m) => ({ id: m.userId, label: m.email })) : groups.map((g) => ({ id: String(g.id), label: g.name }));

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return setError("Podaj nazwę reguły.");
    let targetId = 0;
    let recordIds: number[] = [];
    if (targetType === "record") {
      const n = Number(recordId);
      if (!Number.isInteger(n) || n < 1) return setError("Podaj poprawny identyfikator rekordu.");
      targetId = n;
      recordIds = [n];
    } else {
      const ids = parseIds(collectionIds);
      if (!ids || ids.length === 0) return setError("Podaj co najmniej jeden poprawny identyfikator rekordu (liczby oddzielone przecinkami).");
      if (ids.length > 2000) return setError("Kolekcja może zawierać maksymalnie 2000 rekordów.");
      recordIds = ids;
      targetId = rule?.targetType === "collection" ? rule.targetId : 0;
    }
    if (grants.some((g) => !g.id)) return setError("Każde uprawnienie musi wskazywać osobę lub grupę.");
    const data = { name: trimmed, targetType, targetId, recordIds, grants };
    const handlers = {
      onSuccess: () => {
        toast({ title: rule ? "Zapisano regułę" : "Utworzono regułę", description: trimmed });
        invalidate();
        onOpenChange(false);
      },
      onError: (err: unknown) => setError(errorMessage(err, "Nie udało się zapisać reguły.")),
    };
    if (rule) update.mutate({ workspaceId, ruleId: rule.id, data }, handlers);
    else create.mutate({ workspaceId, data }, handlers);
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !pending && onOpenChange(o)}>
      <DialogContent className="max-h-[90dvh] max-w-2xl overflow-auto">
        <form onSubmit={submit} className="space-y-5">
          <DialogHeader>
            <DialogTitle>{rule ? "Edytuj regułę dostępu" : "Nowa reguła dostępu"}</DialogTitle>
            <DialogDescription>
              Reguła ogranicza dostęp do wskazanych rekordów. Gdy kilka reguł obejmuje ten sam rekord, dostęp wymaga spełnienia wszystkich. Administratorzy zawsze mają dostęp.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="rule-name">Nazwa</Label>
            <Input id="rule-name" value={name} maxLength={200} onChange={(e) => setName(e.target.value)} placeholder="np. Umowy zarządu" data-testid="input-rule-name" />
          </div>
          <div className="space-y-2">
            <Label>Zakres</Label>
            <div className="grid grid-cols-2 gap-2">
              {(["record", "collection"] as const).map((t) => (
                <button
                  type="button"
                  key={t}
                  onClick={() => setTargetType(t)}
                  className={`rounded border px-3 py-2 text-left text-sm transition-colors ${targetType === t ? "border-primary bg-primary/5 font-medium" : "hover:bg-muted"}`}
                  data-testid={`button-target-${t}`}
                >
                  {t === "record" ? "Pojedynczy rekord" : "Nazwana kolekcja rekordów"}
                </button>
              ))}
            </div>
            {targetType === "record" ? (
              <Input type="number" min={1} value={recordId} onChange={(e) => setRecordId(e.target.value)} placeholder="ID rekordu, np. 142" data-testid="input-rule-record-id" />
            ) : (
              <>
                <Textarea value={collectionIds} onChange={(e) => setCollectionIds(e.target.value)} placeholder="ID rekordów oddzielone przecinkami, np. 12, 47, 103" rows={3} data-testid="input-rule-collection-ids" />
                <p className="text-xs text-muted-foreground">Nazwa reguły jest nazwą kolekcji. Wybrano: {parseIds(collectionIds)?.length ?? 0} rekordów.</p>
              </>
            )}
          </div>
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label>Uprawnienia</Label>
              <div className="flex gap-2">
                <Button type="button" variant="outline" size="sm" onClick={() => setGrants((g) => [...g, { kind: "user", id: "", write: false }])} disabled={members.length === 0} data-testid="button-add-user-grant">
                  <Plus className="mr-1 h-3 w-3" /> Osoba
                </Button>
                <Button type="button" variant="outline" size="sm" onClick={() => setGrants((g) => [...g, { kind: "group", id: "", write: false }])} disabled={groups.length === 0} data-testid="button-add-group-grant">
                  <Plus className="mr-1 h-3 w-3" /> Grupa
                </Button>
              </div>
            </div>
            {grants.length === 0 ? (
              <div className="flex items-center gap-2 rounded border border-dashed px-3 py-3 text-sm text-muted-foreground">
                <Lock className="h-4 w-4" /> Brak uprawnień - rekordy będą dostępne tylko dla administratorów.
              </div>
            ) : (
              <ul className="space-y-2">
                {grants.map((g, i) => (
                  <li key={i} className="grid grid-cols-[1fr_auto_auto] items-center gap-2 rounded border p-2 sm:grid-cols-[90px_1fr_auto_auto]">
                    <span className="hidden text-xs uppercase text-muted-foreground sm:block">{g.kind === "user" ? "Osoba" : "Grupa"}</span>
                    <Select value={g.id || undefined} onValueChange={(v) => setGrants((all) => all.map((x, j) => (j === i ? { ...x, id: v } : x)))}>
                      <SelectTrigger data-testid={`select-grant-${i}`}><SelectValue placeholder={g.kind === "user" ? "Wybierz osobę" : "Wybierz grupę"} /></SelectTrigger>
                      <SelectContent>
                        {options(g.kind).map((o) => <SelectItem key={o.id} value={o.id}>{o.label}</SelectItem>)}
                        {g.id && !options(g.kind).some((o) => o.id === g.id) && <SelectItem value={g.id} disabled>Usunięty wpis</SelectItem>}
                      </SelectContent>
                    </Select>
                    <label className="flex items-center gap-1.5 text-sm">
                      <Checkbox checked={g.write} onCheckedChange={(c) => setGrants((all) => all.map((x, j) => (j === i ? { ...x, write: !!c } : x)))} data-testid={`checkbox-grant-write-${i}`} />
                      Zapis
                    </label>
                    <Button type="button" variant="ghost" size="icon" onClick={() => setGrants((all) => all.filter((_, j) => j !== i))} aria-label="Usuń uprawnienie">
                      <X className="h-4 w-4" />
                    </Button>
                  </li>
                ))}
              </ul>
            )}
            <p className="text-xs text-muted-foreground">Bez zaznaczenia "Zapis" uprawnienie daje tylko odczyt.</p>
          </div>
          <InlineError text={error} />
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} disabled={pending}>Anuluj</Button>
            <Button type="submit" disabled={pending} data-testid="button-save-rule">
              {pending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Zapisz regułę
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function RulesPanel({ workspaceId, members }: { workspaceId: number; members: WorkspaceMember[] }) {
  const { toast } = useToast();
  const invalidate = useInvalidateWorkspace(workspaceId);
  const rules = useListWorkspaceAccessRules(workspaceId, {
    query: { queryKey: getListWorkspaceAccessRulesQueryKey(workspaceId), enabled: !!workspaceId },
  });
  const groups = useListWorkspaceGroups(workspaceId, {
    query: { queryKey: getListWorkspaceGroupsQueryKey(workspaceId), enabled: !!workspaceId },
  });
  const del = useDeleteWorkspaceAccessRule();
  const [dialog, setDialog] = useState<{ rule: WorkspaceAccessRule | null; n: number } | null>(null);
  const [toDelete, setToDelete] = useState<WorkspaceAccessRule | null>(null);
  const emailById = useMemo(() => new Map(members.map((m) => [m.userId, m.email])), [members]);
  const groupById = useMemo(() => new Map((groups.data ?? []).map((g) => [String(g.id), g.name])), [groups.data]);

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-4 space-y-0">
        <div>
          <CardTitle className="text-base">Reguły dostępu</CardTitle>
          <CardDescription>Reguły są restrykcyjne i sumują się przez część wspólną. Pusta lista uprawnień oznacza dostęp tylko dla administratorów.</CardDescription>
        </div>
        <Button size="sm" onClick={() => setDialog({ rule: null, n: Date.now() })} disabled={groups.isLoading} data-testid="button-new-rule">
          <Plus className="mr-1 h-4 w-4" /> Nowa reguła
        </Button>
      </CardHeader>
      <CardContent>
        {rules.isLoading ? <ListSkeleton /> : rules.isError ? <LoadError onRetry={() => rules.refetch()} label="reguły dostępu" /> : !rules.data?.length ? (
          <EmptyState icon={ShieldCheck} title="Brak reguł" body="Wszyscy członkowie widzą rekordy zgodnie ze swoją rolą. Dodaj regułę, aby ograniczyć dostęp do wybranych rekordów." />
        ) : (
          <ul className="divide-y rounded border">
            {rules.data.map((r) => (
              <li key={r.id} className="flex flex-col gap-2 px-3 py-3 sm:flex-row sm:items-start" data-testid={`row-rule-${r.id}`}>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{r.name}</span>
                    <Badge variant="outline" className="font-normal">
                      {r.targetType === "record" ? `Rekord #${r.targetId}` : `Kolekcja: ${r.recordIds.length} rekordów`}
                    </Badge>
                  </div>
                  {r.targetType === "collection" && (
                    <div className="mt-1 truncate font-mono text-xs text-muted-foreground" title={r.recordIds.join(", ")}>
                      {r.recordIds.slice(0, 20).map((id) => `#${id}`).join(" ")}{r.recordIds.length > 20 ? " ..." : ""}
                    </div>
                  )}
                  <div className="mt-2 flex flex-wrap gap-1">
                    {r.grants.length === 0 ? (
                      <span className="inline-flex items-center gap-1 text-xs text-muted-foreground"><Lock className="h-3 w-3" /> Tylko administratorzy</span>
                    ) : r.grants.map((g, i) => (
                      <Badge key={i} variant="secondary" className="font-normal">
                        {g.kind === "user" ? emailById.get(g.id) ?? "była osoba" : `Grupa: ${groupById.get(g.id) ?? "usunięta"}`}
                        <span className="ml-1 text-muted-foreground">{g.write ? "odczyt i zapis" : "odczyt"}</span>
                      </Badge>
                    ))}
                  </div>
                </div>
                <div className="flex gap-1">
                  <Button variant="ghost" size="icon" onClick={() => setDialog({ rule: r, n: Date.now() })} aria-label="Edytuj regułę" data-testid={`button-edit-rule-${r.id}`}>
                    <Pencil className="h-4 w-4" />
                  </Button>
                  <Button variant="ghost" size="icon" onClick={() => setToDelete(r)} aria-label="Usuń regułę" data-testid={`button-delete-rule-${r.id}`}>
                    <Trash2 className="h-4 w-4 text-destructive" />
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
      {dialog && (
        <RuleDialog key={dialog.n} open onOpenChange={(o) => !o && setDialog(null)} workspaceId={workspaceId} members={members} groups={groups.data ?? []} rule={dialog.rule} />
      )}
      <ConfirmDialog
        open={!!toDelete}
        onOpenChange={(o) => !o && setToDelete(null)}
        title="Usunąć regułę?"
        description={`Reguła "${toDelete?.name ?? ""}" przestanie ograniczać dostęp. Rekordy staną się widoczne dla członków zgodnie z ich rolami, o ile nie obejmują ich inne reguły.`}
        confirmLabel="Usuń regułę"
        pending={del.isPending}
        onConfirm={() => {
          if (!toDelete) return;
          del.mutate(
            { workspaceId, ruleId: toDelete.id },
            {
              onSuccess: () => { toast({ title: "Usunięto regułę" }); setToDelete(null); invalidate(); },
              onError: (err) => toast({ variant: "destructive", title: "Nie usunięto reguły", description: errorMessage(err, "Spróbuj ponownie.") }),
            },
          );
        }}
      />
    </Card>
  );
}

/* ----------------------------------- Page ----------------------------------- */

function ManageWorkspace({ workspaceId, name }: { workspaceId: number; name: string }) {
  const members = useListWorkspaceMembers(workspaceId, {
    query: { queryKey: getListWorkspaceMembersQueryKey(workspaceId), enabled: !!workspaceId, refetchInterval: 15_000 },
  });
  const memberList = members.data ?? [];

  return (
    <div className="space-y-6">
      <div>
        <div className="text-xs uppercase tracking-wide text-muted-foreground">Przestrzeń robocza #{workspaceId}</div>
        <RenameWorkspace key={name} workspaceId={workspaceId} currentName={name} />
      </div>
      <Tabs defaultValue="members">
        <TabsList>
          <TabsTrigger value="members" data-testid="tab-members">Członkowie {members.data ? `(${memberList.length})` : ""}</TabsTrigger>
          <TabsTrigger value="groups" data-testid="tab-groups">Grupy</TabsTrigger>
          <TabsTrigger value="rules" data-testid="tab-rules">Reguły dostępu</TabsTrigger>
        </TabsList>
        <TabsContent value="members" className="mt-4">
          <MembersPanel workspaceId={workspaceId} members={members.data} isLoading={members.isLoading} isError={members.isError} refetch={() => members.refetch()} />
        </TabsContent>
        <TabsContent value="groups" className="mt-4">
          {members.isError ? <LoadError onRetry={() => members.refetch()} label="członkowie" /> : <GroupsPanel workspaceId={workspaceId} members={memberList} />}
        </TabsContent>
        <TabsContent value="rules" className="mt-4">
          {members.isError ? <LoadError onRetry={() => members.refetch()} label="członkowie" /> : <RulesPanel workspaceId={workspaceId} members={memberList} />}
        </TabsContent>
      </Tabs>
    </div>
  );
}

export default function WorkspacesManage() {
  const ws = useWorkspace();

  if (ws.status === "loading") {
    return (
      <div className="space-y-4">
        <Skeleton className="h-8 w-72" />
        <ListSkeleton />
      </div>
    );
  }

  if (ws.status === "error") {
    return <LoadError onRetry={ws.refetch} label="przestrzenie robocze" />;
  }

  const isAdmin = ws.status === "ready" && ws.role === "administrator" && ws.activeWorkspace;

  if (!isAdmin && !ws.globalAdministrator) {
    return (
      <EmptyState
        icon={Lock}
        title="Brak uprawnień do zarządzania"
        body={
          ws.status === "revoked"
            ? "Nie masz już dostępu do wybranej przestrzeni. Wybierz inną przestrzeń w selektorze u góry."
            : "Zarządzanie przestrzenią wymaga roli administratora w aktywnej przestrzeni."
        }
      />
    );
  }

  return (
    <div className="space-y-8">
      {isAdmin && ws.activeWorkspace ? (
        <ManageWorkspace workspaceId={ws.activeWorkspace.id} name={ws.activeWorkspace.name} />
      ) : (
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight"><Building2 className="h-6 w-6" /> Przestrzenie robocze</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {ws.status === "revoked"
              ? "Nie masz dostępu do wybranej przestrzeni. Wybierz inną lub utwórz nową."
              : ws.status === "ready"
                ? "Nie jesteś administratorem aktywnej przestrzeni, więc nie możesz nią zarządzać. Możesz utworzyć nową przestrzeń."
                : "Nie należysz jeszcze do żadnej przestrzeni. Utwórz pierwszą."}
          </p>
        </div>
      )}
      {ws.globalAdministrator && <CreateWorkspaceCard />}
    </div>
  );
}
