// Platform-independent form contract. No HTML or executable expressions are stored.
export type FieldValue = string | number | string[] | null;
export type FormValues = { [key: string]: FieldValue };
// Incomplete edits stay text so validation cannot silently save an old number.
// The input itself retains the exact spelling (decimal separator, trailing zeroes).
export function parseNumberText(text: string): string | number | null {
  if (text === "") return null;
  if (!/^[+-]?(?:\d+(?:[.,]\d+)?|[.,]\d+)(?:[eE][+-]?\d+)?$/.test(text)) return text;
  const number = Number(text.replace(",", "."));
  return Number.isFinite(number) ? number : text;
}
export type FormField = {
  key: string;
  label: string;
  kind: "text" | "number" | "textarea" | "select" | "multiselect" | "date" | "datetime" | "richtext";
  help?: string;
  required?: boolean;
  options?: string[];
  defaultValue?: FieldValue;
  min?: number;
  max?: number;
  maxLength?: number;
};
export type FormDefinition = {
  fields: FormField[];
  recordTemplate: string;
  caseTemplate: string;
};
export type TypedObject = {
  typeId: number;
  schemaVersion: number;
  values: FormValues;
};

// Rich text is a structured document, never HTML. Unknown attributes are rejected.
export type RichDocument = { blocks: { text: string; style: "paragraph" | "bold" | "italic" | "heading" }[] };
export function parseRichText(value: string): RichDocument {
  const doc = JSON.parse(value);
  if (!doc || Object.keys(doc).join() !== "blocks" || !Array.isArray(doc.blocks) || doc.blocks.length > 1000)
    throw new Error("Nieprawidłowy dokument formatowany.");
  for (const block of doc.blocks) {
    if (!block || Object.keys(block).sort().join() !== "style,text" ||
      typeof block.text !== "string" ||
      !["paragraph", "bold", "italic", "heading"].includes(block.style))
      throw new Error("Nieprawidłowy fragment dokumentu.");
  }
  return doc;
}
export function richTextPlain(value: string) {
  return parseRichText(value).blocks.map((b) => b.text).join("\n");
}
const keyPattern = /^[a-z][a-z0-9_]{0,63}$/;
const kinds = ["text", "number", "textarea", "select", "multiselect", "date", "datetime", "richtext"];
export function validateDefinition(def: FormDefinition): void {
  if (!def || !Array.isArray(def.fields) || def.fields.length > 100 ||
      typeof def.recordTemplate !== "string" || typeof def.caseTemplate !== "string" ||
      def.recordTemplate.length > 10000 || def.caseTemplate.length > 10000)
    throw new Error("Nieprawidłowa definicja formularza.");
  const seen = new Set<string>();
  for (const f of def.fields) {
    if (!f || !keyPattern.test(f.key) || ["constructor", "prototype", "__proto__"].includes(f.key) ||
        seen.has(f.key) || typeof f.label !== "string" || !f.label.trim() || f.label.length > 200 ||
        !kinds.includes(f.kind) || (f.help !== undefined && (typeof f.help !== "string" || f.help.length > 1000)) ||
        (f.required !== undefined && typeof f.required !== "boolean"))
      throw new Error("Sprawdź unikalne identyfikatory, etykiety i typy pól.");
    seen.add(f.key);
    for (const limit of [f.min, f.max, f.maxLength]) {
      if (limit !== undefined && (typeof limit !== "number" || !Number.isFinite(limit)))
        throw new Error("Nieprawidłowy limit walidacji.");
    }
    if (f.min !== undefined && f.max !== undefined && f.min > f.max)
      throw new Error("Minimum nie może przekraczać maksimum.");
    if (f.maxLength !== undefined && (!Number.isInteger(f.maxLength) || f.maxLength < 1 || f.maxLength > 50000))
      throw new Error("Limit tekstu musi wynosić 1–50000.");
    if (["select", "multiselect"].includes(f.kind) &&
        (!Array.isArray(f.options) || !f.options.length || f.options.length > 200 ||
          f.options.some((o) => typeof o !== "string" || !o.trim() || o.length > 200) ||
          new Set(f.options).size !== f.options.length))
      throw new Error("Lista wyboru wymaga unikalnych, niepustych opcji.");
    if (f.defaultValue !== undefined && f.defaultValue !== null)
      validateField(f, f.defaultValue);
  }
  for (const template of [def.recordTemplate, def.caseTemplate]) {
    const rest = template.replace(/\{\{([a-z][a-z0-9_]{0,63})\}\}/g, (_, key: string) => {
      if (!seen.has(key)) throw new Error(`Nieznana zmienna: ${key}`);
      return "";
    });
    if (rest.includes("{{") || rest.includes("}}")) throw new Error("Użyj zmiennych {{identyfikator_pola}}.");
  }
}
function validateField(f: FormField, value: FieldValue) {
  const empty = value === null || value === "" || (Array.isArray(value) && !value.length);
  if (empty) {
    if (f.required) throw new Error(`${f.label}: pole jest wymagane.`);
    return;
  }
  if (f.kind === "number") {
    if (typeof value !== "number" || !Number.isFinite(value) ||
      (f.min !== undefined && value < f.min) || (f.max !== undefined && value > f.max))
      throw new Error(`${f.label}: nieprawidłowa liczba.`);
    return;
  }
  if (f.kind === "multiselect") {
    if (!Array.isArray(value) || new Set(value).size !== value.length || value.some((v) => !f.options?.includes(v)))
      throw new Error(`${f.label}: nieprawidłowe opcje.`);
    return;
  }
  if (typeof value !== "string" || value.length > (f.maxLength ?? 50000))
    throw new Error(`${f.label}: nieprawidłowy tekst lub przekroczony limit.`);
  if (f.kind === "select" && !f.options?.includes(value)) throw new Error(`${f.label}: nieprawidłowa opcja.`);
  if (f.kind === "date" && (!/^\d{4}-\d{2}-\d{2}$/.test(value) ||
      !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value))
    throw new Error(`${f.label}: nieprawidłowa data.`);
  if (f.kind === "datetime" && (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) || !Number.isFinite(Date.parse(value)) ||
      !Number.isFinite(Date.parse(value.slice(0, 10))) || new Date(value.slice(0, 10)).toISOString().slice(0, 10) !== value.slice(0, 10)))
    throw new Error(`${f.label}: podaj datę i czas ze strefą czasową.`);
  if (f.kind === "richtext") {
    const plain = richTextPlain(value);
    if (f.required && !plain.trim()) throw new Error(`${f.label}: pole jest wymagane.`);
  }
}
export function validateValues(def: FormDefinition, values: FormValues): FormValues {
  if (!values || typeof values !== "object" || Array.isArray(values) ||
      JSON.stringify(values).length > 250000) throw new Error("Nieprawidłowe wartości formularza.");
  if (Object.keys(values).some((key) => !def.fields.some((f) => f.key === key)))
    throw new Error("Wartości zawierają nieznane pola.");
  for (const f of def.fields) validateField(f, values[f.key] ?? null);
  return values;
}
export function defaultValues(def: FormDefinition): FormValues {
  return Object.fromEntries(def.fields.map((f) => [f.key, f.defaultValue ?? null]));
}
export function renderTemplate(def: FormDefinition, values: FormValues, target: "record" | "case") {
  validateDefinition(def);
  return def[target === "record" ? "recordTemplate" : "caseTemplate"].replace(
    /\{\{([a-z][a-z0-9_]{0,63})\}\}/g, (_, key: string) => {
      const v = values[key];
      const field = def.fields.find((f) => f.key === key)!;
      return v == null ? "" : Array.isArray(v) ? v.join(", ") :
        field.kind === "richtext" ? richTextPlain(String(v)) : String(v);
    },
  );
}
