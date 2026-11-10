const MAX_TITLE_LENGTH = 500;
const MAX_CONTENT_LENGTH = 10_000;
const MAX_TAGS_PER_ROW = 50;
const MAX_TAG_NAME_LENGTH = 100;

export type CsvField = "title" | "content" | "tags" | "location";
export type CsvDelimiter = "," | ";" | "\t";
export type CsvMapping = Record<Exclude<CsvField, "location">, number | null> & { location?: number | null };
export type CsvRow = {
  rowNumber: number;
  values: string[];
};
export type CsvParseResult = {
  delimiter: CsvDelimiter;
  headers: string[];
  rows: CsvRow[];
};
export type MappedImportRow = {
  rowNumber: number;
  title: string;
  content: string;
  location?: string | null;
  tags: string[];
  errors: string[];
  tagIds: number[];
  status: "error" | "ready";
  duplicateOfRow: null;
};

export function decodeCsvBytes(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const hasPrefix = (...prefix: number[]) =>
    prefix.every((byte, index) => bytes[index] === byte);

  if (
    hasPrefix(0x00, 0x00, 0xfe, 0xff) ||
    hasPrefix(0xff, 0xfe, 0x00, 0x00)
  ) {
    throw new Error(
      "Nieobsługiwane kodowanie pliku CSV. Zapisz plik jako UTF-8 lub UTF-16.",
    );
  }

  let encoding = "utf-8";
  let payload = bytes;
  if (hasPrefix(0xff, 0xfe)) {
    encoding = "utf-16le";
    payload = bytes.subarray(2);
  } else if (hasPrefix(0xfe, 0xff)) {
    encoding = "utf-16be";
    payload = bytes.subarray(2);
  }

  try {
    return new TextDecoder(encoding, { fatal: true }).decode(payload);
  } catch {
    throw new Error(
      "Plik CSV zawiera uszkodzone lub nieobsługiwane kodowanie. Zapisz go jako UTF-8 lub UTF-16 z BOM.",
    );
  }
}

export function parseCsv(text: string, delimiter: CsvDelimiter = ","): CsvParseResult {
  const rows: CsvRow[] = [];
  let fields: string[] = [];
  let field = "";
  let quoted = false;
  let quoteClosed = false;
  let line = 1;
  let rowStartLine = 1;

  const finishField = () => {
    fields.push(field);
    field = "";
  };
  const finishRow = () => {
    finishField();
    if (fields.some((value) => value.trim() !== "")) {
      rows.push({ rowNumber: rowStartLine, values: fields });
    }
    fields = [];
    rowStartLine = line + 1;
  };

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (quoted) {
      if (character === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          quoted = false;
          quoteClosed = true;
        }
      } else if (character === "\n") {
        field += character;
        line += 1;
      } else if (character === "\r" && text[index + 1] === "\n") {
        field += "\r\n";
        index += 1;
        line += 1;
      } else {
        field += character;
      }
      continue;
    }

    if (quoteClosed) {
      if (character === delimiter) {
        finishField();
        quoteClosed = false;
      } else if (character === "\n") {
        finishRow();
        quoteClosed = false;
        line += 1;
      } else if (character === "\r" && text[index + 1] === "\n") {
        finishRow();
        quoteClosed = false;
        index += 1;
        line += 1;
      } else if (character !== " " && character !== "\t") {
        throw new Error("Nieprawidłowy znak po zamykającym cudzysłowie w CSV.");
      }
      continue;
    }

    if (character === '"') {
      if (field.length > 0) throw new Error("Nieprawidłowy cudzysłów w pliku CSV.");
      quoted = true;
    } else if (character === delimiter) {
      finishField();
    } else if (character === "\n") {
      finishRow();
      line += 1;
    } else if (character === "\r" && text[index + 1] === "\n") {
      finishRow();
      index += 1;
      line += 1;
    } else {
      field += character;
    }
  }

  if (quoted) throw new Error("Plik CSV zawiera niedomknięty cudzysłów.");
  if (field.length > 0 || fields.length > 0) finishRow();

  if (rows.length === 0) throw new Error("Plik CSV nie zawiera wiersza nagłówków.");
  const headerRow = rows.shift()!;
  return {
    delimiter,
    headers: headerRow.values.map((header) => header.trim().replace(/^\uFEFF/, "")),
    rows: rows.map((row) => ({ ...row, values: [...row.values] })),
  };
}

