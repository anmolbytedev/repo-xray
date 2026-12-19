import type { ParsedImport, SupportedLanguage } from './types';

const JS_EXTENSIONS = ['.js', '.jsx', '.mjs', '.cjs'];
const TS_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts'];

export function detectLanguage(filePath: string): SupportedLanguage | null {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.py')) return 'python';
  if (TS_EXTENSIONS.some((ext) => lower.endsWith(ext))) return 'typescript';
  if (JS_EXTENSIONS.some((ext) => lower.endsWith(ext))) return 'javascript';
  return null;
}

export interface RawParseResult {
  totalLines: number;
  loc: number;
  functions: number;
  classes: number;
  complexity: number;
  imports: ParsedImport[];
  parseNote: string | null;
}

/**
 * Strips comments from JS/TS source while keeping line numbers intact and
 * preserving string literal contents (so URLs like "https://..." are not treated as comments).
 */
function stripJsCommentsPreserveLines(source: string): { codeOnly: string; strippedStrings: string } {
  const len = source.length;
  let codeOut = '';
  let noStringsOut = '';
  let i = 0;

  while (i < len) {
    const ch = source[i];
    const next = source[i + 1];

    // Single-line comment
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < len && source[i] !== '\n') {
        i += 1;
      }
      continue;
    }

    // Block comment
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < len && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') {
          codeOut += '\n';
          noStringsOut += '\n';
        }
        i += 1;
      }
      i += 2;
      continue;
    }

    // String literal or template literal
    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch;
      codeOut += ch;
      noStringsOut += ch;
      i += 1;
      while (i < len) {
        const sc = source[i];
        if (sc === '\\') {
          const escaped = source[i + 1] ?? '';
          codeOut += sc + escaped;
          if (escaped === '\n') noStringsOut += '\n';
          i += 2;
          continue;
        }
        if (sc === quote) {
          codeOut += sc;
          noStringsOut += sc;
          i += 1;
          break;
        }
        codeOut += sc;
        if (sc === '\n') noStringsOut += '\n';
        i += 1;
      }
      continue;
    }

    codeOut += ch;
    noStringsOut += ch;
    i += 1;
  }

  return { codeOnly: codeOut, strippedStrings: noStringsOut };
}

/**
 * Strips Python comments and string contents while keeping line numbers intact.
 */
function stripPythonCommentsPreserveLines(source: string): {
  codeOnly: string;
  strippedStrings: string;
} {
  const len = source.length;
  let codeOut = '';
  let noStringsOut = '';
  let i = 0;

  while (i < len) {
    const ch = source[i];

    // Comment
    if (ch === '#') {
      i += 1;
      while (i < len && source[i] !== '\n') {
        i += 1;
      }
      continue;
    }

    // Triple-quoted string
    if (
      (ch === '"' && source[i + 1] === '"' && source[i + 2] === '"') ||
      (ch === "'" && source[i + 1] === "'" && source[i + 2] === "'")
    ) {
      const quote = ch.repeat(3);
      codeOut += quote;
      noStringsOut += '""';
      i += 3;
      while (i < len && source.slice(i, i + 3) !== quote) {
        if (source[i] === '\\' && i + 1 < len) {
          codeOut += source[i] + source[i + 1];
          if (source[i + 1] === '\n') noStringsOut += '\n';
          i += 2;
          continue;
        }
        codeOut += source[i];
        if (source[i] === '\n') noStringsOut += '\n';
        i += 1;
      }
      if (i < len) {
        codeOut += quote;
        i += 3;
      }
      continue;
    }

    // Single or double quoted string
    if (ch === '"' || ch === "'") {
      const quote = ch;
      codeOut += ch;
      noStringsOut += ch;
      i += 1;
      while (i < len) {
        const sc = source[i];
        if (sc === '\\') {
          const escaped = source[i + 1] ?? '';
          codeOut += sc + escaped;
          if (escaped === '\n') noStringsOut += '\n';
          i += 2;
          continue;
        }
        if (sc === quote) {
          codeOut += sc;
          noStringsOut += sc;
          i += 1;
          break;
        }
        if (sc === '\n') {
          // Unterminated single-line Python string: bail out of string mode safely
          codeOut += sc;
          noStringsOut += sc;
          i += 1;
          break;
        }
        codeOut += sc;
        i += 1;
      }
      continue;
    }

    codeOut += ch;
    noStringsOut += ch;
    i += 1;
  }

  return { codeOnly: codeOut, strippedStrings: noStringsOut };
}

function lineNumberAt(text: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i += 1) {
    if (text[i] === '\n') line += 1;
  }
  return line;
}

