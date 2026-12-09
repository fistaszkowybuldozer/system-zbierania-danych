import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  getListApprovalWorkflowsQueryKey,
  useCreateApprovalWorkflow,
  useListApprovalWorkflows,
  useListObjectTypes,
  useSaveApprovalWorkflowVersion,
  useSetApprovalWorkflowVersionStatus,
  useUpdateApprovalWorkflow,
  type ApprovalWorkflow,
  type ApprovalWorkflowVersion,
  type ObjectType,
  type WorkflowDefinition,
  type WorkflowRole,
  type WorkflowStatusDef,
  type WorkflowTransitionDef,
} from "@workspace/api-client-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import { nativeSelectClass, VersionBadge } from "@/components/typed-form";
import {
  AlertCircle,
  ArrowRight,
  CopyPlus,
  FilePlus2,
  GitBranch,
  Loader2,
  Plus,
  RefreshCw,
  Save,
  Send,
  Trash2,
  Undo2,
  X,
} from "lucide-react";

const DEFAULT_WORKFLOW_DEF: WorkflowDefinition = {
  statuses: [
    { key: "przyjeto", label: "Przyjęto", color: "#3b82f6", isInitial: true },
    { key: "weryfikacja", label: "W weryfikacji", color: "#f59e0b" },
    { key: "zatwierdzono", label: "Zatwierdzono", color: "#10b981", isFinal: true },
    { key: "odrzucono", label: "Odrzucono", color: "#ef4444" },
    { key: "zamknieto", label: "Zamknięto", color: "#64748b", isFinal: true },
  ],
  transitions: [
    {
      key: "przekaz_do_weryfikacji",
      label: "Przekaż do weryfikacji",
      fromStatus: "przyjeto",
      toStatus: "weryfikacja",
      allowedRoles: ["operator", "administrator"],
      kind: "standard",
    },
    {
      key: "zatwierdz",
      label: "Zatwierdź",
      fromStatus: "weryfikacja",
      toStatus: "zatwierdzono",
      allowedRoles: ["administrator"],
      kind: "approve",
    },
    {
      key: "odrzuc",
      label: "Odrzuć",
      fromStatus: "weryfikacja",
      toStatus: "odrzucono",
      allowedRoles: ["administrator"],
      kind: "reject",
      requireReason: true,
    },
    {
      key: "ponow_weryfikacje",
      label: "Ponów weryfikację",
      fromStatus: "odrzucono",
      toStatus: "weryfikacja",
      allowedRoles: ["operator", "administrator"],
      kind: "standard",
    },
    {
      key: "zamknij",
      label: "Zamknij",
      fromStatus: "zatwierdzono",
      toStatus: "zamknieto",
      allowedRoles: ["administrator"],
      kind: "standard",
    },
  ],
};

const CASE_BUILTIN_FIELDS = [
  { key: "subject", label: "Temat sprawy" },
  { key: "description", label: "Opis sprawy" },
  { key: "notes", label: "Notatki sprawy" },
];

const RECORD_BUILTIN_FIELDS = [
  { key: "title", label: "Tytuł" },
  { key: "content", label: "Treść" },
  { key: "location", label: "Lokalizacja dokumentu" },
];

function errMsg(e: unknown, fallback: string) {
  const d = (e as { data?: { error?: string; message?: string } })?.data;
  return d?.error || d?.message || (e instanceof Error && e.message) || fallback;
}

function slugify(label: string, fallback = "etap") {
  const s = label
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/ł/g, "l")
    .replace(/Ł/g, "l")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  const k = /^[a-z]/.test(s) ? s : `${fallback}_${s}`;
  return k.slice(0, 64).replace(/_+$/, "") || fallback;
}

function targetLabel(wf: ApprovalWorkflow, types: ObjectType[]) {
  if (wf.targetKind === "case") {
    if (wf.objectTypeId == null) return "Sprawy (domyślny)";
    const t = types.find((x) => x.id === wf.objectTypeId);
    return `Sprawy · ${t?.name ?? `Typ #${wf.objectTypeId}`}`;
  }
  const t = types.find((x) => x.id === wf.objectTypeId);
  return `Typ obiektu · ${t?.name ?? `#${wf.objectTypeId}`}`;
}

