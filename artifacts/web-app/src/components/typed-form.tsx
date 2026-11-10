import { useEffect, useMemo, useRef, useState } from "react";
import {
  parseRichText,
  parseNumberText,
  renderTemplate,
  validateValues,
  type FieldValue,
  type FormDefinition,
  type FormField,
  type FormValues,
  type RichDocument,
} from "@workspace/api-client-react/forms";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { AlertCircle, ArrowDown, ArrowUp, Bold, Check, Copy, Heading, Italic, Pilcrow, Plus, Trash2 } from "lucide-react";

export const nativeSelectClass =
  "flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50";

export const FIELD_KIND_LABELS: Record<FormField["kind"], string> = {
  text: "Tekst",
  number: "Liczba",
  textarea: "Tekst wielowierszowy",
  select: "Lista wyboru",
  multiselect: "Wielokrotny wybór",
  date: "Data",
  datetime: "Data i godzina",
  richtext: "Tekst formatowany",
};

/** Draft snapshot persisted together with a record draft so the form renders offline. */
export type TypedDraft = {
  typeId: number;
  schemaVersion: number;
  typeName: string;
  values: FormValues;
  definition: FormDefinition | null;
};

export function isTypedDraft(value: unknown): value is TypedDraft {
  if (!value || typeof value !== "object") return false;
  const v = value as Partial<TypedDraft>;
  return typeof v.typeId === "number" && typeof v.schemaVersion === "number" && !!v.values && typeof v.values === "object";
}

/** Per-field errors, computed with the shared validator one field at a time. */
export function fieldErrors(def: FormDefinition, values: FormValues): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of def.fields) {
    try {
      validateValues({ fields: [f], recordTemplate: "", caseTemplate: "" }, { [f.key]: values[f.key] ?? null });
    } catch (e) {
      out[f.key] = e instanceof Error ? e.message : "Nieprawidłowa wartość.";
    }
  }
  return out;
}

/** Keep only keys known to the definition (shared validator rejects unknown keys). */
export function pickKnownValues(def: FormDefinition, values: FormValues): FormValues {
  return Object.fromEntries(def.fields.map((f) => [f.key, values[f.key] ?? null]));
}

/* ---------------- Rich text (structured blocks, no HTML) ---------------- */

type Block = RichDocument["blocks"][number];
const STYLE_META: { style: Block["style"]; label: string; icon: typeof Bold }[] = [
  { style: "paragraph", label: "Akapit", icon: Pilcrow },
  { style: "heading", label: "Nagłówek", icon: Heading },
  { style: "bold", label: "Pogrubienie", icon: Bold },
  { style: "italic", label: "Kursywa", icon: Italic },
];
const blockClass: Record<Block["style"], string> = {
  paragraph: "text-sm",
  heading: "text-base font-semibold tracking-tight",
  bold: "text-sm font-semibold",
  italic: "text-sm italic",
};

function safeParse(value: FieldValue): { doc: RichDocument | null; error: string | null } {
  if (value === null || value === "" || typeof value !== "string") return { doc: null, error: null };
  try { return { doc: parseRichText(value), error: null }; }
  catch (e) { return { doc: null, error: e instanceof Error ? e.message : "Nieprawidłowy dokument." }; }
}

export function RichTextView({ value }: { value: FieldValue }) {
  const { doc, error } = safeParse(value);
  if (error) return <p className="text-sm text-destructive">{error}</p>;
  if (!doc || !doc.blocks.some((b) => b.text.trim())) return <p className="text-sm text-muted-foreground italic">Brak treści</p>;
  return (
    <div className="space-y-1.5">
      {doc.blocks.map((b, i) => {
        if (b.style === "heading") return <h4 key={i} className={blockClass.heading}>{b.text}</h4>;
        if (b.style === "bold") return <p key={i} className={cn(blockClass.bold, "whitespace-pre-wrap")}><strong>{b.text}</strong></p>;
        if (b.style === "italic") return <p key={i} className={cn(blockClass.italic, "whitespace-pre-wrap")}><em>{b.text}</em></p>;
        return <p key={i} className={cn(blockClass.paragraph, "whitespace-pre-wrap")}>{b.text}</p>;
      })}
    </div>
  );
}

