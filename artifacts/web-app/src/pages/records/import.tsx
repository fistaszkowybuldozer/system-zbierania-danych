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
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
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
type CsvField = "title" | "content" | "tags";
type CsvMapping = Record<CsvField, number | null>;
type CsvParseResult = {
  headers: string[];
  rows: CsvRow[];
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
  return {
    headers: headerRow.values.map((header) => header.trim().replace(/^\uFEFF/, "")),
    rows: rows.map((row) => ({ ...row, values: [...row.values] })),
  };
}

function normalizeHeader(header: string) {
  return header.trim().replace(/^\uFEFF/, "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

function getDefaultMapping(headers: string[]): CsvMapping {
  const aliases: Record<string, CsvField> = {
    title: "title",
    tytul: "title",
    content: "content",
    tresc: "content",
    tags: "tags",
    tagi: "tags",
  };
  const candidates: Record<CsvField, number[]> = { title: [], content: [], tags: [] };
  headers.forEach((header, index) => {
    const field = aliases[normalizeHeader(header)];
    if (field) candidates[field].push(index);
  });
  return {
    title: candidates.title.length === 1 ? candidates.title[0] : null,
    content: candidates.content.length === 1 ? candidates.content[0] : null,
    tags: candidates.tags.length === 1 ? candidates.tags[0] : null,
  };
}

function asImportRows(parsed: CsvParseResult, mapping: CsvMapping) {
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
    const tagsText = mapping.tags === null ? "" : values[mapping.tags] ?? "";
    const tags = tagsText.split("|").map((tag) => tag.trim()).filter(Boolean);
    if (!title.trim()) errors.push("Tytuł jest wymagany.");
    if (title.trim().length > MAX_TITLE_LENGTH) errors.push("Tytuł przekracza 500 znaków.");
    if (content.length > MAX_CONTENT_LENGTH) errors.push("Treść przekracza 10 000 znaków.");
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
  const [csvData, setCsvData] = useState<CsvParseResult | null>(null);
  const [columnMapping, setColumnMapping] = useState<CsvMapping>({
    title: null,
    content: null,
    tags: null,
  });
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
    setCsvData(null);
    setColumnMapping({ title: null, content: null, tags: null });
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
      if (parsed.rows.length === 0) throw new Error("Plik nie zawiera wierszy z danymi.");
      if (parsed.rows.length > MAX_DATA_ROWS) {
        throw new Error("Plik może zawierać maksymalnie 500 wierszy danych.");
      }
      setCsvData(parsed);
      setColumnMapping(getDefaultMapping(parsed.headers));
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

  const updateColumnMapping = (field: CsvField, value: string) => {
    setColumnMapping((current) => ({
      ...current,
      [field]: value === "unassigned" ? null : Number(value),
    }));
    setPreviewRows([]);
    setSelectedRows(new Set());
    setImportResult(null);
    setFileError("");
  };

  const handlePreview = async () => {
    if (!csvData) return;
    setFileError("");
    setPreviewRows([]);
    setSelectedRows(new Set());
    setImportResult(null);
    if (columnMapping.title === null) {
      setFileError("Przypisz kolumnę tytułu przed podglądem.");
      return;
    }
    const assignedIndexes = Object.values(columnMapping).filter((index) => index !== null);
    if (new Set(assignedIndexes).size !== assignedIndexes.length) {
      setFileError("Każde pole musi korzystać z innej kolumny.");
      return;
    }

    try {
      const localRows = asImportRows(csvData, columnMapping);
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
  const mappingFields: { key: CsvField; label: string; required: boolean }[] = [
    { key: "title", label: "Tytuł", required: true },
    { key: "content", label: "Treść", required: false },
    { key: "tags", label: "Tagi", required: false },
  ];
  const mappingIsUnique = new Set(
    Object.values(columnMapping).filter((index) => index !== null),
  ).size === Object.values(columnMapping).filter((index) => index !== null).length;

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
            Wybierz plik CSV z nagłówkami. Rozpoznane nazwy zostaną wstępnie przypisane;
            pozostałe kolumny możesz przypisać ręcznie. Treść i tagi są opcjonalne;
            tagi oddziel znakiem <code>|</code>. Tagi muszą już istnieć.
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
          {csvData && (
            <div className="space-y-4 rounded-md border p-4">
              <div>
                <h2 className="font-medium">Dopasuj kolumny</h2>
                <p className="text-sm text-muted-foreground">
                  Kolumny bez przypisania nie zostaną zaimportowane. Wiersz z danymi w takiej kolumnie będzie oznaczony jako błąd.
                </p>
              </div>
              <div className="grid gap-4 sm:grid-cols-3">
                {mappingFields.map(({ key, label, required }) => (
                  <div key={key} className="space-y-2">
                    <Label htmlFor={`csv-map-${key}`}>
                      {label}{required ? " (wymagane)" : " (opcjonalne)"}
                    </Label>
                    <Select
                      value={columnMapping[key] === null ? "unassigned" : String(columnMapping[key])}
                      onValueChange={(value) => updateColumnMapping(key, value)}
                      disabled={previewMutation.isPending || importMutation.isPending}
                    >
                      <SelectTrigger id={`csv-map-${key}`}>
                        <SelectValue placeholder="Wybierz kolumnę" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="unassigned">
                          {required ? "Wybierz kolumnę" : "Nie przypisuj"}
                        </SelectItem>
                        {csvData.headers.map((header, index) => {
                          const usedByAnotherField = mappingFields.some(
                            (field) => field.key !== key && columnMapping[field.key] === index,
                          );
                          return (
                            <SelectItem
                              key={index}
                              value={String(index)}
                              disabled={usedByAnotherField}
                            >
                              {header || "(bez nazwy)"} — kolumna {index + 1}
                            </SelectItem>
                          );
                        })}
                      </SelectContent>
                    </Select>
                  </div>
                ))}
              </div>
              <Button
                onClick={() => void handlePreview()}
                disabled={
                  columnMapping.title === null ||
                  !mappingIsUnique ||
                  previewMutation.isPending ||
                  importMutation.isPending
                }
              >
                {previewMutation.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                Pokaż podgląd
              </Button>
            </div>
          )}
          {previewMutation.isPending && (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> Sprawdzanie wierszy i tagów…
            </div>
          )}
          {fileError && <p role="alert" className="text-sm text-destructive">{fileError}</p>}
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
