// compiler.py lines 939-1271: the tokenizer (lex_line), jpp's angle
// bracket pairing, the preprocessor's regular expressions and the small
// helpers around them. Token (lines 939-944) lives in src/core.ts.

import { Diagnostic, Token } from './core.ts';
import { JBC_SPACE, JBC_WORD, trimSpace } from './jbc-text.ts';
import {
  ASSIGNMENT_PREFIXES,
  BARE_ROUTINE_NAME,
  LOGICAL,
  NAME,
  PROGRAM_NAME,
  PyPattern,
  QUOTED_ROUTINE_NAME,
  SOURCE_CONTINUATION,
  TOKEN,
} from './tables.ts';

// Python's len(s) and a string index as Python counts it, in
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

/** The match of a sticky pattern at offset in text, or null. */
export function matchAt(pattern: RegExp, text: string, offset: number): RegExpExecArray | null {
  pattern.lastIndex = offset;
  return pattern.exec(text);
}

/** The kind of a TOKEN match: the name of its group that matched. */
function tokenKind(match: RegExpExecArray): string {
  for (const [kind, text] of Object.entries(match.groups!)) {
    if (text !== undefined) return kind;
  }
  throw new Error('TOKEN matched no group');
}

/** The end of a match in its text. */
function matchEnd(match: RegExpExecArray): number {
  return match.index + match[0].length;
}

const WHOLE_NAME = new RegExp(`^${NAME.source}$`);

// class Token(NamedTuple) (compiler.py:939-944) is in src/core.ts.

