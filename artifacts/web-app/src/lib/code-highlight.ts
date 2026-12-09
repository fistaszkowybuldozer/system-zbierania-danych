export type CodeTokenKind =
  | "plain"
  | "keyword"
  | "string"
  | "number"
  | "comment"
  | "key"
  | "tag"
  | "boolean";

export interface CodeToken {
  kind: CodeTokenKind;
  value: string;
}

const KEYWORDS_BY_LANG: Record<string, Set<string>> = {
  javascript: new Set([
    "async", "await", "break", "case", "catch", "class", "const", "continue", "default",
    "delete", "do", "else", "export", "extends", "finally", "for", "from", "function",
    "if", "import", "in", "instanceof", "let", "new", "of", "return", "static", "switch",
    "this", "throw", "try", "typeof", "var", "void", "while", "yield",
  ]),
  typescript: new Set([
    "as", "async", "await", "break", "case", "catch", "class", "const", "continue", "default",
    "delete", "do", "else", "enum", "export", "extends", "finally", "for", "from", "function",
    "if", "implements", "import", "in", "instanceof", "interface", "keyof", "let", "new", "of",
    "private", "protected", "public", "readonly", "return", "static", "switch", "this", "throw",
    "try", "type", "typeof", "var", "void", "while", "yield",
  ]),
  python: new Set([
    "and", "as", "assert", "async", "await", "break", "class", "continue", "def", "del",
    "elif", "else", "except", "finally", "for", "from", "global", "if", "import", "in",
    "is", "lambda", "nonlocal", "not", "or", "pass", "raise", "return", "try", "while", "with", "yield",
  ]),
  sql: new Set([
    "select", "from", "where", "join", "inner", "left", "right", "outer", "on", "group", "by",
    "order", "asc", "desc", "limit", "offset", "insert", "into", "values", "update", "set",
    "delete", "create", "table", "alter", "drop", "index", "and", "or", "not", "in", "is",
    "null", "as", "distinct", "having", "union", "all", "case", "when", "then", "else", "end",
  ]),
  bash: new Set([
    "if", "then", "else", "elif", "fi", "for", "in", "do", "done", "while", "case", "esac",
    "function", "return", "export", "local", "exit", "echo", "set", "unset",
  ]),
  go: new Set([
    "break", "case", "chan", "const", "continue", "default", "defer", "else", "fallthrough",
    "for", "func", "go", "goto", "if", "import", "interface", "map", "package", "range",
    "return", "select", "struct", "switch", "type", "var",
  ]),
  rust: new Set([
    "as", "async", "await", "break", "const", "continue", "crate", "else", "enum", "extern",
    "fn", "for", "if", "impl", "in", "let", "loop", "match", "mod", "move", "mut", "pub",
    "ref", "return", "self", "Self", "static", "struct", "super", "trait", "type", "unsafe", "use", "where", "while",
  ]),
  java: new Set([
    "abstract", "boolean", "break", "byte", "case", "catch", "char", "class", "continue",
    "default", "do", "double", "else", "enum", "extends", "final", "finally", "float", "for",
    "if", "implements", "import", "instanceof", "int", "interface", "long", "new", "package",
    "private", "protected", "public", "return", "short", "static", "super", "switch", "this",
    "throw", "throws", "try", "void", "while",
  ]),
  c: new Set([
    "auto", "break", "case", "char", "const", "continue", "default", "do", "double", "else",
    "enum", "extern", "float", "for", "goto", "if", "inline", "int", "long", "register",
    "return", "short", "signed", "sizeof", "static", "struct", "switch", "typedef", "union",
    "unsigned", "void", "volatile", "while", "class", "namespace", "template", "typename", "using",
  ]),
};

const BOOLEANS = new Set(["true", "false", "null", "undefined", "None", "True", "False", "nil"]);