export function RichTextEditor({ id, value, onChange, disabled }: { id: string; value: FieldValue; onChange: (v: FieldValue) => void; disabled?: boolean }) {
  const parsed = safeParse(value);
  const [blocks, setBlocks] = useState<Block[]>(() => parsed.doc?.blocks.length ? parsed.doc.blocks : [{ text: "", style: "paragraph" }]);
  const [active, setActive] = useState(0);
  const lastEmitted = useRef<FieldValue>(value);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    if (value === lastEmitted.current) return;
    lastEmitted.current = value;
    const p = safeParse(value);
    if (!p.error) setBlocks(p.doc?.blocks.length ? p.doc.blocks : [{ text: "", style: "paragraph" }]);
  }, [value]);

  const commit = (next: Block[]) => {
    setBlocks(next);
    const emitted = next.some((b) => b.text.length) ? JSON.stringify({ blocks: next.map((b) => ({ text: b.text, style: b.style })) }) : null;
    lastEmitted.current = emitted;
    onChangeRef.current(emitted);
  };

  if (parsed.error) {
    return (
      <div className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm space-y-2" role="alert">
        <p className="text-destructive">Zapisany dokument jest nieprawidłowy: {parsed.error}</p>
        {!disabled && <Button type="button" size="sm" variant="outline" onClick={() => commit([{ text: "", style: "paragraph" }])}>Wyczyść i zacznij od nowa</Button>}
      </div>
    );
  }

  const current = blocks[Math.min(active, blocks.length - 1)];
  const update = (i: number, patch: Partial<Block>) => commit(blocks.map((b, j) => (j === i ? { ...b, ...patch } : b)));

  return (
    <div className="rounded-md border border-input bg-background focus-within:ring-1 focus-within:ring-ring" data-testid={`richtext-${id}`}>
      <div className="flex flex-wrap items-center gap-1 border-b bg-muted/40 px-2 py-1.5" role="toolbar" aria-label="Formatowanie bloku">
        {STYLE_META.map(({ style, label, icon: Icon }) => (
          <Button key={style} type="button" size="sm" variant={current?.style === style ? "secondary" : "ghost"} className="h-7 px-2 text-xs gap-1"
            aria-pressed={current?.style === style} disabled={disabled} title={label}
            onMouseDown={(e) => e.preventDefault()} onClick={() => update(Math.min(active, blocks.length - 1), { style })}>
            <Icon className="h-3.5 w-3.5" /><span className="hidden sm:inline">{label}</span>
          </Button>
        ))}
        <span className="mx-1 h-4 w-px bg-border" />
        <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs gap-1" disabled={disabled}
          onClick={() => { const next = [...blocks]; next.splice(active + 1, 0, { text: "", style: "paragraph" }); commit(next); setActive(active + 1); }}>
          <Plus className="h-3.5 w-3.5" />Blok
        </Button>
        <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs" disabled={disabled || blocks.length < 2} title="Usuń blok"
          onClick={() => { commit(blocks.filter((_, j) => j !== active)); setActive(Math.max(0, active - 1)); }}>
          <Trash2 className="h-3.5 w-3.5" />
        </Button>
      </div>
      <div className="space-y-1 p-2">
        {blocks.map((b, i) => (
          <div key={i} className={cn("flex gap-2 rounded px-1 transition-colors", i === active && "bg-primary/5")}>
            <span className="mt-2 w-4 shrink-0 text-[10px] uppercase text-muted-foreground select-none">
              {b.style === "heading" ? "H" : b.style === "bold" ? "B" : b.style === "italic" ? "I" : "P"}
            </span>
            <textarea
              id={i === 0 ? id : undefined}
              aria-label={`Blok ${i + 1}`}
              rows={1}
              disabled={disabled}
              value={b.text}
              onFocus={() => setActive(i)}
              placeholder={i === 0 ? "Pisz tutaj..." : ""}
              onChange={(e) => update(i, { text: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  const host = e.currentTarget.closest("[data-testid]") as HTMLElement | null;
                  const next = [...blocks];
                  next.splice(i + 1, 0, { text: "", style: "paragraph" });
                  commit(next);
                  setActive(i + 1);
                  requestAnimationFrame(() => host?.querySelectorAll("textarea")[i + 1]?.focus());
                }
                if (e.key === "Backspace" && b.text === "" && blocks.length > 1) {
                  e.preventDefault();
                  const host = e.currentTarget.closest("[data-testid]") as HTMLElement | null;
                  commit(blocks.filter((_, j) => j !== i));
                  setActive(Math.max(0, i - 1));
                  requestAnimationFrame(() => host?.querySelectorAll("textarea")[Math.max(0, i - 1)]?.focus());
                }
              }}
              className={cn("w-full resize-y bg-transparent py-1.5 outline-none field-sizing-content min-h-8", blockClass[b.style])}
            />
          </div>
        ))}
      </div>
      <p className="border-t px-3 py-1 text-[11px] text-muted-foreground">Enter dodaje nowy blok, Shift+Enter łamie wiersz. Zapisywane jako dokument strukturalny, nie HTML.</p>
    </div>
  );
}