function countMatches(text: string, pattern: RegExp): number {
  const matches = text.match(pattern);
  return matches ? matches.length : 0;
}

function countLoc(codeOnly: string): { totalLines: number; loc: number } {
  if (codeOnly.length === 0) return { totalLines: 0, loc: 0 };
  const lines = codeOnly.split(/\r?\n/);
  let loc = 0;
  for (const line of lines) {
    if (line.trim().length > 0) loc += 1;
  }
  return { totalLines: lines.length, loc };
}

function parseJsTs(content: string): RawParseResult {
  const { codeOnly, strippedStrings } = stripJsCommentsPreserveLines(content);
  const { totalLines, loc } = countLoc(codeOnly);
  const imports: ParsedImport[] = [];
  const seen = new Set<string>();

  const pushImport = (specifier: string, kind: ParsedImport['kind'], index: number): void => {
    const clean = specifier.trim();
    if (!clean) return;
    const key = `${kind}:${clean}`;
    if (seen.has(key)) return;
    seen.add(key);
    imports.push({ specifier: clean, kind, line: lineNumberAt(codeOnly, index) });
  };

  // Side-effect imports: import './styles.css';
  const sideEffectRe = /(?:^|[;\n}])\s*import\s+['"]([^'"\n]+)['"]/g;
  let match: RegExpExecArray | null;
  while ((match = sideEffectRe.exec(codeOnly)) !== null) {
    pushImport(match[1] ?? '', 'side-effect', match.index);
  }

  // Static import-from (including multiline imports, type imports, default + named)
  const importFromRe =
    /(?:^|[;\n}])\s*import\s+(?:type\s+)?(?:[^;'"`]+?)\s+from\s+['"]([^'"\n]+)['"]/g;
  while ((match = importFromRe.exec(codeOnly)) !== null) {
    pushImport(match[1] ?? '', 'static', match.index);
  }

  // Export-from (named and star re-exports)
  const exportFromRe =
    /(?:^|[;\n}])\s*export\s+(?:type\s+)?(?:\*(?:\s+as\s+[A-Za-z0-9_$]+)?|\{[^}]*\})\s+from\s+['"]([^'"\n]+)['"]/g;
  while ((match = exportFromRe.exec(codeOnly)) !== null) {
    pushImport(match[1] ?? '', 're-export', match.index);
  }

  // CommonJS require(...)
  const requireRe = /(?:^|[^\w$.])require\s*\(\s*['"]([^'"\n]+)['"]\s*\)/g;
  while ((match = requireRe.exec(codeOnly)) !== null) {
    pushImport(match[1] ?? '', 'require', match.index);
  }

  // Dynamic import(...)
  const dynamicRe = /(?:^|[^\w$.])import\s*\(\s*['"]([^'"\n]+)['"]\s*\)/g;
  while ((match = dynamicRe.exec(codeOnly)) !== null) {
    pushImport(match[1] ?? '', 'dynamic', match.index);
  }

  // Metrics on comment- and string-stripped code
  const namedFunctions = countMatches(
    strippedStrings,
    /\bfunction\s*\*?\s*[A-Za-z0-9_$]*\s*\(/g
  );
  const arrowFunctions = countMatches(
    strippedStrings,
    /(?:=>)/g
  );
  const controlKeywords = new Set([
    'if',
    'for',
    'while',
    'switch',
    'catch',
    'with',
    'function',
    'return',
    'else',
  ]);
  const methodRe =
    /^\s*(?:(?:public|private|protected|static|async|get|set|readonly|override)\s+)*\*?\s*([A-Za-z_$][A-Za-z0-9_$]*)\s*\([^)]*\)\s*(?::\s*[^\{;\n]+)?\{/gm;
  let methodCount = 0;
  while ((match = methodRe.exec(strippedStrings)) !== null) {
    const name = match[1] ?? '';
    if (!controlKeywords.has(name)) {
      methodCount += 1;
    }
  }
  const functions = namedFunctions + arrowFunctions + methodCount;
  const classes = countMatches(strippedStrings, /\bclass\s+[A-Za-z_$][A-Za-z0-9_$]*/g);

  // Branch complexity: if / for / while / case / catch / && / || / ternary ? : / ??
  const branchKeywords = countMatches(
    strippedStrings,
    /\b(?:if|for|while|case|catch)\b/g
  );
  const logicalOps = countMatches(strippedStrings, /&&|\|\||\?\?/g);
  // Ternary `?` excluding optional chaining `?.`, nullish coalescing `??`, and TS optional params/props `?:` or `? )`
  const ternaries = countMatches(
    strippedStrings,
    /[^\s?.]\s*\?\s*(?![?.:)=,;\]}])/g
  );
  const complexity = branchKeywords + logicalOps + ternaries;

  // Detect grossly unbalanced braces as a parse warning note (never throw)
  const openBraces = countMatches(strippedStrings, /\{/g);
  const closeBraces = countMatches(strippedStrings, /\}/g);
  const parseNote =
    Math.abs(openBraces - closeBraces) > 2
      ? `Unbalanced braces detected (${openBraces} open, ${closeBraces} close); metrics are best-effort.`
      : null;

  return { totalLines, loc, functions, classes, complexity, imports, parseNote };
}

