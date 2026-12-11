import { z } from "zod";
import type {
  DocumentAnalysisResult,
  DocumentAnalysisSourceSnapshot,
} from "@workspace/db/schema";

const citationSchema = z.object({
  sourceRecordId: z.number().int().positive(),
  quote: z.string().min(1).max(320),
}).strict();

const findingSchema = z.object({
  text: z.string().trim().min(1).max(1200),
  citations: z.array(citationSchema).min(1).max(5),
}).strict();

const providerResultSchema = z.object({
  answer: z.string().max(6000),
  facts: z.array(findingSchema).max(20),
  discrepancies: z.array(findingSchema).max(20),
  missingData: z.array(z.string().trim().min(1).max(600)).max(20),
}).strict();

export function normalizeCitationText(text: string) {
  return text.normalize("NFKC").replace(/\s+/gu, " ").trim();
}

export function validateDocumentAnalysisResult(
  raw: unknown,
  sources: DocumentAnalysisSourceSnapshot[],
): DocumentAnalysisResult {
  const parsed = providerResultSchema.parse(raw);
  const sourcesById = new Map(sources.map((source) => [source.recordId, source]));
  for (const finding of [...parsed.facts, ...parsed.discrepancies]) {
    const seen = new Set<number>();
    for (const citation of finding.citations) {
      const source = sourcesById.get(citation.sourceRecordId);
      if (!source || seen.has(citation.sourceRecordId)) {
        throw new Error("AI result cited a source outside the selected set");
      }
      seen.add(citation.sourceRecordId);
      if (!normalizeCitationText(source.text).includes(normalizeCitationText(citation.quote))) {
        throw new Error("AI result included a quotation that is not present in its source");
      }
    }
  }
  return parsed;
}

export function formatDocumentAnalysisResult(
  result: DocumentAnalysisResult,
  sources: Array<Pick<DocumentAnalysisSourceSnapshot, "recordId" | "title" | "recordVersion" | "documentVersion">>,
  maxChars = 49_000,
) {
  const truncationNotice = "\n\n[Wynik skrócono do limitu zapisu. Pełny wynik pozostaje dostępny w historii analizy.]";
  const sourceById = new Map(sources.map((source) => [source.recordId, source]));
  const citationText = (citation: DocumentAnalysisResult["facts"][number]["citations"][number]) => {
    const source = sourceById.get(citation.sourceRecordId);
    if (!source) return "";
    const version = source.documentVersion === null
      ? `wersja rekordu ${source.recordVersion}`
      : `wersja rekordu ${source.recordVersion}, dokumentu ${source.documentVersion}`;
    return ` [${source.title}, ${version}: „${citation.quote}”]`;
  };
  const findings = (label: string, entries: DocumentAnalysisResult["facts"]) =>
    entries.length ? [
      `## ${label}`,
      ...entries.map((entry) => `- ${entry.text}${entry.citations.map(citationText).join("")}`),
    ] : [];
  const lines = [
    "Wynik analizy AI — wymaga weryfikacji",
    "",
    "Źródła:",
    ...sources.map((source) =>
      `- ${source.title} (rekord v${source.recordVersion}${source.documentVersion === null ? "" : `, dokument v${source.documentVersion}`})`,
    ),
    "",
  ];
  let truncated = false;
  const append = (section: string[]) => {
    for (const line of section) {
      const addedLength = line.length + (lines.length ? 1 : 0);
      if (lines.join("\n").length + addedLength + truncationNotice.length > maxChars) {
        truncated = true;
        return false;
      }
      lines.push(line);
    }
    return true;
  };
  const sections = [
    ...findings("Fakty", result.facts),
    ...findings("Rozbieżności", result.discrepancies),
    ...(result.missingData.length ? ["## Brakujące dane", ...result.missingData.map((item) => `- ${item}`)] : []),
    ...(result.answer ? ["## Odpowiedź", result.answer] : []),
  ];
  if (!append(sections)) truncated = true;
  const content = lines.join("\n");
  return truncated ? `${content}${truncationNotice}`.slice(0, maxChars) : content;
}
