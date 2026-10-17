import { useState } from "react";
import {
  getGetRecordsSummaryQueryKey,
  getListRecordsQueryKey,
  useImportRecords,
  usePreviewRecordImport,
  type RecordImportPreviewResult,
  type RecordImportItemResult,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import { ArrowLeft, FileUp, Loader2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

const MAX_FILE_BYTES = 256 * 1024;
const MAX_DATA_ROWS = 500;
const MAX_TITLE_LENGTH = 500;
const MAX_CONTENT_LENGTH = 10_000;
const MAX_TAGS_PER_ROW = 50;
const MAX_TAG_NAME_LENGTH = 100;

type ImportPreviewRow = RecordImportPreviewResult & { errors: string[] };
type CsvRow = {
  rowNumber: number;
  values: string[];
};
type CsvParseResult = {
  rows: CsvRow[];
  recognizedColumns: string[];
  columnIndexes: { title: number; content?: number; tags?: number };
  unrecognizedIndexes: number[];
  columnCount: number;
};

function parseCsv(text: string): CsvParseResult {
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
      if (character === ",") {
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
    } else if (character === ",") {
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
  const normalizeHeader = (header: string) =>
    header.trim().replace(/^\uFEFF/, "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const aliases: Record<string, "title" | "content" | "tags"> = {
    title: "title",
    tytul: "title",
    content: "content",
    tresc: "content",
    tags: "tags",
    tagi: "tags",
  };
  const mappedHeaders = headerRow.values.map((header) => aliases[normalizeHeader(header)]);
  if (!mappedHeaders.includes("title")) {
    throw new Error("Brak wymaganej kolumny title (lub tytuł).");
  }
  const recognizedColumns = [...new Set(mappedHeaders.filter(Boolean))] as string[];
  if (new Set(mappedHeaders.filter(Boolean)).size !== mappedHeaders.filter(Boolean).length) {
    throw new Error("Plik zawiera powtórzone kolumny title, content lub tags.");
  }

  const columnIndexes = {
    title: mappedHeaders.indexOf("title"),
    ...(mappedHeaders.includes("content") ? { content: mappedHeaders.indexOf("content") } : {}),
    ...(mappedHeaders.includes("tags") ? { tags: mappedHeaders.indexOf("tags") } : {}),
  };
  return {
    recognizedColumns,
    columnIndexes,
    unrecognizedIndexes: mappedHeaders.flatMap((header, index) => header ? [] : [index]),
    columnCount: mappedHeaders.length,
    rows: rows.map((row) => {
      const values = [...row.values];
      while (values.length < mappedHeaders.length) values.push("");
      return { ...row, values };
    }),
  };
}

function asImportRows(parsed: CsvParseResult) {
  return parsed.rows.map((row) => {
    const errors: string[] = [];
    const title = row.values[parsed.columnIndexes.title] ?? "";
    const content = row.values[parsed.columnIndexes.content ?? -1] ?? "";
    const tagsText = row.values[parsed.columnIndexes.tags ?? -1] ?? "";
    const tags = tagsText.split("|").map((tag) => tag.trim()).filter(Boolean);
    if (!title.trim()) errors.push("Tytuł jest wymagany.");
    if (title.trim().length > MAX_TITLE_LENGTH) errors.push("Tytuł przekracza 500 znaków.");
    if (content.length > MAX_CONTENT_LENGTH) errors.push("Treść przekracza 10 000 znaków.");
    if (tags.length > MAX_TAGS_PER_ROW) errors.push("W jednym wierszu można wskazać maksymalnie 50 tagów.");
    if (tags.some((tag) => tag.length > MAX_TAG_NAME_LENGTH)) {
      errors.push("Nazwa tagu przekracza 100 znaków.");
    }
    if (
      parsed.unrecognizedIndexes.some((index) => row.values[index]?.trim()) ||
      row.values.slice(parsed.columnCount).some((value) => value.trim())
    ) {
      errors.push("Wiersz zawiera wartości w nierozpoznanych kolumnach.");
    }
    return {
      rowNumber: row.rowNumber,
      title,
      content,
      tags,
      errors,
      tagIds: [] as number[],
      status: errors.length > 0 ? "error" as const : "ready" as const,
      duplicateOfRow: null,
    };
  });
}

function statusLabel(status: ImportPreviewRow["status"] | RecordImportItemResult["status"]) {
  if (status === "ready") return "Gotowy";
  if (status === "duplicate" || status === "skipped_duplicate") return "Duplikat — pominięty";
  if (status === "created") return "Zaimportowany";
  return "Błąd";
}

export default function RecordImport() {
  const queryClient = useQueryClient();
  const previewMutation = usePreviewRecordImport();
  const importMutation = useImportRecords();
  const [previewRows, setPreviewRows] = useState<ImportPreviewRow[]>([]);
  const [selectedRows, setSelectedRows] = useState<Set<number>>(new Set());
  const [recognizedColumns, setRecognizedColumns] = useState<string[]>([]);
  const [fileName, setFileName] = useState("");
  const [fileError, setFileError] = useState("");
  const [importResult, setImportResult] = useState<{
    created: number;
    skipped: number;
    errors: number;
    rows: RecordImportItemResult[];
  } | null>(null);

  const handleFile = async (file?: File) => {
    setFileError("");
    setImportResult(null);
    setPreviewRows([]);
    setSelectedRows(new Set());
    setRecognizedColumns([]);
    setFileName(file?.name ?? "");
    if (!file) return;
    if (!file.name.toLowerCase().endsWith(".csv")) {
      setFileError("Wybierz plik z rozszerzeniem .csv.");
      return;
    }
    if (file.size > MAX_FILE_BYTES) {
      setFileError("Plik przekracza limit 256 KiB.");
      return;
    }

    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
      const parsed = parseCsv(text);
      const localRows = asImportRows(parsed);
      if (localRows.length === 0) throw new Error("Plik nie zawiera wierszy z danymi.");
      if (localRows.length > MAX_DATA_ROWS) {
        throw new Error("Plik może zawierać maksymalnie 500 wierszy danych.");
      }
      setRecognizedColumns(parsed.recognizedColumns);
      const validRows = localRows.filter((row) => row.errors.length === 0);
      const serverRows: ImportPreviewRow[] = validRows.length > 0
        ? (await previewMutation.mutateAsync({
            data: {
              rows: validRows.map(({ rowNumber, title, content, tags }) => ({
                rowNumber,
                title,
                content,
                tags,
              })),
            },
          })).rows
        : [];
      const serverByNumber = new Map(serverRows.map((row) => [row.rowNumber, row]));
      const combinedRows = localRows.map((row) => {
        const serverRow = serverByNumber.get(row.rowNumber);
        return serverRow
          ? { ...serverRow, errors: serverRow.errors }
          : {
              rowNumber: row.rowNumber,
              title: row.title,
              content: row.content,
              status: "error" as const,
              errors: row.errors,
              tagIds: [],
              duplicateOfRow: null,
            };
      });
      setPreviewRows(combinedRows);
      setSelectedRows(new Set(combinedRows.filter((row) => row.status === "ready").map((row) => row.rowNumber)));
    } catch (error) {
      setFileError(
        error instanceof TypeError
          ? "Plik nie jest poprawnym tekstem UTF-8."
          : error instanceof Error
            ? error.message
            : "Nie udało się odczytać pliku CSV.",
      );
    }
  };

  const toggleRow = (rowNumber: number, checked: boolean | "indeterminate") => {
    setSelectedRows((current) => {
      const next = new Set(current);
      if (checked === true) next.add(rowNumber);
      else next.delete(rowNumber);
      return next;
    });
  };

  const handleImport = async () => {
    const selected = previewRows.filter(
      (row) => row.status === "ready" && selectedRows.has(row.rowNumber),
    );
    if (selected.length === 0) return;
    setFileError("");
    try {
      const result = await importMutation.mutateAsync({
        data: {
          rows: selected.map(({ rowNumber, title, content, tagIds }) => ({
            rowNumber,
            title,
            content,
            tagIds,
          })),
        },
      });
      setImportResult(result);
      setSelectedRows(new Set());
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: getListRecordsQueryKey() }),
        queryClient.invalidateQueries({ queryKey: getGetRecordsSummaryQueryKey() }),
      ]);
    } catch (error) {
      setFileError(error instanceof Error ? error.message : "Import nie powiódł się.");
    }
  };

  const validCount = previewRows.filter((row) => row.status === "ready").length;

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <div className="flex items-center gap-4">
        <Link href="/records">
          <Button variant="outline" size="icon" aria-label="Wróć do rekordów">
            <ArrowLeft className="h-4 w-4" />
          </Button>
        </Link>
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Import rekordów z CSV</h1>
          <p className="text-sm text-muted-foreground">Sprawdź dane przed zapisem. Import nigdy nie nadpisuje istniejących rekordów.</p>
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Wybierz plik CSV</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-sm text-muted-foreground">
            Nagłówki: <code>title,content,tags</code> lub <code>tytuł,treść,tagi</code>.
            Treść i tagi są opcjonalne; tagi oddziel znakiem <code>|</code>. Tagi muszą już istnieć.
            Limit: 256 KiB i 500 wierszy danych.
          </p>
          <div className="space-y-2">
            <Label htmlFor="csv-file">Plik CSV (UTF-8)</Label>
            <Input
              id="csv-file"
              type="file"
              accept=".csv,text/csv"
              disabled={previewMutation.isPending || importMutation.isPending}
              onChange={(event) => void handleFile(event.target.files?.[0])}
            />
          </div>
          {fileName && <p className="text-sm text-muted-foreground">{fileName}</p>}
          {previewMutation.isPending && (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> Sprawdzanie wierszy i tagów…
            </div>
          )}
          {fileError && <p role="alert" className="text-sm text-destructive">{fileError}</p>}
          {recognizedColumns.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="text-muted-foreground">Rozpoznane kolumny:</span>
              {recognizedColumns.map((column) => <Badge key={column} variant="outline">{column}</Badge>)}
            </div>
          )}
        </CardContent>
      </Card>

      {previewRows.length > 0 && (
        <Card>
          <CardHeader className="flex-row items-center justify-between gap-4">
            <div>
              <CardTitle>Podgląd importu</CardTitle>
              <p className="mt-1 text-sm text-muted-foreground">
                {validCount} poprawnych wierszy, {previewRows.length - validCount} błędów lub duplikatów.
              </p>
            </div>
            <Button
              onClick={() => void handleImport()}
              disabled={selectedRows.size === 0 || importMutation.isPending}
            >
              {importMutation.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <FileUp className="mr-2 h-4 w-4" />}
              Importuj wybrane ({selectedRows.size})
            </Button>
          </CardHeader>
          <CardContent>
            <div className="max-h-[60vh] overflow-auto rounded-md border">
              <Table>
                <TableHeader className="sticky top-0 bg-background">
                  <TableRow>
                    <TableHead className="w-12">Import</TableHead>
                    <TableHead>Wiersz</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Tytuł</TableHead>
                    <TableHead>Tagi</TableHead>
                    <TableHead>Szczegóły</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {previewRows.map((row) => (
                    <TableRow key={row.rowNumber}>
                      <TableCell>
                        <Checkbox
                          checked={selectedRows.has(row.rowNumber)}
                          disabled={row.status !== "ready" || importMutation.isPending}
                          onCheckedChange={(checked) => toggleRow(row.rowNumber, checked)}
                          aria-label={`Wybierz wiersz ${row.rowNumber}`}
                        />
                      </TableCell>
                      <TableCell>{row.rowNumber}</TableCell>
                      <TableCell>
                        <Badge variant={row.status === "ready" ? "secondary" : "outline"}>
                          {statusLabel(row.status)}
                        </Badge>
                      </TableCell>
                      <TableCell className="max-w-60 truncate">{row.title || "—"}</TableCell>
                      <TableCell>{row.tagIds.length}</TableCell>
                      <TableCell className="max-w-80 text-sm text-muted-foreground">
                        {row.errors.join(" ") || (row.duplicateOfRow ? `Powtórzenie wiersza ${row.duplicateOfRow}.` : "—")}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </CardContent>
        </Card>
      )}

      {importResult && (
        <Card>
          <CardHeader><CardTitle>Wynik importu</CardTitle></CardHeader>
          <CardContent className="space-y-4">
            <p className="text-sm">
              Utworzono: <strong>{importResult.created}</strong> · Pominięto duplikaty: <strong>{importResult.skipped}</strong> · Błędy: <strong>{importResult.errors}</strong>
            </p>
            {importResult.rows.length > 0 && (
              <div className="max-h-72 overflow-auto rounded-md border">
                <Table>
                  <TableHeader>
                    <TableRow><TableHead>Wiersz</TableHead><TableHead>Wynik</TableHead><TableHead>Szczegóły</TableHead></TableRow>
                  </TableHeader>
                  <TableBody>
                    {importResult.rows.map((row) => (
                      <TableRow key={row.rowNumber}>
                        <TableCell>{row.rowNumber}</TableCell>
                        <TableCell>{statusLabel(row.status)}</TableCell>
                        <TableCell className="text-sm text-muted-foreground">{row.message ?? "—"}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
