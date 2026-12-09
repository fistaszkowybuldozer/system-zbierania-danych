import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { deflateRawSync } from "node:zlib";
import express, { type Request } from "express";
import { eq, inArray } from "drizzle-orm";
import {
  db,
  pool,
  recordsTable,
  documentVersionsTable as versions,
  rolesTable,
  usersTable,
  workspacesTable,
  workspaceMembersTable,
  workspaceAccessRulesTable,
  recordHistoryTable,
} from "@workspace/db";
import router from "../routes";
import { createRequireAuth } from "../middlewares/auth";
import { objectStorageClient } from "../lib/sourceAttachmentStorage";
import { documentFile } from "../lib/document-files";
import { verifyWorkspaceSecurity } from "../lib/workspace-security";
import {
  buildDocumentPreview,
  signMediaStreamToken,
  verifyMediaStreamToken,
} from "../lib/document-preview";
import {
  sanitizeHtmlForIsolatedPreview,
  sanitizeSvg,
} from "../lib/zip-office-parser";

// Minimal valid ZIP builder (supports stored & deflate) for deterministic Office fixtures
function buildZip(entries: Record<string, string | Buffer>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const [name, raw] of Object.entries(entries)) {
    const data = Buffer.isBuffer(raw) ? raw : Buffer.from(raw, "utf8");
    const compressed = deflateRawSync(data);
    const nameBuf = Buffer.from(name, "utf8");

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    nameBuf.copy(local, 30);

    localParts.push(local, compressed);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);
    centralParts.push(central);

    offset += local.length + compressed.length;
  }

  const cd = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(centralParts.length, 8);
  eocd.writeUInt16LE(centralParts.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, cd, eocd]);
}

