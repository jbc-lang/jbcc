// compiler.py lines 939-1271: the tokenizer (lex_line), jpp's angle
// bracket pairing, the preprocessor's regular expressions and the small
// helpers around them. Token (lines 939-944) lives in src/core.ts.

import { Diagnostic, Token } from './core.ts';
import { PyPath } from './path.ts';
import { isdigit, lstrip, strip } from './py.ts';
import {
  ASSIGNMENT_PREFIXES,
  BARE_ROUTINE_NAME,
  LOGICAL,
  NAME_PATTERN,
  PROGRAM_NAME,
  PY_SPACE_CLASS,
  PY_WORD_CLASS,
  PyMatch,
  PyPattern,
  QUOTED_ROUTINE_NAME,
  SOURCE_CONTINUATION,
  TOKEN,
} from './tables.ts';

// Not in py.ts: Python's len(s) and a string index as Python counts it, in
// code points. Columns are code point positions in the Python; the lexer
// indexes the line by UTF-16 unit and converts where a column is made.

/** len(s) for a str: code points, not UTF-16 units. */
function pyLen(s: string): number {
  return /[\ud800-\udfff]/.test(s) ? [...s].length : s.length;
}

/** The code point position of UTF-16 index i in s. */
function codePointIndex(s: string, i: number): number {
  return pyLen(s.slice(0, i));
}

// class Token(NamedTuple) (compiler.py:939-944) is in src/core.ts.

// compiler.py:947
export function* angle_tokens(words: Token[]): Generator<Token> {
  // jpp pairs angle brackets within an expression, excluding logical and
  // statement boundaries. Parenthesized expressions have their own pairs.
  const scopes: [number, boolean][][] = [[]];
  for (let i = 0; i < words.length; i++) {
    const token = words[i]!;
    const word = token.word;
    const prev = i ? words[i - 1]! : null;
    const following = i + 1 < words.length ? words[i + 1]! : null;
    const adjacent =
      following !== null &&
      token.line === following.line &&
      token.column + 1 === following.column;
    if (token.kind === 'routine_name') {
      continue;
    }
    if (word === '(' || word === '[') {
      scopes.push([]);
    } else if (word === ')' || word === ']') {
      if (scopes.length > 1) {
        scopes.pop();
      }
    } else if (word === 'THEN' || word === 'ELSE' || word === ';') {
      scopes[scopes.length - 1]!.length = 0;
    } else if (LOGICAL.has(word)) {
      scopes[scopes.length - 1]!.length = 0;
    } else if (word === '<' && prev) {
      if (
        ['name', 'system_name', 'number', 'string'].includes(prev.kind) ||
        [')', ']', '>'].includes(prev.word)
      ) {
        const tight =
          prev.line === token.line && prev.column + pyLen(prev.word) === token.column;
        if (!(adjacent && (following!.word === '=' || following!.word === '>'))) {
          scopes[scopes.length - 1]!.push([i, tight]);
        }
      }
    } else if (word === '>' && scopes[scopes.length - 1]!.length > 0 && prev!.word !== '<') {
      const [j, _tight] = scopes[scopes.length - 1]!.pop()!;
      // TAFC PB201214 reads a spaced A < B > C as the extraction A<B>
      // with C an implicit format, and A < B >= C as A<B> = C
      // (tests/tafc/comparison-chains.b); a logical operator, THEN,
      // ELSE or a bracket between them ends the pairing.
      words[j] = words[j]!.replace({ kind: 'array_open' });
      words[i] = token.replace({ kind: 'array_close' });
    }
  }
  let i = 0;
  while (i < words.length) {
    let token = words[i]!;
    i += 1;
    if (
      i < words.length &&
      token.kind === words[i]!.kind &&
      words[i]!.kind === 'symbol' &&
      token.line === words[i]!.line
    ) {
      const following = words[i]!;
      const pair = token.word + following.word;
      const adjacent = following.column === token.column + 1;
      // Form >= only after selector closers have been classified.
      if (pair === '>=' || (adjacent && (pair === '<=' || pair === '<>'))) {
        token = token.replace({ word: pair });
        i += 1;
      }
    }
    yield token;
  }
}

// compiler.py:1011
export function is_label(name: Token, colon: Token): boolean {
  return (
    name.kind === 'line_label' ||
    ((name.kind === 'name' || name.kind === 'number') &&
      !['CRT', 'DISPLAY', 'PRINT'].includes(name.word) &&
      colon.kind === 'symbol' &&
      colon.word === ':' &&
      colon.column === name.column + pyLen(name.word))
  );
}