/* ---------------- Date / datetime with explicit timezone ---------------- */

function localOffset(): string {
  const m = -new Date().getTimezoneOffset();
  const sign = m >= 0 ? "+" : "-";
  const a = Math.abs(m);
  return `${sign}${String(Math.floor(a / 60)).padStart(2, "0")}:${String(a % 60).padStart(2, "0")}`;
}
const OFFSETS = Array.from(new Set(["Z", localOffset(), "+01:00", "+02:00", "+00:00", "-05:00", "+03:00"]));

function DateTimeInput({ id, value, onChange, disabled }: { id: string; value: FieldValue; onChange: (v: FieldValue) => void; disabled?: boolean }) {
  const parse = (v: FieldValue) => {
    const m = typeof v === "string" ? /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}(?::\d{2})?)(?:\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/.exec(v) : null;
    return m ? { d: m[1], t: m[2], o: m[3] } : { d: "", t: "", o: localOffset() };
  };
  const [state, setState] = useState(() => parse(value));
  const lastEmitted = useRef<FieldValue>(value);
  useEffect(() => {
    if (value === lastEmitted.current) return;
    lastEmitted.current = value;
    setState(parse(value));
  }, [value]);
  const set = (patch: Partial<typeof state>) => {
    const next = { ...state, ...patch };
    setState(next);
    let out: FieldValue = null;
    if (next.d && next.t) out = `${next.d}T${next.t.length === 5 ? `${next.t}:00` : next.t}${next.o}`;
    else if (next.d || next.t) out = lastEmitted.current === null ? null : "";
    if (!next.d && !next.t) out = null;
    lastEmitted.current = out;
    onChange(out);
  };
  const offsets = OFFSETS.includes(state.o) ? OFFSETS : [state.o, ...OFFSETS];
  return (
    <div className="space-y-1">
      <div className="grid grid-cols-[1fr_auto_auto] gap-2">
        <Input id={id} type="date" value={state.d} disabled={disabled} onChange={(e) => set({ d: e.target.value })} />
        <Input type="time" step={1} aria-label="Godzina" value={state.t} disabled={disabled} onChange={(e) => set({ t: e.target.value })} className="w-32" />
        <select aria-label="Strefa czasowa" className={cn(nativeSelectClass, "w-28 font-mono text-xs")} value={state.o} disabled={disabled} onChange={(e) => set({ o: e.target.value })}>
          {offsets.map((o) => <option key={o} value={o}>{o === "Z" ? "UTC (Z)" : `UTC${o}`}</option>)}
        </select>
      </div>
      {typeof value === "string" && value && <p className="font-mono text-[11px] text-muted-foreground">{value}</p>}
    </div>
  );
}

