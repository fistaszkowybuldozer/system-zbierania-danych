import { useEffect, useMemo, useState } from "react";
import {
  useGetDocumentPreview,
  getGetDocumentPreviewQueryKey,
  type DocumentPreview,
  type DocumentVersion,
} from "@workspace/api-client-react";
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Code2,
  Download,
  Eye,
  FileWarning,
  Info,
  Loader2,
  Lock,
  Maximize2,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  WrapText,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { formatBytes, type AttachmentGroup } from "@/lib/attachments";
import { tokenizeCodeLine, type CodeTokenKind } from "@/lib/code-highlight";
import { parseMarkdown, type MarkdownInlineNode } from "@/lib/markdown-parser";

const TOKEN_CLASSES: Record<CodeTokenKind, string> = {
  plain: "text-foreground",
  keyword: "text-purple-600 dark:text-purple-400 font-medium",
  string: "text-emerald-700 dark:text-emerald-400",
  number: "text-amber-700 dark:text-amber-400",
  comment: "text-muted-foreground italic",
  key: "text-sky-700 dark:text-sky-400",
  tag: "text-rose-700 dark:text-rose-400",
  boolean: "text-orange-600 dark:text-orange-400 font-medium",
};

const SUPPORT_LABELS = {
  native: "Podgląd natywny",
  conversion: "Konwersja prywatna",
  download_only: "Tylko pobranie",
};

function renderMarkdownInlines(nodes: MarkdownInlineNode[]) {
  return nodes.map((node, idx) => {
    switch (node.type) {
      case "text":
        return <span key={idx}>{node.value}</span>;
      case "strong":
        return <strong key={idx}>{node.value}</strong>;
      case "em":
        return <em key={idx}>{node.value}</em>;
      case "code":
        return (
          <code key={idx} className="rounded bg-muted px-1 py-0.5 font-mono text-xs">
            {node.value}
          </code>
        );
      case "link":
        return (
          <a
            key={idx}
            href={node.href}
            target="_blank"
            rel="noopener noreferrer"
            className="text-primary underline underline-offset-2"
          >
            {node.label}
          </a>
        );
      case "blocked_image":
        return (
          <span
            key={idx}
            className="inline-flex items-center gap-1 rounded border border-dashed px-1.5 py-0.5 text-xs text-muted-foreground"
          >
            [Zablokowany obraz zewnętrzny: {node.alt}]
          </span>
        );
    }
  });
}