// compiler.py:1021
export function routine_name_at(
  line: string,
  offset: number,
  n: number,
  path: PyPath,
  call: boolean,
): [Token | null, number] {
  const bare = BARE_ROUTINE_NAME.match(line, offset);
  if (!bare) {
    return [null, offset];
  }
  let name = bare.group(1)!;
  // Python's column is bare.start(1) + 1 counted in code points.
  const token = new Token(name, 'routine_name', n, codePointIndex(line, bare.start(1)) + 1, path);
  if (call && name[0] === '@') {
    return [null, offset];
  }
  if (call && "\"'\\".includes(name[0]!)) {
    const quoted = QUOTED_ROUTINE_NAME.match(line, offset);
    if (!quoted) {
      directive_error(token, 'unterminated quoted routine name');
    }
    name = quoted.group(1)!.slice(1, -1);
    if (!name) {
      directive_error(token, 'expected a subroutine name');
    }
    return [token.replace({ word: name }), quoted.end()];
  }
  let plain: PyMatch | null;
  if (
    name === '!' ||
    (!call && (plain = TOKEN.fullmatch(name)) && plain.lastgroup === 'name')
  ) {
    // Ordinary headers retain EQUATE expansion.
    return [null, offset];
  }
  return [token, bare.end()];
}

// compiler.py:1047
export function lex_line(
  line: string,
  n: number,
  path: PyPath,
  words: Token[],
  parentheses: number,
  { source_line = false }: { source_line?: boolean } = {},
): [number, boolean] {
  if (strip(line) === '//') {
    return [parentheses, false];
  }
  let continued = false;
  const first_on_line = words.length;
  let statement_start = 0;
  let offset = 0;
  const nul = line.indexOf('\0');
  while (offset < line.length) {
    // TOKEN matches every character but a newline; Python fails on the
    // None match the same way.
    const match = TOKEN.match(line, offset)!;
    offset = match.end();
    let word = match.group(0)!;
    if (match.lastgroup === 'space') {
      continue;
    }
    // TAFC PB201214 takes // outside a string as a comment to the end of
    // the line, anywhere on it: Y = 6 // 3 assigns 6
    // (tests/tafc/slash-comments.b).
    if (word === '/' && line.startsWith('/', offset)) {
      break;
    }
    if (
      ((words.length === first_on_line || words.length === statement_start) &&
        (word.startsWith('*') || word === '!')) ||
      (word === 'REM' && words.length === statement_start)
    ) {
      // A comma continues the expression onto this physical line.
      // jpp's leading REM comment rule requires whitespace or end of line.
      if (
        !(
          word === 'REM' &&
          words.length > 0 &&
          words[words.length - 1]!.word === ',' &&
          line.startsWith('(', offset)
        )
      ) {
        break;
      }
    }
    // jpp treats the rest of a line after comma-semicolon as a comment.
    if (
      word === ';' &&
      words.length > 0 &&
      words[words.length - 1]!.kind === 'symbol' &&
      words[words.length - 1]!.word === ',' &&
      words[words.length - 1]!.line === n
    ) {
      break;
    }
    let kind = match.lastgroup!;
    if (word === '.' && words.length === 0 && DOTS_LINE.fullmatch(line, match.start())) {
      // A line of dots is a label named by its dots, as a lone period
      // is: TAFC PB201214 rejects ..... twice in a program
      // (tests/tafc/source-lines.b).
      words.push(
        new Token(strip(line), 'line_label', n, codePointIndex(line, match.start()) + 1, path),
      );
      break;
    }
    if (
      word === '.' &&
      words.length > 0 &&
      words.length === statement_start &&
      DOTS_LINE.fullmatch(line, match.start())
    ) {
      // Dots in place of a statement are skipped, not a continuation:
      // TAFC PB201214 runs CRT 'a' ; ... and the next line apart.
      break;
    }
    if (
      source_line &&
      (word === '\\' || word === '.') &&
      SOURCE_CONTINUATION.fullmatch(line, match.start())
    ) {
      continued = true;
      break;
    }
    if (
      words.length === 0 &&
      (word === '.' ||
        (source_line &&
          kind === 'number' &&
          isdigit(word) &&
          ['', ' ', '\t', ':', ';', '*', '!'].includes(line.slice(offset, offset + 1))))
    ) {
      kind = 'line_label';
      if (line.startsWith(':', offset)) {
        offset += 1;
      }
    }
    if (
      word === '!' &&
      offset < line.length &&
      TOKEN.match(line, offset)!.lastgroup === 'name'
    ) {
      kind = 'bang_prefix';
    }
    if (kind === 'compound_assign') {
      word = word[0] + '=';
      kind = 'symbol';
    }
    if (kind === 'name' && words.length > 0 && words[words.length - 1]!.word === '@') {
      // jpp expands equates in CALL @ targets but protects system names.
      if (words.length < 2 || words[words.length - 2]!.word !== 'CALL') {
        kind = 'system_name';
      }
    }
    // TESTCASE name heads a T24 unit test (*.tut), a program that drives
    // the UTF framework (TUT.md); it names the program as PROGRAM does.
    let name: PyMatch | Token | null;
    if (
      (word === 'PROGRAM' &&
        (words.length === statement_start ||
          ['THEN', 'ELSE'].includes(words[words.length - 1]!.word))) ||
      (word === 'TESTCASE' && words.length === 0)
    ) {
      name = PROGRAM_NAME.match(line, offset);
      if (name) {
        kind = 'program_header';
        offset = name.end();
      }
    }
    if (word === '(') {
      parentheses += 1;
    } else if (word === ')' && parentheses) {
      parentheses -= 1;
    } else if (word === ';' && parentheses) {
      kind = 'argument_separator';
    }
    const call = word === 'CALL';
    const is_routine_header =
      (word === 'SUB' || word === 'SUBROUTINE') && words.length === first_on_line;
    name = null;
    if (!parentheses && (call || is_routine_header)) {
      const starts_statement =
        words.length === first_on_line ||
        words.length === statement_start ||
        ['THEN', 'ELSE', 'ERROR', 'LOCKED', 'DO', 'LOOP'].includes(
          words[words.length - 1]!.word,
        ) ||
        words[statement_start]!.word === 'CASE';
      if (starts_statement && !line.startsWith(':', offset)) {
        [name, offset] = routine_name_at(line, offset, n, path, call);
      }
    }
    if (0 <= nul && nul < offset) {
      // Python's offset is a code point position.
      source_nul_error(path, n, codePointIndex(line, nul));
    }
    words.push(new Token(word, kind, n, codePointIndex(line, match.start()) + 1, path));
    if (name) {
      words.push(name);
    }
    if (
      kind === 'line_label' ||
      (word === ';' && !parentheses) ||
      (words.length === statement_start + 2 &&
        is_label(words[statement_start]!, words[words.length - 1]!))
    ) {
      statement_start = words.length;
    }
  }
  while (
    words.length > 0 &&
    words[words.length - 1]!.kind === 'symbol' &&
    words[words.length - 1]!.word === ';'
  ) {
    words.pop();
  }
  return [parentheses, continued];
}

