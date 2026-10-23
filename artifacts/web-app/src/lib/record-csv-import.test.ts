import assert from "node:assert/strict";
import { test } from "node:test";
import {
  asImportRows,
  detectCsvDelimiter,
  getDefaultMapping,
  parseCsv,
} from "./record-csv-import.ts";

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