/* ---------------- Field input ---------------- */

function NumberFieldInput({ id, value, onChange, disabled }: {
  id: string; value: FieldValue; onChange: (value: FieldValue) => void; disabled?: boolean;
}) {
  const displayValue = (v: FieldValue) => typeof v === "string" || typeof v === "number" ? String(v) : "";
  const [text, setText] = useState(() => displayValue(value));
  const lastEmitted = useRef(value);
  useEffect(() => {
    if (Object.is(value, lastEmitted.current)) return;
    lastEmitted.current = value;
    setText(displayValue(value));
  }, [value]);
  return <Input id={id} type="text" inputMode="decimal" disabled={disabled} value={text}
    onChange={(event) => {
      const raw = event.target.value;
      setText(raw);
      lastEmitted.current = parseNumberText(raw);
      onChange(lastEmitted.current);
    }} />;
}

export function FieldInput({ field, value, onChange, disabled, idPrefix = "tf" }: {
  field: FormField; value: FieldValue; onChange: (v: FieldValue) => void; disabled?: boolean; idPrefix?: string;
}) {
  const id = `${idPrefix}-${field.key}`;
  switch (field.kind) {
    case "number":
      return <NumberFieldInput id={id} value={value} onChange={onChange} disabled={disabled} />;
    case "textarea":
      return <Textarea id={id} disabled={disabled} maxLength={field.maxLength} value={typeof value === "string" ? value : ""} onChange={(e) => onChange(e.target.value || null)} className="min-h-[90px]" />;
    case "select":
      return (
        <select id={id} className={nativeSelectClass} disabled={disabled} value={typeof value === "string" ? value : ""} onChange={(e) => onChange(e.target.value || null)}>
          <option value="">Nie wybrano</option>
          {(field.options ?? []).map((o) => <option key={o} value={o}>{o}</option>)}
          {typeof value === "string" && value && !(field.options ?? []).includes(value) && <option value={value}>{value} (nieznana)</option>}
        </select>
      );
    case "multiselect": {
      const arr = Array.isArray(value) ? value : [];
      return (
        <div id={id} className="flex flex-wrap gap-1.5" role="group">
          {(field.options ?? []).map((o) => {
            const on = arr.includes(o);
            return (
              <button key={o} type="button" disabled={disabled} aria-pressed={on}
                onClick={() => { const next = on ? arr.filter((x) => x !== o) : [...arr, o]; onChange(next.length ? next : null); }}
                className={cn("inline-flex items-center gap-1 rounded-full border px-3 py-1 text-xs transition-all active:scale-95 disabled:opacity-50",
                  on ? "border-primary bg-primary text-primary-foreground" : "border-input bg-background hover:border-primary/50")}>
                {on && <Check className="h-3 w-3" />}{o}
              </button>
            );
          })}
          {(field.options ?? []).length === 0 && <span className="text-xs text-muted-foreground">Brak opcji</span>}
        </div>
      );
    }
    case "date":
      return <Input id={id} type="date" disabled={disabled} value={typeof value === "string" ? value : ""} onChange={(e) => onChange(e.target.value || null)} className="max-w-[220px]" />;
    case "datetime":
      return <DateTimeInput id={id} value={value} onChange={onChange} disabled={disabled} />;
    case "richtext":
      return <RichTextEditor id={id} value={value} onChange={onChange} disabled={disabled} />;
    default:
      return <Input id={id} disabled={disabled} maxLength={field.maxLength} value={typeof value === "string" ? value : ""} onChange={(e) => onChange(e.target.value || null)} />;
  }
}