// compiler.py:947
export function* angleTokens(words: Token[]): Generator<Token> {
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
export function isLabel(name: Token, colon: Token): boolean {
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
export function routineNameAt(
  line: string,
  offset: number,
  n: number,
  path: string,
  call: boolean,
): [Token | null, number] {
  const bare = matchAt(BARE_ROUTINE_NAME, line, offset);
  if (!bare) {
    return [null, offset];
  }
  let name = bare[1]!;
  // The column counts code points.
  const token = new Token(name, 'routine_name', n, codePointIndex(line, bare.indices![1]![0]) + 1, path);
  if (call && name[0] === '@') {
    return [null, offset];
  }
  if (call && "\"'\\".includes(name[0]!)) {
    const quoted = matchAt(QUOTED_ROUTINE_NAME, line, offset);
    if (!quoted) {
      directiveError(token, 'unterminated quoted routine name');
    }
    name = quoted[1]!.slice(1, -1);
    if (!name) {
      directiveError(token, 'expected a subroutine name');
    }
    return [token.replace({ word: name }), matchEnd(quoted)];
  }
  if (name === '!' || (!call && WHOLE_NAME.test(name))) {
    // Ordinary headers retain EQUATE expansion.
    return [null, offset];
  }
  return [token, matchEnd(bare)];
}

// compiler.py:1047
export function lexLine(
  line: string,
  n: number,
  path: string,
  words: Token[],
  parentheses: number,
  { sourceLine = false }: { sourceLine?: boolean } = {},
): [number, boolean] {
  if (trimSpace(line) === '//') {
    return [parentheses, false];
  }
  let continued = false;
  const firstOnLine = words.length;
  let statementStart = 0;
  let offset = 0;
  const nul = line.indexOf('\0');
  while (offset < line.length) {
    // TOKEN matches every character but a newline, and lines have none.
    const match = matchAt(TOKEN, line, offset)!;
    offset = matchEnd(match);
    let word = match[0];
    let kind = tokenKind(match);
    if (kind === 'space') {
      continue;
    }
    // TAFC PB201214 takes // outside a string as a comment to the end of
    // the line, anywhere on it: Y = 6 // 3 assigns 6
    // (tests/tafc/slash-comments.b).
    if (word === '/' && line.startsWith('/', offset)) {
      break;
    }
    if (
      ((words.length === firstOnLine || words.length === statementStart) &&
        (word.startsWith('*') || word === '!')) ||
      (word === 'REM' && words.length === statementStart)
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
    if (word === '.' && words.length === 0 && matchAt(DOTS_LINE, line, match.index)) {
      // A line of dots is a label named by its dots, as a lone period
      // is: TAFC PB201214 rejects ..... twice in a program
      // (tests/tafc/source-lines.b).
      words.push(
        new Token(trimSpace(line), 'line_label', n, codePointIndex(line, match.index) + 1, path),
      );
      break;
    }
    if (
      word === '.' &&
      words.length > 0 &&
      words.length === statementStart &&
      matchAt(DOTS_LINE, line, match.index)
    ) {
      // Dots in place of a statement are skipped, not a continuation:
      // TAFC PB201214 runs CRT 'a' ; ... and the next line apart.
      break;
    }
    if (
      sourceLine &&
      (word === '\\' || word === '.') &&
      matchAt(SOURCE_CONTINUATION, line, match.index)
    ) {
      continued = true;
      break;
    }
    if (
      words.length === 0 &&
      (word === '.' ||
        (sourceLine &&
          kind === 'number' &&
          /^[0-9]+$/.test(word) &&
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
      tokenKind(matchAt(TOKEN, line, offset)!) === 'name'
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
    if (
      (word === 'PROGRAM' &&
        (words.length === statementStart ||
          ['THEN', 'ELSE'].includes(words[words.length - 1]!.word))) ||
      (word === 'TESTCASE' && words.length === 0)
    ) {
      const program = matchAt(PROGRAM_NAME, line, offset);
      if (program) {
        kind = 'program_header';
        offset = matchEnd(program);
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
    const isRoutineHeader =
      (word === 'SUB' || word === 'SUBROUTINE') && words.length === firstOnLine;
    let name: Token | null = null;
    if (!parentheses && (call || isRoutineHeader)) {
      const startsStatement =
        words.length === firstOnLine ||
        words.length === statementStart ||
        ['THEN', 'ELSE', 'ERROR', 'LOCKED', 'DO', 'LOOP'].includes(
          words[words.length - 1]!.word,
        ) ||
        words[statementStart]!.word === 'CASE';
      if (startsStatement && !line.startsWith(':', offset)) {
        [name, offset] = routineNameAt(line, offset, n, path, call);
      }
    }
    if (0 <= nul && nul < offset) {
      // Python's offset is a code point position.
      sourceNulError(path, n, codePointIndex(line, nul));
    }
    words.push(new Token(word, kind, n, codePointIndex(line, match.index) + 1, path));
    if (name) {
      words.push(name);
    }
    if (
      kind === 'line_label' ||
      (word === ';' && !parentheses) ||
      (words.length === statementStart + 2 &&
        isLabel(words[statementStart]!, words[words.length - 1]!))
    ) {
      statementStart = words.length;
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
// Unicode \s is JBC_SPACE; Unicode REM\b (followed by no \w) is a
// lookahead on JBC_WORD, hence the u flag.
export const INCLUDE = new PyPattern(
  String.raw`[${JBC_SPACE}]*[$#]?(?:INSERT|INCLUDE)[${JBC_SPACE}]+(?:"([^"]+)"|'([^']+)'|([^;${JBC_SPACE}]+))[${JBC_SPACE}]*(?:;[${JBC_SPACE}]*(?:[*!]|REM(?![${JBC_WORD}]))[^\n]*)?`,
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
export const DIRECTIVE_SYMBOL = new PyPattern(String.raw`[ \t]+(${NAME.source})`);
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
export const DOTS_LINE = /[ \t]*\.+[ \t]*$/y;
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
    readonly hasElse: boolean = false,
  ) {}

  /** Tuple equality, as Python compares NamedTuples. */
  equals(other: unknown): boolean {
    return (
      other instanceof ConditionalDirective &&
      other.opening.equals(this.opening) &&
      other.active === this.active &&
      other.hasElse === this.hasElse
    );
  }

  /** A Map or Set key with the same equality as equals(). */
  key(): string {
    return [this.opening.key(), this.active, this.hasElse].join('\0');
  }
}

// compiler.py:1228
export function branchContinuations(lines: Iterable<string>): Set<number> {
  // jpp joins the preceding line to a branch keyword, skipping comment lines.
  const joined = new Set<number>();
  let previous = 0;
  let n = 0;
  for (const line of lines) {
    n += 1;
    const content = line.replace(/^[ \t]+/, '');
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
export function directiveError(token: Token, message: string): never {
  throw new Diagnostic(`${token.path}:${token.line}:${token.column}: ${message}`);
}

// compiler.py:1246
export function sourceNulError(path: string, line: number, offset: number): never {
  throw new Diagnostic(`${path}:${line}:${offset + 1}: NUL bytes in source are unsupported`);
}

// compiler.py:1252
export function* splitStatements(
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
export function isEquate(statement: readonly Token[]): boolean {
  if (statement.length === 0 || !['EQU', 'EQUATE'].includes(statement[0]!.word)) {
    return false;
  }
  // EQU and EQUATE can also be assignment targets.
  return (
    statement.length === 1 ||
    !(ASSIGNMENT_PREFIXES.has(statement[1]!.word) || statement[1]!.word === '(')
  );
}