export function detectCsvDelimiter(text: string): CsvDelimiter {
  const candidates: CsvDelimiter[] = [",", ";", "\t"];
  let detected: CsvDelimiter = ",";
  let highestScore = Number.NEGATIVE_INFINITY;

  for (const delimiter of candidates) {
    try {
      const parsed = parseCsv(text, delimiter);
      const matchingRows = parsed.rows.filter(
        (row) => row.values.length === parsed.headers.length,
      ).length;
      const mismatchingRows = parsed.rows.length - matchingRows;
      const score =
        parsed.headers.length * 100 +
        matchingRows * 10 -
        mismatchingRows * 10;
      if (score > highestScore) {
        highestScore = score;
        detected = delimiter;
      }
    } catch {
      // Ignore candidates that cannot parse; the selected delimiter is parsed
      // again by the caller so the user receives the parser's useful error.
    }
  }

  return detected;
}

function normalizeHeader(header: string) {
  return header.trim().replace(/^\uFEFF/, "").replace(/ł/g, "l").replace(/Ł/g, "L").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

export function getDefaultMapping(headers: string[]): CsvMapping {
  const aliases: Record<string, CsvField> = {
    title: "title",
    tytul: "title",
    content: "content",
    tresc: "content",
    tags: "tags",
    tagi: "tags",
    location: "location",
    lokalizacja: "location",
  };
  const candidates: Record<CsvField, number[]> = { title: [], content: [], tags: [], location: [] };
  headers.forEach((header, index) => {
    const field = aliases[normalizeHeader(header)];
    if (field) candidates[field].push(index);
  });
  return {
    title: candidates.title.length === 1 ? candidates.title[0] : null,
    content: candidates.content.length === 1 ? candidates.content[0] : null,
    tags: candidates.tags.length === 1 ? candidates.tags[0] : null,
    ...(candidates.location.length === 1 ? { location: candidates.location[0] } : {}),
  };
}

export function asImportRows(
  parsed: CsvParseResult,
  mapping: CsvMapping,
): MappedImportRow[] {
  const mappedIndexes = new Set(
    Object.values(mapping).filter((index): index is number => index !== null),
  );
  const unassignedIndexes = parsed.headers.flatMap((_, index) =>
    mappedIndexes.has(index) ? [] : [index],
  );
  return parsed.rows.map((row) => {
    const errors: string[] = [];
    const values = [...row.values];
    while (values.length < parsed.headers.length) values.push("");
    const title = mapping.title === null ? "" : values[mapping.title] ?? "";
    const content = mapping.content === null ? "" : values[mapping.content] ?? "";
    const location = mapping.location == null ? null : values[mapping.location] || null;
    const tagsText = mapping.tags === null ? "" : values[mapping.tags] ?? "";
    const tags = tagsText.split("|").map((tag) => tag.trim()).filter(Boolean);
    if (!title.trim()) errors.push("Tytuł jest wymagany.");
    if (title.trim().length > MAX_TITLE_LENGTH) errors.push("Tytuł przekracza 500 znaków.");
    if (content.length > MAX_CONTENT_LENGTH) errors.push("Treść przekracza 10 000 znaków.");
    if (location && location.length > 1000) errors.push("Lokalizacja przekracza 1000 znaków.");
    if (tags.length > MAX_TAGS_PER_ROW) errors.push("W jednym wierszu można wskazać maksymalnie 50 tagów.");
    if (tags.some((tag) => tag.length > MAX_TAG_NAME_LENGTH)) {
      errors.push("Nazwa tagu przekracza 100 znaków.");
    }
    if (
      unassignedIndexes.some((index) => values[index]?.trim()) ||
      values.slice(parsed.headers.length).some((value) => value.trim())
    ) {
      const unassignedNames = unassignedIndexes
        .filter((index) => values[index]?.trim())
        .map((index) => parsed.headers[index] || `kolumna ${index + 1}`);
      errors.push(
        unassignedNames.length > 0
          ? `Dane w nieprzypisanych kolumnach: ${unassignedNames.join(", ")}.`
          : "Wiersz zawiera dodatkowe wartości poza nagłówkami.",
      );
    }
    return {
      rowNumber: row.rowNumber,
      title,
      content,
      ...(mapping.location != null ? { location } : {}),
      tags,
      errors,
      tagIds: [] as number[],
      status: errors.length > 0 ? "error" as const : "ready" as const,
      duplicateOfRow: null,
    };
  });
}