export function TypedFieldsForm({ definition, values, onChange, disabled, showErrors, idPrefix }: {
  definition: FormDefinition; values: FormValues; onChange: (values: FormValues) => void; disabled?: boolean; showErrors?: boolean; idPrefix?: string;
}) {
  const errors = useMemo(() => fieldErrors(definition, values), [definition, values]);
  if (!definition.fields.length) return <p className="text-sm text-muted-foreground italic">Ten typ nie ma pól.</p>;
  return (
    <div className="space-y-5">
      {definition.fields.map((f) => {
        const err = showErrors ? errors[f.key] : undefined;
        return (
          <div key={f.key} className="space-y-1.5" data-testid={`typed-field-${f.key}`}>
            <Label htmlFor={`${idPrefix ?? "tf"}-${f.key}`} className="flex items-center gap-1.5">
              {f.label}{f.required && <span className="text-destructive" aria-label="wymagane">*</span>}
              <span className="font-mono text-[10px] font-normal text-muted-foreground">{f.key}</span>
            </Label>
            <FieldInput field={f} idPrefix={idPrefix} value={values[f.key] ?? null} disabled={disabled}
              onChange={(v) => onChange({ ...values, [f.key]: v })} />
            {f.help && <p className="text-xs text-muted-foreground">{f.help}</p>}
            {err && <p className="flex items-center gap-1 text-xs text-destructive" role="alert"><AlertCircle className="h-3 w-3" />{err}</p>}
          </div>
        );
      })}
    </div>
  );
}

export function formatFieldValue(field: FormField, value: FieldValue) {
  if (value === null || value === undefined || value === "" || (Array.isArray(value) && !value.length)) return null;
  if (Array.isArray(value)) return value.join(", ");
  if (field.kind === "datetime" && typeof value === "string") {
    const d = new Date(value);
    return Number.isFinite(d.getTime()) ? `${d.toLocaleString("pl-PL")} (${value})` : value;
  }
  return String(value);
}