function makeMinimalValidPdf(): Buffer {
  const parts: string[] = [];
  const offsets: number[] = [];
  let len = 0;
  const push = (s: string) => { parts.push(s); len += Buffer.byteLength(s, "ascii"); };
  push("%PDF-1.4\n");
  offsets.push(len); push("1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n");
  offsets.push(len); push("2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n");
  offsets.push(len); push("3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >> endobj\n");
  const xrefOffset = len;
  push("xref\n0 4\n0000000000 65535 f \n");
  for (const off of offsets) {
    push(`${String(off).padStart(10, "0")} 00000 n \n`);
  }
  push(`trailer << /Size 4 /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);
  return Buffer.from(parts.join(""), "ascii");
}

function makeTiffFixture(): Buffer {
  const dir = mkdtempSync(path.join(os.tmpdir(), "tiff-fixture-"));
  try {
    const out = path.join(dir, "sample.tif");
    execFileSync("magick", ["-size", "32x32", "xc:navy", out]);
    return readFileSync(out);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const OLE2_HEADER = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0, 0, 0, 0, 0]);

test("HTML and SVG sanitizers strip scripts, event handlers, forms, and external references", () => {
  const dirtyHtml = `<html><head><script>alert(1)</script><link rel="stylesheet" href="https://evil.test/a.css"></head><body onload="alert(2)"><h1 onclick="steal()">Raport</h1><iframe src="https://evil.test"></iframe><img src="https://evil.test/tracker.png"><a href="javascript:alert(3)">Bad</a><a href="https://example.com">Good</a><form action="https://evil.test"><input></form></body></html>`;
  const htmlRes = sanitizeHtmlForIsolatedPreview(dirtyHtml);
  assert.equal(htmlRes.removedActiveContent, true);
  assert.doesNotMatch(htmlRes.sanitized, /<script/i);
  assert.doesNotMatch(htmlRes.sanitized, /<iframe/i);
  assert.doesNotMatch(htmlRes.sanitized, /<form/i);
  assert.doesNotMatch(htmlRes.sanitized, /onload|onclick/i);
  assert.doesNotMatch(htmlRes.sanitized, /javascript:/i);
  assert.doesNotMatch(htmlRes.sanitized, /evil\.test/i);
  assert.match(htmlRes.sanitized, /Raport/);
  assert.match(htmlRes.sanitized, /https:\/\/example\.com/);

  const dirtySvg = `<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script><foreignObject><div>x</div></foreignObject><use href="https://evil.test/x.svg#a"/><rect width="10" height="10" fill="red" onclick="bad()"/></svg>`;
  const svgRes = sanitizeSvg(dirtySvg);
  assert.equal(svgRes.removedActiveContent, true);
  assert.doesNotMatch(svgRes.sanitized, /<script/i);
  assert.doesNotMatch(svgRes.sanitized, /<foreignObject/i);
  assert.doesNotMatch(svgRes.sanitized, /onload|onclick/i);
  assert.doesNotMatch(svgRes.sanitized, /evil\.test/i);
  assert.match(svgRes.sanitized, /<rect/);
});

test("representative formats render accurately and handle oversized, encrypted, corrupted, and unsupported files", async () => {
  const runPreview = (fileName: string, contentType: string, buf: Buffer, overrideSize?: number) =>
    buildDocumentPreview({
      recordId: 10,
      versionId: "00000000-0000-4000-8000-000000000001",
      fileName,
      contentType,
      size: overrideSize ?? buf.length,
      userId: "user-1",
      workspaceId: 1,
      readBytes: async (max) => buf.subarray(0, max),
    });

  // 1. PDF (valid + corrupted)
  const validPdf = await runPreview("doc.pdf", "application/pdf", makeMinimalValidPdf());
  assert.equal(validPdf.status, "ready");
  assert.equal(validPdf.renderer, "pdf");
  assert.equal(validPdf.pageCount, 1);
  assert.ok(validPdf.pageUrlTemplate?.includes("/preview/page/{page}"));

  const corruptPdf = await runPreview("broken.pdf", "application/pdf", Buffer.from("%PDF-1.7\nnot a real pdf"));
  assert.equal(corruptPdf.status, "corrupted");

  // 2. TXT / LOG, Markdown, JSON, XML, YAML, Code
  const txt = await runPreview("server.log", "text/plain", Buffer.from("INFO started\nWARN low disk\n"));
  assert.equal(txt.status, "ready");
  assert.equal(txt.renderer, "text");
  assert.match(txt.text!, /INFO started/);

  const md = await runPreview("notes.md", "text/markdown", Buffer.from("# Nagłówek\n\n- element\n"));
  assert.equal(md.status, "ready");
  assert.equal(md.renderer, "markdown");

  const jsonOk = await runPreview("data.json", "application/json", Buffer.from('{"ok":true}'));
  assert.equal(jsonOk.status, "ready");
  assert.equal(jsonOk.renderer, "code");
  assert.equal(jsonOk.language, "json");
  assert.equal(jsonOk.warnings.length, 0);

  const jsonBad = await runPreview("bad.json", "application/json", Buffer.from("{bad"));
  assert.equal(jsonBad.status, "ready");
  assert.ok(jsonBad.warnings.some((w) => w.includes("JSON")));

  const xml = await runPreview("cfg.xml", "application/xml", Buffer.from("<root><item>1</item></root>"));
  assert.equal(xml.renderer, "code");
  assert.equal(xml.language, "xml");

  const yaml = await runPreview("app.yaml", "application/yaml", Buffer.from("name: app\nport: 3000\n"));
  assert.equal(yaml.renderer, "code");
  assert.equal(yaml.language, "yaml");

  const py = await runPreview("calc.py", "text/x-python", Buffer.from("def add(a, b):\n    return a + b\n"));
  assert.equal(py.renderer, "code");
  assert.equal(py.language, "python");

  // 3. HTML isolated
  const html = await runPreview("page.html", "text/html", Buffer.from("<h1>Hello</h1><script>alert(1)</script>"));
  assert.equal(html.status, "ready");
  assert.equal(html.renderer, "html");
  assert.doesNotMatch(html.sanitizedHtml!, /<script/i);
  assert.ok(html.warnings.length > 0);

  // 4. Raster images (PNG, JPEG, GIF, WebP, BMP) + SVG + TIFF
  for (const [name, mime, bytes] of [
    ["a.png", "image/png", Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0])],
    ["a.jpg", "image/jpeg", Buffer.from([0xff, 0xd8, 0xff, 0xe0])],
    ["a.gif", "image/gif", Buffer.from("GIF89a\x01\x00\x01\x00")],
    ["a.webp", "image/webp", Buffer.from("RIFF\x00\x00\x00\x00WEBP")],
    ["a.bmp", "image/bmp", Buffer.from("BM\x00\x00\x00\x00")],
  ] as const) {
    const img = await runPreview(name, mime, bytes);
    assert.equal(img.status, "ready", name);
    assert.equal(img.renderer, "image", name);
    assert.ok(img.streamUrl?.includes("/stream?token="), name);
  }

  const svg = await runPreview("logo.svg", "image/svg+xml", Buffer.from('<svg><script>x()</script><circle r="5"/></svg>'));
  assert.equal(svg.status, "ready");
  assert.equal(svg.renderer, "svg");
  assert.doesNotMatch(svg.sanitizedSvg!, /<script/i);

  const tiff = await runPreview("scan.tif", "image/tiff", makeTiffFixture());
  assert.equal(tiff.status, "ready");
  assert.equal(tiff.renderer, "tiff");
  assert.equal(tiff.pageCount, 1);

  // 5. Spreadsheets: CSV, TSV, XLSX (multi-sheet + formulas + VBA warning), ODS
  const csv = await runPreview("data.csv", "text/csv", Buffer.from('Name,Formula\nAlice,"=SUM(1,2)"\n'));
  assert.equal(csv.status, "ready");
  assert.equal(csv.renderer, "spreadsheet");
  assert.equal(csv.sheets![0]!.rows[1]![1], "=SUM(1,2)");

  const tsv = await runPreview("data.tsv", "text/tab-separated-values", Buffer.from("A\tB\n1\t2\n"));
  assert.equal(tsv.status, "ready");
  assert.equal(tsv.sheets![0]!.rows[1]![1], "2");

  const xlsxBuf = buildZip({
    "xl/workbook.xml": `<?xml version="1.0"?><workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sprzedaż" r:id="rId1"/><sheet name="Koszty" r:id="rId2"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/></Relationships>`,
    "xl/sharedStrings.xml": `<sst><si><t>Produkt</t></si><si><t>Kwota</t></si></sst>`,
    "xl/worksheets/sheet1.xml": `<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>Usługa</t></is></c><c r="B2"><f>SUM(10,20)</f></c></row></sheetData></worksheet>`,
    "xl/worksheets/sheet2.xml": `<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Pozycja</t></is></c></row></sheetData></worksheet>`,
    "xl/vbaProject.bin": Buffer.from("dummy-macro"),
  });
  const xlsx = await runPreview("raport.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", xlsxBuf);
  assert.equal(xlsx.status, "ready");
  assert.equal(xlsx.renderer, "spreadsheet");
  assert.equal(xlsx.sheets!.length, 2);
  assert.equal(xlsx.sheets![0]!.name, "Sprzedaż");
  assert.equal(xlsx.sheets![0]!.rows[0]![0], "Produkt");
  assert.equal(xlsx.sheets![0]!.rows[1]![1], "=SUM(10,20)");
  assert.ok(xlsx.warnings.some((w) => w.includes("makra")));

  const odsBuf = buildZip({
    "content.xml": `<office:document-content><office:body><office:spreadsheet><table:table table:name="Arkusz1"><table:table-row><table:table-cell><text:p>Kolumna</text:p></table:table-cell></table:table-row></table:table></office:spreadsheet></office:body></office:document-content>`,
  });
  const ods = await runPreview("arkusz.ods", "application/vnd.oasis.opendocument.spreadsheet", odsBuf);
  assert.equal(ods.status, "ready");
  assert.equal(ods.sheets![0]!.name, "Arkusz1");
  assert.equal(ods.sheets![0]!.rows[0]![0], "Kolumna");

  // 6. Documents: DOCX, ODT, RTF
  const docxBuf = buildZip({
    "word/document.xml": `<w:document><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Umowa</w:t></w:r></w:p><w:p><w:r><w:t>Treść paragrafu.</w:t></w:r></w:p></w:body></w:document>`,
  });
  const docx = await runPreview("umowa.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", docxBuf);
  assert.equal(docx.status, "ready");
  assert.equal(docx.renderer, "document");
  assert.equal(docx.blocks![0]!.type, "heading");
  assert.equal(docx.blocks![0]!.text, "Umowa");
  assert.equal(docx.blocks![1]!.text, "Treść paragrafu.");

  const odtBuf = buildZip({
    "content.xml": `<office:document-content><office:body><office:text><text:h text:outline-level="1">Tytuł ODT</text:h><text:p>Akapit ODT</text:p></office:text></office:body></office:document-content>`,
  });
  const odt = await runPreview("pismo.odt", "application/vnd.oasis.opendocument.text", odtBuf);
  assert.equal(odt.status, "ready");
  assert.equal(odt.blocks![0]!.text, "Tytuł ODT");

  const rtf = await runPreview("notatka.rtf", "application/rtf", Buffer.from("{\\rtf1\\ansi{\\fonttbl{\\f0 Arial;}}Pierwszy akapit\\par Drugi akapit}"));
  assert.equal(rtf.status, "ready");
  assert.equal(rtf.renderer, "document");
  assert.equal(rtf.blocks!.length, 2);

  // 7. Presentations: PPTX, ODP
  const pptxBuf = buildZip({
    "ppt/slides/slide1.xml": `<p:sld><a:p><a:t>Slajd powitalny</a:t></a:p><a:p><a:t>Punkt pierwszy</a:t></a:p></p:sld>`,
    "ppt/slides/slide2.xml": `<p:sld><a:p><a:t>Podsumowanie</a:t></a:p></p:sld>`,
  });
  const pptx = await runPreview("deck.pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation", pptxBuf);
  assert.equal(pptx.status, "ready");
  assert.equal(pptx.renderer, "slides");
  assert.equal(pptx.slides!.length, 2);
  assert.equal(pptx.slides![0]!.title, "Slajd powitalny");

  const odpBuf = buildZip({
    "content.xml": `<office:document-content><office:body><office:presentation><draw:page draw:name="S1"><text:p>Plan</text:p><text:p>Etap 1</text:p></draw:page></office:presentation></office:body></office:document-content>`,
  });
  const odp = await runPreview("deck.odp", "application/vnd.oasis.opendocument.presentation", odpBuf);
  assert.equal(odp.status, "ready");
  assert.equal(odp.slides![0]!.title, "Plan");

  // 8. Legacy DOC/XLS/PPT -> explicit download_only / unsupported
  const legacyDoc = await runPreview("stary.doc", "application/msword", OLE2_HEADER);
  assert.equal(legacyDoc.status, "unsupported");
  assert.equal(legacyDoc.support, "download_only");

  // 9. Encrypted OOXML & ODT -> encrypted status
  const encDocx = await runPreview("secret.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", OLE2_HEADER);
  assert.equal(encDocx.status, "encrypted");

  const encOdt = await runPreview(
    "secret.odt",
    "application/vnd.oasis.opendocument.text",
    buildZip({ "META-INF/manifest.xml": "<manifest><encryption-data/></manifest>", "content.xml": "x" }),
  );
  assert.equal(encOdt.status, "encrypted");

  // 10. Oversized file -> too_large without crashing
  const huge = await runPreview("huge.txt", "text/plain", Buffer.from("abc"), 60 * 1024 * 1024);
  assert.equal(huge.status, "too_large");

  // 11. Audio & Video -> authorized streamUrl
  for (const [name, mime, bytes, expectedRenderer] of [
    ["a.mp3", "audio/mpeg", Buffer.from("ID3\x03\x00\x00\x00\x00\x00\x00"), "audio"],
    ["a.wav", "audio/wav", Buffer.from("RIFF\x24\x00\x00\x00WAVEfmt "), "audio"],
    ["a.ogg", "audio/ogg", Buffer.from("OggS\x00\x02"), "audio"],
    ["a.m4a", "audio/mp4", Buffer.from("\x00\x00\x00\x14ftypM4A \x00\x00\x00\x00"), "audio"],
    ["a.mp4", "video/mp4", Buffer.from("\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00"), "video"],
    ["a.webm", "video/webm", Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.from("webm")]), "video"],
    ["a.mov", "video/quicktime", Buffer.from("\x00\x00\x00\x14ftypqt  \x00\x00\x00\x00"), "video"],
  ] as const) {
    const media = await runPreview(name, mime, bytes);
    assert.equal(media.status, "ready", name);
    assert.equal(media.renderer, expectedRenderer, name);
    assert.ok(media.streamUrl?.includes("/stream?token="), name);
  }
});

