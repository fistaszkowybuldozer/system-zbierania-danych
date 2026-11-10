import React, { useEffect, useState } from "react";
import { Text, TextInput, TouchableOpacity, View } from "react-native";
import { useListObjectTypes, type ObjectType } from "@workspace/api-client-react";
import { defaultValues, parseRichText, renderTemplate, type FormDefinition, type FormField, type FormValues, type RichDocument, type TypedObject } from "@workspace/api-client-react/forms";
import { useColors } from "@/hooks/useColors";
import { useWorkspaceDraft } from "@/lib/useWorkspaceDraft";
import { FormDatePicker } from "./FormDatePicker";
import { NumericFormInput } from "./NumericFormInput";

export type ObjectFormDraft = { typedObject: TypedObject | null; formDefinition: FormDefinition | null };
export const emptyObjectForm: ObjectFormDraft = { typedObject: null, formDefinition: null };
export function ObjectForm({ value, onChange, onAppend, disabled, pinned = false, templateTarget = "record" }: {
  value: ObjectFormDraft; onChange: (value: ObjectFormDraft) => void;
  onAppend: (text: string) => void; disabled?: boolean; pinned?: boolean;
  /** Which template the preview renders; "case" appends to a case description. */
  templateTarget?: "record" | "case";
}) {
  const colors = useColors();
  const query = useListObjectTypes();
  const catalog = useWorkspaceDraft("object-form-catalog", { types: [] as ObjectType[] });
  const [preview, setPreview] = useState<string | null>(null);
  const [templateError, setTemplateError] = useState("");
  useEffect(() => {
    if (query.data && catalog.ready && !catalog.error) catalog.setDraft({ types: query.data });
  }, [query.data, catalog.ready]);
  const types = query.data ?? catalog.draft.types;
  const type = types.find((t) => t.id === value.typedObject?.typeId);
  const version = type?.versions.find((v) => v.version === value.typedObject?.schemaVersion);
  const definition = value.formDefinition ?? version?.definition as FormDefinition | undefined;
  // Cache the exact immutable schema for reopening the draft without network.
  useEffect(() => {
    if (!value.formDefinition && definition && value.typedObject)
      onChange({ ...value, formDefinition: definition });
  }, [definition, value.formDefinition]);
  return <View style={{ gap: 12 }}>
    <Text style={{ color: colors.text, fontWeight: "700", fontSize: 17 }}>Typ obiektu</Text>
    {!pinned && !value.typedObject && types.filter((t) => !t.retired).map((t) => {
      const v = t.versions.filter((v) => v.status === "published").sort((a, b) => b.version - a.version)[0];
      return v && <TouchableOpacity key={t.id} testID={`object-type-${t.id}`} accessibilityRole="button" disabled={disabled} onPress={() =>
        onChange({ typedObject: { typeId: t.id, schemaVersion: v.version, values: defaultValues(v.definition) }, formDefinition: v.definition })
      }><Text style={{ color: colors.primary, paddingVertical: 10 }}>{t.name} · wersja {v.version}</Text></TouchableOpacity>;
    })}
    {query.isError && <Text style={{ color: colors.mutedForeground }}>Brak połączenia. Zachowano pobrane formularze i wartości szkicu.</Text>}
    {value.typedObject && <Text style={{ color: colors.mutedForeground }}>{type?.name ?? `Typ #${value.typedObject.typeId}`} · wersja {value.typedObject.schemaVersion}. Wersja pozostaje przypięta do obiektu.</Text>}
    {value.typedObject && !definition && <Text accessibilityRole="alert" style={{ color: colors.destructive }}>Nie można pobrać definicji. Wartości zachowano. Połącz się z siecią przed edycją pól.</Text>}
    {value.typedObject && definition && <FormFields definition={definition} values={value.typedObject.values} disabled={disabled} onChange={(values) =>
      onChange({ typedObject: { ...value.typedObject!, values }, formDefinition: definition })
    } />}
    {(templateTarget === "case" ? definition?.caseTemplate : definition?.recordTemplate) && value.typedObject && <TouchableOpacity accessibilityRole="button" disabled={disabled} testID="object-template-preview" onPress={() => {
      try { setPreview(renderTemplate(definition!, value.typedObject!.values, templateTarget)); setTemplateError(""); }
      catch (error) { setTemplateError((error as Error).message); }
    }}><Text style={{ color: colors.primary, paddingVertical: 12 }}>Podgląd szablonu opisu</Text></TouchableOpacity>}
    {!!templateError && <Text accessibilityRole="alert" style={{ color: colors.destructive }}>{templateError}</Text>}
    {preview !== null && <View style={{ gap: 10, padding: 12, borderWidth: 1, borderColor: colors.border }}>
      <Text style={{ color: colors.text }}>{preview || "Pusty szablon"}</Text>
      <Text style={{ color: colors.mutedForeground }}>Dopisanie zachowa dotychczasową treść.</Text>
      <TouchableOpacity accessibilityRole="button" disabled={disabled} testID="object-template-append" onPress={() => { onAppend(preview); setPreview(null); }}>
        <Text style={{ color: colors.primary, paddingVertical: 12 }}>{templateTarget === "case" ? "Dopisz do opisu sprawy" : "Dopisz do treści"}</Text>
      </TouchableOpacity>
      <TouchableOpacity accessibilityRole="button" onPress={() => setPreview(null)}><Text style={{ color: colors.primary }}>Anuluj</Text></TouchableOpacity>
    </View>}
  </View>;
}
function FormFields({ definition, values, onChange, disabled }: {
  definition: FormDefinition; values: FormValues; onChange: (values: FormValues) => void; disabled?: boolean;
}) {
  const colors = useColors();
  return <View style={{ gap: 18 }}>{definition.fields.map((field) => {
    const value = values[field.key] ?? null;
    const set = (v: FormValues[string]) => onChange({ ...values, [field.key]: v });
    return <View key={field.key} style={{ gap: 8 }}>
      <Text style={{ color: colors.text, fontWeight: "600" }}>{field.label}{field.required ? " *" : ""}</Text>
      {!!field.help && <Text style={{ color: colors.mutedForeground }}>{field.help}</Text>}
      {["select", "multiselect"].includes(field.kind) ? <View style={{ gap: 6 }}>
        {!field.required && field.kind === "select" && <TouchableOpacity disabled={disabled} onPress={() => set(null)} accessibilityRole="button"><Text style={{ color: colors.primary }}>Wyczyść wybór</Text></TouchableOpacity>}
        {field.options?.map((option) => {
          const selected = Array.isArray(value) ? value.includes(option) : value === option;
          return <TouchableOpacity key={option} testID={`field-${field.key}-${option}`} disabled={disabled} accessibilityRole={field.kind === "select" ? "radio" : "checkbox"} accessibilityState={{ checked: selected }}
            style={{ padding: 12, borderWidth: 1, borderColor: selected ? colors.primary : colors.border, backgroundColor: colors.card }}
            onPress={() => set(field.kind === "select" ? option : selected ? (value as string[]).filter((v) => v !== option) : [...(Array.isArray(value) ? value : []), option])}>
            <Text style={{ color: selected ? colors.primary : colors.text }}>{selected ? "✓ " : ""}{option}</Text>
          </TouchableOpacity>;
        })}
      </View> : field.kind === "date" || field.kind === "datetime" ? <FormDatePicker value={typeof value === "string" ? value : ""} kind={field.kind} disabled={disabled} label={field.label} onChange={set} />
        : field.kind === "richtext" ? <RichEditor field={field} value={typeof value === "string" ? value : ""} onChange={set} disabled={disabled} />
        : field.kind === "number" ? <NumericFormInput testID={`field-${field.key}`} accessibilityLabel={field.label} value={value} editable={!disabled}
          onChangeValue={set} style={{ color: colors.text, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, padding: 12, fontSize: 16, minHeight: 48 }} />
        : <TextInput testID={`field-${field.key}`} accessibilityLabel={field.label} value={value == null ? "" : String(value)} editable={!disabled}
          multiline={field.kind === "textarea"} maxLength={field.maxLength}
          onChangeText={set}
          style={{ color: colors.text, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, padding: 12, fontSize: 16, minHeight: field.kind === "textarea" ? 100 : 48 }} />}
    </View>;
  })}</View>;
}
function RichEditor({ field, value, onChange, disabled }: { field: FormField; value: string; onChange: (value: string) => void; disabled?: boolean }) {
  const colors = useColors();
  let doc: RichDocument;
  try { doc = value ? parseRichText(value) : { blocks: [{ text: "", style: "paragraph" }] }; }
  catch { return <Text style={{ color: colors.destructive }}>Nieprawidłowy tekst formatowany. Wartość zachowano.</Text>; }
  const change = (index: number, patch: Partial<RichDocument["blocks"][number]>) => onChange(JSON.stringify({ blocks: doc.blocks.map((block, i) => i === index ? { ...block, ...patch } : block) }));
  return <View style={{ gap: 12 }}>{doc.blocks.map((block, index) => <View key={index} style={{ gap: 6 }}>
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 12 }}>
      {(["paragraph", "bold", "italic", "heading"] as const).map((style, i) => <TouchableOpacity key={style} disabled={disabled} accessibilityRole="button" accessibilityState={{ selected: block.style === style }} onPress={() => change(index, { style })}>
        <Text style={{ color: colors.primary, paddingVertical: 8 }}>{["Tekst", "Pogrubienie", "Kursywa", "Nagłówek"][i]}</Text>
      </TouchableOpacity>)}
    </View>
    <TextInput accessibilityLabel={`${field.label} fragment ${index + 1}`} testID={`field-${field.key}-block-${index}`} value={block.text} editable={!disabled} multiline onChangeText={(text) => change(index, { text })}
      style={{ color: colors.text, borderWidth: 1, borderColor: colors.border, padding: 12, fontSize: block.style === "heading" ? 20 : 16, fontWeight: block.style === "bold" || block.style === "heading" ? "700" : "400", fontStyle: block.style === "italic" ? "italic" : "normal" }} />
  </View>)}
    <TouchableOpacity accessibilityRole="button" disabled={disabled} onPress={() => onChange(JSON.stringify({ blocks: [...doc.blocks, { text: "", style: "paragraph" }] }))}><Text style={{ color: colors.primary, paddingVertical: 12 }}>Dodaj akapit</Text></TouchableOpacity>
  </View>;
}