export function tokenizeCodeLine(line: string, language: string): CodeToken[] {
  const lang = language.toLowerCase();
  if (!line) return [{ kind: "plain", value: "" }];

  if (lang === "xml" || lang === "html") {
    const tokens: CodeToken[] = [];
    const re = /(<!--[\s\S]*?-->|<\/?[a-zA-Z0-9:_-]+|\/?>|\s+[a-zA-Z0-9:_-]+(?==)|"(?:\\.|[^"])*"|'(?:\\.|[^'])*')/g;
    let last = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(line)) !== null) {
      if (m.index > last) tokens.push({ kind: "plain", value: line.slice(last, m.index) });
      const tok = m[0]!;
      if (tok.startsWith("<!--")) tokens.push({ kind: "comment", value: tok });
      else if (tok.startsWith("<") || tok === ">" || tok === "/>") tokens.push({ kind: "tag", value: tok });
      else if (tok.startsWith('"') || tok.startsWith("'")) tokens.push({ kind: "string", value: tok });
      else tokens.push({ kind: "key", value: tok });
      last = m.index + tok.length;
    }
    if (last < line.length) tokens.push({ kind: "plain", value: line.slice(last) });
    return tokens;
  }

  if (lang === "yaml") {
    const commentIdx = line.search(/(?:^|\s)#/);
    const codePart = commentIdx >= 0 ? line.slice(0, commentIdx) : line;
    const commentPart = commentIdx >= 0 ? line.slice(commentIdx) : "";
    const tokens: CodeToken[] = [];
    const keyMatch = /^(\s*-?\s*)([A-Za-z0-9_.-]+)(\s*:)(.*)$/.exec(codePart);
    if (keyMatch) {
      if (keyMatch[1]) tokens.push({ kind: "plain", value: keyMatch[1] });
      tokens.push({ kind: "key", value: keyMatch[2]! });
      tokens.push({ kind: "plain", value: keyMatch[3]! });
      const rest = keyMatch[4] ?? "";
      const trimmed = rest.trim();
      if (trimmed) {
        if (/^["'].*["']$/.test(trimmed)) tokens.push({ kind: "string", value: rest });
        else if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) tokens.push({ kind: "number", value: rest });
        else if (BOOLEANS.has(trimmed)) tokens.push({ kind: "boolean", value: rest });
        else tokens.push({ kind: "plain", value: rest });
      }
    } else if (codePart) {
      tokens.push({ kind: "plain", value: codePart });
    }
    if (commentPart) tokens.push({ kind: "comment", value: commentPart });
    return tokens.length ? tokens : [{ kind: "plain", value: line }];
  }

  const tokens: CodeToken[] = [];
  const keywords = KEYWORDS_BY_LANG[lang];
  const isHashComment = lang === "python" || lang === "bash";
  const isSql = lang === "sql";

  const re = isHashComment
    ? /(#.*$|"(?:\\.|[^"])*"|'(?:\\.|[^'])*'|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b)/g
    : isSql
      ? /(--.*$|'(?:''|[^'])*'|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b)/g
      : /(\/\/.*$|\/\*[\s\S]*?\*\/|"(?:\\.|[^"])*"\s*(?=:)|"(?:\\.|[^"])*"|'(?:\\.|[^'])*'|`(?:\\.|[^`])*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b)/g;

  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(line)) !== null) {
    if (m.index > last) tokens.push({ kind: "plain", value: line.slice(last, m.index) });
    const tok = m[0]!;
    if (
      tok.startsWith("//") ||
      tok.startsWith("/*") ||
      (isHashComment && tok.startsWith("#")) ||
      (isSql && tok.startsWith("--"))
    ) {
      tokens.push({ kind: "comment", value: tok });
    } else if (tok.startsWith('"') || tok.startsWith("'") || tok.startsWith("`")) {
      const isJsonKey = lang === "json" && line[m.index + tok.length] === ":";
      tokens.push({ kind: isJsonKey ? "key" : "string", value: tok });
    } else if (/^\d/.test(tok)) {
      tokens.push({ kind: "number", value: tok });
    } else if (BOOLEANS.has(tok)) {
      tokens.push({ kind: "boolean", value: tok });
    } else if (keywords && (keywords.has(tok) || (isSql && keywords.has(tok.toLowerCase())))) {
      tokens.push({ kind: "keyword", value: tok });
    } else {
      tokens.push({ kind: "plain", value: tok });
    }
    last = m.index + tok.length;
  }
  if (last < line.length) tokens.push({ kind: "plain", value: line.slice(last) });
  return tokens;
}