test("preview API enforces live permissions on preview, PDF/TIFF page renders, and Range media streams", async (t) => {
  await verifyWorkspaceSecurity();
  const objects = new Map<string, Buffer>();
  const bucket = {
    name: "preview-test",
    file: (name: string): any => ({
      name,
      bucket,
      exists: async () => [objects.has(name)],
      getMetadata: async () => [{ size: String(objects.get(name)!.length), generation: "1" }],
      copy: async (target: { name: string }) => { objects.set(target.name, Buffer.from(objects.get(name)!)); },
      setMetadata: async () => {},
      delete: async () => { objects.delete(name); },
      createReadStream: (range?: { start?: number; end?: number }) =>
        Readable.from([objects.get(name)!.subarray(range?.start ?? 0, range?.end === undefined ? undefined : range.end + 1)]),
    }),
  };
  t.mock.method(objectStorageClient, "bucket", () => bucket as never);
  const realFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (async (input: any, init?: RequestInit) => {
    if (String(input).startsWith("http://127.0.0.1:1106/")) {
      const request = JSON.parse(String(init?.body));
      return new Response(JSON.stringify({ signed_url: `https://storage.test/${request.object_name}` }), {
        headers: { "Content-Type": "application/json" },
      });
    }
    return realFetch(input, init);
  }) as typeof fetch);

  const suffix = randomUUID();
  const roles = await db.select().from(rolesTable);
  const users = await db
    .insert(usersTable)
    .values(["operator", "viewer"].map((role, i) => ({
      id: `prev-${i}-${suffix}`,
      email: `prev-${i}-${suffix}@example.test`,
      roleId: roles.find((r) => r.name === role)!.id,
    })))
    .returning();
  const [space] = await db.insert(workspacesTable).values([{ name: `Preview ${suffix}` }]).returning();
  await db.insert(workspaceMembersTable).values(
    users.map((u, i) => ({
      userId: u.id,
      workspaceId: space.id,
      role: (["operator", "viewer"] as const)[i],
    })),
  );

  // Mount auth only when no ?token= is passed, matching production clerkMiddleware behavior
  const app = express();
  app.use(express.json());
  const testAuth = createRequireAuth({
    readAuth: ((req: Request) => {
      const u = users.find((x) => x.id === req.get("x-test-user"));
      return u ? { userId: u.id, sessionClaims: { email: u.email } } : null;
    }) as never,
  });
  app.use((req, res, next) => {
    if (typeof req.query.token === "string") { next(); return; }
    void testAuth(req, res, next);
  });
  app.use("/api", router);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const baseUrl = `http://127.0.0.1:${address.port}`;

  const apiReq = (p: string, method = "GET", body?: unknown, userIdx = 0, extra: Record<string, string> = {}) =>
    fetch(`${baseUrl}/api${p}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        "x-test-user": users[userIdx].id,
        "X-Workspace-Id": String(space.id),
        ...extra,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  let recordId = 0;
  try {
    // Format matrix endpoint
    const formatsRes = await apiReq("/attachments/formats");
    assert.equal(formatsRes.status, 200);
    const formats = (await formatsRes.json()) as Array<{ id: string; support: string }>;
    assert.ok(formats.some((f) => f.support === "native"));
    assert.ok(formats.some((f) => f.support === "conversion"));
    assert.ok(formats.some((f) => f.support === "download_only"));

    // Create record
    const created = await apiReq("/records", "POST", { title: "Preview test", content: "", tagIds: [], source: "api" });
    assert.equal(created.status, 201);
    recordId = ((await created.json()) as { id: number }).id;

    // Upload valid PDF + valid MP4
    const uploadFile = async (fileName: string, contentType: string, buf: Buffer) => {
      const init = await apiReq(`/records/${recordId}/attachments`, "POST", {
        retryKey: randomUUID(),
        fileName,
        contentType,
        size: buf.length,
        sha256: createHash("sha256").update(buf).digest("hex"),
      });
      assert.equal(init.status, 200);
      const { versionId } = (await init.json()) as { versionId: string };
      objects.set(documentFile(versionId, true).name, buf);
      const done = await apiReq(`/records/${recordId}/attachments/${versionId}/complete`, "POST");
      assert.equal(done.status, 200);
      return versionId;
    };

    const pdfId = await uploadFile("spec.pdf", "application/pdf", makeMinimalValidPdf());
    const mp4Bytes = Buffer.concat([Buffer.from("\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00"), Buffer.from("0123456789ABCDEF")]);
    const mp4Id = await uploadFile("clip.mp4", "video/mp4", mp4Bytes);

    // Preview PDF & fetch rendered PNG page using signed page token (no cookies/auth header)
    const pdfPreviewRes = await apiReq(`/records/${recordId}/attachments/${pdfId}/preview`, "GET", undefined, 1);
    assert.equal(pdfPreviewRes.status, 200);
    const pdfPreview = (await pdfPreviewRes.json()) as { pageCount: number; pageUrlTemplate: string };
    assert.equal(pdfPreview.pageCount, 1);
    const pageUrl = pdfPreview.pageUrlTemplate.replace("{page}", "1");
    const pagePngRes = await fetch(`${baseUrl}${pageUrl}`);
    assert.equal(pagePngRes.status, 200);
    assert.equal(pagePngRes.headers.get("content-type"), "image/png");
    const pngBytes = Buffer.from(await pagePngRes.arrayBuffer());
    assert.deepEqual(pngBytes.subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));

    // Preview MP4 & fetch authorized byte range via signed stream token
    const mp4PreviewRes = await apiReq(`/records/${recordId}/attachments/${mp4Id}/preview`, "GET", undefined, 1);
    assert.equal(mp4PreviewRes.status, 200);
    const mp4Preview = (await mp4PreviewRes.json()) as { streamUrl: string };
    const rangeRes = await fetch(`${baseUrl}${mp4Preview.streamUrl}`, { headers: { Range: "bytes=0-11" } });
    assert.equal(rangeRes.status, 206);
    assert.equal(rangeRes.headers.get("content-range"), `bytes 0-11/${mp4Bytes.length}`);
    assert.deepEqual(Buffer.from(await rangeRes.arrayBuffer()), mp4Bytes.subarray(0, 12));

    // Tampered & expired tokens must fail with 401
    assert.equal((await fetch(`${baseUrl}/api/records/${recordId}/attachments/${mp4Id}/stream?token=invalid.sig`)).status, 401);
    const expired = signMediaStreamToken(
      { userId: users[1].id, workspaceId: space.id, recordId, versionId: mp4Id, kind: "media" },
      -1000,
    );
    assert.equal(verifyMediaStreamToken(expired), null);
    assert.equal((await fetch(`${baseUrl}/api/records/${recordId}/attachments/${mp4Id}/stream?token=${encodeURIComponent(expired)}`)).status, 401);

    // Restrict record access to users[0] ONLY — previously minted streamUrl for users[1] MUST immediately return 404!
    await db.insert(workspaceAccessRulesTable).values({
      workspaceId: space.id,
      name: `Restrict ${suffix}`,
      targetType: "record",
      targetId: recordId,
      recordIds: [],
      grants: [{ kind: "user", id: users[0].id, write: true }],
    });

    assert.equal((await apiReq(`/records/${recordId}/attachments/${pdfId}/preview`, "GET", undefined, 1)).status, 404);
    assert.equal((await fetch(`${baseUrl}${mp4Preview.streamUrl}`)).status, 404);
    assert.equal((await fetch(`${baseUrl}${pageUrl}`)).status, 404);
  } finally {
    server.close();
    await once(server, "close");
    await db.delete(recordHistoryTable).where(eq(recordHistoryTable.recordId, recordId));
    await db.delete(versions).where(eq(versions.workspaceId, space.id));
    await db.delete(recordsTable).where(eq(recordsTable.id, recordId));
    await db.delete(workspaceAccessRulesTable).where(eq(workspaceAccessRulesTable.workspaceId, space.id));
    await db.delete(workspaceMembersTable).where(eq(workspaceMembersTable.workspaceId, space.id));
    await db.delete(workspacesTable).where(eq(workspacesTable.id, space.id));
    await db.delete(usersTable).where(inArray(usersTable.id, users.map((u) => u.id)));
    await pool.end();
  }
});