function parsePython(content: string): RawParseResult {
  const { codeOnly, strippedStrings } = stripPythonCommentsPreserveLines(content);
  const { totalLines, loc } = countLoc(codeOnly);
  const imports: ParsedImport[] = [];
  const seen = new Set<string>();

  const pushImport = (specifier: string, kind: ParsedImport['kind'], index: number): void => {
    const clean = specifier.trim();
    if (!clean) return;
    const key = `${kind}:${clean}`;
    if (seen.has(key)) return;
    seen.add(key);
    imports.push({ specifier: clean, kind, line: lineNumberAt(codeOnly, index) });
  };

  // Run Python import extraction on strippedStrings so imports inside triple-quoted docstrings are ignored
  const fromImportRe = /^[ \t]*from[ \t]+(\.*[\w.]*)[ \t]+import[ \t]+(\([^)]*\)|[^\n]+)/gm;
  let match: RegExpExecArray | null;
  while ((match = fromImportRe.exec(strippedStrings)) !== null) {
    const modulePart = (match[1] ?? '').trim();
    const namesPart = (match[2] ?? '').replace(/[()]/g, '');

    if (!modulePart) continue;

    // For relative "from . import foo, bar" we emit ".foo", ".bar" so resolver can target sibling files too
    if (/^\.+$/.test(modulePart)) {
      const names = namesPart
        .split(',')
        .map((n) => n.trim().split(/\s+as\s+/)[0]?.trim() ?? '')
        .filter((n) => n && n !== '*');
      if (names.length === 0) {
        pushImport(modulePart, 'python-from', match.index);
      } else {
        for (const name of names) {
          pushImport(`${modulePart}${name}`, 'python-from', match.index);
        }
      }
    } else {
      pushImport(modulePart, 'python-from', match.index);
    }
  }

  // Plain "import pkg, pkg2 as alias"
  const plainImportRe = /^[ \t]*import[ \t]+([^\n]+)/gm;
  while ((match = plainImportRe.exec(strippedStrings)) !== null) {
    const listPart = match[1] ?? '';
    const items = listPart.split(',');
    for (const item of items) {
      const mod = item.trim().split(/\s+as\s+/)[0]?.trim() ?? '';
      if (mod && /^[A-Za-z_][\w.]*$/.test(mod)) {
        pushImport(mod, 'python-import', match.index);
      }
    }
  }

  const functions = countMatches(strippedStrings, /^[ \t]*(?:async[ \t]+)?def[ \t]+[A-Za-z_]\w*/gm);
  const classes = countMatches(strippedStrings, /^[ \t]*class[ \t]+[A-Za-z_]\w*/gm);

  // Branch complexity: if / elif / for / while / except / case / and / or
  const complexity = countMatches(
    strippedStrings,
    /\b(?:if|elif|for|while|except|case|and|or)\b/g
  );

  const openParens = countMatches(strippedStrings, /\(/g);
  const closeParens = countMatches(strippedStrings, /\)/g);
  const parseNote =
    Math.abs(openParens - closeParens) > 2
      ? `Unbalanced parentheses detected (${openParens} open, ${closeParens} close); metrics are best-effort.`
      : null;

  return { totalLines, loc, functions, classes, complexity, imports, parseNote };
}

export function parseSourceFile(
  filePath: string,
  content: string,
  language: SupportedLanguage
): RawParseResult {
  try {
    // Guard against binary null-bytes sneaking in with a code extension
    if (content.includes('\0')) {
      return {
        totalLines: 0,
        loc: 0,
        functions: 0,
        classes: 0,
        complexity: 0,
        imports: [],
        parseNote: `Skipped parsing ${filePath}: binary content detected.`,
      };
    }

    if (language === 'python') {
      return parsePython(content);
    }
    return parseJsTs(content);
  } catch (err) {
    const detail = err instanceof Error ? err.message : 'Unexpected parse error';
    return {
      totalLines: 0,
      loc: 0,
      functions: 0,
      classes: 0,
      complexity: 0,
      imports: [],
      parseNote: `Parse error skipped safely: ${detail}`,
    };
  }
}
