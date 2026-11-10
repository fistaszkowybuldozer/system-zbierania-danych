import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  getListObjectTypesQueryKey,
  useCreateObjectType,
  useListObjectTypes,
  useSaveObjectTypeVersion,
  useSetObjectTypeVersionStatus,
  useUpdateObjectType,
  type ObjectType,
  type FormVersion,
} from "@workspace/api-client-react";
import {
  defaultValues,
  validateDefinition,
  type FormDefinition,
  type FormField,
  type FormValues,
} from "@workspace/api-client-react/forms";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import {
  AlertCircle, Archive, ArchiveRestore, CopyPlus, FilePlus2, Layers, Loader2, Plus, RefreshCw, Save, Send, Trash2, Undo2, X,
} from "lucide-react";
import {
  FIELD_KIND_LABELS,
  FieldInput,
  MoveButtons,
  TemplatePanel,
  TypedFieldsForm,
  VersionBadge,
  fieldErrors,
  nativeSelectClass,
} from "@/components/typed-form";

const EMPTY_DEF: FormDefinition = { fields: [], recordTemplate: "", caseTemplate: "" };
const KINDS = Object.keys(FIELD_KIND_LABELS) as FormField["kind"][];

function errMsg(e: unknown, fallback: string) {
  const d = (e as { data?: { error?: string; message?: string } })?.data;
  return d?.error || d?.message || (e instanceof Error && e.message) || fallback;
}
function slugify(label: string) {
  const s = label.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/ł/g, "l").replace(/Ł/g, "l")
    .toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  const k = /^[a-z]/.test(s) ? s : `pole_${s}`;
  return k.slice(0, 64).replace(/_+$/, "") || "pole";
}
function cleanField(f: FormField): FormField {
  const out: FormField = { key: f.key, label: f.label, kind: f.kind };
  if (f.help?.trim()) out.help = f.help;
  if (f.required) out.required = true;
  if ((f.kind === "select" || f.kind === "multiselect") && f.options) out.options = f.options;
  if (f.kind === "number") { if (f.min !== undefined) out.min = f.min; if (f.max !== undefined) out.max = f.max; }
  if (["text", "textarea", "richtext"].includes(f.kind) && f.maxLength !== undefined) out.maxLength = f.maxLength;
  if (f.defaultValue !== undefined && f.defaultValue !== null) out.defaultValue = f.defaultValue;
  return out;
}
function fieldDefError(f: FormField): string | null {
  try { validateDefinition({ fields: [cleanField(f)], recordTemplate: "", caseTemplate: "" }); return null; }
  catch (e) { return e instanceof Error ? e.message : "Błąd pola."; }
}