export default function WorkflowsAdmin() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const list = useListApprovalWorkflows();
  const objectTypes = useListObjectTypes();
  const createWf = useCreateApprovalWorkflow();

  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [newName, setNewName] = useState("");
  const [newTargetKind, setNewTargetKind] = useState<"case" | "object_type">("case");
  const [newObjectTypeId, setNewObjectTypeId] = useState<string>("");

  const invalidate = () => qc.invalidateQueries({ queryKey: getListApprovalWorkflowsQueryKey() });
  const workflows = list.data ?? [];
  const types = objectTypes.data ?? [];
  const selected = workflows.find((w) => w.id === selectedId) ?? null;

  const create = async () => {
    const name = newName.trim();
    if (!name) return;
    if (newTargetKind === "object_type" && !newObjectTypeId) {
      toast({ title: "Wybierz typ obiektu", description: "Dla procesu rekordów wskaż typ obiektu.", variant: "destructive" });
      return;
    }
    try {
      const created = await createWf.mutateAsync({
        data: {
          name,
          targetKind: newTargetKind,
          objectTypeId: newObjectTypeId ? Number(newObjectTypeId) : null,
          active: true,
        },
      });
      setNewName("");
      setSelectedId(created.id);
      await invalidate();
      toast({ title: "Utworzono proces", description: "Dodaj statusy i przejścia, a następnie opublikuj pierwszą wersję." });
    } catch (e) {
      toast({ title: "Błąd", description: errMsg(e, "Nie udało się utworzyć procesu."), variant: "destructive" });
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Procesy zatwierdzania</h1>
        <p className="text-sm text-muted-foreground max-w-2xl">
          Definiuj statusy, role i warunki przejść dla spraw oraz typów rekordów. Opublikowanie nowej wersji nie przenosi istniejących spraw bez jawnej decyzji.
        </p>
      </div>

      <div className="grid gap-6 lg:grid-cols-[340px_1fr]">
        <Card className="h-fit">
          <CardContent className="p-3 space-y-3">
            <form
              className="space-y-2 rounded-md border bg-muted/20 p-2.5"
              onSubmit={(e) => {
                e.preventDefault();
                void create();
              }}
            >
              <Input
                placeholder="Nazwa nowego procesu..."
                value={newName}
                maxLength={200}
                onChange={(e) => setNewName(e.target.value)}
                data-testid="input-new-workflow-name"
              />
              <div className="grid gap-2 sm:grid-cols-2">
                <select
                  className={nativeSelectClass}
                  value={newTargetKind}
                  onChange={(e) => {
                    const next = e.target.value as "case" | "object_type";
                    setNewTargetKind(next);
                    if (next === "case") setNewObjectTypeId("");
                  }}
                  data-testid="select-new-workflow-target"
                >
                  <option value="case">Sprawy</option>
                  <option value="object_type">Typ obiektu (rekordy)</option>
                </select>
                <select
                  className={nativeSelectClass}
                  value={newObjectTypeId}
                  onChange={(e) => setNewObjectTypeId(e.target.value)}
                  data-testid="select-new-workflow-type"
                >
                  <option value="">{newTargetKind === "case" ? "Wszystkie sprawy" : "Wybierz typ..."}</option>
                  {types.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </div>
              <Button
                type="submit"
                size="sm"
                className="w-full"
                disabled={!newName.trim() || createWf.isPending}
                data-testid="button-create-workflow"
              >
                {createWf.isPending ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Plus className="mr-1.5 h-4 w-4" />}
                Utwórz proces
              </Button>
            </form>

            {list.isLoading ? (
              <div className="space-y-2">
                {[0, 1, 2].map((i) => (
                  <Skeleton key={i} className="h-14 w-full" />
                ))}
              </div>
            ) : list.error ? (
              <div role="alert" className="space-y-2 rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm">
                <p className="text-destructive">Nie udało się pobrać procesów.</p>
                <Button size="sm" variant="outline" onClick={() => void list.refetch()}>
                  <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
                  Ponów
                </Button>
              </div>
            ) : workflows.length === 0 ? (
              <div className="flex flex-col items-center gap-2 rounded-md border border-dashed py-8 text-center">
                <GitBranch className="h-6 w-6 text-muted-foreground" />
                <p className="text-sm font-medium">Brak procesów</p>
                <p className="text-xs text-muted-foreground px-4">
                  Utwórz proces dla spraw lub wybranego typu obiektu.
                </p>
              </div>
            ) : (
              <ul className="space-y-1">
                {workflows.map((wf) => {
                  const published = wf.versions.filter((v) => v.status === "published").length;
                  return (
                    <li key={wf.id}>
                      <button
                        type="button"
                        onClick={() => setSelectedId(wf.id)}
                        data-testid={`button-select-workflow-${wf.id}`}
                        className={cn(
                          "w-full rounded-md border px-2.5 py-2 text-left transition-colors",
                          selectedId === wf.id
                            ? "border-primary/40 bg-primary/5"
                            : "border-transparent hover:bg-muted/60",
                        )}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <p className={cn("truncate text-sm font-medium", !wf.active && "text-muted-foreground line-through")}>
                            {wf.name}
                          </p>
                          {!wf.active && <Badge variant="outline" className="text-[10px]">Nieaktywny</Badge>}
                        </div>
                        <p className="text-[11px] text-muted-foreground">
                          {targetLabel(wf, types)} · {wf.versions.length} wersji · {published} opubl.
                        </p>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </CardContent>
        </Card>

        {selected ? (
          <WorkflowDetail key={selected.id} workflow={selected} types={types} onChanged={invalidate} />
        ) : (
          <Card className="border-dashed">
            <CardContent className="flex min-h-[320px] flex-col items-center justify-center gap-2 text-center">
              <GitBranch className="h-8 w-8 text-muted-foreground/60" />
              <p className="font-medium">Wybierz proces z listy</p>
              <p className="text-sm text-muted-foreground max-w-sm">
                Tu zdefiniujesz statusy, status startowy i końcowe, role oraz wymagane warunki przejść.
              </p>
            </CardContent>
          </Card>
        )}
      </div>
    </div>
  );
}

function WorkflowDetail({
  workflow,
  types,
  onChanged,
}: {
  workflow: ApprovalWorkflow;
  types: ObjectType[];
  onChanged: () => Promise<unknown>;
}) {
  const { toast } = useToast();
  const updateWf = useUpdateApprovalWorkflow();
  const setStatus = useSetApprovalWorkflowVersionStatus();
  const [name, setName] = useState(workflow.name);
  const [editor, setEditor] = useState<{ base: number | null; def: WorkflowDefinition } | null>(null);

  const versions = [...workflow.versions].sort((a, b) => b.version - a.version);
  const targetObjectType = workflow.objectTypeId != null ? types.find((t) => t.id === workflow.objectTypeId) : undefined;
  const typedFields = useMemo(() => {
    if (!targetObjectType) return [];
    const latest = [...targetObjectType.versions]
      .sort((a, b) => b.version - a.version)
      .find((v) => v.status === "published") ?? targetObjectType.versions[0];
    return (latest?.definition.fields ?? []).map((f) => ({ key: f.key, label: f.label }));
  }, [targetObjectType]);

  const availableFields = useMemo(() => {
    const base = workflow.targetKind === "case" ? CASE_BUILTIN_FIELDS : RECORD_BUILTIN_FIELDS;
    return [...base, ...typedFields];
  }, [workflow.targetKind, typedFields]);

  const saveMeta = async (patch: Partial<{ name: string; active: boolean }>) => {
    try {
      await updateWf.mutateAsync({
        id: workflow.id,
        data: {
          name: patch.name ?? workflow.name,
          targetKind: workflow.targetKind,
          objectTypeId: workflow.objectTypeId,
          active: patch.active ?? workflow.active,
        },
      });
      await onChanged();
      toast({ title: "Zapisano proces" });
    } catch (e) {
      toast({ title: "Błąd", description: errMsg(e, "Nie udało się zapisać procesu."), variant: "destructive" });
    }
  };

  const changeVersionStatus = async (v: ApprovalWorkflowVersion, status: "published" | "withdrawn") => {
    try {
      await setStatus.mutateAsync({ id: workflow.id, version: v.version, data: { status } });
      await onChanged();
      toast({
        title: status === "published" ? `Opublikowano v${v.version}` : `Wycofano v${v.version}`,
        description:
          status === "published"
            ? "Nowe sprawy/rekordy użyją tej wersji. Istniejące pozostają w dotychczasowej wersji bez automatycznej migracji."
            : "Istniejące sprawy/rekordy zachowują tę wersję.",
      });
    } catch (e) {
      toast({ title: "Błąd", description: errMsg(e, "Nie udało się zmienić statusu wersji."), variant: "destructive" });
    }
  };

  return (
    <div className="space-y-6 min-w-0">
      <Card>
        <CardContent className="p-4 space-y-4">
          <div className="flex flex-wrap items-end gap-3">
            <div className="flex-1 min-w-[200px] space-y-1.5">
              <Label htmlFor="wf-name">Nazwa procesu</Label>
              <Input
                id="wf-name"
                value={name}
                maxLength={200}
                onChange={(e) => setName(e.target.value)}
                data-testid="input-workflow-name"
              />
            </div>
            <Button
              variant="outline"
              disabled={!name.trim() || name === workflow.name || updateWf.isPending}
              onClick={() => void saveMeta({ name: name.trim() })}
              data-testid="button-rename-workflow"
            >
              <Save className="mr-1.5 h-4 w-4" />
              Zapisz nazwę
            </Button>
            <div className="flex items-center gap-2 pb-1.5">
              <Switch
                id="wf-active"
                checked={workflow.active}
                onCheckedChange={(checked) => void saveMeta({ active: checked })}
                data-testid="switch-workflow-active"
              />
              <Label htmlFor="wf-active" className="text-sm">
                Aktywny
              </Label>
            </div>
          </div>

          <p className="text-xs text-muted-foreground">
            Zakres: <span className="font-medium text-foreground">{targetLabel(workflow, types)}</span>
          </p>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <p className="text-sm font-semibold">Wersje procesu</p>
              {!editor && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    setEditor({
                      base: versions[0]?.version ?? null,
                      def: versions[0] ? structuredClone(versions[0].definition) : structuredClone(DEFAULT_WORKFLOW_DEF),
                    })
                  }
                  data-testid="button-new-workflow-draft"
                >
                  <FilePlus2 className="mr-1.5 h-3.5 w-3.5" />
                  Nowy szkic{versions[0] ? ` (z v${versions[0].version})` : ""}
                </Button>
              )}
            </div>

            {versions.length === 0 ? (
              <p className="rounded-md border border-dashed p-4 text-center text-sm text-muted-foreground">
                Brak wersji. Utwórz pierwszy szkic procesu powyżej.
              </p>
            ) : (
              <ul className="divide-y rounded-md border">
                {versions.map((v) => (
                  <li key={v.version} className="flex flex-wrap items-center gap-3 px-3 py-2" data-testid={`row-wf-version-${v.version}`}>
                    <span className="font-mono text-sm font-semibold w-10">v{v.version}</span>
                    <VersionBadge status={v.status} />
                    <span className="text-xs text-muted-foreground">
                      {v.definition.statuses.length} statusów · {v.definition.transitions.length} przejść
                    </span>
                    <div className="ml-auto flex flex-wrap gap-1.5">
                      {v.status !== "published" && (
                        <Button
                          size="sm"
                          className="h-7"
                          disabled={setStatus.isPending}
                          onClick={() => void changeVersionStatus(v, "published")}
                          data-testid={`button-publish-wf-${v.version}`}
                        >
                          <Send className="mr-1 h-3 w-3" />
                          Publikuj
                        </Button>
                      )}
                      {v.status === "published" && (
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-7"
                          disabled={setStatus.isPending}
                          onClick={() => {
                            if (window.confirm(`Wycofać wersję v${v.version}? Istniejące sprawy zachowają tę wersję.`)) {
                              void changeVersionStatus(v, "withdrawn");
                            }
                          }}
                          data-testid={`button-withdraw-wf-${v.version}`}
                        >
                          <Undo2 className="mr-1 h-3 w-3" />
                          Wycofaj
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-7"
                        onClick={() => setEditor({ base: v.version, def: structuredClone(v.definition) })}
                        data-testid={`button-clone-wf-${v.version}`}
                      >
                        <CopyPlus className="mr-1 h-3 w-3" />
                        Nowy szkic z tej wersji
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </CardContent>
      </Card>

      {editor && (
        <WorkflowDefinitionEditor
          workflowId={workflow.id}
          base={editor.base}
          initial={editor.def}
          availableFields={availableFields}
          onClose={() => setEditor(null)}
          onSaved={onChanged}
        />
      )}
    </div>
  );
}

function WorkflowDefinitionEditor({
  workflowId,
  base,
  initial,
  availableFields,
  onClose,
  onSaved,
}: {
  workflowId: number;
  base: number | null;
  initial: WorkflowDefinition;
  availableFields: { key: string; label: string }[];
  onClose: () => void;
  onSaved: () => Promise<unknown>;
}) {
  const { toast } = useToast();
  const saveVersion = useSaveApprovalWorkflowVersion();
  const [def, setDef] = useState<WorkflowDefinition>(initial);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [tab, setTab] = useState("statuses");

  const addStatus = () => {
    setDef((d) => {
      let n = d.statuses.length + 1;
      while (d.statuses.some((s) => s.key === `status_${n}`)) n++;
      return {
        ...d,
        statuses: [
          ...d.statuses,
          { key: `status_${n}`, label: `Status ${n}`, color: "#64748b", isInitial: d.statuses.length === 0 },
        ],
      };
    });
  };

  const updateStatus = (index: number, patch: Partial<WorkflowStatusDef>) => {
    setDef((d) => {
      const oldKey = d.statuses[index].key;
      const nextStatuses = d.statuses.map((s, i) => {
        if (patch.isInitial) {
          return i === index ? { ...s, ...patch, isInitial: true } : { ...s, isInitial: false };
        }
        return i === index ? { ...s, ...patch } : s;
      });
      const nextKey = patch.key;
      const nextTransitions =
        nextKey && nextKey !== oldKey
          ? d.transitions.map((t) => ({
              ...t,
              fromStatus: t.fromStatus === oldKey ? nextKey : t.fromStatus,
              toStatus: t.toStatus === oldKey ? nextKey : t.toStatus,
            }))
          : d.transitions;
      return { statuses: nextStatuses, transitions: nextTransitions };
    });
  };

  const removeStatus = (index: number) => {
    setDef((d) => {
      const key = d.statuses[index].key;
      return {
        statuses: d.statuses.filter((_, i) => i !== index),
        transitions: d.transitions.filter((t) => t.fromStatus !== key && t.toStatus !== key),
      };
    });
  };

  const addTransition = () => {
    if (def.statuses.length < 2) return;
    setDef((d) => {
      let n = d.transitions.length + 1;
      while (d.transitions.some((t) => t.key === `przejscie_${n}`)) n++;
      return {
        ...d,
        transitions: [
          ...d.transitions,
          {
            key: `przejscie_${n}`,
            label: `Przejście ${n}`,
            fromStatus: d.statuses[0].key,
            toStatus: d.statuses[1].key,
            allowedRoles: ["administrator"],
            kind: "standard",
          },
        ],
      };
    });
  };

  const updateTransition = (index: number, patch: Partial<WorkflowTransitionDef>) => {
    setDef((d) => ({
      ...d,
      transitions: d.transitions.map((t, i) => (i === index ? { ...t, ...patch } : t)),
    }));
  };

  const removeTransition = (index: number) => {
    setDef((d) => ({
      ...d,
      transitions: d.transitions.filter((_, i) => i !== index),
    }));
  };

  const toggleRole = (index: number, role: WorkflowRole) => {
    const t = def.transitions[index];
    const has = t.allowedRoles.includes(role);
    const next = has ? t.allowedRoles.filter((r) => r !== role) : [...t.allowedRoles, role];
    if (next.length === 0) return;
    updateTransition(index, { allowedRoles: next });
  };

  const toggleRequiredField = (index: number, fieldKey: string) => {
    const t = def.transitions[index];
    const current = t.requiredFields ?? [];
    const next = current.includes(fieldKey)
      ? current.filter((f) => f !== fieldKey)
      : [...current, fieldKey];
    updateTransition(index, { requiredFields: next });
  };

  const save = async () => {
    setSaveError(null);
    try {
      const v = await saveVersion.mutateAsync({ id: workflowId, data: { definition: def } });
      await onSaved();
      toast({
        title: `Zapisano szkic v${v.version}`,
        description: "Opublikuj wersję, aby obowiązywała dla nowych spraw lub rekordów.",
      });
      onClose();
    } catch (e) {
      setSaveError(errMsg(e, "Serwer odrzucił definicję procesu."));
    }
  };

  return (
    <Card className="border-primary/30 shadow-sm">
      <CardContent className="p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="font-semibold">Nowy szkic procesu</p>
            <p className="text-xs text-muted-foreground">
              {base ? `Kopia v${base}. ` : ""}Zapis tworzy nową, niezmienną wersję.
            </p>
          </div>
          <div className="flex gap-2">
            <Button variant="ghost" onClick={onClose} data-testid="button-discard-wf-draft">
              <X className="mr-1.5 h-4 w-4" />
              Anuluj
            </Button>
            <Button onClick={() => void save()} disabled={saveVersion.isPending} data-testid="button-save-wf-draft">
              {saveVersion.isPending ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Save className="mr-1.5 h-4 w-4" />}
              Zapisz szkic
            </Button>
          </div>
        </div>

        {saveError && (
          <div role="alert" className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{saveError}</span>
          </div>
        )}

        <Tabs value={tab} onValueChange={setTab}>
          <TabsList>
            <TabsTrigger value="statuses">Statusy ({def.statuses.length})</TabsTrigger>
            <TabsTrigger value="transitions">Przejścia ({def.transitions.length})</TabsTrigger>
          </TabsList>

          <TabsContent value="statuses" className="space-y-3 pt-2">
            {def.statuses.map((s, i) => (
              <div key={i} className="rounded-md border p-3 space-y-3" data-testid={`wf-status-row-${i}`}>
                <div className="grid gap-2 sm:grid-cols-[1.5fr_1fr_90px_auto]">
                  <div className="space-y-1">
                    <Label className="text-xs">Nazwa statusu</Label>
                    <Input
                      value={s.label}
                      maxLength={120}
                      onChange={(e) => updateStatus(i, { label: e.target.value })}
                      onBlur={() => {
                        if (/^status_\d+$/.test(s.key) && s.label.trim()) {
                          updateStatus(i, { key: slugify(s.label, "status") });
                        }
                      }}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Identyfikator</Label>
                    <Input
                      value={s.key}
                      maxLength={64}
                      className="font-mono text-xs"
                      onChange={(e) => updateStatus(i, { key: e.target.value.toLowerCase() })}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Kolor</Label>
                    <Input
                      type="color"
                      value={s.color || "#64748b"}
                      className="h-9 p-1"
                      onChange={(e) => updateStatus(i, { color: e.target.value })}
                    />
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="self-end text-muted-foreground hover:text-destructive"
                    onClick={() => removeStatus(i)}
                    disabled={def.statuses.length <= 1}
                    aria-label="Usuń status"
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
                <div className="flex flex-wrap items-center gap-6">
                  <label className="flex items-center gap-2 text-xs">
                    <input
                      type="radio"
                      name="wf-initial-status"
                      checked={!!s.isInitial}
                      onChange={() => updateStatus(i, { isInitial: true })}
                    />
                    Status startowy
                  </label>
                  <label className="flex items-center gap-2 text-xs">
                    <Switch checked={!!s.isFinal} onCheckedChange={(checked) => updateStatus(i, { isFinal: checked })} />
                    Status końcowy
                  </label>
                </div>
              </div>
            ))}
            <Button variant="outline" className="w-full border-dashed" onClick={addStatus} data-testid="button-add-wf-status">
              <Plus className="mr-1.5 h-4 w-4" />
              Dodaj status
            </Button>
          </TabsContent>

          <TabsContent value="transitions" className="space-y-3 pt-2">
            {def.statuses.length < 2 && (
              <p className="text-sm text-muted-foreground">Dodaj co najmniej dwa statusy, aby definiować przejścia.</p>
            )}
            {def.transitions.map((t, i) => (
              <div key={i} className="rounded-md border p-3 space-y-3" data-testid={`wf-transition-row-${i}`}>
                <div className="grid gap-2 sm:grid-cols-[1.4fr_1fr_1fr_auto]">
                  <div className="space-y-1">
                    <Label className="text-xs">Nazwa działania (przycisk)</Label>
                    <Input
                      value={t.label}
                      maxLength={120}
                      onChange={(e) => updateTransition(i, { label: e.target.value })}
                      onBlur={() => {
                        if (/^przejscie_\d+$/.test(t.key) && t.label.trim()) {
                          updateTransition(i, { key: slugify(t.label, "przejscie") });
                        }
                      }}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Identyfikator</Label>
                    <Input
                      value={t.key}
                      maxLength={64}
                      className="font-mono text-xs"
                      onChange={(e) => updateTransition(i, { key: e.target.value.toLowerCase() })}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Rodzaj</Label>
                    <select
                      className={nativeSelectClass}
                      value={t.kind}
                      onChange={(e) => updateTransition(i, { kind: e.target.value as WorkflowTransitionDef["kind"] })}
                    >
                      <option value="standard">Zwykłe</option>
                      <option value="approve">Zatwierdzenie</option>
                      <option value="reject">Odrzucenie</option>
                    </select>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="self-end text-muted-foreground hover:text-destructive"
                    onClick={() => removeTransition(i)}
                    aria-label="Usuń przejście"
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>

                <div className="grid gap-2 sm:grid-cols-[1fr_auto_1fr] items-end">
                  <div className="space-y-1">
                    <Label className="text-xs">Ze statusu</Label>
                    <select
                      className={nativeSelectClass}
                      value={t.fromStatus}
                      onChange={(e) => updateTransition(i, { fromStatus: e.target.value })}
                    >
                      {def.statuses.map((s) => (
                        <option key={s.key} value={s.key}>
                          {s.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <ArrowRight className="h-4 w-4 text-muted-foreground mb-2.5 hidden sm:block" />
                  <div className="space-y-1">
                    <Label className="text-xs">Do statusu</Label>
                    <select
                      className={nativeSelectClass}
                      value={t.toStatus}
                      onChange={(e) => updateTransition(i, { toStatus: e.target.value })}
                    >
                      {def.statuses.map((s) => (
                        <option key={s.key} value={s.key}>
                          {s.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-4 pt-1 border-t">
                  <span className="text-xs font-medium text-muted-foreground">Dozwolone role:</span>
                  {(["administrator", "operator"] as const).map((role) => (
                    <label key={role} className="flex items-center gap-1.5 text-xs">
                      <input
                        type="checkbox"
                        checked={t.allowedRoles.includes(role)}
                        onChange={() => toggleRole(i, role)}
                      />
                      {role === "administrator" ? "Administrator" : "Operator"}
                    </label>
                  ))}
                </div>

                <div className="flex flex-wrap items-center gap-5">
                  <label className="flex items-center gap-2 text-xs">
                    <Switch
                      checked={!!t.requireReason}
                      onCheckedChange={(checked) => updateTransition(i, { requireReason: checked })}
                    />
                    Wymagaj uzasadnienia
                  </label>
                  <label className="flex items-center gap-2 text-xs">
                    <Switch
                      checked={!!t.requireAttachment}
                      onCheckedChange={(checked) => updateTransition(i, { requireAttachment: checked })}
                    />
                    Wymagaj załącznika
                  </label>
                </div>

                {availableFields.length > 0 && (
                  <div className="space-y-1.5">
                    <p className="text-xs font-medium text-muted-foreground">Wymagane pola przed przejściem:</p>
                    <div className="flex flex-wrap gap-1.5">
                      {availableFields.map((f) => {
                        const active = (t.requiredFields ?? []).includes(f.key);
                        return (
                          <button
                            key={f.key}
                            type="button"
                            onClick={() => toggleRequiredField(i, f.key)}
                            className={cn(
                              "rounded-md border px-2 py-1 text-xs transition-colors",
                              active
                                ? "border-primary bg-primary/10 text-primary font-medium"
                                : "border-border text-muted-foreground hover:bg-muted",
                            )}
                          >
                            {f.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            ))}
            <Button
              variant="outline"
              className="w-full border-dashed"
              onClick={addTransition}
              disabled={def.statuses.length < 2}
              data-testid="button-add-wf-transition"
            >
              <Plus className="mr-1.5 h-4 w-4" />
              Dodaj przejście
            </Button>
          </TabsContent>
        </Tabs>
      </CardContent>
    </Card>
  );
}