function CodeViewer({
  text,
  language,
  wrap,
}: {
  text: string;
  language: string;
  wrap: boolean;
}) {
  const lines = useMemo(() => text.split(/\r?\n/), [text]);
  return (
    <div
      className="h-full overflow-auto rounded-md border bg-muted/30 font-mono text-xs leading-5"
      data-testid="preview-code-viewer"
    >
      <table className="w-full border-collapse">
        <tbody>
          {lines.map((line, idx) => (
            <tr key={idx} className="hover:bg-muted/60">
              <td className="select-none border-r px-2.5 py-0.5 text-right text-[11px] text-muted-foreground align-top w-12">
                {idx + 1}
              </td>
              <td className={`px-3 py-0.5 ${wrap ? "whitespace-pre-wrap break-all" : "whitespace-pre"}`}>
                {tokenizeCodeLine(line, language).map((tok, tIdx) => (
                  <span key={tIdx} className={TOKEN_CLASSES[tok.kind]}>
                    {tok.value}
                  </span>
                ))}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function MarkdownViewer({ text }: { text: string }) {
  const blocks = useMemo(() => parseMarkdown(text), [text]);
  return (
    <div
      className="h-full overflow-auto rounded-md border bg-background p-5 space-y-3 text-sm leading-relaxed"
      data-testid="preview-markdown-viewer"
    >
      {blocks.map((block, idx) => {
        switch (block.type) {
          case "heading": {
            const sizes: Record<number, string> = {
              1: "text-2xl font-bold border-b pb-1",
              2: "text-xl font-semibold border-b pb-1",
              3: "text-lg font-semibold",
              4: "text-base font-semibold",
              5: "text-sm font-semibold",
              6: "text-xs font-semibold uppercase tracking-wide text-muted-foreground",
            };
            return (
              <div key={idx} className={sizes[block.level]}>
                {renderMarkdownInlines(block.inlines)}
              </div>
            );
          }
          case "paragraph":
            return <p key={idx}>{renderMarkdownInlines(block.inlines)}</p>;
          case "blockquote":
            return (
              <blockquote key={idx} className="border-l-4 border-primary/40 pl-3 italic text-muted-foreground">
                {renderMarkdownInlines(block.inlines)}
              </blockquote>
            );
          case "code":
            return (
              <pre key={idx} className="overflow-auto rounded-md border bg-muted/40 p-3 font-mono text-xs">
                <code>{block.code}</code>
              </pre>
            );
          case "list":
            return block.ordered ? (
              <ol key={idx} className="list-decimal pl-6 space-y-1">
                {block.items.map((item, i) => (
                  <li key={i}>{renderMarkdownInlines(item)}</li>
                ))}
              </ol>
            ) : (
              <ul key={idx} className="list-disc pl-6 space-y-1">
                {block.items.map((item, i) => (
                  <li key={i}>{renderMarkdownInlines(item)}</li>
                ))}
              </ul>
            );
          case "table":
            return (
              <div key={idx} className="overflow-auto rounded border">
                <table className="w-full text-xs">
                  <thead className="bg-muted/60">
                    <tr>
                      {block.headers.map((h, i) => (
                        <th key={i} className="border-b px-2.5 py-1.5 text-left font-medium">
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {block.rows.map((r, ri) => (
                      <tr key={ri}>
                        {r.map((cell, ci) => (
                          <td key={ci} className="px-2.5 py-1.5">
                            {cell}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          case "hr":
            return <hr key={idx} className="my-2 border-border" />;
        }
      })}
    </div>
  );
}

function ZoomableImageStage({
  src,
  alt,
  zoom,
  onError,
}: {
  src: string;
  alt: string;
  zoom: number | "fit";
  onError?: () => void;
}) {
  return (
    <div className="flex h-full w-full items-center justify-center overflow-auto rounded-md border bg-muted/30 p-4">
      <img
        src={src}
        alt={alt}
        onError={onError}
        style={zoom === "fit" ? undefined : { width: `${zoom}%`, maxWidth: "none" }}
        className={zoom === "fit" ? "max-h-full max-w-full object-contain shadow-sm" : "h-auto shadow-sm"}
        data-testid="preview-image-element"
      />
    </div>
  );
}

function PreviewBody({
  preview,
  onDownload,
  downloading,
}: {
  preview: DocumentPreview;
  onDownload: () => void;
  downloading: boolean;
}) {
  const [zoom, setZoom] = useState<number | "fit">("fit");
  const [page, setPage] = useState(1);
  const [pageError, setPageError] = useState(false);
  const [wrap, setWrap] = useState(true);
  const [showSource, setShowSource] = useState(false);
  const [prettyJson, setPrettyJson] = useState(false);
  const [activeSheet, setActiveSheet] = useState(0);
  const [activeSlide, setActiveSlide] = useState(0);
  const [mediaError, setMediaError] = useState<string | null>(null);

  useEffect(() => {
    setZoom("fit");
    setPage(1);
    setPageError(false);
    setShowSource(false);
    setPrettyJson(false);
    setActiveSheet(0);
    setActiveSlide(0);
    setMediaError(null);
  }, [preview.fileName, preview.renderer, preview.status, preview.streamUrl, preview.pageUrlTemplate]);

  // Create safe local blob URL for sanitized SVG so browser renders it strictly as an image (zero JS execution)
  const svgBlobUrl = useMemo(() => {
    if (preview.renderer !== "svg" || !preview.sanitizedSvg) return null;
    const blob = new Blob([preview.sanitizedSvg], { type: "image/svg+xml;charset=utf-8" });
    return URL.createObjectURL(blob);
  }, [preview.renderer, preview.sanitizedSvg]);

  useEffect(() => {
    return () => {
      if (svgBlobUrl) URL.revokeObjectURL(svgBlobUrl);
    };
  }, [svgBlobUrl]);

  const formattedCodeText = useMemo(() => {
    if (!preview.text) return "";
    if (prettyJson && preview.language === "json") {
      try {
        return JSON.stringify(JSON.parse(preview.text), null, 2);
      } catch {
        return preview.text;
      }
    }
    return preview.text;
  }, [prettyJson, preview.language, preview.text]);

  if (preview.status !== "ready") {
    const icon =
      preview.status === "encrypted" ? (
        <Lock className="h-10 w-10 text-amber-600" />
      ) : preview.status === "corrupted" ? (
        <FileWarning className="h-10 w-10 text-destructive" />
      ) : (
        <AlertTriangle className="h-10 w-10 text-amber-600" />
      );
    const title =
      preview.status === "encrypted"
        ? "Plik jest zaszyfrowany"
        : preview.status === "too_large"
          ? "Plik przekracza limit podglądu"
          : preview.status === "corrupted"
            ? "Nie udało się odczytać pliku"
            : "Podgląd tego formatu nie jest dostępny";
    return (
      <div
        className="flex h-full flex-col items-center justify-center gap-3 rounded-md border border-dashed p-8 text-center"
        data-testid={`preview-status-${preview.status}`}
      >
        {icon}
        <h3 className="text-base font-semibold">{title}</h3>
        <p className="max-w-md text-sm text-muted-foreground">
          {preview.errorMessage || "Pobierz oryginał, aby otworzyć plik w lokalnej aplikacji."}
        </p>
        <Button type="button" onClick={onDownload} disabled={downloading} data-testid="preview-fallback-download">
          {downloading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Download className="mr-2 h-4 w-4" />}
          Pobierz oryginał ({formatBytes(preview.size)})
        </Button>
      </div>
    );
  }

  const zoomOut = () => setZoom((z) => (z === "fit" ? 75 : Math.max(25, z - 25)));
  const zoomIn = () => setZoom((z) => (z === "fit" ? 125 : Math.min(300, z + 25)));

  if (preview.renderer === "image" && preview.streamUrl) {
    return (
      <div className="flex h-full flex-col gap-2">
        <div className="flex items-center justify-end gap-1">
          <Button type="button" size="sm" variant="outline" onClick={zoomOut} aria-label="Pomniejsz">
            <ZoomOut className="h-3.5 w-3.5" />
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={() => setZoom(100)}>
            {zoom === "fit" ? "Dopasuj" : `${zoom}%`}
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={zoomIn} aria-label="Powiększ">
            <ZoomIn className="h-3.5 w-3.5" />
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={() => setZoom("fit")} aria-label="Dopasuj do okna">
            <Maximize2 className="h-3.5 w-3.5" />
          </Button>
        </div>
        <div className="min-h-0 flex-1">
          <ZoomableImageStage src={preview.streamUrl} alt={preview.fileName} zoom={zoom} />
        </div>
      </div>
    );
  }

  if (preview.renderer === "svg" && svgBlobUrl) {
    return (
      <div className="flex h-full flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1">
            <Button type="button" size="sm" variant={!showSource ? "default" : "outline"} onClick={() => setShowSource(false)}>
              <Eye className="mr-1.5 h-3.5 w-3.5" /> Podgląd bezpieczny
            </Button>
            <Button type="button" size="sm" variant={showSource ? "default" : "outline"} onClick={() => setShowSource(true)}>
              <Code2 className="mr-1.5 h-3.5 w-3.5" /> Źródło SVG
            </Button>
          </div>
          {!showSource && (
            <div className="flex items-center gap-1">
              <Button type="button" size="sm" variant="outline" onClick={zoomOut} aria-label="Pomniejsz">
                <ZoomOut className="h-3.5 w-3.5" />
              </Button>
              <Button type="button" size="sm" variant="outline" onClick={() => setZoom(100)}>
                {zoom === "fit" ? "Dopasuj" : `${zoom}%`}
              </Button>
              <Button type="button" size="sm" variant="outline" onClick={zoomIn} aria-label="Powiększ">
                <ZoomIn className="h-3.5 w-3.5" />
              </Button>
              <Button type="button" size="sm" variant="outline" onClick={() => setZoom("fit")} aria-label="Dopasuj">
                <Maximize2 className="h-3.5 w-3.5" />
              </Button>
            </div>
          )}
        </div>
        <div className="min-h-0 flex-1">
          {showSource ? (
            <CodeViewer text={preview.text ?? ""} language="xml" wrap={wrap} />
          ) : (
            <ZoomableImageStage src={svgBlobUrl} alt={preview.fileName} zoom={zoom} />
          )}
        </div>
      </div>
    );
  }

  if ((preview.renderer === "pdf" || preview.renderer === "tiff") && preview.pageUrlTemplate && preview.pageCount) {
    const pageUrl = preview.pageUrlTemplate.replace("{page}", String(page));
    return (
      <div className="flex h-full flex-col gap-2" data-testid={`preview-${preview.renderer}-viewer`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={page <= 1}
              onClick={() => { setPageError(false); setPage((p) => Math.max(1, p - 1)); }}
              data-testid="preview-prev-page"
            >
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <span className="text-xs font-medium tabular-nums" data-testid="preview-page-indicator">
              Strona {page} z {preview.pageCount}
              {preview.totalPages && preview.totalPages > preview.pageCount ? ` (łącznie ${preview.totalPages})` : ""}
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={page >= preview.pageCount}
              onClick={() => { setPageError(false); setPage((p) => Math.min(preview.pageCount!, p + 1)); }}
              data-testid="preview-next-page"
            >
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>
          <div className="flex items-center gap-1">
            <Button type="button" size="sm" variant="outline" onClick={zoomOut} aria-label="Pomniejsz">
              <ZoomOut className="h-3.5 w-3.5" />
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={() => setZoom(100)}>
              {zoom === "fit" ? "Dopasuj" : `${zoom}%`}
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={zoomIn} aria-label="Powiększ">
              <ZoomIn className="h-3.5 w-3.5" />
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={() => setZoom("fit")} aria-label="Dopasuj">
              <Maximize2 className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>
        <div className="min-h-0 flex-1">
          {pageError ? (
            <div className="flex h-full flex-col items-center justify-center gap-2 rounded-md border border-dashed p-6 text-center text-sm text-destructive">
              <span>Nie udało się wyrenderować strony {page}.</span>
              <Button type="button" size="sm" variant="outline" onClick={() => setPageError(false)}>
                <RotateCcw className="mr-1.5 h-3.5 w-3.5" /> Spróbuj ponownie
              </Button>
            </div>
          ) : (
            <ZoomableImageStage
              src={pageUrl}
              alt={`${preview.fileName} — strona ${page}`}
              zoom={zoom}
              onError={() => setPageError(true)}
            />
          )}
        </div>
      </div>
    );
  }

  if (preview.renderer === "text" || preview.renderer === "code") {
    return (
      <div className="flex h-full flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Badge variant="outline" className="font-mono text-[11px]">
            {preview.language || "text"}
          </Badge>
          <div className="flex items-center gap-1.5">
            {preview.language === "json" && (
              <Button
                type="button"
                size="sm"
                variant={prettyJson ? "default" : "outline"}
                onClick={() => setPrettyJson((v) => !v)}
              >
                Formatuj JSON
              </Button>
            )}
            <Button type="button" size="sm" variant={wrap ? "default" : "outline"} onClick={() => setWrap((v) => !v)}>
              <WrapText className="mr-1.5 h-3.5 w-3.5" /> Zawijanie
            </Button>
          </div>
        </div>
        <div className="min-h-0 flex-1">
          <CodeViewer text={formattedCodeText} language={preview.language || "text"} wrap={wrap} />
        </div>
      </div>
    );
  }

  if (preview.renderer === "markdown") {
    return (
      <div className="flex h-full flex-col gap-2">
        <div className="flex items-center gap-1.5">
          <Button type="button" size="sm" variant={!showSource ? "default" : "outline"} onClick={() => setShowSource(false)}>
            <Eye className="mr-1.5 h-3.5 w-3.5" /> Sformatowany
          </Button>
          <Button type="button" size="sm" variant={showSource ? "default" : "outline"} onClick={() => setShowSource(true)}>
            <Code2 className="mr-1.5 h-3.5 w-3.5" /> Źródło Markdown
          </Button>
        </div>
        <div className="min-h-0 flex-1">
          {showSource ? (
            <CodeViewer text={preview.text ?? ""} language="text" wrap={wrap} />
          ) : (
            <MarkdownViewer text={preview.text ?? ""} />
          )}
        </div>
      </div>
    );
  }

  if (preview.renderer === "html") {
    return (
      <div className="flex h-full flex-col gap-2" data-testid="preview-html-viewer">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Button type="button" size="sm" variant={!showSource ? "default" : "outline"} onClick={() => setShowSource(false)}>
              <Eye className="mr-1.5 h-3.5 w-3.5" /> Izolowany podgląd
            </Button>
            <Button type="button" size="sm" variant={showSource ? "default" : "outline"} onClick={() => setShowSource(true)}>
              <Code2 className="mr-1.5 h-3.5 w-3.5" /> Źródło HTML
            </Button>
          </div>
          <span className="flex items-center gap-1 text-xs text-muted-foreground">
            <ShieldAlert className="h-3.5 w-3.5" />
            Tryb piaskownicy: skrypty, formularze i zewnętrzne zasoby zablokowane
          </span>
        </div>
        <div className="min-h-0 flex-1">
          {showSource ? (
            <CodeViewer text={preview.text ?? ""} language="html" wrap={wrap} />
          ) : (
            <iframe
              title={`Izolowany podgląd ${preview.fileName}`}
              sandbox=""
              srcDoc={preview.sanitizedHtml ?? ""}
              className="h-full w-full rounded-md border bg-white"
              data-testid="preview-html-iframe"
            />
          )}
        </div>
      </div>
    );
  }

  if (preview.renderer === "spreadsheet" && preview.sheets && preview.sheets.length > 0) {
    const sheet = preview.sheets[Math.min(activeSheet, preview.sheets.length - 1)]!;
    const maxColCount = sheet.rows.reduce((m, r) => Math.max(m, r.length), 0);
    return (
      <div className="flex h-full flex-col gap-2" data-testid="preview-spreadsheet-viewer">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1" role="tablist">
            {preview.sheets.map((s, idx) => (
              <Button
                key={`${s.name}-${idx}`}
                type="button"
                size="sm"
                variant={idx === activeSheet ? "default" : "outline"}
                onClick={() => setActiveSheet(idx)}
                data-testid={`preview-sheet-tab-${idx}`}
              >
                {s.name}
              </Button>
            ))}
          </div>
          <span className="text-xs text-muted-foreground">
            {sheet.rows.length} z {sheet.totalRows} wierszy · Formuły i makra nie są wykonywane
          </span>
        </div>
        <div className="min-h-0 flex-1 overflow-auto rounded-md border">
          <table className="w-full border-collapse text-xs">
            <thead className="sticky top-0 bg-muted">
              <tr>
                <th className="border-b border-r px-2 py-1 text-right text-[10px] text-muted-foreground w-10">#</th>
                {Array.from({ length: maxColCount }, (_, ci) => (
                  <th key={ci} className="border-b border-r px-2.5 py-1 text-left font-medium whitespace-nowrap">
                    {sheet.rows[0]?.[ci] ?? `Kol ${ci + 1}`}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y">
              {sheet.rows.slice(1).map((row, ri) => (
                <tr key={ri} className="hover:bg-muted/40">
                  <td className="border-r px-2 py-1 text-right text-[10px] text-muted-foreground tabular-nums">
                    {ri + 2}
                  </td>
                  {Array.from({ length: maxColCount }, (_, ci) => (
                    <td key={ci} className="border-r px-2.5 py-1 whitespace-pre-wrap max-w-xs break-words">
                      {row[ci] ?? ""}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  if (preview.renderer === "document" && preview.blocks) {
    return (
      <div
        className="h-full overflow-auto rounded-md border bg-background p-6 space-y-3 text-sm leading-relaxed"
        data-testid="preview-document-viewer"
      >
        {preview.blocks.length === 0 ? (
          <p className="text-muted-foreground">Dokument nie zawiera wyodrębnialnego tekstu.</p>
        ) : (
          preview.blocks.map((block, idx) => {
            if (block.type === "heading") {
              return (
                <h3 key={idx} className={block.level === 1 ? "text-xl font-bold" : "text-base font-semibold"}>
                  {block.text}
                </h3>
              );
            }
            if (block.type === "list_item") {
              return (
                <div key={idx} className="flex gap-2 pl-3">
                  <span className="text-muted-foreground">•</span>
                  <span>{block.text}</span>
                </div>
              );
            }
            if (block.type === "table" && block.rows) {
              return (
                <div key={idx} className="overflow-auto rounded border">
                  <table className="w-full text-xs">
                    <tbody className="divide-y">
                      {block.rows.map((r, ri) => (
                        <tr key={ri}>
                          {r.map((cell, ci) => (
                            <td key={ci} className="border-r px-2.5 py-1.5 last:border-r-0">
                              {cell}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              );
            }
            return <p key={idx}>{block.text}</p>;
          })
        )}
      </div>
    );
  }

  if (preview.renderer === "slides" && preview.slides && preview.slides.length > 0) {
    const slide = preview.slides[Math.min(activeSlide, preview.slides.length - 1)]!;
    return (
      <div className="flex h-full flex-col gap-3" data-testid="preview-slides-viewer">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={activeSlide <= 0}
              onClick={() => setActiveSlide((s) => Math.max(0, s - 1))}
            >
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <span className="text-xs font-medium tabular-nums">
              Slajd {activeSlide + 1} z {preview.slides.length}
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={activeSlide >= preview.slides.length - 1}
              onClick={() => setActiveSlide((s) => Math.min(preview.slides!.length - 1, s + 1))}
            >
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>
          <div className="flex flex-wrap gap-1">
            {preview.slides.map((s, idx) => (
              <Button
                key={s.index}
                type="button"
                size="sm"
                variant={idx === activeSlide ? "default" : "outline"}
                className="h-7 px-2 text-xs tabular-nums"
                onClick={() => setActiveSlide(idx)}
              >
                {idx + 1}
              </Button>
            ))}
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-auto rounded-lg border bg-card p-6 shadow-sm space-y-4">
          <h3 className="text-xl font-bold border-b pb-2">{slide.title}</h3>
          {slide.blocks.length === 0 ? (
            <p className="text-sm text-muted-foreground">Brak dodatkowej treści tekstowej na tym slajdzie.</p>
          ) : (
            <ul className="space-y-2 text-sm">
              {slide.blocks.map((b, bi) => (
                <li key={bi} className="flex gap-2">
                  <span className="text-primary">•</span>
                  <span>{b.text}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    );
  }

  if ((preview.renderer === "audio" || preview.renderer === "video") && preview.streamUrl) {
    return (
      <div
        className="flex h-full flex-col items-center justify-center gap-4 rounded-md border bg-muted/20 p-6"
        data-testid={`preview-${preview.renderer}-viewer`}
      >
        {mediaError ? (
          <div className="flex flex-col items-center gap-3 text-center max-w-md" data-testid="preview-codec-error">
            <AlertTriangle className="h-10 w-10 text-amber-600" />
            <h3 className="text-base font-semibold">Nieobsługiwany kodek w przeglądarce</h3>
            <p className="text-sm text-muted-foreground">{mediaError}</p>
            <Button type="button" onClick={onDownload} disabled={downloading}>
              {downloading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Download className="mr-2 h-4 w-4" />}
              Pobierz oryginał ({formatBytes(preview.size)})
            </Button>
          </div>
        ) : preview.renderer === "audio" ? (
          <audio
            controls
            preload="metadata"
            src={preview.streamUrl}
            className="w-full max-w-lg"
            onError={() =>
              setMediaError(
                `Twoja przeglądarka nie potrafi odtworzyć tego strumienia audio (${preview.verifiedContentType}). Pobierz oryginał, aby odtworzyć go w odtwarzaczu systemowym.`,
              )
            }
          />
        ) : (
          <video
            controls
            preload="metadata"
            src={preview.streamUrl}
            className="max-h-full max-w-full rounded-md bg-black"
            onError={() =>
              setMediaError(
                `Twoja przeglądarka nie obsługuje kodeka użytego w tym pliku wideo (${preview.verifiedContentType}). Pobierz oryginał, aby odtworzyć go lokalnie.`,
              )
            }
          />
        )}
        <p className="text-xs text-muted-foreground">
          Autoryzowane strumieniowanie zakresowe (HTTP Range) · {preview.verifiedContentType}
        </p>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
      <p className="text-sm text-muted-foreground">Podgląd niedostępny.</p>
      <Button type="button" onClick={onDownload} disabled={downloading}>
        <Download className="mr-2 h-4 w-4" /> Pobierz oryginał
      </Button>
    </div>
  );
}

export function DocumentPreviewModal({
  recordId,
  groups,
  activeVersion,
  onSelectVersion,
  onClose,
  onDownload,
  downloadingId,
  onOpenFormatMatrix,
  onExtractFields,
}: {
  recordId: number;
  groups: AttachmentGroup[];
  activeVersion: DocumentVersion | null;
  onSelectVersion: (version: DocumentVersion) => void;
  onClose: () => void;
  onDownload: (version: DocumentVersion) => void;
  downloadingId: string | null;
  onOpenFormatMatrix: () => void;
  onExtractFields?: () => void;
}) {
  const open = !!activeVersion;
  const activeGroupIndex = useMemo(
    () => (activeVersion ? groups.findIndex((g) => g.attachmentId === activeVersion.attachmentId) : -1),
    [activeVersion, groups],
  );
  const activeGroup = activeGroupIndex >= 0 ? groups[activeGroupIndex] : null;

  const previewQuery = useGetDocumentPreview(recordId, activeVersion?.id ?? "", {
    query: {
      enabled: open && recordId > 0 && !!activeVersion?.id,
      queryKey: getGetDocumentPreviewQueryKey(recordId, activeVersion?.id ?? ""),
      staleTime: 60_000,
      retry: false,
    },
  });

  const goPrevAttachment = () => {
    if (activeGroupIndex > 0) {
      onSelectVersion(groups[activeGroupIndex - 1]!.latest);
    }
  };
  const goNextAttachment = () => {
    if (activeGroupIndex >= 0 && activeGroupIndex < groups.length - 1) {
      onSelectVersion(groups[activeGroupIndex + 1]!.latest);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(isOpen) => { if (!isOpen) onClose(); }}>
      <DialogContent
        className="max-w-5xl w-[95vw] h-[88vh] flex flex-col gap-3 p-4 sm:p-6"
        data-testid="dialog-document-preview"
      >
        <DialogHeader className="space-y-2 pr-8">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <DialogTitle className="truncate text-base sm:text-lg" data-testid="preview-file-title">
              {activeVersion?.fileName ?? "Podgląd pliku"}
            </DialogTitle>
            <div className="flex flex-wrap items-center gap-1.5">
              {groups.length > 1 && (
                <div className="flex items-center gap-1">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={activeGroupIndex <= 0}
                    onClick={goPrevAttachment}
                    aria-label="Poprzedni załącznik"
                    data-testid="preview-prev-attachment"
                  >
                    <ChevronLeft className="h-4 w-4" />
                  </Button>
                  <span className="text-xs text-muted-foreground tabular-nums px-1">
                    {activeGroupIndex + 1} / {groups.length}
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={activeGroupIndex < 0 || activeGroupIndex >= groups.length - 1}
                    onClick={goNextAttachment}
                    aria-label="Następny załącznik"
                    data-testid="preview-next-attachment"
                  >
                    <ChevronRight className="h-4 w-4" />
                  </Button>
                </div>
              )}
              <Button type="button" size="sm" variant="ghost" onClick={onOpenFormatMatrix}>
                <Info className="mr-1.5 h-3.5 w-3.5" /> Formaty
              </Button>
              {activeVersion && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={downloadingId === activeVersion.id}
                  onClick={() => onDownload(activeVersion)}
                  data-testid="preview-header-download"
                >
                  {downloadingId === activeVersion.id ? (
                    <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Download className="mr-1.5 h-3.5 w-3.5" />
                  )}
                  Pobierz oryginał
                </Button>
              )}
              {activeVersion && onExtractFields && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={onExtractFields}
                  data-testid="preview-extract-fields"
                >
                  <Sparkles className="mr-1.5 h-3.5 w-3.5" /> Wyodrębnij pola
                </Button>
              )}
            </div>
          </div>

          {activeVersion && (
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <Badge variant="outline" className="text-[10px]">
                v{activeVersion.version}
              </Badge>
              {activeVersion.legacy && (
                <Badge variant="secondary" className="text-[10px]">
                  OCR
                </Badge>
              )}
              <span>{previewQuery.data?.verifiedContentType ?? activeVersion.contentType}</span>
              <span>·</span>
              <span className="tabular-nums">{formatBytes(activeVersion.size)}</span>
              {previewQuery.data && (
                <>
                  <span>·</span>
                  <Badge variant="secondary" className="text-[10px]">
                    {SUPPORT_LABELS[previewQuery.data.support]}
                  </Badge>
                </>
              )}
              {activeGroup && activeGroup.versions.length > 1 && (
                <div className="flex items-center gap-1 ml-auto" data-testid="preview-version-switcher">
                  <span>Wersje:</span>
                  {activeGroup.versions.map((v) => (
                    <Button
                      key={v.id}
                      type="button"
                      size="sm"
                      variant={v.id === activeVersion.id ? "default" : "outline"}
                      className="h-6 px-2 text-[11px]"
                      onClick={() => onSelectVersion(v)}
                      data-testid={`preview-select-version-${v.id}`}
                    >
                      v{v.version}
                    </Button>
                  ))}
                </div>
              )}
            </div>
          )}
        </DialogHeader>

        {previewQuery.data && previewQuery.data.warnings.length > 0 && (
          <div
            className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-900 dark:text-amber-200 space-y-0.5"
            data-testid="preview-warnings"
          >
            {previewQuery.data.warnings.map((w, i) => (
              <p key={i}>{w}</p>
            ))}
          </div>
        )}

        <div className="min-h-0 flex-1">
          {previewQuery.isLoading ? (
            <div className="flex h-full items-center justify-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-5 w-5 animate-spin" /> Przygotowywanie podglądu...
            </div>
          ) : previewQuery.isError ? (
            <div
              role="alert"
              className="flex h-full flex-col items-center justify-center gap-3 rounded-md border border-destructive/30 bg-destructive/5 p-6 text-center text-sm"
              data-testid="preview-error-state"
            >
              <AlertTriangle className="h-8 w-8 text-destructive" />
              <p className="font-medium text-destructive">
                Nie udało się wczytać podglądu pliku. Możesz nie mieć już dostępu lub plik został usunięty.
              </p>
              <div className="flex gap-2">
                <Button type="button" size="sm" variant="outline" onClick={() => void previewQuery.refetch()}>
                  Spróbuj ponownie
                </Button>
                {activeVersion && (
                  <Button type="button" size="sm" onClick={() => onDownload(activeVersion)}>
                    <Download className="mr-1.5 h-3.5 w-3.5" /> Pobierz oryginał
                  </Button>
                )}
              </div>
            </div>
          ) : previewQuery.data && activeVersion ? (
            <PreviewBody
              preview={previewQuery.data}
              onDownload={() => onDownload(activeVersion)}
              downloading={downloadingId === activeVersion.id}
            />
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}
