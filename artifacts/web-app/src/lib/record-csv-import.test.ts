import assert from "node:assert/strict";
import { test } from "node:test";
import {
  asImportRows,
  decodeCsvBytes,
  detectCsvDelimiter,
  getDefaultMapping,
  parseCsv,
} from "./record-csv-import.ts";

function encodeUtf16(text: string, byteOrder: "le" | "be"): ArrayBuffer {
  const buffer = new ArrayBuffer(2 + text.length * 2);
  const bytes = new Uint8Array(buffer);
  bytes.set(byteOrder === "le" ? [0xff, 0xfe] : [0xfe, 0xff]);
  const view = new DataView(buffer);
  for (let index = 0; index < text.length; index += 1) {
    view.setUint16(2 + index * 2, text.charCodeAt(index), byteOrder === "le");
  }
  return buffer;
}

test("optional location mapping preserves plain text and validates its length", () => {
  const description = '<b>Archiwum</b> file:///USB/folder';
  const parsed = parseCsv(`Tytuł,Lokalizacja\nDokument,${description}`);
  const mapping = getDefaultMapping(parsed.headers);
  assert.equal(mapping.location, 1);
  const [row] = asImportRows(parsed, mapping);
  assert.equal(row.location, description);
  assert.equal(row.status, "ready");
  const custom = parseCsv("Tytuł,Gdzie\nDokument,Półka 2");
  assert.equal(asImportRows(custom, { title: 0, content: null, tags: null, location: 1 })[0].location, "Półka 2");
  for (const length of [1000, 1001]) {
    const [result] = asImportRows(parseCsv(`title,location\nDoc,${"x".repeat(length)}`), mapping);
    assert.equal(result.status, length === 1000 ? "ready" : "error");
  }
  const legacy = parseCsv("title,content\nDoc,Text");
  assert.equal(asImportRows(legacy, getDefaultMapping(legacy.headers))[0].location, undefined);
});

test("decodes UTF-16LE and UTF-16BE CSV exports with Polish characters", () => {
  const csv = "Tytuł;Treść;Tagi\r\nZażółć gęślą jaźń;Późniejsza treść;ważne";

  for (const byteOrder of ["le", "be"] as const) {
    const decoded = decodeCsvBytes(encodeUtf16(csv, byteOrder));
    const parsed = parseCsv(decoded, ";");
    const [row] = asImportRows(parsed, { title: 0, content: 1, tags: 2 });

    assert.deepEqual(parsed.headers, ["Tytuł", "Treść", "Tagi"]);
    assert.equal(row.title, "Zażółć gęślą jaźń");
    assert.equal(row.content, "Późniejsza treść");
    assert.deepEqual(row.tags, ["ważne"]);
  }
});

test("decodes UTF-8 with a BOM and reports unsupported or malformed encodings", () => {
  const utf8 = new Uint8Array([
    0xef, 0xbb, 0xbf,
    ...new TextEncoder().encode("Tytuł\nZażółć"),
  ]);
  assert.equal(decodeCsvBytes(utf8.buffer), "Tytuł\nZażółć");

  assert.throws(
    () => decodeCsvBytes(new Uint8Array([0xff, 0xfe, 0x00, 0x00]).buffer),
    /Nieobsługiwane kodowanie/,
  );
  assert.throws(
    () => decodeCsvBytes(new Uint8Array([0xff, 0xfe, 0x41]).buffer),
    /uszkodzone lub nieobsługiwane kodowanie/,
  );
  assert.throws(
    () => decodeCsvBytes(new Uint8Array([0xc3, 0x28]).buffer),
    /uszkodzone lub nieobsługiwane kodowanie/,
  );
});

test("custom CSV headers map to the selected title, content, and tag fields", () => {
  const parsed = parseCsv(
    "Opis szczegółowy,Nagłówek wpisu,Etykiety\n" +
      "Podsumowanie wyników,Raport kwartalny,ważne|finanse",
  );
  const mappedRows = asImportRows(parsed, {
    title: 1,
    content: 0,
    tags: 2,
  });

  assert.deepEqual(mappedRows, [{
    rowNumber: 2,
    title: "Raport kwartalny",
    content: "Podsumowanie wyników",
    tags: ["ważne", "finanse"],
    errors: [],
    tagIds: [],
    status: "ready",
    duplicateOfRow: null,
  }]);
});

