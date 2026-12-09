import { inflateRawSync } from "node:zlib";
import {
  MAX_SLIDES_COUNT,
  MAX_SPREADSHEET_COLS,
  MAX_SPREADSHEET_ROWS,
  MAX_SPREADSHEET_SHEETS,
  MAX_TEXT_PREVIEW_CHARS,
  isOle2Buffer,
} from "./preview-registry";

export class PreviewEncryptedError extends Error {}
export class PreviewCorruptedError extends Error {}

export interface PreviewSheet {
  name: string;
  rows: string[][];
  totalRows: number;
  totalCols: number;
  truncated: boolean;
}

export interface PreviewDocumentBlock {
  type: "heading" | "paragraph" | "list_item" | "table";
  level?: number;
  text?: string;
  rows?: string[][];
}

export interface PreviewSlide {
  index: number;
  title: string;
  blocks: PreviewDocumentBlock[];
}

// ============================================================================
// Safe, zip-bomb-protected ZIP reader (Node built-in zlib, zero external deps)
// ============================================================================

const MAX_ZIP_ENTRIES = 500;
const MAX_ZIP_ENTRY_UNCOMPRESSED = 15 * 1024 * 1024;
const MAX_ZIP_TOTAL_UNCOMPRESSED = 40 * 1024 * 1024;
const MAX_ZIP_RATIO = 100;

interface ZipEntryMeta {
  name: string;
  compressionMethod: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
  generalPurposeBitFlag: number;
}

export function readZipEntries(buffer: Buffer): Map<string, () => Buffer> {
  if (buffer.length < 22) {
    throw new PreviewCorruptedError("Plik archiwum jest uszkodzony lub niekompletny.");
  }
  // Find End of Central Directory (EOCD) signature 0x06054b50 from end
  const searchStart = Math.max(0, buffer.length - 65557);
  let eocdOffset = -1;
  for (let i = buffer.length - 22; i >= searchStart; i--) {
    if (
      buffer[i] === 0x50 &&
      buffer[i + 1] === 0x4b &&
      buffer[i + 2] === 0x05 &&
      buffer[i + 3] === 0x06
    ) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new PreviewCorruptedError("Nie znaleziono nagłówka archiwum ZIP — plik może być uszkodzony.");
  }

  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const cdSize = buffer.readUInt32LE(eocdOffset + 12);
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);

  if (totalEntries > MAX_ZIP_ENTRIES) {
    throw new PreviewCorruptedError(`Archiwum zawiera zbyt wiele wpisów (${totalEntries} > ${MAX_ZIP_ENTRIES}).`);
  }
  if (cdOffset + cdSize > buffer.length) {
    throw new PreviewCorruptedError("Katalog główny archiwum ZIP jest uszkodzony.");
  }

  const metas: ZipEntryMeta[] = [];
  let offset = cdOffset;
  let totalUncompressed = 0;

  for (let i = 0; i < totalEntries; i++) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== 0x02014b50) {
      throw new PreviewCorruptedError("Uszkodzony wpis katalogu ZIP.");
    }
    const generalPurposeBitFlag = buffer.readUInt16LE(offset + 8);
    const compressionMethod = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const uncompressedSize = buffer.readUInt32LE(offset + 24);
    const nameLen = buffer.readUInt16LE(offset + 28);
    const extraLen = buffer.readUInt16LE(offset + 30);
    const commentLen = buffer.readUInt16LE(offset + 32);
    const localHeaderOffset = buffer.readUInt32LE(offset + 42);

    if (offset + 46 + nameLen > buffer.length) {
      throw new PreviewCorruptedError("Nieprawidłowa długość nazwy wpisu ZIP.");
    }
    const name = buffer.toString("utf8", offset + 46, offset + 46 + nameLen);
    offset += 46 + nameLen + extraLen + commentLen;

    if (uncompressedSize > MAX_ZIP_ENTRY_UNCOMPRESSED) {
      throw new PreviewCorruptedError("Wpis w archiwum przekracza bezpieczny limit rozmiaru.");
    }
    totalUncompressed += uncompressedSize;
    if (totalUncompressed > MAX_ZIP_TOTAL_UNCOMPRESSED) {
      throw new PreviewCorruptedError("Łączny rozmiar rozpakowanego archiwum przekracza bezpieczny limit.");
    }
    if (compressedSize > 0 && uncompressedSize / compressedSize > MAX_ZIP_RATIO && uncompressedSize > 1024 * 1024) {
      throw new PreviewCorruptedError("Wykryto podejrzany współczynnik kompresji archiwum.");
    }

    metas.push({
      name,
      compressionMethod,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
      generalPurposeBitFlag,
    });
  }

  const result = new Map<string, () => Buffer>();
  for (const meta of metas) {
    result.set(meta.name, () => {
      if ((meta.generalPurposeBitFlag & 0x01) !== 0) {
        throw new PreviewEncryptedError("Plik archiwum jest zabezpieczony hasłem.");
      }
      const lo = meta.localHeaderOffset;
      if (lo + 30 > buffer.length || buffer.readUInt32LE(lo) !== 0x04034b50) {
        throw new PreviewCorruptedError("Uszkodzony lokalny nagłówek wpisu ZIP.");
      }
      const localNameLen = buffer.readUInt16LE(lo + 26);
      const localExtraLen = buffer.readUInt16LE(lo + 28);
      const dataStart = lo + 30 + localNameLen + localExtraLen;
      const dataEnd = dataStart + meta.compressedSize;
      if (dataEnd > buffer.length) {
        throw new PreviewCorruptedError("Uszkodzone dane wpisu ZIP.");
      }
      const slice = buffer.subarray(dataStart, dataEnd);
      if (meta.compressionMethod === 0) {
        return Buffer.from(slice);
      }
      if (meta.compressionMethod === 8) {
        try {
          const out = inflateRawSync(slice, { maxOutputLength: MAX_ZIP_ENTRY_UNCOMPRESSED });
          return out;
        } catch {
          throw new PreviewCorruptedError("Nie udało się zdekompresować zawartości pliku.");
        }
      }
      throw new PreviewCorruptedError(`Nieobsługiwana metoda kompresji ZIP (${meta.compressionMethod}).`);
    });
  }
  return result;
}

