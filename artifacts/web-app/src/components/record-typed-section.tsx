import type { ObjectType, FormVersion } from "@workspace/api-client-react";
import { defaultValues, type FormDefinition } from "@workspace/api-client-react/forms";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { AlertCircle, Layers, Lock, RefreshCw, X } from "lucide-react";
import {
  TemplatePanel,
  TypedFieldsForm,
  VersionBadge,
  nativeSelectClass,
  type TypedDraft,
} from "@/components/typed-form";

export function latestPublished(t: ObjectType): FormVersion | undefined {
  return [...t.versions].filter((v) => v.status === "published").sort((a, b) => b.version - a.version)[0];
}

export function findDefinition(types: ObjectType[] | undefined, typeId: number, version: number): { type?: ObjectType; version?: FormVersion } {
  const type = types?.find((t) => t.id === typeId);
  return { type, version: type?.versions.find((v) => v.version === version) };
}

function hasAnyValue(d: TypedDraft | null) {
  return !!d && Object.values(d.values).some((v) => v !== null && v !== "" && !(Array.isArray(v) && !v.length));
}

type Props = {
  mode: "new" | "edit";
  typed: TypedDraft | null;
  onChange: (next: TypedDraft | null) => void;
  types: ObjectType[] | undefined;
  typesLoading: boolean;
  typesError: boolean;
  onRetryTypes: () => void;
  onAppendContent: (text: string) => void;
  showErrors: boolean;
  disabled?: boolean;
};

export function RecordTypedSection({ mode, typed, onChange, types, typesLoading, typesError, onRetryTypes, onAppendContent, showErrors, disabled }: Props) {
  const active = (types ?? []).filter((t) => !t.retired && latestPublished(t)).sort((a, b) => a.position - b.position);
  const pinned = typed ? findDefinition(types, typed.typeId, typed.schemaVersion).version : undefined;
  const definition: FormDefinition | null = typed?.definition ?? pinned?.definition ?? null;

  const choose = (raw: string) => {
    if (raw === "") {
      if (hasAnyValue(typed) && !window.confirm("Usunąć typ obiektu? Wpisane wartości pól zostaną odrzucone.")) return;
      return onChange(null);
    }
    const t = active.find((x) => String(x.id) === raw);
    const v = t && latestPublished(t);
    if (!t || !v) return;
    if (hasAnyValue(typed) && !window.confirm("Zmiana typu odrzuci wpisane wartości pól. Kontynuować?")) return;
    onChange({ typeId: t.id, schemaVersion: v.version, typeName: t.name, values: defaultValues(v.definition), definition: v.definition });
  };

  return (
    <section className="space-y-4 rounded-lg border bg-gradient-to-b from-primary/[0.03] to-transparent p-4" data-testid="section-typed-object">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-center gap-2">
          <div className="flex h-8 w-8 items-center justify-center rounded-md bg-primary/10 text-primary"><Layers className="h-4 w-4" /></div>
          <div>
            <p className="text-sm font-semibold leading-tight">Typ obiektu</p>
            <p className="text-xs text-muted-foreground">
              {mode === "new" ? "Opcjonalny formularz z ustrukturyzowanymi polami." : "Rekord jest przypięty do tej wersji formularza. Zmiana typu lub wersji nie jest możliwa i nie ma automatycznej konwersji."}
            </p>
          </div>
        </div>
        {typed && (
          <div className="flex items-center gap-2 text-xs">
            {mode === "edit" && <Lock className="h-3 w-3 text-muted-foreground" />}
            <span className="font-medium">{typed.typeName}</span>
            <span className="rounded bg-muted px-1.5 py-0.5 font-mono">v{typed.schemaVersion}</span>
            {pinned && <VersionBadge status={pinned.status} />}
          </div>
        )}
      </div>

      {typesError && (
        <div role="alert" className="flex flex-wrap items-center gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive">
          <AlertCircle className="h-3.5 w-3.5" />
          <span>Nie udało się pobrać typów obiektów.{typed ? " Wpisane wartości pozostają bez zmian." : ""}</span>
          <Button type="button" size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={onRetryTypes}><RefreshCw className="mr-1 h-3 w-3" />Ponów</Button>
        </div>
      )}

      {mode === "new" && (
        typesLoading && !types ? <Skeleton className="h-9 w-full" /> : (
          <div className="space-y-1.5">
            <Label htmlFor="object-type">Wybierz typ</Label>
            <div className="flex gap-2">
              <select id="object-type" className={nativeSelectClass} disabled={disabled || (typesError && !types)}
                value={typed ? String(typed.typeId) : ""} onChange={(e) => choose(e.target.value)} data-testid="select-object-type">
                <option value="">Bez typu (tylko tytuł i treść)</option>
                {typed && !active.some((t) => t.id === typed.typeId) && <option value={String(typed.typeId)}>{typed.typeName} (ze szkicu)</option>}
                {active.map((t) => <option key={t.id} value={String(t.id)}>{t.name} — v{latestPublished(t)!.version}</option>)}
              </select>
              {typed && <Button type="button" variant="ghost" size="icon" onClick={() => choose("")} aria-label="Usuń typ" disabled={disabled}><X className="h-4 w-4" /></Button>}
            </div>
            {typed && active.some((t) => t.id === typed.typeId && latestPublished(t)!.version !== typed.schemaVersion) && (
              <p className="text-xs text-amber-700">Szkic używa wersji v{typed.schemaVersion}; dostępna jest nowsza. Wartości nie są aktualizowane automatycznie — wybierz typ ponownie, aby przejść na nową wersję.</p>
            )}
          </div>
        )
      )}

      {typed && !definition && (
        typesLoading ? <div className="space-y-2"><Skeleton className="h-4 w-32" /><Skeleton className="h-9 w-full" /></div> : (
          <p className="rounded-md border border-dashed p-3 text-xs text-muted-foreground">
            Definicja wersji v{typed.schemaVersion} jest niedostępna. Wartości pól pozostaną niezmienione przy zapisie.
          </p>
        )
      )}

      {typed && definition && (
        <>
          <TypedFieldsForm definition={definition} values={typed.values} showErrors={showErrors} disabled={disabled} idPrefix="rec"
            onChange={(values) => onChange({ ...typed, values, definition })} />
          <TemplatePanel definition={definition} values={typed.values} onAppendRecord={onAppendContent} disabled={disabled} />
        </>
      )}
    </section>
  );
}