export function TypedValuesView({ definition, values }: { definition: FormDefinition | null; values: FormValues }) {
  if (!definition) {
    return (
      <dl className="grid gap-2 text-sm">
        {Object.entries(values).map(([k, v]) => (
          <div key={k}><dt className="font-mono text-xs text-muted-foreground">{k}</dt><dd className="break-words">{v === null ? "—" : Array.isArray(v) ? v.join(", ") : String(v)}</dd></div>
        ))}
      </dl>
    );
  }
  return (
    <dl className="grid gap-4 sm:grid-cols-2">
      {definition.fields.map((f) => {
        const v = values[f.key] ?? null;
        const text = formatFieldValue(f, v);
        return (
          <div key={f.key} className={cn("space-y-1", (f.kind === "richtext" || f.kind === "textarea") && "sm:col-span-2")} data-testid={`typed-value-${f.key}`}>
            <dt className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{f.label}</dt>
            <dd className="text-sm break-words whitespace-pre-wrap">
              {f.kind === "richtext" ? <RichTextView value={v} /> : text ?? <span className="text-muted-foreground italic">Brak</span>}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

/* ---------------- Templates ---------------- */

export function TemplatePanel({ definition, values, onAppendRecord, onAppendCase, initialTarget = "record", disabled }: {
  definition: FormDefinition; values: FormValues; onAppendRecord?: (text: string) => void;
  /** Optional: append the rendered case template to a case description. */
  onAppendCase?: (text: string) => void; initialTarget?: "record" | "case"; disabled?: boolean;
}) {
  const [target, setTarget] = useState<"record" | "case">(initialTarget);
  const [applied, setApplied] = useState(false);
  const template = target === "record" ? definition.recordTemplate : definition.caseTemplate;
  let preview = "";
  let error: string | null = null;
  try { preview = renderTemplate(definition, values, target); }
  catch (e) { error = e instanceof Error ? e.message : "Nie można wygenerować podglądu."; }
  if (!definition.recordTemplate && !definition.caseTemplate) return null;
  return (
    <div className="rounded-md border bg-muted/30 p-3 space-y-3" data-testid="panel-template">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-medium">Podgląd szablonu</p>
        <div className="inline-flex rounded-md border bg-background p-0.5 text-xs">
          {(["record", "case"] as const).map((t) => (
            <button key={t} type="button" onClick={() => { setTarget(t); setApplied(false); }}
              className={cn("rounded px-2.5 py-1 transition-colors", target === t ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground")}
              data-testid={`button-template-${t}`}>
              {t === "record" ? "Rekord" : "Sprawa"}
            </button>
          ))}
        </div>
      </div>
      {!template ? (
        <p className="text-xs text-muted-foreground italic">Brak szablonu dla tego celu.</p>
      ) : error ? (
        <p className="text-xs text-destructive" role="alert">{error}</p>
      ) : (
        <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded border bg-background p-3 font-sans text-sm">{preview || <span className="text-muted-foreground italic">Pusty wynik</span>}</pre>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {target === "record" && onAppendRecord && (
          <Button type="button" size="sm" variant="secondary" disabled={disabled || !!error || !preview.trim()}
            onClick={() => { onAppendRecord(preview); setApplied(true); setTimeout(() => setApplied(false), 2000); }} data-testid="button-append-template">
            {applied ? <Check className="mr-1.5 h-3.5 w-3.5" /> : <Plus className="mr-1.5 h-3.5 w-3.5" />}
            {applied ? "Dopisano do treści" : "Dopisz na końcu treści"}
          </Button>
        )}
        {target === "case" && onAppendCase && (
          <Button type="button" size="sm" variant="secondary" disabled={disabled || !!error || !preview.trim()}
            onClick={() => { onAppendCase(preview); setApplied(true); setTimeout(() => setApplied(false), 2000); }} data-testid="button-append-case-template">
            {applied ? <Check className="mr-1.5 h-3.5 w-3.5" /> : <Plus className="mr-1.5 h-3.5 w-3.5" />}
            {applied ? "Dopisano do opisu" : "Dopisz na końcu opisu sprawy"}
          </Button>
        )}
        {target === "case" && !onAppendCase && (
          <Button type="button" size="sm" variant="outline" disabled={!!error || !preview.trim()}
            onClick={() => { void navigator.clipboard?.writeText(preview); setApplied(true); setTimeout(() => setApplied(false), 2000); }} data-testid="button-copy-case-template">
            {applied ? <Check className="mr-1.5 h-3.5 w-3.5" /> : <Copy className="mr-1.5 h-3.5 w-3.5" />}{applied ? "Skopiowano" : "Kopiuj tekst sprawy"}
          </Button>
        )}
        <span className="text-[11px] text-muted-foreground">Istniejąca treść nigdy nie jest nadpisywana.</span>
      </div>
    </div>
  );
}

export function appendText(existing: string, addition: string) {
  if (!existing.trim()) return addition;
  return `${existing.replace(/\s+$/, "")}\n\n${addition}`;
}

export function VersionBadge({ status }: { status: "draft" | "published" | "withdrawn" }) {
  const map = {
    draft: ["Szkic", "border-amber-300 bg-amber-50 text-amber-800"],
    published: ["Opublikowana", "border-emerald-300 bg-emerald-50 text-emerald-800"],
    withdrawn: ["Wycofana", "border-slate-300 bg-slate-100 text-slate-600"],
  } as const;
  const [label, cls] = map[status];
  return <Badge variant="outline" className={cn("font-medium", cls)}>{label}</Badge>;
}

export function MoveButtons({ onUp, onDown, disableUp, disableDown }: { onUp: () => void; onDown: () => void; disableUp?: boolean; disableDown?: boolean }) {
  return (
    <div className="flex flex-col">
      <Button type="button" size="icon" variant="ghost" className="h-5 w-6" disabled={disableUp} onClick={onUp} aria-label="W górę"><ArrowUp className="h-3 w-3" /></Button>
      <Button type="button" size="icon" variant="ghost" className="h-5 w-6" disabled={disableDown} onClick={onDown} aria-label="W dół"><ArrowDown className="h-3 w-3" /></Button>
    </div>
  );
}
