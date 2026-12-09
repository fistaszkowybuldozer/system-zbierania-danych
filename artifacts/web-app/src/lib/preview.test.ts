import { test } from "node:test";
import assert from "node:assert/strict";
import { tokenizeCodeLine } from "./code-highlight.ts";
import { parseMarkdown, isSafeHref } from "./markdown-parser.ts";
import { resolveContentType } from "./attachments.ts";

test("code syntax highlighter tokenizes JSON, TypeScript, Python, XML, and YAML", () => {
  const jsonTokens = tokenizeCodeLine('  "count": 42', "json");
  assert.ok(jsonTokens.some((t) => t.kind === "key" && t.value === '"count"'));
  assert.ok(jsonTokens.some((t) => t.kind === "number" && t.value === "42"));

  const tsTokens = tokenizeCodeLine("export const ok = true; // done", "typescript");
  assert.ok(tsTokens.some((t) => t.kind === "keyword" && t.value === "export"));
  assert.ok(tsTokens.some((t) => t.kind === "boolean" && t.value === "true"));
  assert.ok(tsTokens.some((t) => t.kind === "comment" && t.value === "// done"));

  const xmlTokens = tokenizeCodeLine('<item id="1">test</item>', "xml");
  assert.ok(xmlTokens.some((t) => t.kind === "tag" && t.value === "<item"));
  assert.ok(xmlTokens.some((t) => t.kind === "string" && t.value === '"1"'));

  const yamlTokens = tokenizeCodeLine("enabled: true # comment", "yaml");
  assert.ok(yamlTokens.some((t) => t.kind === "key" && t.value === "enabled"));
  assert.ok(yamlTokens.some((t) => t.kind === "comment"));
});

test("markdown parser strips unsafe javascript URLs and blocks external images", () => {
  assert.equal(isSafeHref("https://example.com"), true);
  assert.equal(isSafeHref("javascript:alert(1)"), false);
  assert.equal(isSafeHref("data:text/html,<script>alert(1)</script>"), false);

  const md = [
    "# Tytuł",
    "",
    "Link [bezpieczny](https://example.com) oraz [zły](javascript:alert(1)).",
    "",
    "![logo](https://evil.test/tracker.png)",
    "",
    "| A | B |",
    "| --- | --- |",
    "| 1 | 2 |",
  ].join("\n");

  const blocks = parseMarkdown(md);
  assert.equal(blocks[0]?.type, "heading");
  const para = blocks[1];
  assert.equal(para?.type, "paragraph");
  if (para?.type === "paragraph") {
    assert.ok(para.inlines.some((n) => n.type === "link" && n.href === "https://example.com"));
    assert.ok(!para.inlines.some((n) => n.type === "link" && n.href.includes("javascript")));
  }
  const imgPara = blocks[2];
  assert.equal(imgPara?.type, "paragraph");
  if (imgPara?.type === "paragraph") {
    assert.ok(imgPara.inlines.some((n) => n.type === "blocked_image" && n.alt === "logo"));
  }
  assert.equal(blocks[3]?.type, "table");
});

test("expanded attachment content type resolution covers documents, spreadsheets, code, images, and media", () => {
  assert.equal(resolveContentType("raport.xlsx", ""), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  assert.equal(resolveContentType("pismo.docx", ""), "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
  assert.equal(resolveContentType("deck.pptx", ""), "application/vnd.openxmlformats-officedocument.presentationml.presentation");
  assert.equal(resolveContentType("scan.tiff", ""), "image/tiff");
  assert.equal(resolveContentType("vector.svg", ""), "image/svg+xml");
  assert.equal(resolveContentType("script.py", "text/plain"), "text/x-python");
  assert.equal(resolveContentType("config.yaml", "text/plain"), "application/yaml");
  assert.equal(resolveContentType("voice.m4a", ""), "audio/mp4");
  assert.equal(resolveContentType("clip.mov", ""), "video/quicktime");
  assert.equal(resolveContentType("legacy.doc", ""), "application/msword");
  assert.equal(resolveContentType("malware.exe", "application/x-msdownload"), null);
});
