export type MarkdownInlineNode =
  | { type: "text"; value: string }
  | { type: "strong"; value: string }
  | { type: "em"; value: string }
  | { type: "code"; value: string }
  | { type: "link"; label: string; href: string }
  | { type: "blocked_image"; alt: string };

export type MarkdownBlockNode =
  | { type: "heading"; level: 1 | 2 | 3 | 4 | 5 | 6; inlines: MarkdownInlineNode[] }
  | { type: "paragraph"; inlines: MarkdownInlineNode[] }
  | { type: "blockquote"; inlines: MarkdownInlineNode[] }
  | { type: "code"; language: string; code: string }
  | { type: "list"; ordered: boolean; items: MarkdownInlineNode[][] }
  | { type: "table"; headers: string[]; rows: string[][] }
  | { type: "hr" };

export function isSafeHref(raw: string): boolean {
  const cleaned = raw.trim().toLowerCase().replace(/[\u0000-\u0020]+/g, "");
  return (
    cleaned.startsWith("https://") ||
    cleaned.startsWith("http://") ||
    cleaned.startsWith("mailto:") ||
    cleaned.startsWith("#")
  );
}

export function parseMarkdownInlines(text: string): MarkdownInlineNode[] {
  const nodes: MarkdownInlineNode[] = [];
  const re = /(!\[([^\]]*)\]\(([^)]+)\)|\[([^\]]+)\]\(([^)]+)\)|`([^`]+)`|\*\*([^*]+)\*\*|\*([^*]+)\*)/g;
  let last = 0;
  let m: RegExpExecArray | null;

  while ((m = re.exec(text)) !== null) {
    if (m.index > last) {
      nodes.push({ type: "text", value: text.slice(last, m.index) });
    }
    if (m[2] !== undefined && m[3] !== undefined) {
      // Never auto-load external images in private document preview
      nodes.push({ type: "blocked_image", alt: m[2] || "obraz zewnętrzny" });
    } else if (m[4] !== undefined && m[5] !== undefined) {
      const href = m[5].trim();
      if (isSafeHref(href)) {
        nodes.push({ type: "link", label: m[4], href });
      } else {
        nodes.push({ type: "text", value: m[4] });
      }
    } else if (m[6] !== undefined) {
      nodes.push({ type: "code", value: m[6] });
    } else if (m[7] !== undefined) {
      nodes.push({ type: "strong", value: m[7] });
    } else if (m[8] !== undefined) {
      nodes.push({ type: "em", value: m[8] });
    }
    last = m.index + m[0]!.length;
  }

  if (last < text.length) {
    nodes.push({ type: "text", value: text.slice(last) });
  }
  return nodes;
}

export function parseMarkdown(source: string): MarkdownBlockNode[] {
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  const blocks: MarkdownBlockNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code block
    const fence = /^```([a-zA-Z0-9_-]*)\s*$/.exec(trimmed);
    if (fence) {
      const lang = fence[1] || "text";
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i]!.trim())) {
        codeLines.push(lines[i]!);
        i++;
      }
      if (i < lines.length) i++;
      blocks.push({ type: "code", language: lang, code: codeLines.join("\n") });
      continue;
    }

    // Horizontal rule
    if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push({ type: "hr" });
      i++;
      continue;
    }

    // Heading
    const heading = /^(#{1,6})\s+(.+)$/.exec(trimmed);
    if (heading) {
      const level = Math.min(6, heading[1]!.length) as 1 | 2 | 3 | 4 | 5 | 6;
      blocks.push({ type: "heading", level, inlines: parseMarkdownInlines(heading[2]!.trim()) });
      i++;
      continue;
    }

    // Blockquote
    if (trimmed.startsWith(">")) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i]!.trim().startsWith(">")) {
        quoteLines.push(lines[i]!.trim().replace(/^>\s?/, ""));
        i++;
      }
      blocks.push({ type: "blockquote", inlines: parseMarkdownInlines(quoteLines.join(" ")) });
      continue;
    }

    // Table
    if (
      trimmed.includes("|") &&
      i + 1 < lines.length &&
      /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(lines[i + 1]!)
    ) {
      const splitCells = (row: string) =>
        row
          .trim()
          .replace(/^\|/, "")
          .replace(/\|$/, "")
          .split("|")
          .map((c) => c.trim());
      const headers = splitCells(trimmed);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i]!.includes("|") && lines[i]!.trim()) {
        rows.push(splitCells(lines[i]!));
        i++;
      }
      blocks.push({ type: "table", headers, rows });
      continue;
    }

    // Unordered or ordered list
    const ulMatch = /^\s*[-*+]\s+(.+)$/.exec(line);
    const olMatch = /^\s*\d+\.\s+(.+)$/.exec(line);
    if (ulMatch || olMatch) {
      const ordered = Boolean(olMatch);
      const items: MarkdownInlineNode[][] = [];
      const itemRe = ordered ? /^\s*\d+\.\s+(.+)$/ : /^\s*[-*+]\s+(.+)$/;
      while (i < lines.length) {
        const m = itemRe.exec(lines[i]!);
        if (!m) break;
        items.push(parseMarkdownInlines(m[1]!));
        i++;
      }
      blocks.push({ type: "list", ordered, items });
      continue;
    }

    // Paragraph
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i]!.trim() &&
      !/^(?:#{1,6}\s|```|>|\s*[-*+]\s|\s*\d+\.\s|(?:-{3,}|\*{3,}|_{3,})$)/.test(lines[i]!.trim())
    ) {
      paraLines.push(lines[i]!.trim());
      i++;
    }
    blocks.push({ type: "paragraph", inlines: parseMarkdownInlines(paraLines.join(" ")) });
  }

  return blocks;
}
