import type { ParsedImport, SupportedLanguage } from './types';

const JS_EXTENSIONS = ['.js', '.jsx', '.mjs', '.cjs'];
const TS_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts'];

export function detectLanguage(filePath: string): SupportedLanguage | null {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.py')) return 'python';
  if (lower.endsWith('.go')) return 'go';
  if (lower.endsWith('.java')) return 'java';
  if (lower.endsWith('.rs')) return 'rust';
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
  packageName?: string | null;
  hasEntrySignature?: boolean;
  hasExportedSymbols?: boolean;
  hasPublicClass?: boolean;
  declaredTypeNames?: string[];
  strippedCode?: string;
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

function stripGoCommentsPreserveLines(source: string): {
  codeOnly: string;
  strippedStrings: string;
} {
  const len = source.length;
  let codeOut = '';
  let noStringsOut = '';
  let i = 0;

  while (i < len) {
    const ch = source[i];
    const next = source[i + 1];

    if (ch === '/' && next === '/') {
      i += 2;
      while (i < len && source[i] !== '\n') {
        i += 1;
      }
      continue;
    }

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

    // Go raw string literal: multiline, no backslash escapes
    if (ch === '`') {
      i += 1;
      let rawBody = '';
      let hasNewline = false;
      let closed = false;
      while (i < len) {
        const sc = source[i]!;
        if (sc === '`') {
          closed = true;
          i += 1;
          break;
        }
        if (sc === '\n') hasNewline = true;
        rawBody += sc;
        i += 1;
      }
      const newlinesOnly = rawBody.replace(/[^\n]/g, '');
      codeOut += '`' + (hasNewline ? newlinesOnly : rawBody) + (closed ? '`' : '');
      noStringsOut += '`' + newlinesOnly + (closed ? '`' : '');
      continue;
    }

    // Go interpreted string or rune literal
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

function parseGo(content: string): RawParseResult {
  const { codeOnly, strippedStrings } = stripGoCommentsPreserveLines(content);
  const { totalLines, loc } = countLoc(codeOnly);
  const imports: ParsedImport[] = [];
  const seen = new Set<string>();

  const pushImport = (specifier: string, index: number): void => {
    const clean = specifier.trim();
    if (!clean) return;
    if (seen.has(clean)) return;
    seen.add(clean);
    imports.push({ specifier: clean, kind: 'go-import', line: lineNumberAt(codeOnly, index) });
  };

  const pkgMatch = strippedStrings.match(/^[ \t]*package[ \t]+([A-Za-z_]\w*)/m);
  const packageName = pkgMatch?.[1] ?? null;
  const hasEntrySignature = packageName === 'main';

  // Grouped import blocks: import ( ... )
  const groupRe = /(?:^|[;\n])[ \t]*import[ \t]*\(([\s\S]*?)\)/gm;
  let match: RegExpExecArray | null;
  while ((match = groupRe.exec(codeOnly)) !== null) {
    const block = match[1] ?? '';
    const blockStart = match.index;
    const itemRe = /^[ \t]*(?:[A-Za-z_.]\w*|\.)?[ \t]*(?:"([^"\n]+)"|`([^`\n]+)`)/gm;
    let itemMatch: RegExpExecArray | null;
    while ((itemMatch = itemRe.exec(block)) !== null) {
      const spec = itemMatch[1] ?? itemMatch[2] ?? '';
      pushImport(spec, blockStart + itemMatch.index);
    }
  }

  // Single-line imports: import "pkg" | import alias "pkg" | import _ "pkg" | import . "pkg"
  const singleRe = /^[ \t]*import[ \t]+(?:[A-Za-z_.]\w*|\.)?[ \t]*(?:"([^"\n]+)"|`([^`\n]+)`)/gm;
  while ((match = singleRe.exec(codeOnly)) !== null) {
    const spec = match[1] ?? match[2] ?? '';
    pushImport(spec, match.index);
  }

  const functions = countMatches(strippedStrings, /\bfunc\b/g);
  const classes = countMatches(
    strippedStrings,
    /\btype\s+[A-Za-z_]\w*\s+(?:struct|interface)\b/g
  );
  const branchKeywords = countMatches(
    strippedStrings,
    /\b(?:if|for|case|default)\b/g
  );
  const logicalOps = countMatches(strippedStrings, /&&|\|\|/g);
  const complexity = branchKeywords + logicalOps;

  const openBraces = countMatches(strippedStrings, /\{/g);
  const closeBraces = countMatches(strippedStrings, /\}/g);
  const parseNote =
    Math.abs(openBraces - closeBraces) > 2
      ? `Unbalanced braces detected (${openBraces} open, ${closeBraces} close); metrics are best-effort.`
      : null;

  let hasExportedSymbols =
    /^[ \t]*func[ \t]+(?:\([^)\n]*\)[ \t]*)?[A-Z]\w*[ \t]*[\[(]/m.test(strippedStrings) ||
    /^[ \t]*type[ \t]+[A-Z]\w*\b/m.test(strippedStrings) ||
    /^[ \t]*(?:var|const)[ \t]+[A-Z]\w*\b/m.test(strippedStrings);
  if (!hasExportedSymbols) {
    const varConstBlockRe = /^(?:var|const)[ \t]*\(([\s\S]*?)^\)/gm;
    while ((match = varConstBlockRe.exec(strippedStrings)) !== null) {
      if (/^[ \t]*[A-Z]\w*\b/m.test(match[1] ?? '')) {
        hasExportedSymbols = true;
        break;
      }
    }
  }

  return {
    totalLines,
    loc,
    functions,
    classes,
    complexity,
    imports,
    parseNote,
    packageName,
    hasEntrySignature,
    hasExportedSymbols,
  };
}

function stripJavaCommentsPreserveLines(source: string): {
  codeOnly: string;
  strippedStrings: string;
} {
  const len = source.length;
  let codeOut = '';
  let noStringsOut = '';
  let i = 0;

  while (i < len) {
    const ch = source[i];
    const next = source[i + 1];

    if (ch === '/' && next === '/') {
      i += 2;
      while (i < len && source[i] !== '\n') {
        i += 1;
      }
      continue;
    }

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

    // Java 15+ text blocks """..."""
    if (ch === '"' && source[i + 1] === '"' && source[i + 2] === '"') {
      codeOut += '"""';
      noStringsOut += '""';
      i += 3;
      while (i < len && source.slice(i, i + 3) !== '"""') {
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
        codeOut += '"""';
        i += 3;
      }
      continue;
    }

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

function parseJava(content: string): RawParseResult {
  const { codeOnly, strippedStrings } = stripJavaCommentsPreserveLines(content);
  const { totalLines, loc } = countLoc(codeOnly);
  const imports: ParsedImport[] = [];
  const seen = new Set<string>();

  const pkgMatch = strippedStrings.match(/^[ \t]*package[ \t]+([A-Za-z_][\w.]*)[ \t]*;/m);
  const packageName = pkgMatch?.[1] ?? null;

  const hasEntrySignature =
    /\b(?:public\s+static|static\s+public)\s+void\s+main\s*\(/.test(strippedStrings) ||
    /@SpringBootApplication\b/.test(strippedStrings);

  const importRe =
    /^[ \t]*import[ \t]+(?:static[ \t]+)?([A-Za-z_][\w$]*(?:\.[A-Za-z_][\w$]*)*(?:\.\*)?)[ \t]*;/gm;
  let match: RegExpExecArray | null;
  while ((match = importRe.exec(strippedStrings)) !== null) {
    const clean = (match[1] ?? '').trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    imports.push({
      specifier: clean,
      kind: 'java-import',
      line: lineNumberAt(codeOnly, match.index),
    });
  }

  const classes = countMatches(
    strippedStrings,
    /\b(?:class|interface|enum|record)\s+[A-Za-z_]\w*/g
  );

  const controlKeywords = new Set([
    'if',
    'for',
    'while',
    'switch',
    'catch',
    'synchronized',
    'assert',
    'return',
    'else',
  ]);
  const methodRe =
    /^[ \t]*(?:(?:public|private|protected|static|final|abstract|synchronized|native|default|strictfp)\s+)*(?:<[^>\n]+>\s+)?(?:[A-Za-z_][\w$.<>\[\],\s?]*\s+)?([A-Za-z_]\w*)\s*\([^;{}()\n]*\)\s*(?:throws\s+[^{;\n]+)?\{/gm;
  let functions = 0;
  while ((match = methodRe.exec(strippedStrings)) !== null) {
    const name = match[1] ?? '';
    if (!controlKeywords.has(name)) {
      functions += 1;
    }
  }

  const branchKeywords = countMatches(
    strippedStrings,
    /\b(?:if|for|while|case|catch)\b/g
  );
  const logicalOps = countMatches(strippedStrings, /&&|\|\|/g);
  const ternaries = countMatches(
    strippedStrings,
    /[A-Za-z0-9_)\]"']\s*\?\s*(?![>:),\]}])/g
  );
  const complexity = branchKeywords + logicalOps + ternaries;

  const openBraces = countMatches(strippedStrings, /\{/g);
  const closeBraces = countMatches(strippedStrings, /\}/g);
  const parseNote =
    Math.abs(openBraces - closeBraces) > 2
      ? `Unbalanced braces detected (${openBraces} open, ${closeBraces} close); metrics are best-effort.`
      : null;

  const hasPublicClass =
    /\bpublic\s+(?:(?:abstract|final|sealed|non-sealed|static)\s+)*(?:class|interface|enum|record|@interface)\s+[A-Za-z_]\w*/.test(
      strippedStrings
    );
  const declaredTypeSet = new Set<string>();
  const typeDeclRe = /\b(?:class|interface|enum|record)\s+([A-Za-z_]\w*)/g;
  while ((match = typeDeclRe.exec(strippedStrings)) !== null) {
    if (match[1]) declaredTypeSet.add(match[1]);
  }

  return {
    totalLines,
    loc,
    functions,
    classes,
    complexity,
    imports,
    parseNote,
    packageName,
    hasEntrySignature,
    hasPublicClass,
    declaredTypeNames: Array.from(declaredTypeSet),
    strippedCode: strippedStrings,
  };
}

function stripRustCommentsPreserveLines(source: string): {
  codeOnly: string;
  strippedStrings: string;
} {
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

    // Rust supports nested block comments /* /* ... */ */
    if (ch === '/' && next === '*') {
      let depth = 1;
      i += 2;
      while (i < len && depth > 0) {
        if (source[i] === '/' && source[i + 1] === '*') {
          depth += 1;
          i += 2;
          continue;
        }
        if (source[i] === '*' && source[i + 1] === '/') {
          depth -= 1;
          i += 2;
          continue;
        }
        if (source[i] === '\n') {
          codeOut += '\n';
          noStringsOut += '\n';
        }
        i += 1;
      }
      continue;
    }

    // Rust raw strings: r"...", r#"..."#, br#"..."#, cr#"..."# (not preceded by identifier char)
    const prev = i > 0 ? source[i - 1]! : '';
    const isWordBoundary = !/[A-Za-z0-9_]/.test(prev);
    let rawPrefixLen = 0;
    if (isWordBoundary && ch === 'r' && (next === '"' || next === '#')) {
      rawPrefixLen = 1;
    } else if (
      isWordBoundary &&
      (ch === 'b' || ch === 'c') &&
      next === 'r' &&
      (source[i + 2] === '"' || source[i + 2] === '#')
    ) {
      rawPrefixLen = 2;
    }

    if (rawPrefixLen > 0) {
      let hashCount = 0;
      let j = i + rawPrefixLen;
      while (j < len && source[j] === '#') {
        hashCount += 1;
        j += 1;
      }
      if (source[j] === '"') {
        const prefix = source.slice(i, j + 1);
        codeOut += prefix;
        noStringsOut += '""';
        i = j + 1;
        const closingSeq = '"' + '#'.repeat(hashCount);
        while (i < len && source.slice(i, i + closingSeq.length) !== closingSeq) {
          codeOut += source[i];
          if (source[i] === '\n') noStringsOut += '\n';
          i += 1;
        }
        if (i < len) {
          codeOut += closingSeq;
          i += closingSeq.length;
        }
        continue;
      }
    }

    // Double-quoted strings (including b"..." / c"...")
    if (ch === '"') {
      codeOut += '"';
      noStringsOut += '"';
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
        if (sc === '"') {
          codeOut += '"';
          noStringsOut += '"';
          i += 1;
          break;
        }
        codeOut += sc;
        if (sc === '\n') noStringsOut += '\n';
        i += 1;
      }
      continue;
    }

    // Char literals ('a', '\n', '\u{1F600}') without misreading Rust lifetimes ('a, 'static)
    if (ch === "'") {
      const charLit = source.slice(i, i + 16).match(/^'(?:\\(?:x[0-9a-fA-F]{2}|u\{[0-9a-fA-F_]+\}|.)|[^'\\\n\r])'/);
      if (charLit) {
        const raw = charLit[0];
        codeOut += raw;
        noStringsOut += "''";
        i += raw.length;
        continue;
      }
    }

    codeOut += ch;
    noStringsOut += ch;
    i += 1;
  }

  return { codeOnly: codeOut, strippedStrings: noStringsOut };
}

function splitTopLevelCommas(expr: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < expr.length; i += 1) {
    const ch = expr[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') depth = Math.max(0, depth - 1);
    else if (ch === ',' && depth === 0) {
      parts.push(expr.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(expr.slice(start));
  return parts;
}

export function expandRustUseTree(rawExpr: string, depth = 0): string[] {
  if (depth > 8) return [];
  const collapsed = rawExpr.replace(/\s+/g, ' ').trim().replace(/^::/, '');
  if (!collapsed || collapsed.length > 2000) return [];

  const braceStart = collapsed.indexOf('{');
  if (braceStart === -1) {
    const noAlias = collapsed.split(/\s+as\s+/)[0]?.trim() ?? '';
    return noAlias ? [noAlias.replace(/^::/, '')] : [];
  }

  // Find matching closing brace for the first `{`
  let braceDepth = 0;
  let braceEnd = -1;
  for (let i = braceStart; i < collapsed.length; i += 1) {
    if (collapsed[i] === '{') braceDepth += 1;
    else if (collapsed[i] === '}') {
      braceDepth -= 1;
      if (braceDepth === 0) {
        braceEnd = i;
        break;
      }
    }
  }
  if (braceEnd === -1) return [];

  // Handle top-level comma lists (rare outside braces, e.g. shouldn't happen in valid Rust)
  const prefix = collapsed.slice(0, braceStart).replace(/::\s*$/, '').trim();
  const inner = collapsed.slice(braceStart + 1, braceEnd);
  const items = splitTopLevelCommas(inner);
  const out: string[] = [];

  for (const item of items) {
    const trimmed = item.trim();
    if (!trimmed) continue;
    for (const sub of expandRustUseTree(trimmed, depth + 1)) {
      if (sub === 'self') {
        if (prefix) out.push(prefix);
      } else if (sub === '*') {
        if (prefix) out.push(`${prefix}::*`);
      } else if (prefix) {
        out.push(`${prefix}::${sub}`);
      } else {
        out.push(sub);
      }
    }
  }
  return out;
}

function parseRust(content: string): RawParseResult {
  const { codeOnly, strippedStrings } = stripRustCommentsPreserveLines(content);
  const { totalLines, loc } = countLoc(codeOnly);
  const imports: ParsedImport[] = [];
  const seen = new Set<string>();

  const pushImport = (specifier: string, kind: ParsedImport['kind'], index: number): void => {
    const clean = specifier.trim().replace(/^::/, '');
    if (!clean) return;
    const key = `${kind}:${clean}`;
    if (seen.has(key)) return;
    seen.add(key);
    imports.push({ specifier: clean, kind, line: lineNumberAt(codeOnly, index) });
  };

  // External file modules: `[pub[(...)]] mod foo;` (trailing semicolon excludes inline `mod foo { ... }`)
  const modRe = /^[ \t]*(?:pub(?:\s*\([^)]*\))?[ \t]+)?mod[ \t]+([A-Za-z_]\w*)[ \t]*;/gm;
  let match: RegExpExecArray | null;
  while ((match = modRe.exec(strippedStrings)) !== null) {
    pushImport(match[1] ?? '', 'rust-mod', match.index);
  }

  // Legacy 2015 `extern crate serde;`
  const externRe =
    /^[ \t]*(?:pub[ \t]+)?extern[ \t]+crate[ \t]+([A-Za-z_]\w*)(?:[ \t]+as[ \t]+[A-Za-z_]\w*)?[ \t]*;/gm;
  while ((match = externRe.exec(strippedStrings)) !== null) {
    const crateName = match[1] ?? '';
    if (crateName && crateName !== 'self') {
      pushImport(crateName, 'rust-use', match.index);
    }
  }

  // Use declarations: `[pub[(...)]] use ...;`
  const useRe = /^[ \t]*(?:(pub(?:\s*\([^)]*\))?)[ \t]+)?use[ \t]+([^;]+);/gm;
  while ((match = useRe.exec(strippedStrings)) !== null) {
    const visibility = (match[1] ?? '').trim();
    const expr = (match[2] ?? '').trim();
    // Skip accidental runaway matches across function bodies or macro interpolations (`#var`, `$crate`)
    if (expr.includes(' fn ') || expr.includes(';') || expr.includes('#')) continue;
    const kind: ParsedImport['kind'] = visibility.startsWith('pub') ? 're-export' : 'rust-use';
    const expanded = expandRustUseTree(expr);
    for (const item of expanded) {
      pushImport(item, kind, match.index);
    }
  }

  const functions = countMatches(strippedStrings, /\b(?:async\s+)?fn\s+[A-Za-z_]\w*/g);
  const classes = countMatches(strippedStrings, /\b(?:struct|enum|trait)\s+[A-Za-z_]\w*/g);
  const branchKeywords = countMatches(
    strippedStrings,
    /\b(?:if|for|while|loop|match)\b/g
  );
  const logicalOps = countMatches(strippedStrings, /&&|\|\||=>/g);
  const complexity = branchKeywords + logicalOps;

  const openBraces = countMatches(strippedStrings, /\{/g);
  const closeBraces = countMatches(strippedStrings, /\}/g);
  const parseNote =
    Math.abs(openBraces - closeBraces) > 2
      ? `Unbalanced braces detected (${openBraces} open, ${closeBraces} close); metrics are best-effort.`
      : null;

  const hasEntrySignature = /\bfn\s+main\s*\(/.test(strippedStrings);

  return {
    totalLines,
    loc,
    functions,
    classes,
    complexity,
    imports,
    parseNote,
    hasEntrySignature,
  };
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
    if (language === 'go') {
      return parseGo(content);
    }
    if (language === 'java') {
      return parseJava(content);
    }
    if (language === 'rust') {
      return parseRust(content);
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
