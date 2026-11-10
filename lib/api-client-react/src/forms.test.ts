import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultValues, parseNumberText, parseRichText, renderTemplate, validateDefinition, validateValues, type FormDefinition } from "./forms.ts";
const def: FormDefinition = {
  fields: [
    { key: "name", label: "Nazwa", kind: "text", required: true, maxLength: 10 },
    { key: "amount", label: "Kwota", kind: "number", min: 0, max: 100, defaultValue: 0 },
    { key: "status", label: "Status", kind: "select", options: ["a", "b"] },
    { key: "tags", label: "Wybór", kind: "multiselect", options: ["x", "y"] },
    { key: "day", label: "Data", kind: "date" },
    { key: "at", label: "Czas", kind: "datetime" },
    { key: "body", label: "Opis", kind: "richtext" },
  ], recordTemplate: "{{name}}: {{amount}} {{body}}", caseTemplate: "Sprawa {{name}}",
};
test("numeric input accepts decimals but keeps incomplete and non-finite edits invalid", () => {
  for (const [raw, expected] of [["1.5", 1.5], ["-1,50", -1.5], [".5", .5], ["0", 0], ["", null],
    ["1.", "1."], ["-", "-"], ["1,", "1,"], ["1e", "1e"], ["1e999", "1e999"], ["NaN", "NaN"]] as const)
    assert.equal(parseNumberText(raw), expected);
});
test("shared contract validates all controls, exact choices, dates and explicit timezone", () => {
  validateDefinition(def);
  const values = { ...defaultValues(def), name: "Faktura", day: "2024-02-29", at: "2026-11-10T12:00:00+01:00", tags: ["x"] };
  validateValues(def, values);
  for (const patch of [{ amount: "10" }, { amount: -1 }, { status: "unknown" }, { tags: ["x", "x"] },
    { day: "2026-02-30" }, { at: "2026-11-10T12:00" }, { at: "2026-02-30T12:00:00Z" }, { name: "" }, { extra: 1 }])
    assert.throws(() => validateValues(def, { ...values, ...patch }));
});
test("safe rich text never accepts HTML instructions or script attributes", () => {
  const text = JSON.stringify({ blocks: [{ text: '<script>alert(1)</script>', style: "bold" }] });
  assert.equal(parseRichText(text).blocks[0].text, "<script>alert(1)</script>");
  assert.throws(() => parseRichText("<img src=x onerror=alert(1)>"));
  assert.throws(() => parseRichText('{"blocks":[{"text":"a","style":"paragraph","onClick":"evil"}]}'));
  assert.throws(() => parseRichText('{"blocks":[{"text":"a","style":"script"}]}'));
  assert.equal(renderTemplate(def, { name: "A", amount: 0, body: text }, "record"), "A: 0 <script>alert(1)</script>");
  assert.equal(renderTemplate(def, { name: "A" }, "case"), "Sprawa A");
});
test("definitions reject duplicate keys, unsafe identifiers, invalid defaults and implicit expressions", () => {
  for (const patch of [
    { fields: [...def.fields, def.fields[0]] },
    { fields: [{ key: "constructor", label: "X", kind: "text" }] },
    { fields: [{ key: "choice", label: "X", kind: "select", options: ["a"], defaultValue: "b" }] },
    { recordTemplate: "{{missing}}" }, { caseTemplate: "{{name.toUpperCase()}}" },
  ]) assert.throws(() => validateDefinition({ ...def, ...patch } as FormDefinition));
});