// compiler.py:1195
// INCLUDE = re.compile(
//     r"""\s*[$#]?(?:INSERT|INCLUDE)\s+(?:"([^"]+)"|'([^']+)'|([^;\s]+))\s*(?:;\s*(?:[*!]|REM\b).*)?"""
// )
// Unicode \s is PY_SPACE_CLASS; Unicode REM\b (followed by no \w) is a
// lookahead on PY_WORD_CLASS, hence the u flag.
export const INCLUDE = new PyPattern(
  String.raw`[${PY_SPACE_CLASS}]*[$#]?(?:INSERT|INCLUDE)[${PY_SPACE_CLASS}]+(?:"([^"]+)"|'([^']+)'|([^;${PY_SPACE_CLASS}]+))[${PY_SPACE_CLASS}]*(?:;[${PY_SPACE_CLASS}]*(?:[*!]|REM(?![${PY_WORD_CLASS}]))[^\n]*)?`,
  'u',
);
// compiler.py:1198
// DIRECTIVE = re.compile(
//     r"^[#$][ \t]*(IFDEF|IFNDEF|ELSE|ENDIF|END|DEFINE)\b",
//     re.IGNORECASE | re.ASCII,
// )
// The i flag without u folds ASCII letters only, as re.ASCII does; \b is
// ASCII in JavaScript.
export const DIRECTIVE = new PyPattern(String.raw`^[#$][ \t]*(IFDEF|IFNDEF|ELSE|ENDIF|END|DEFINE)\b`, 'i');
// compiler.py:1202
// DIRECTIVE_SYMBOL = re.compile(rf"[ \t]+({NAME_PATTERN})")
export const DIRECTIVE_SYMBOL = new PyPattern(String.raw`[ \t]+(${NAME_PATTERN})`);
// compiler.py:1203
// PACKAGE_DIRECTIVE = re.compile(
//     r"^[ \t]*\$(PACKAGE|USING)\b", re.IGNORECASE | re.ASCII
// )
export const PACKAGE_DIRECTIVE = new PyPattern(String.raw`^[ \t]*\$(PACKAGE|USING)\b`, 'i');
// jpp ends the source at a line that starts with a $ directive it does not
// know, such as $TAFC_HOME/config/policy.all in the guide, and drops the
// rest (TAFC PB201214, tests/tafc/source-lines.b).
// compiler.py:1209
// UNKNOWN_DOLLAR_DIRECTIVE = re.compile(
//     r"^[ \t]*\$(?!(?:INSERT|INCLUDE|OPTIONS|PACKAGE|USING)\b)",
//     re.IGNORECASE | re.ASCII,
// )
export const UNKNOWN_DOLLAR_DIRECTIVE = new PyPattern(
  String.raw`^[ \t]*\$(?!(?:INSERT|INCLUDE|OPTIONS|PACKAGE|USING)\b)`,
  'i',
);
// A run of dots alone, the guide's mark for code left out.
// compiler.py:1214
// DOTS_LINE = re.compile(r"[ \t]*\.+[ \t]*$")
// Python's `$` may match before a final newline: (?=\n?$).
export const DOTS_LINE = new PyPattern(String.raw`[ \t]*\.+[ \t]*(?=\n?$)`);
// compiler.py:1215
// PACKAGE_ARGUMENT = re.compile(
//     r"[ \t]+([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*)"
//     r"[ \t]*(?:;[ \t]*(?:(?:[*!]|REM\b).*)?)?",
//     re.IGNORECASE | re.ASCII,
// )
export const PACKAGE_ARGUMENT = new PyPattern(
  String.raw`[ \t]+([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*)` +
    String.raw`[ \t]*(?:;[ \t]*(?:(?:[*!]|REM\b)[^\n]*)?)?`,
  'i',
);