test("non-empty unassigned CSV columns mark rows as errors instead of importable data", () => {
  const parsed = parseCsv(
    "Nagłówek wpisu,Opis szczegółowy,Etykiety,Prywatna notatka\n" +
      "Raport kwartalny,Podsumowanie wyników,ważne|finanse,Nie zapisuj mnie",
  );
  const mappedRows = asImportRows(parsed, {
    title: 0,
    content: 1,
    tags: 2,
  });

  assert.equal(mappedRows[0].status, "error");
  assert.match(mappedRows[0].errors.join(" "), /Prywatna notatka/);
  assert.equal(
    mappedRows.filter((row) => row.errors.length === 0).length,
    0,
    "rows with unassigned values must be excluded from the valid preview/import set",
  );
});

test("preview mapping output preserves the values needed by the save request", () => {
  const parsed = parseCsv("Nagłówek wpisu,Opis szczegółowy,Etykiety\nNowy wpis,Treść do zapisu,projekt|pilne");
  const row = asImportRows(parsed, { title: 0, content: 1, tags: 2 })[0];
  const previewRequest = {
    rowNumber: row.rowNumber,
    title: row.title,
    content: row.content,
    tags: row.tags,
  };
  const saveRequest = {
    rowNumber: row.rowNumber,
    title: row.title,
    content: row.content,
  };

  assert.deepEqual(previewRequest, {
    rowNumber: 2,
    title: "Nowy wpis",
    content: "Treść do zapisu",
    tags: ["projekt", "pilne"],
  });
  assert.deepEqual(saveRequest, {
    rowNumber: previewRequest.rowNumber,
    title: previewRequest.title,
    content: previewRequest.content,
  });
});

test("automatic mapping stays limited to recognized unique header names", () => {
  assert.deepEqual(getDefaultMapping(["Tytuł", "Treść", "Tagi", "Komentarz"]), {
    title: 0,
    content: 1,
    tags: 2,
  });
});

test("detects semicolon-separated files and parses quoted commas", () => {
  const parsed = parseCsv(
    'Tytuł;Treść;Tagi\r\n"Raport, roczny";"Opis; szczegółowy";projekt|pilne',
    detectCsvDelimiter('Tytuł;Treść;Tagi\r\n"Raport, roczny";"Opis; szczegółowy";projekt|pilne'),
  );

  assert.equal(parsed.delimiter, ";");
  assert.deepEqual(parsed.headers, ["Tytuł", "Treść", "Tagi"]);
  assert.deepEqual(parsed.rows[0].values, [
    "Raport, roczny",
    "Opis; szczegółowy",
    "projekt|pilne",
  ]);
});

test("detects tab-separated files and preserves quoted multiline values", () => {
  const text = 'Tytuł\tTreść\tTagi\nWpis\t"Pierwsza linia\nDruga linia"\tprojekt';
  const parsed = parseCsv(text, detectCsvDelimiter(text));
  const mapped = asImportRows(parsed, { title: 0, content: 1, tags: 2 });

  assert.equal(parsed.delimiter, "\t");
  assert.equal(parsed.rows[0].rowNumber, 2);
  assert.equal(mapped[0].content, "Pierwsza linia\nDruga linia");
  assert.equal(mapped[0].status, "ready");
});

test("an explicit separator keeps preview and import values aligned", () => {
  const parsed = parseCsv(
    'Tytuł;Treść\n"Wpis";"Tekst\nwieloliniowy"',
    ";",
  );
  const [row] = asImportRows(parsed, { title: 0, content: 1, tags: null });

  assert.equal(parsed.delimiter, ";");
  assert.equal(row.title, "Wpis");
  assert.equal(row.content, "Tekst\nwieloliniowy");
  assert.equal(row.status, "ready");
});