export function ObjectValues({ typedObject }: { typedObject?: TypedObject | null }) {
  const colors = useColors();
  const query = useListObjectTypes();
  if (!typedObject) return null;
  const type = query.data?.find((t) => t.id === typedObject.typeId);
  const definition = type?.versions.find((v) => v.version === typedObject.schemaVersion)?.definition;
  return <View style={{ gap: 10 }}>
    <Text style={{ color: colors.text, fontWeight: "700" }}>{type?.name ?? "Obiekt"} · wersja {typedObject.schemaVersion}</Text>
    {Object.entries(typedObject.values).map(([key, value]) => {
      const field = definition?.fields.find((f) => f.key === key);
      if (field?.kind === "richtext" && typeof value === "string" && value) {
        try { return <View key={key}><Text style={{ color: colors.mutedForeground }}>{field.label}</Text>{parseRichText(value).blocks.map((b, i) =>
          <Text key={i} style={{ color: colors.text, fontSize: b.style === "heading" ? 20 : 16, fontWeight: b.style === "bold" || b.style === "heading" ? "700" : "400", fontStyle: b.style === "italic" ? "italic" : "normal" }}>{b.text}</Text>)}</View>; }
        catch { /* Render invalid legacy data as escaped text, never execute it. */ }
      }
      return <View key={key}><Text style={{ color: colors.mutedForeground }}>{field?.label ?? key}</Text><Text style={{ color: colors.text }}>{Array.isArray(value) ? value.join(", ") : value == null ? "—" : String(value)}</Text></View>;
    })}
  </View>;
}