// compiler.py:1222
export class ConditionalDirective {
  constructor(
    readonly opening: Token,
    readonly active: boolean,
    readonly has_else: boolean = false,
  ) {}

  /** Tuple equality, as Python compares NamedTuples. */
  equals(other: unknown): boolean {
    return (
      other instanceof ConditionalDirective &&
      other.opening.equals(this.opening) &&
      other.active === this.active &&
      other.has_else === this.has_else
    );
  }

  /** A Map or Set key with the same equality as equals(). */
  key(): string {
    return [this.opening.key(), this.active, this.has_else].join('\0');
  }
}

// compiler.py:1228
export function branch_continuations(lines: Iterable<string>): Set<number> {
  // jpp joins the preceding line to a branch keyword, skipping comment lines.
  const joined = new Set<number>();
  let previous = 0;
  let n = 0;
  for (const line of lines) {
    n += 1;
    const content = lstrip(line, ' \t');
    if (!content || content.startsWith('*') || content.startsWith('!')) {
      continue;
    }
    // re.match(r'(?:THEN|ELSE|LOCKED)(?:[ \t]|$)', content); Python's `$`
    // may match before a final newline.
    if (/^(?:THEN|ELSE|LOCKED)(?:[ \t]|(?=\n?$))/.test(content)) {
      for (let k = previous; k < n; k++) joined.add(k);
    }
    previous = n;
  }
  return joined;
}

// compiler.py:1242
export function directive_error(token: Token, message: string): never {
  throw new Diagnostic(`${token.path}:${token.line}:${token.column}: ${message}`);
}

// compiler.py:1246
export function source_nul_error(path: PyPath, line: number, offset: number): never {
  throw new Diagnostic(`${path}:${line}:${offset + 1}: NUL bytes in source are unsupported`);
}

// compiler.py:1252
export function* split_statements(
  tokens: readonly Token[],
): Generator<[Token | null, Token[]]> {
  let start = 0;
  let separator: Token | null = null;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (token.word === ';' && token.kind === 'symbol') {
      yield [separator, tokens.slice(start, i)];
      separator = token;
      start = i + 1;
    }
  }
  yield [separator, tokens.slice(start)];
}

// compiler.py:1263
export function is_equate(statement: readonly Token[]): boolean {
  if (statement.length === 0 || !['EQU', 'EQUATE'].includes(statement[0]!.word)) {
    return false;
  }
  // EQU and EQUATE can also be assignment targets.
  return (
    statement.length === 1 ||
    !(ASSIGNMENT_PREFIXES.has(statement[1]!.word) || statement[1]!.word === '(')
  );
}
