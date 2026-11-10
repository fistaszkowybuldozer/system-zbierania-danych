import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { TypedFieldsForm, TemplatePanel, appendText } from "../src/components/typed-form";
import { defaultValues, validateValues, type FormDefinition } from "@workspace/api-client-react/forms";

const definition: FormDefinition = {
  fields: [
    { key: "name", label: "Nazwa", kind: "text", required: true },
    { key: "amount", label: "Kwota", kind: "number", min: 0, defaultValue: 0 },
    { key: "notes", label: "Notatki", kind: "textarea" },
    { key: "choice", label: "Status", kind: "select", options: ["paid", "due"] },
    { key: "many", label: "Wybory", kind: "multiselect", options: ["a", "b"] },
    { key: "day", label: "Dzień", kind: "date" },
    { key: "at", label: "Termin", kind: "datetime" },
    { key: "rich", label: "Formatowany", kind: "richtext" },
  ], recordTemplate: "Nazwa: {{name}}, kwota: {{amount}}", caseTemplate: "Sprawa: {{name}}",
};
function Fixture() {
  const [values, setValues] = useState(() => defaultValues(definition));
  const [content, setContent] = useState("ISTNIEJĄCA TREŚĆ");
  const [status, setStatus] = useState("");
  return <main>
    <TypedFieldsForm definition={definition} values={values} onChange={setValues} showErrors idPrefix="browser" />
    <TemplatePanel definition={definition} values={values} onAppendRecord={(text) => setContent((old) => appendText(old, text))} />
    <button id="validate" onClick={() => {
      try { validateValues(definition, values); setStatus("valid"); } catch { setStatus("invalid"); }
    }}>Waliduj</button>
    <pre id="values">{JSON.stringify(values)}</pre>
    <pre id="content">{content}</pre>
    <pre id="validation">{status}</pre>
  </main>;
}
createRoot(document.getElementById("root")!).render(<Fixture />);

const sleep = () => new Promise((resolve) => setTimeout(resolve, 80));
function assert(condition: unknown, message: string) {
  if (!condition) throw new Error(message);
}
async function input(selector: string, value: string) {
  const node = document.querySelector<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(selector);
  assert(node, `missing ${selector}`);
  const prototype = node instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype :
    node instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(node, value);
  node!.dispatchEvent(new Event("input", { bubbles: true }));
  node!.dispatchEvent(new Event("change", { bubbles: true }));
  await sleep();
}
async function clickText(text: string) {
  const node = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find((n) => n.textContent?.trim() === text);
  assert(node, `missing button ${text}`);
  node!.click(); await sleep();
}
function values() { return JSON.parse(document.querySelector("#values")!.textContent!); }
async function run() {
  await sleep();
  document.querySelector<HTMLButtonElement>("#validate")!.click(); await sleep();
  assert(document.querySelector("#validation")!.textContent === "invalid", "required field must fail");
  await input("#browser-name", "<script>window.__xss=1</script>");
  await input("#browser-amount", "");
  // Append each keystroke to what the controlled input actually displays.
  for (const char of "12.50") {
    const old = document.querySelector<HTMLInputElement>("#browser-amount")!.value;
    await input("#browser-amount", old + char);
    assert(document.querySelector<HTMLInputElement>("#browser-amount")!.value === old + char, "decimal keystroke was preserved");
  }
  assert(values().amount === 12.5, "decimal saved as a number");
  await input("#browser-amount", "-");
  assert(values().amount === "-", "unfinished negative edit is not silently saved as an old number");
  await input("#browser-amount", "12,");
  assert(values().amount === "12,", "unfinished comma decimal retained");
  await input("#browser-amount", "12,5");
  assert(values().amount === 12.5 && document.querySelector<HTMLInputElement>("#browser-amount")!.value === "12,5", "Polish decimal separator");
  await input("#browser-notes", "notatka\nlinia druga");
  await input("#browser-choice", "paid");
  // Multi-select uses accessible checkboxes rather than comma-separated text.
  const checks = document.querySelectorAll<HTMLButtonElement>('#browser-many button');
  assert(checks.length >= 2, "multiselect choices");
  checks[0].click(); await sleep(); checks[1].click(); await sleep();
  await input("#browser-day", "2026-11-10");
  await input("#browser-at", "2026-11-10");
  await input('input[type="time"]', "12:34:00");
  const rich = document.querySelector<HTMLElement>('#browser-rich');
  assert(rich, "formatted visible editor");
  await input("#browser-rich", "<img src=x onerror=window.__xss=1>");
  const bold = document.querySelector<HTMLButtonElement>('button[title="Pogrubienie"]');
  assert(bold, "rich text formatting");
  bold!.click(); await sleep();
  document.querySelector<HTMLButtonElement>("#validate")!.click(); await sleep();
  assert(document.querySelector("#validation")!.textContent === "valid", "all controls validate");
  const saved = values();
  assert(saved.amount === 12.5 && saved.choice === "paid", "number and select retain types");
  assert(saved.day === "2026-11-10" && /(?:Z|[+-]\d{2}:\d{2})$/.test(saved.at), "date and timezone");
  assert(saved.many.length === 2, "multiple selected values");
  assert(JSON.parse(saved.rich).blocks[0].style === "bold", "safe formatting was stored");
  assert(!(window as unknown as { __xss?: number }).__xss, "scripts never execute");
  // Template preview cannot mutate the existing description.
  assert(document.querySelector("#content")!.textContent === "ISTNIEJĄCA TREŚĆ", "preview preserves content");
  const append = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find((n) => n.textContent?.includes("Dopisz"));
  assert(append, "explicit template apply control");
  append!.click(); await sleep();
  assert(document.querySelector("#content")!.textContent?.startsWith("ISTNIEJĄCA TREŚĆ\n\nNazwa:"), "apply appends, never overwrites");
  assert(!(window as unknown as { __xss?: number }).__xss && !document.querySelector("script:not([src])"), "template escapes markup");
  await clickText("Sprawa");
  assert(document.body.textContent?.includes("Sprawa: <script>"), "case template uses explicit variables safely");
}
void run().then(() => {
  const result = document.createElement("pre"); result.id = "test-result"; result.textContent = "PASS"; document.body.append(result);
}).catch((error: Error) => {
  const result = document.createElement("pre"); result.id = "test-result"; result.textContent = `FAIL ${error.message}`; document.body.append(result);
});