// ============================================================================
// Safe XML helpers (XXE-free: strips DOCTYPE/ENTITY, only standard entities)
// ============================================================================

function stripDtd(xml: string): string {
  return xml.replace(/<!DOCTYPE[\s\S]*?(?:\]>|>)/gi, "");
}

export function decodeXmlEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    })
    .replace(/&#(\d+);/g, (_, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    })
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function xmlAttr(tagAttrs: string, attrName: string): string | undefined {
  const escaped = attrName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = new RegExp(`(?:^|\\s)${escaped}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(tagAttrs);
  if (!m) return undefined;
  return decodeXmlEntities(m[1] ?? m[2] ?? "");
}

function stripXmlTags(xml: string): string {
  return decodeXmlEntities(xml.replace(/<[^>]+>/g, ""));
}

function checkOdfEncryption(entries: Map<string, () => Buffer>): void {
  const manifestReader = entries.get("META-INF/manifest.xml");
  if (manifestReader) {
    const manifest = manifestReader().toString("utf8");
    if (manifest.includes("encryption-data")) {
      throw new PreviewEncryptedError("Dokument OpenDocument jest zaszyfrowany hasłem i nie można wygenerować jego podglądu.");
    }
  }
}

// ============================================================================
// CSV / TSV parser (RFC 4180, never executes formulas)
// ============================================================================

export function parseDelimitedSheet(
  text: string,
  delimiter: "," | "\t",
  sheetName: string,
): { sheets: PreviewSheet[]; warnings: string[]; truncated: boolean } {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let maxCols = 0;
  let totalRows = 0;
  let truncated = false;

  const clean = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;

  const pushRow = () => {
    row.push(field);
    field = "";
    if (row.length === 1 && row[0] === "" && rows.length > 0) {
      row = [];
      return;
    }
    totalRows++;
    if (row.length > maxCols) maxCols = row.length;
    if (rows.length < MAX_SPREADSHEET_ROWS) {
      if (row.length > MAX_SPREADSHEET_COLS) {
        truncated = true;
        rows.push(row.slice(0, MAX_SPREADSHEET_COLS));
      } else {
        rows.push(row);
      }
    } else {
      truncated = true;
    }
    row = [];
  };

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = "";
    } else if (ch === "\r") {
      if (clean[i + 1] === "\n") i++;
      pushRow();
    } else if (ch === "\n") {
      pushRow();
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    pushRow();
  }

  const warnings: string[] = [];
  if (truncated) {
    warnings.push(`Podgląd ograniczono do ${MAX_SPREADSHEET_ROWS} wierszy i ${MAX_SPREADSHEET_COLS} kolumn.`);
  }
  return {
    sheets: [{ name: sheetName, rows, totalRows, totalCols: maxCols, truncated }],
    warnings,
    truncated,
  };
}

// ============================================================================
// XLSX parser (cached values / formula text only; formulas & macros NEVER run)
// ============================================================================

function colRefToIndex(ref: string): number {
  const letters = ref.replace(/\d+$/, "").toUpperCase();
  let index = 0;
  for (let i = 0; i < letters.length; i++) {
    index = index * 26 + (letters.charCodeAt(i) - 64);
  }
  return Math.max(0, index - 1);
}

export function parseXlsx(buffer: Buffer): { sheets: PreviewSheet[]; warnings: string[]; truncated: boolean } {
  if (isOle2Buffer(buffer)) {
    throw new PreviewEncryptedError("Arkusz XLSX jest zaszyfrowany hasłem i nie można wygenerować jego podglądu.");
  }
  const entries = readZipEntries(buffer);
  const workbookReader = entries.get("xl/workbook.xml");
  if (!workbookReader) {
    throw new PreviewCorruptedError("Nieprawidłowa struktura arkusza XLSX (brak xl/workbook.xml).");
  }

  const warnings: string[] = [];
  if (entries.has("xl/vbaProject.bin")) {
    warnings.push("Arkusz zawiera makra VBA — makra nie są wykonywane w podglądzie.");
  }

  // Shared strings
  const sharedStrings: string[] = [];
  const ssReader = entries.get("xl/sharedStrings.xml");
  if (ssReader) {
    const ssXml = stripDtd(ssReader().toString("utf8"));
    const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/gi;
    let m: RegExpExecArray | null;
    while ((m = siRe.exec(ssXml)) !== null) {
      const parts: string[] = [];
      const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/gi;
      let tm: RegExpExecArray | null;
      while ((tm = tRe.exec(m[1]!)) !== null) {
        parts.push(decodeXmlEntities(tm[1]!));
      }
      sharedStrings.push(parts.join(""));
    }
  }

  // Relationships map: rId -> target path
  const relMap = new Map<string, string>();
  const relsReader = entries.get("xl/_rels/workbook.xml.rels");
  if (relsReader) {
    const relsXml = stripDtd(relsReader().toString("utf8"));
    const relRe = /<Relationship\b([^>]*?)\/?>/gi;
    let rm: RegExpExecArray | null;
    while ((rm = relRe.exec(relsXml)) !== null) {
      const id = xmlAttr(rm[1]!, "Id");
      const target = xmlAttr(rm[1]!, "Target");
      if (id && target) {
        const cleanTarget = target.replace(/^\/+/, "");
        relMap.set(id, cleanTarget.startsWith("xl/") ? cleanTarget : `xl/${cleanTarget}`);
      }
    }
  }

  // Sheet definitions
  const wbXml = stripDtd(workbookReader().toString("utf8"));
  const sheetDefs: Array<{ name: string; target: string }> = [];
  const sheetRe = /<sheet\b([^>]*?)\/?>/gi;
  let sm: RegExpExecArray | null;
  let sheetIdx = 1;
  while ((sm = sheetRe.exec(wbXml)) !== null) {
    const name = xmlAttr(sm[1]!, "name") ?? `Arkusz ${sheetIdx}`;
    const rId = xmlAttr(sm[1]!, "r:id");
    const target = (rId && relMap.get(rId)) || `xl/worksheets/sheet${sheetIdx}.xml`;
    sheetDefs.push({ name, target });
    sheetIdx++;
  }

  if (sheetDefs.length === 0) {
    throw new PreviewCorruptedError("Arkusz XLSX nie zawiera żadnych zakładek.");
  }

  let anyTruncated = false;
  if (sheetDefs.length > MAX_SPREADSHEET_SHEETS) {
    anyTruncated = true;
    warnings.push(`Wyświetlono pierwsze ${MAX_SPREADSHEET_SHEETS} z ${sheetDefs.length} arkuszy.`);
  }

  const sheets: PreviewSheet[] = [];
  for (const def of sheetDefs.slice(0, MAX_SPREADSHEET_SHEETS)) {
    const wsReader = entries.get(def.target);
    if (!wsReader) continue;
    const wsXml = stripDtd(wsReader().toString("utf8"));
    const rows: string[][] = [];
    let totalRows = 0;
    let maxCols = 0;
    let sheetTruncated = false;

    const rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>/gi;
    let rowMatch: RegExpExecArray | null;
    while ((rowMatch = rowRe.exec(wsXml)) !== null) {
      totalRows++;
      if (rows.length >= MAX_SPREADSHEET_ROWS) {
        sheetTruncated = true;
        continue;
      }
      const rowCells: string[] = [];
      const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/gi;
      let cellMatch: RegExpExecArray | null;
      let autoCol = 0;
      while ((cellMatch = cellRe.exec(rowMatch[1]!)) !== null) {
        const attrs = cellMatch[1]!;
        const inner = cellMatch[2] ?? "";
        const ref = xmlAttr(attrs, "r");
        const colIndex = ref ? colRefToIndex(ref) : autoCol;
        autoCol = colIndex + 1;
        if (colIndex + 1 > maxCols) maxCols = colIndex + 1;
        if (colIndex >= MAX_SPREADSHEET_COLS) {
          sheetTruncated = true;
          continue;
        }
        const cellType = xmlAttr(attrs, "t") ?? "";
        let value = "";
        if (cellType === "inlineStr") {
          const isParts: string[] = [];
          const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/gi;
          let tm: RegExpExecArray | null;
          while ((tm = tRe.exec(inner)) !== null) isParts.push(decodeXmlEntities(tm[1]!));
          value = isParts.join("");
        } else {
          const vMatch = /<v\b[^>]*>([\s\S]*?)<\/v>/i.exec(inner);
          const fMatch = /<f\b[^>]*>([\s\S]*?)<\/f>/i.exec(inner);
          if (vMatch) {
            const rawV = decodeXmlEntities(vMatch[1]!);
            if (cellType === "s") {
              value = sharedStrings[Number.parseInt(rawV, 10)] ?? rawV;
            } else if (cellType === "b") {
              value = rawV === "1" ? "TRUE" : "FALSE";
            } else {
              value = rawV;
            }
          } else if (fMatch) {
            // Never evaluate formula; display raw formula text if no cached value exists
            const formula = decodeXmlEntities(fMatch[1]!);
            value = formula.startsWith("=") ? formula : `=${formula}`;
          }
        }
        while (rowCells.length <= colIndex) rowCells.push("");
        rowCells[colIndex] = value;
      }
      rows.push(rowCells);
    }

    if (sheetTruncated) anyTruncated = true;
    sheets.push({
      name: def.name,
      rows,
      totalRows,
      totalCols: maxCols,
      truncated: sheetTruncated,
    });
  }

  if (anyTruncated) {
    warnings.push(`Podgląd ograniczono do ${MAX_SPREADSHEET_ROWS} wierszy i ${MAX_SPREADSHEET_COLS} kolumn na arkusz.`);
  }
  return { sheets, warnings, truncated: anyTruncated };
}

// ============================================================================
// ODS parser (OpenDocument Spreadsheet)
// ============================================================================

export function parseOds(buffer: Buffer): { sheets: PreviewSheet[]; warnings: string[]; truncated: boolean } {
  const entries = readZipEntries(buffer);
  checkOdfEncryption(entries);
  const contentReader = entries.get("content.xml");
  if (!contentReader) {
    throw new PreviewCorruptedError("Nieprawidłowa struktura pliku ODS (brak content.xml).");
  }
  const xml = stripDtd(contentReader().toString("utf8"));
  const sheets: PreviewSheet[] = [];
  const warnings: string[] = [];
  let anyTruncated = false;

  const tableRe = /<table:table\b([^>]*)>([\s\S]*?)<\/table:table>/gi;
  let tm: RegExpExecArray | null;
  let tableIndex = 0;

  while ((tm = tableRe.exec(xml)) !== null) {
    tableIndex++;
    if (sheets.length >= MAX_SPREADSHEET_SHEETS) {
      anyTruncated = true;
      continue;
    }
    const name = xmlAttr(tm[1]!, "table:name") ?? `Arkusz ${tableIndex}`;
    const body = tm[2]!;
    const rows: string[][] = [];
    let totalRows = 0;
    let maxCols = 0;
    let sheetTruncated = false;

    const rowRe = /<table:table-row\b([^>]*)>([\s\S]*?)<\/table:table-row>/gi;
    let rm: RegExpExecArray | null;
    while ((rm = rowRe.exec(body)) !== null) {
      const repeatRows = Math.min(
        Number.parseInt(xmlAttr(rm[1]!, "table:number-rows-repeated") ?? "1", 10) || 1,
        MAX_SPREADSHEET_ROWS + 1,
      );
      const rowCells: string[] = [];
      const cellRe = /<table:table-cell\b([^>]*?)(?:\/>|>([\s\S]*?)<\/table:table-cell>)/gi;
      let cm: RegExpExecArray | null;
      let rowHasContent = false;
      while ((cm = cellRe.exec(rm[2]!)) !== null) {
        const repeatCols = Math.min(
          Number.parseInt(xmlAttr(cm[1]!, "table:number-columns-repeated") ?? "1", 10) || 1,
          MAX_SPREADSHEET_COLS + 1,
        );
        const inner = cm[2] ?? "";
        const textParts: string[] = [];
        const pRe = /<text:p\b[^>]*>([\s\S]*?)<\/text:p>/gi;
        let pm: RegExpExecArray | null;
        while ((pm = pRe.exec(inner)) !== null) {
          textParts.push(stripXmlTags(pm[1]!));
        }
        const value = textParts.join("\n") || xmlAttr(cm[1]!, "office:value") || "";
        if (value !== "") rowHasContent = true;
        // Avoid trailing empty repeated cells inflating column counts
        const effectiveRepeat = value === "" && repeatCols > 20 ? 1 : repeatCols;
        for (let r = 0; r < effectiveRepeat; r++) {
          if (rowCells.length < MAX_SPREADSHEET_COLS) {
            rowCells.push(value);
          } else {
            sheetTruncated = true;
            break;
          }
        }
      }
      if (!rowHasContent && repeatRows > 5) continue;
      for (let r = 0; r < repeatRows; r++) {
        totalRows++;
        if (rowCells.length > maxCols) maxCols = rowCells.length;
        if (rows.length < MAX_SPREADSHEET_ROWS) {
          rows.push([...rowCells]);
        } else {
          sheetTruncated = true;
          break;
        }
      }
    }

    if (sheetTruncated) anyTruncated = true;
    sheets.push({ name, rows, totalRows, totalCols: maxCols, truncated: sheetTruncated });
  }

  if (sheets.length === 0) {
    throw new PreviewCorruptedError("Plik ODS nie zawiera żadnych arkuszy.");
  }
  if (anyTruncated) {
    warnings.push(`Podgląd ograniczono do ${MAX_SPREADSHEET_ROWS} wierszy i ${MAX_SPREADSHEET_COLS} kolumn.`);
  }
  return { sheets, warnings, truncated: anyTruncated };
}

// ============================================================================
// DOCX parser
// ============================================================================

export function parseDocx(buffer: Buffer): { blocks: PreviewDocumentBlock[]; warnings: string[]; truncated: boolean } {
  if (isOle2Buffer(buffer)) {
    throw new PreviewEncryptedError("Dokument DOCX jest zaszyfrowany hasłem i nie można wygenerować jego podglądu.");
  }
  const entries = readZipEntries(buffer);
  const docReader = entries.get("word/document.xml");
  if (!docReader) {
    throw new PreviewCorruptedError("Nieprawidłowa struktura dokumentu DOCX (brak word/document.xml).");
  }
  const xml = stripDtd(docReader().toString("utf8"));
  const bodyMatch = /<w:body\b[^>]*>([\s\S]*?)<\/w:body>/i.exec(xml);
  const body = bodyMatch ? bodyMatch[1]! : xml;

  const blocks: PreviewDocumentBlock[] = [];
  const warnings: string[] = [];
  let charCount = 0;
  let truncated = false;

  const extractParagraphText = (pXml: string): string => {
    const withBreaks = pXml
      .replace(/<w:tab\b[^>]*\/>/gi, "\t")
      .replace(/<w:br\b[^>]*\/>/gi, "\n");
    const parts: string[] = [];
    const tRe = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>/gi;
    let m: RegExpExecArray | null;
    while ((m = tRe.exec(withBreaks)) !== null) {
      parts.push(decodeXmlEntities(m[1]!));
    }
    return parts.join("").trim();
  };

  // Walk top-level <w:p> and <w:tbl> elements in order
  const tokenRe = /<w:tbl\b[^>]*>[\s\S]*?<\/w:tbl>|<w:p\b[^>]*>[\s\S]*?<\/w:p>/gi;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(body)) !== null) {
    if (charCount >= MAX_TEXT_PREVIEW_CHARS) {
      truncated = true;
      break;
    }
    const chunk = m[0]!;
    if (chunk.startsWith("<w:tbl")) {
      const rows: string[][] = [];
      const trRe = /<w:tr\b[^>]*>([\s\S]*?)<\/w:tr>/gi;
      let trm: RegExpExecArray | null;
      while ((trm = trRe.exec(chunk)) !== null && rows.length < 100) {
        const cells: string[] = [];
        const tcRe = /<w:tc\b[^>]*>([\s\S]*?)<\/w:tc>/gi;
        let tcm: RegExpExecArray | null;
        while ((tcm = tcRe.exec(trm[1]!)) !== null && cells.length < 25) {
          const cellParas: string[] = [];
          const cpRe = /<w:p\b[^>]*>([\s\S]*?)<\/w:p>/gi;
          let cpm: RegExpExecArray | null;
          while ((cpm = cpRe.exec(tcm[1]!)) !== null) {
            const t = extractParagraphText(cpm[0]!);
            if (t) cellParas.push(t);
          }
          const cellText = cellParas.join(" ");
          charCount += cellText.length;
          cells.push(cellText);
        }
        if (cells.length > 0) rows.push(cells);
      }
      if (rows.length > 0) blocks.push({ type: "table", rows });
    } else {
      const text = extractParagraphText(chunk);
      if (!text) continue;
      charCount += text.length;
      const styleMatch = /<w:pStyle\b[^>]*w:val="([^"]+)"/i.exec(chunk);
      const style = styleMatch?.[1] ?? "";
      const headingMatch = /^(?:Heading|Nag[lł][oó]wek)(\d)/i.exec(style);
      const isList = /<w:numPr\b/i.test(chunk);
      if (headingMatch) {
        blocks.push({ type: "heading", level: Math.min(6, Number.parseInt(headingMatch[1]!, 10) || 1), text });
      } else if (isList) {
        blocks.push({ type: "list_item", text });
      } else {
        blocks.push({ type: "paragraph", text });
      }
    }
  }

  if (truncated) {
    warnings.push(`Podgląd dokumentu skrócono po osiągnięciu limitu ${MAX_TEXT_PREVIEW_CHARS} znaków.`);
  }
  return { blocks, warnings, truncated };
}

// ============================================================================
// ODT parser (OpenDocument Text)
// ============================================================================

export function parseOdt(buffer: Buffer): { blocks: PreviewDocumentBlock[]; warnings: string[]; truncated: boolean } {
  const entries = readZipEntries(buffer);
  checkOdfEncryption(entries);
  const contentReader = entries.get("content.xml");
  if (!contentReader) {
    throw new PreviewCorruptedError("Nieprawidłowa struktura dokumentu ODT (brak content.xml).");
  }
  const xml = stripDtd(contentReader().toString("utf8"));
  const textBody = /<office:text\b[^>]*>([\s\S]*?)<\/office:text>/i.exec(xml)?.[1] ?? xml;

  const blocks: PreviewDocumentBlock[] = [];
  const warnings: string[] = [];
  let charCount = 0;
  let truncated = false;

  const tokenRe = /<table:table\b[^>]*>[\s\S]*?<\/table:table>|<text:h\b([^>]*)>([\s\S]*?)<\/text:h>|<text:p\b[^>]*>([\s\S]*?)<\/text:p>/gi;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(textBody)) !== null) {
    if (charCount >= MAX_TEXT_PREVIEW_CHARS) {
      truncated = true;
      break;
    }
    const raw = m[0]!;
    if (raw.startsWith("<table:table")) {
      const rows: string[][] = [];
      const rowRe = /<table:table-row\b[^>]*>([\s\S]*?)<\/table:table-row>/gi;
      let rm: RegExpExecArray | null;
      while ((rm = rowRe.exec(raw)) !== null && rows.length < 100) {
        const cells: string[] = [];
        const cellRe = /<table:table-cell\b[^>]*>([\s\S]*?)<\/table:table-cell>/gi;
        let cm: RegExpExecArray | null;
        while ((cm = cellRe.exec(rm[1]!)) !== null && cells.length < 25) {
          const t = stripXmlTags(cm[1]!).trim();
          charCount += t.length;
          cells.push(t);
        }
        if (cells.length > 0) rows.push(cells);
      }
      if (rows.length > 0) blocks.push({ type: "table", rows });
    } else if (raw.startsWith("<text:h")) {
      const level = Math.min(6, Number.parseInt(xmlAttr(m[1] ?? "", "text:outline-level") ?? "1", 10) || 1);
      const text = stripXmlTags(m[2] ?? "").trim();
      if (text) {
        charCount += text.length;
        blocks.push({ type: "heading", level, text });
      }
    } else {
      const text = stripXmlTags(m[3] ?? "").trim();
      if (text) {
        charCount += text.length;
        blocks.push({ type: "paragraph", text });
      }
    }
  }

  if (truncated) {
    warnings.push(`Podgląd dokumentu skrócono po osiągnięciu limitu ${MAX_TEXT_PREVIEW_CHARS} znaków.`);
  }
  return { blocks, warnings, truncated };
}

// ============================================================================
// RTF parser
// ============================================================================

const SKIP_RTF_DESTINATIONS = new Set([
  "fonttbl", "colortbl", "stylesheet", "info", "pict", "object", "header",
  "footer", "headerl", "headerr", "headerf", "footerl", "footerr", "footerf",
  "footnote", "datafield", "fldinst", "listtable", "listoverridetable", "revtbl",
]);

export function parseRtf(buffer: Buffer): { blocks: PreviewDocumentBlock[]; warnings: string[]; truncated: boolean } {
  const raw = buffer.toString("latin1");
  if (!raw.startsWith("{\\rtf")) {
    throw new PreviewCorruptedError("Nieprawidłowy nagłówek pliku RTF.");
  }

  let out = "";
  let skipDepth = 0;
  let depth = 0;
  let ucSkip = 1;
  let i = 0;

  while (i < raw.length && out.length < MAX_TEXT_PREVIEW_CHARS + 500) {
    const ch = raw[i]!;
    if (ch === "{") {
      depth++;
      // Check for destination group like {\*\...} or {\fonttbl...}
      const next = raw.slice(i + 1, i + 40);
      const starDest = /^\\\*\\([a-z]+)/i.exec(next);
      const plainDest = /^\\([a-z]+)/i.exec(next);
      if (skipDepth === 0) {
        if (starDest || (plainDest && SKIP_RTF_DESTINATIONS.has(plainDest[1]!.toLowerCase()))) {
          skipDepth = depth;
        }
      }
      i++;
    } else if (ch === "}") {
      if (skipDepth === depth) skipDepth = 0;
      depth = Math.max(0, depth - 1);
      i++;
    } else if (skipDepth > 0) {
      i++;
    } else if (ch === "\\") {
      const next = raw[i + 1];
      if (!next) {
        i++;
      } else if (next === "\\" || next === "{" || next === "}") {
        out += next;
        i += 2;
      } else if (next === "~") {
        out += " ";
        i += 2;
      } else if (next === "\r" || next === "\n") {
        out += "\n";
        i += 2;
      } else if (next === "'") {
        const hex = raw.slice(i + 2, i + 4);
        const code = Number.parseInt(hex, 16);
        if (Number.isFinite(code)) out += String.fromCharCode(code);
        i += 4;
      } else if (/[a-z]/i.test(next)) {
        const m = /^\\([a-z]+)(-?\d+)? ?/i.exec(raw.slice(i, i + 32));
        if (m) {
          const word = m[1]!.toLowerCase();
          const param = m[2] !== undefined ? Number.parseInt(m[2], 10) : undefined;
          i += m[0]!.length;
          if (word === "par" || word === "line") out += "\n";
          else if (word === "tab") out += "\t";
          else if (word === "uc" && param !== undefined) ucSkip = Math.max(0, param);
          else if (word === "u" && param !== undefined) {
            const codePoint = param < 0 ? param + 65536 : param;
            out += String.fromCharCode(codePoint);
            // Skip fallback ANSI characters
            let skipped = 0;
            while (skipped < ucSkip && i < raw.length) {
              if (raw[i] === "\\" && raw[i + 1] === "'") {
                i += 4;
              } else {
                i++;
              }
              skipped++;
            }
          }
        } else {
          i += 2;
        }
      } else {
        i += 2;
      }
    } else if (ch === "\r" || ch === "\n") {
      i++;
    } else {
      out += ch;
      i++;
    }
  }

  const truncated = out.length > MAX_TEXT_PREVIEW_CHARS;
  const trimmed = truncated ? out.slice(0, MAX_TEXT_PREVIEW_CHARS) : out;
  const paragraphs = trimmed
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean);

  const blocks: PreviewDocumentBlock[] = paragraphs.map((text) => ({ type: "paragraph", text }));
  const warnings = truncated
    ? [`Podgląd dokumentu RTF skrócono do ${MAX_TEXT_PREVIEW_CHARS} znaków.`]
    : [];
  return { blocks, warnings, truncated };
}

// ============================================================================
// PPTX & ODP parsers
// ============================================================================

export function parsePptx(buffer: Buffer): { slides: PreviewSlide[]; warnings: string[]; truncated: boolean } {
  if (isOle2Buffer(buffer)) {
    throw new PreviewEncryptedError("Prezentacja PPTX jest zaszyfrowana hasłem i nie można wygenerować jej podglądu.");
  }
  const entries = readZipEntries(buffer);
  const slideEntries = [...entries.keys()]
    .map((name) => {
      const m = /^ppt\/slides\/slide(\d+)\.xml$/i.exec(name);
      return m ? { name, num: Number.parseInt(m[1]!, 10) } : null;
    })
    .filter((x): x is { name: string; num: number } => x !== null)
    .sort((a, b) => a.num - b.num);

  if (slideEntries.length === 0) {
    throw new PreviewCorruptedError("Nieprawidłowa struktura prezentacji PPTX (brak slajdów).");
  }

  const warnings: string[] = [];
  let truncated = false;
  if (slideEntries.length > MAX_SLIDES_COUNT) {
    truncated = true;
    warnings.push(`Wyświetlono pierwsze ${MAX_SLIDES_COUNT} z ${slideEntries.length} slajdów.`);
  }

  const slides: PreviewSlide[] = [];
  for (const entry of slideEntries.slice(0, MAX_SLIDES_COUNT)) {
    const xml = stripDtd(entries.get(entry.name)!().toString("utf8"));
    const blocks: PreviewDocumentBlock[] = [];
    let title = `Slajd ${entry.num}`;
    let foundTitle = false;

    const pRe = /<a:p\b[^>]*>([\s\S]*?)<\/a:p>/gi;
    let pm: RegExpExecArray | null;
    while ((pm = pRe.exec(xml)) !== null) {
      const parts: string[] = [];
      const tRe = /<a:t\b[^>]*>([\s\S]*?)<\/a:t>/gi;
      let tm: RegExpExecArray | null;
      while ((tm = tRe.exec(pm[1]!)) !== null) {
        parts.push(decodeXmlEntities(tm[1]!));
      }
      const line = parts.join("").trim();
      if (!line) continue;
      if (!foundTitle) {
        title = line;
        foundTitle = true;
      } else {
        blocks.push({ type: "list_item", text: line });
      }
    }

    slides.push({ index: entry.num, title, blocks });
  }

  return { slides, warnings, truncated };
}

export function parseOdp(buffer: Buffer): { slides: PreviewSlide[]; warnings: string[]; truncated: boolean } {
  const entries = readZipEntries(buffer);
  checkOdfEncryption(entries);
  const contentReader = entries.get("content.xml");
  if (!contentReader) {
    throw new PreviewCorruptedError("Nieprawidłowa struktura prezentacji ODP (brak content.xml).");
  }
  const xml = stripDtd(contentReader().toString("utf8"));
  const pageRe = /<draw:page\b([^>]*)>([\s\S]*?)<\/draw:page>/gi;
  const slides: PreviewSlide[] = [];
  const warnings: string[] = [];
  let truncated = false;
  let idx = 0;
  let m: RegExpExecArray | null;

  while ((m = pageRe.exec(xml)) !== null) {
    idx++;
    if (slides.length >= MAX_SLIDES_COUNT) {
      truncated = true;
      continue;
    }
    const pageName = xmlAttr(m[1]!, "draw:name") ?? `Slajd ${idx}`;
    const body = m[2]!;
    const lines: string[] = [];
    const pRe = /<text:p\b[^>]*>([\s\S]*?)<\/text:p>/gi;
    let pm: RegExpExecArray | null;
    while ((pm = pRe.exec(body)) !== null) {
      const text = stripXmlTags(pm[1]!).trim();
      if (text) lines.push(text);
    }
    const title = lines[0] ?? pageName;
    const blocks: PreviewDocumentBlock[] = lines.slice(1).map((text) => ({ type: "list_item", text }));
    slides.push({ index: idx, title, blocks });
  }

  if (slides.length === 0) {
    throw new PreviewCorruptedError("Prezentacja ODP nie zawiera żadnych slajdów.");
  }
  if (truncated) {
    warnings.push(`Wyświetlono pierwsze ${MAX_SLIDES_COUNT} z ${idx} slajdów.`);
  }
  return { slides, warnings, truncated };
}

// ============================================================================
// HTML & SVG Sanitizers (zero scripts, zero event handlers, zero external refs)
// ============================================================================

export function sanitizeHtmlForIsolatedPreview(html: string): { sanitized: string; removedActiveContent: boolean } {
  let removed = false;
  let out = html;

  const stripTagWithBody = (tag: string) => {
    const re = new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}>`, "gi");
    if (re.test(out)) removed = true;
    out = out.replace(re, "");
    const selfRe = new RegExp(`<${tag}\\b[^>]*\\/?>`, "gi");
    if (selfRe.test(out)) removed = true;
    out = out.replace(selfRe, "");
  };

  for (const dangerous of ["script", "iframe", "frame", "frameset", "object", "embed", "applet", "base", "meta", "link", "form", "input", "button", "textarea", "select", "noscript"]) {
    stripTagWithBody(dangerous);
  }

  // Strip @import and external url(...) in <style> blocks
  out = out.replace(/<style\b[^>]*>([\s\S]*?)<\/style>/gi, (_full, css: string) => {
    const cleanedCss = css
      .replace(/@import\b[^;]+;?/gi, () => {
        removed = true;
        return "";
      })
      .replace(/url\(\s*['"]?\s*(?:https?:|\/\/|javascript:|data:)[^)]*\)/gi, () => {
        removed = true;
        return "none";
      });
    return `<style>${cleanedCss}</style>`;
  });

  // Remove inline event handlers (on*) and srcdoc
  out = out.replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, () => {
    removed = true;
    return "";
  });
  out = out.replace(/\s+srcdoc\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, () => {
    removed = true;
    return "";
  });

  // Block external images / media src and dangerous href/src schemes
  out = out.replace(/\s+(src|href|xlink:href|poster|action)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi, (_m, attr: string, d: string, s: string, u: string) => {
    const val = (d ?? s ?? u ?? "").trim();
    const lower = val.toLowerCase().replace(/[\u0000-\u0020]+/g, "");
    if (attr.toLowerCase() === "href") {
      if (lower.startsWith("http://") || lower.startsWith("https://") || lower.startsWith("#") || lower.startsWith("mailto:")) {
        return ` href="${val.replace(/"/g, "&quot;")}" target="_blank" rel="noopener noreferrer"`;
      }
      removed = true;
      return "";
    }
    // Block all external src/poster/action references so isolated preview makes zero outbound requests
    removed = true;
    return "";
  });

  // Remove inline style url(...) referencing external resources
  out = out.replace(/style\s*=\s*(?:"([^"]*)"|'([^']*)')/gi, (_m, d: string, s: string) => {
    const val = d ?? s ?? "";
    const cleaned = val.replace(/url\([^)]*\)/gi, () => {
      removed = true;
      return "none";
    });
    return `style="${cleaned.replace(/"/g, "&quot;")}"`;
  });

  const wrapped = `<!DOCTYPE html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline';"><style>body{font-family:system-ui,-apple-system,sans-serif;line-height:1.5;padding:16px;color:#111;background:#fff;max-width:100%;overflow-wrap:anywhere;}table{border-collapse:collapse;max-width:100%;}td,th{border:1px solid #d4d4d8;padding:4px 8px;}</style></head><body>${out}</body></html>`;
  return { sanitized: wrapped, removedActiveContent: removed };
}