export default function ObjectTypesAdmin() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const list = useListObjectTypes();
  const createType = useCreateObjectType();
  const updateType = useUpdateObjectType();
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [newName, setNewName] = useState("");
  const [reordering, setReordering] = useState(false);
  const invalidate = () => qc.invalidateQueries({ queryKey: getListObjectTypesQueryKey() });

  const types = useMemo(() => [...(list.data ?? [])].sort((a, b) => a.position - b.position || a.id - b.id), [list.data]);
  const selected = types.find((t) => t.id === selectedId) ?? null;

  const create = async () => {
    const name = newName.trim();
    if (!name) return;
    try {
      const t = await createType.mutateAsync({ data: { name, position: types.length, retired: false } });
      setNewName("");
      setSelectedId(t.id);
      await invalidate();
      toast({ title: "Utworzono typ", description: `${t.name} — dodaj pola i zapisz pierwszy szkic.` });
    } catch (e) { toast({ title: "Błąd", description: errMsg(e, "Nie udało się utworzyć typu."), variant: "destructive" }); }
  };

  const move = async (index: number, dir: -1 | 1) => {
    const order = [...types];
    const j = index + dir;
    if (j < 0 || j >= order.length) return;
    [order[index], order[j]] = [order[j], order[index]];
    setReordering(true);
    try {
      for (let i = 0; i < order.length; i++) {
        const t = order[i];
        if (t.position !== i) await updateType.mutateAsync({ id: t.id, data: { name: t.name, position: i, retired: t.retired } });
      }
    } catch (e) { toast({ title: "Błąd", description: errMsg(e, "Nie udało się zmienić kolejności."), variant: "destructive" }); }
    finally { await invalidate(); setReordering(false); }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Typy obiektów</h1>
          <p className="text-sm text-muted-foreground max-w-xl">
            Formularze wielokrotnego użytku. Każda zapisana wersja jest niezmienna — rekordy pozostają przypięte do wersji, w której powstały.
          </p>
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-[320px_1fr]">
        <Card className="h-fit">
          <CardContent className="p-3 space-y-3">
            <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void create(); }}>
              <Input placeholder="Nazwa nowego typu..." value={newName} maxLength={200} onChange={(e) => setNewName(e.target.value)} data-testid="input-new-type" />
              <Button type="submit" size="icon" disabled={!newName.trim() || createType.isPending} data-testid="button-create-type" aria-label="Utwórz typ">
                {createType.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
              </Button>
            </form>
            {list.isLoading ? (
              <div className="space-y-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-12 w-full" />)}</div>
            ) : list.error ? (
              <div role="alert" className="space-y-2 rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm">
                <p className="text-destructive">Nie udało się pobrać typów.</p>
                <Button size="sm" variant="outline" onClick={() => void list.refetch()}><RefreshCw className="mr-1.5 h-3.5 w-3.5" />Ponów</Button>
              </div>
            ) : types.length === 0 ? (
              <div className="flex flex-col items-center gap-2 rounded-md border border-dashed py-8 text-center">
                <Layers className="h-6 w-6 text-muted-foreground" />
                <p className="text-sm font-medium">Brak typów</p>
                <p className="text-xs text-muted-foreground px-4">Utwórz pierwszy typ, np. „Protokół odbioru” lub „Zgłoszenie usterki”.</p>
              </div>
            ) : (
              <ul className={cn("space-y-1", reordering && "opacity-60 pointer-events-none")}>
                {types.map((t, i) => {
                  const published = t.versions.filter((v) => v.status === "published").length;
                  const drafts = t.versions.filter((v) => v.status === "draft").length;
                  return (
                    <li key={t.id} className={cn("group flex items-center gap-1 rounded-md border px-1.5 py-1.5 transition-colors",
                      selectedId === t.id ? "border-primary/40 bg-primary/5" : "border-transparent hover:bg-muted/60")}>
                      <MoveButtons onUp={() => void move(i, -1)} onDown={() => void move(i, 1)} disableUp={i === 0} disableDown={i === types.length - 1} />
                      <button type="button" className="flex-1 min-w-0 text-left" onClick={() => setSelectedId(t.id)} data-testid={`button-select-type-${t.id}`}>
                        <p className={cn("truncate text-sm font-medium", t.retired && "text-muted-foreground line-through")}>{t.name}</p>
                        <p className="text-[11px] text-muted-foreground">
                          {t.retired ? "Wycofany · " : ""}{t.versions.length} wersji · {published} opubl.{drafts ? ` · ${drafts} szkic.` : ""}
                        </p>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </CardContent>
        </Card>

        {selected ? <TypeDetail key={selected.id} type={selected} onChanged={invalidate} /> : (
          <Card className="border-dashed">
            <CardContent className="flex min-h-[320px] flex-col items-center justify-center gap-2 text-center">
              <Layers className="h-8 w-8 text-muted-foreground/60" />
              <p className="font-medium">Wybierz typ z listy</p>
              <p className="text-sm text-muted-foreground max-w-sm">Tu zmienisz nazwę, opublikujesz wersje i zbudujesz nowy szkic formularza.</p>
            </CardContent>
          </Card>
        )}
      </div>
    </div>
  );
}

function TypeDetail({ type, onChanged }: { type: ObjectType; onChanged: () => Promise<unknown> }) {
  const { toast } = useToast();
  const updateType = useUpdateObjectType();
  const setStatus = useSetObjectTypeVersionStatus();
  const [name, setName] = useState(type.name);
  const [editor, setEditor] = useState<{ base: number | null; def: FormDefinition } | null>(null);
  const versions = [...type.versions].sort((a, b) => b.version - a.version);

  const saveMeta = async (patch: Partial<{ name: string; retired: boolean }>) => {
    try {
      await updateType.mutateAsync({ id: type.id, data: { name: patch.name ?? type.name, position: type.position, retired: patch.retired ?? type.retired } });
      await onChanged();
      toast({ title: "Zapisano", description: patch.retired === undefined ? "Zmieniono nazwę." : patch.retired ? "Typ wycofany — nie pojawi się przy nowych rekordach." : "Typ przywrócony." });
    } catch (e) { toast({ title: "Błąd", description: errMsg(e, "Nie udało się zapisać."), variant: "destructive" }); }
  };

  const changeStatus = async (v: FormVersion, status: "published" | "withdrawn") => {
    try {
      await setStatus.mutateAsync({ id: type.id, version: v.version, data: { status } });
      await onChanged();
      toast({ title: status === "published" ? `Opublikowano v${v.version}` : `Wycofano v${v.version}`, description: status === "withdrawn" ? "Istniejące rekordy zachowują tę wersję." : "Wersja dostępna dla nowych rekordów." });
    } catch (e) { toast({ title: "Błąd", description: errMsg(e, "Nie udało się zmienić statusu."), variant: "destructive" }); }
  };

  return (
    <div className="space-y-6 min-w-0">
      <Card>
        <CardContent className="p-4 space-y-4">
          <div className="flex flex-wrap items-end gap-3">
            <div className="flex-1 min-w-[200px] space-y-1.5">
              <Label htmlFor="type-name">Nazwa typu</Label>
              <Input id="type-name" value={name} maxLength={200} onChange={(e) => setName(e.target.value)} data-testid="input-type-name" />
            </div>
            <Button variant="outline" disabled={!name.trim() || name === type.name || updateType.isPending} onClick={() => void saveMeta({ name: name.trim() })} data-testid="button-rename-type">
              <Save className="mr-1.5 h-4 w-4" />Zapisz nazwę
            </Button>
            <Button variant={type.retired ? "secondary" : "ghost"} disabled={updateType.isPending} onClick={() => void saveMeta({ retired: !type.retired })} data-testid="button-toggle-retired">
              {type.retired ? <><ArchiveRestore className="mr-1.5 h-4 w-4" />Przywróć</> : <><Archive className="mr-1.5 h-4 w-4" />Wycofaj typ</>}
            </Button>
          </div>
          {type.retired && <p className="text-xs text-amber-700">Typ wycofany: niedostępny dla nowych rekordów. Istniejące rekordy działają bez zmian.</p>}

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <p className="text-sm font-semibold">Wersje</p>
              {!editor && (
                <Button size="sm" variant="outline" onClick={() => setEditor({ base: null, def: versions[0] ? structuredClone(versions[0].definition) : EMPTY_DEF })} data-testid="button-new-draft">
                  <FilePlus2 className="mr-1.5 h-3.5 w-3.5" />Nowy szkic{versions[0] ? ` (z v${versions[0].version})` : ""}
                </Button>
              )}
            </div>
            {versions.length === 0 ? (
              <p className="rounded-md border border-dashed p-4 text-center text-sm text-muted-foreground">Brak wersji. Utwórz pierwszy szkic formularza.</p>
            ) : (
              <ul className="divide-y rounded-md border">
                {versions.map((v) => (
                  <li key={v.version} className="flex flex-wrap items-center gap-3 px-3 py-2" data-testid={`row-version-${v.version}`}>
                    <span className="font-mono text-sm font-semibold w-10">v{v.version}</span>
                    <VersionBadge status={v.status} />
                    <span className="text-xs text-muted-foreground">{v.definition.fields.length} pól</span>
                    <div className="ml-auto flex flex-wrap gap-1.5">
                      {v.status !== "published" && (
                        <Button size="sm" className="h-7" disabled={setStatus.isPending} onClick={() => void changeStatus(v, "published")} data-testid={`button-publish-${v.version}`}>
                          <Send className="mr-1 h-3 w-3" />Publikuj
                        </Button>
                      )}
                      {v.status === "published" && (
                        <Button size="sm" variant="outline" className="h-7" disabled={setStatus.isPending}
                          onClick={() => { if (window.confirm(`Wycofać v${v.version}? Nowe rekordy nie będą mogły jej używać.`)) void changeStatus(v, "withdrawn"); }} data-testid={`button-withdraw-${v.version}`}>
                          <Undo2 className="mr-1 h-3 w-3" />Wycofaj
                        </Button>
                      )}
                      <Button size="sm" variant="ghost" className="h-7" onClick={() => setEditor({ base: v.version, def: structuredClone(v.definition) })} data-testid={`button-clone-${v.version}`}>
                        <CopyPlus className="mr-1 h-3 w-3" />Edytuj jako nowy szkic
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
        <DefinitionEditor typeId={type.id} base={editor.base} initial={editor.def} onClose={() => setEditor(null)} onSaved={onChanged} />
      )}
    </div>
  );
}

function DefinitionEditor({ typeId, base, initial, onClose, onSaved }: {
  typeId: number; base: number | null; initial: FormDefinition; onClose: () => void; onSaved: () => Promise<unknown>;
}) {
  const { toast } = useToast();
  const saveVersion = useSaveObjectTypeVersion();
  const [def, setDef] = useState<FormDefinition>(initial);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [previewValues, setPreviewValues] = useState<FormValues>(() => defaultValues(initial));
  const [tab, setTab] = useState("fields");

  const cleaned = useMemo<FormDefinition>(() => ({ ...def, fields: def.fields.map(cleanField) }), [def]);
  const defError = useMemo(() => { try { validateDefinition(cleaned); return null; } catch (e) { return e instanceof Error ? e.message : "Błąd definicji."; } }, [cleaned]);
  const previewErrors = useMemo(() => (defError ? {} : fieldErrors(cleaned, previewValues)), [cleaned, previewValues, defError]);

  const setField = (i: number, patch: Partial<FormField>) => setDef((d) => ({ ...d, fields: d.fields.map((f, j) => (j === i ? { ...f, ...patch } : f)) }));
  const addField = () => setDef((d) => {
    let n = d.fields.length + 1;
    while (d.fields.some((f) => f.key === `pole_${n}`)) n++;
    return { ...d, fields: [...d.fields, { key: `pole_${n}`, label: `Pole ${n}`, kind: "text" }] };
  });
  const moveField = (i: number, dir: -1 | 1) => setDef((d) => {
    const fields = [...d.fields]; const j = i + dir;
    if (j < 0 || j >= fields.length) return d;
    [fields[i], fields[j]] = [fields[j], fields[i]];
    return { ...d, fields };
  });
  const removeField = (i: number) => setDef((d) => ({ ...d, fields: d.fields.filter((_, j) => j !== i) }));

  const save = async () => {
    setSaveError(null);
    try { validateDefinition(cleaned); }
    catch (e) { setSaveError(e instanceof Error ? e.message : "Błąd definicji."); return; }
    try {
      const v = await saveVersion.mutateAsync({ id: typeId, data: { definition: cleaned } });
      await onSaved();
      toast({ title: `Zapisano szkic v${v.version}`, description: "Wersja jest niezmienna. Opublikuj ją, aby była dostępna dla operatorów." });
      onClose();
    } catch (e) { setSaveError(errMsg(e, "Serwer odrzucił definicję.")); }
  };

  return (
    <Card className="border-primary/30 shadow-sm">
      <CardContent className="p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="font-semibold">Nowy szkic</p>
            <p className="text-xs text-muted-foreground">{base ? `Kopia v${base}. ` : ""}Zapis tworzy nową, niezmienną wersję — opublikowane wersje nie są modyfikowane.</p>
          </div>
          <div className="flex gap-2">
            <Button variant="ghost" onClick={() => { if (window.confirm("Odrzucić niezapisany szkic?")) onClose(); }} data-testid="button-discard-draft"><X className="mr-1.5 h-4 w-4" />Odrzuć</Button>
            <Button onClick={() => void save()} disabled={saveVersion.isPending} data-testid="button-save-draft">
              {saveVersion.isPending ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Save className="mr-1.5 h-4 w-4" />}Zapisz szkic
            </Button>
          </div>
        </div>

        {(saveError || defError) && (
          <div role="alert" className={cn("flex items-start gap-2 rounded-md border px-3 py-2 text-sm",
            saveError ? "border-destructive/40 bg-destructive/5 text-destructive" : "border-amber-300 bg-amber-50 text-amber-800")}>
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" /><span>{saveError ?? defError}</span>
          </div>
        )}

        <Tabs value={tab} onValueChange={setTab}>
          <TabsList>
            <TabsTrigger value="fields">Pola ({def.fields.length})</TabsTrigger>
            <TabsTrigger value="templates">Szablony</TabsTrigger>
            <TabsTrigger value="preview">Podgląd</TabsTrigger>
          </TabsList>

          <TabsContent value="fields" className="space-y-3 pt-2">
            {def.fields.length === 0 && <p className="rounded-md border border-dashed p-6 text-center text-sm text-muted-foreground">Brak pól. Dodaj pierwsze pole poniżej.</p>}
            {def.fields.map((f, i) => (
              <FieldEditor key={i} index={i} field={f} total={def.fields.length} duplicate={def.fields.some((o, j) => j !== i && o.key === f.key)}
                onChange={(p) => setField(i, p)} onMove={(d) => moveField(i, d)} onRemove={() => removeField(i)} />
            ))}
            <Button variant="outline" className="w-full border-dashed" onClick={addField} disabled={def.fields.length >= 100} data-testid="button-add-field">
              <Plus className="mr-1.5 h-4 w-4" />Dodaj pole
            </Button>
          </TabsContent>

          <TabsContent value="templates" className="space-y-4 pt-2">
            <div className="flex flex-wrap gap-1.5">
              <span className="text-xs text-muted-foreground mr-1 self-center">Zmienne:</span>
              {def.fields.map((f) => <code key={f.key} className="rounded bg-muted px-1.5 py-0.5 text-xs">{`{{${f.key}}}`}</code>)}
              {!def.fields.length && <span className="text-xs text-muted-foreground">dodaj pola, aby użyć zmiennych</span>}
            </div>
            {(["recordTemplate", "caseTemplate"] as const).map((k) => (
              <div key={k} className="space-y-1.5">
                <Label htmlFor={k}>{k === "recordTemplate" ? "Szablon rekordu" : "Szablon sprawy"}</Label>
                <Textarea id={k} value={def[k]} maxLength={10000} className="min-h-[110px] font-mono text-sm"
                  placeholder={"Np. Odebrano {{numer}} dnia {{data_odbioru}}."} onChange={(e) => setDef((d) => ({ ...d, [k]: e.target.value }))} data-testid={`input-${k}`} />
                <div className="flex flex-wrap gap-1">
                  {def.fields.map((f) => (
                    <button key={f.key} type="button" className="rounded border px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground hover:border-primary hover:text-primary transition-colors"
                      onClick={() => setDef((d) => ({ ...d, [k]: `${d[k]}{{${f.key}}}` }))}>+ {f.key}</button>
                  ))}
                </div>
              </div>
            ))}
            <p className="text-xs text-muted-foreground">Dozwolone są tylko jawne zmienne <code>{"{{identyfikator_pola}}"}</code>. Wynik jest dopisywany na końcu treści dopiero po kliknięciu przez operatora.</p>
          </TabsContent>

          <TabsContent value="preview" className="space-y-4 pt-2">
            {defError ? (
              <p className="text-sm text-muted-foreground">Popraw definicję, aby zobaczyć podgląd.</p>
            ) : (
              <>
                <div className="flex items-center justify-between">
                  <p className="text-xs text-muted-foreground">Formularz tak, jak zobaczy go operator. Błędy walidacji pokazywane na żywo.</p>
                  <Button size="sm" variant="ghost" onClick={() => setPreviewValues(defaultValues(cleaned))}><RefreshCw className="mr-1 h-3 w-3" />Przywróć domyślne</Button>
                </div>
                <div className="rounded-md border p-4">
                  <TypedFieldsForm definition={cleaned} values={previewValues} onChange={setPreviewValues} showErrors idPrefix="pv" />
                </div>
                <p className="text-xs text-muted-foreground">{Object.keys(previewErrors).length ? `${Object.keys(previewErrors).length} pól z błędami` : "Wszystkie wartości poprawne."}</p>
                <TemplatePanel definition={cleaned} values={previewValues} />
              </>
            )}
          </TabsContent>
        </Tabs>
      </CardContent>
    </Card>
  );
}

function FieldEditor({ index, field: f, total, duplicate, onChange, onMove, onRemove }: {
  index: number; field: FormField; total: number; duplicate: boolean;
  onChange: (p: Partial<FormField>) => void; onMove: (d: -1 | 1) => void; onRemove: () => void;
}) {
  const err = duplicate ? "Identyfikator musi być unikalny." : fieldDefError(f);
  const hasOptions = f.kind === "select" || f.kind === "multiselect";
  const hasLength = ["text", "textarea", "richtext"].includes(f.kind);
  const num = (raw: string) => (raw === "" ? undefined : Number(raw));
  const [optionsText, setOptionsText] = useState((f.options ?? []).join("\n"));

  return (
    <div className={cn("rounded-md border bg-card p-3 space-y-3", err && "border-amber-300")} data-testid={`editor-field-${index}`}>
      <div className="flex items-start gap-2">
        <MoveButtons onUp={() => onMove(-1)} onDown={() => onMove(1)} disableUp={index === 0} disableDown={index === total - 1} />
        <div className="grid flex-1 gap-2 sm:grid-cols-[1.4fr_1fr_1fr]">
          <div className="space-y-1">
            <Label className="text-xs">Etykieta</Label>
            <Input value={f.label} maxLength={200} onChange={(e) => onChange({ label: e.target.value })}
              onBlur={() => { if (/^pole_\d+$/.test(f.key) && f.label.trim()) onChange({ key: slugify(f.label) }); }} />
          </div>
          <div className="space-y-1">
            <Label className="text-xs">Identyfikator</Label>
            <Input value={f.key} maxLength={64} className="font-mono text-xs" onChange={(e) => onChange({ key: e.target.value.toLowerCase() })} />
          </div>
          <div className="space-y-1">
            <Label className="text-xs">Rodzaj</Label>
            <select className={nativeSelectClass} value={f.kind}
              onChange={(e) => onChange({ kind: e.target.value as FormField["kind"], defaultValue: undefined, ...(e.target.value === "select" || e.target.value === "multiselect" ? { options: f.options ?? [] } : {}) })}>
              {KINDS.map((k) => <option key={k} value={k}>{FIELD_KIND_LABELS[k]}</option>)}
            </select>
          </div>
        </div>
        <Button type="button" variant="ghost" size="icon" className="h-8 w-8 text-muted-foreground hover:text-destructive" onClick={onRemove} aria-label="Usuń pole">
          <Trash2 className="h-4 w-4" />
        </Button>
      </div>

      <div className="grid gap-3 pl-8 sm:grid-cols-2">
        <div className="space-y-1 sm:col-span-2">
          <Label className="text-xs">Podpowiedź</Label>
          <Input value={f.help ?? ""} maxLength={1000} placeholder="Opcjonalny opis dla operatora" onChange={(e) => onChange({ help: e.target.value })} />
        </div>
        {hasOptions && (
          <div className="space-y-1 sm:col-span-2">
            <Label className="text-xs">Opcje (jedna w wierszu)</Label>
            <Textarea value={optionsText} className="min-h-[80px] text-sm"
              onChange={(e) => { setOptionsText(e.target.value); onChange({ options: e.target.value.split("\n").map((s) => s.trim()).filter(Boolean), defaultValue: undefined }); }} />
          </div>
        )}
        {f.kind === "number" && (
          <>
            <div className="space-y-1"><Label className="text-xs">Minimum</Label><Input type="number" step="any" value={f.min ?? ""} onChange={(e) => onChange({ min: num(e.target.value) })} /></div>
            <div className="space-y-1"><Label className="text-xs">Maksimum</Label><Input type="number" step="any" value={f.max ?? ""} onChange={(e) => onChange({ max: num(e.target.value) })} /></div>
          </>
        )}
        {hasLength && (
          <div className="space-y-1"><Label className="text-xs">Maks. długość</Label><Input type="number" min={1} max={50000} value={f.maxLength ?? ""} onChange={(e) => onChange({ maxLength: num(e.target.value) })} /></div>
        )}
        <div className="flex items-center gap-2 self-end pb-2">
          <Switch id={`req-${index}`} checked={!!f.required} onCheckedChange={(v) => onChange({ required: v })} />
          <Label htmlFor={`req-${index}`} className="text-sm">Wymagane</Label>
        </div>
        <div className="space-y-1 sm:col-span-2">
          <Label className="text-xs">Wartość domyślna</Label>
          <FieldInput field={{ ...f, required: false }} idPrefix={`def-${index}`} value={f.defaultValue ?? null} onChange={(v) => onChange({ defaultValue: v })} />
        </div>
      </div>
      {err && <p className="flex items-center gap-1 pl-8 text-xs text-amber-800" role="alert"><AlertCircle className="h-3 w-3" />{err}</p>}
    </div>
  );
}