export function sanitizeSvg(svg: string): { sanitized: string; removedActiveContent: boolean } {
  let removed = false;
  let out = stripDtd(svg);

  for (const dangerous of ["script", "foreignObject", "iframe", "object", "embed", "animate", "animateTransform", "animateMotion", "set"]) {
    const re = new RegExp(`<${dangerous}\\b[^>]*>[\\s\\S]*?<\\/${dangerous}>`, "gi");
    if (re.test(out)) removed = true;
    out = out.replace(re, "");
    const selfRe = new RegExp(`<${dangerous}\\b[^>]*\\/?>`, "gi");
    if (selfRe.test(out)) removed = true;
    out = out.replace(selfRe, "");
  }

  // Strip event handlers
  out = out.replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, () => {
    removed = true;
    return "";
  });

  // Strip external or script href/xlink:href (allow only local #fragment references)
  out = out.replace(/\s+(?:xlink:)?href\s*=\s*(?:"([^"]*)"|'([^']*)')/gi, (full, d: string, s: string) => {
    const val = (d ?? s ?? "").trim();
    if (val.startsWith("#")) return full;
    removed = true;
    return "";
  });

  // Strip external url(...) in attributes or style
  out = out.replace(/url\(\s*['"]?\s*(?!#)[^)]+\)/gi, () => {
    removed = true;
    return "none";
  });

  // Strip @import in SVG <style>
  out = out.replace(/@import\b[^;]+;?/gi, () => {
    removed = true;
    return "";
  });

  if (!/<svg\b/i.test(out)) {
    throw new PreviewCorruptedError("Plik SVG nie zawiera prawidłowego elementu <svg>.");
  }

  return { sanitized: out, removedActiveContent: removed };
}
