// compiler.py lines 1272-1635: class Preprocessor.

import {
  PyUnicodeDecodeError,
  SourceEncodingError,
  SourceLimitError,
  Token,
  decode,
  encode,
  host,
  readText,
} from './core.ts';
import { PyPath } from './path.ts';
import { at, index, isdigit, lower, lstrip, slice, sliceList, times, upper } from './py.ts';
import { EQUATE_OPERATORS } from './tables.ts';
import {
  ConditionalDirective,
  DIRECTIVE,
  DIRECTIVE_SYMBOL,
  INCLUDE,
  PACKAGE_ARGUMENT,
  PACKAGE_DIRECTIVE,
  UNKNOWN_DOLLAR_DIRECTIVE,
  angle_tokens,
  branch_continuations,
  directive_error,
  is_equate,
  lex_line,
  source_nul_error,
  split_statements,
} from './lexer.ts';
import { builtin_includes } from './linker.ts';

// ------------------------------------------------------- local helpers

/** A Python re.Match, for the parts this module reads: m[n] (group),
 * start(n), end(n) and lastindex. Indices are JavaScript string indices
 * (UTF-16 units); columns are converted to code points with cp(). */
class PyMatch {
  constructor(private readonly m: RegExpExecArray) {}

  /** m[n]: null for a group that did not take part. */
  group(n = 0): string | null {
    const value = this.m[n];
    return value === undefined ? null : value;
  }

  start(n = 0): number {
    const indices = this.m.indices![n];
    return indices === undefined ? -1 : indices[0];
  }

  end(n = 0): number {
    const indices = this.m.indices![n];
    return indices === undefined ? -1 : indices[1];
  }

  /** The highest-numbered group that matched (Python's lastindex for the
   * patterns here, whose groups are alternatives that do not nest). */
  get lastindex(): number | null {
    for (let n = this.m.length - 1; n >= 1; n--) if (this.m[n] !== undefined) return n;
    return null;
  }
}

function flagsFor(pattern: RegExp): string {
  return pattern.flags.replace(/[gyd]/g, '') + 'yd';
}

/** pattern.match(s, pos) */
function reMatch(pattern: RegExp, s: string, pos = 0): PyMatch | null {
  const re = new RegExp(pattern.source, flagsFor(pattern));
  re.lastIndex = pos;
  const m = re.exec(s);
  return m ? new PyMatch(m) : null;
}

/** pattern.fullmatch(s, pos): the subjects here are single source lines,
 * with no newline, so a final $ is exact. */
function reFullmatch(pattern: RegExp, s: string, pos = 0): PyMatch | null {
  const re = new RegExp('(?:' + pattern.source + ')$', flagsFor(pattern));
  re.lastIndex = pos;
  const m = re.exec(s);
  return m ? new PyMatch(m) : null;
}

/** len() in code points of a string, for column numbers. */
function cp(s: string): number {
  return [...s].length;
}

/** os.fsdecode(bytes) with a UTF-8 filesystem encoding: UTF-8 with
 * errors='surrogateescape' (each undecodable byte becomes U+DC80..U+DCFF). */
function fsdecode(bytes: Uint8Array): string {
  let out = '';
  let i = 0;
  const n = bytes.length;
  while (i < n) {
    const b = bytes[i]!;
    if (b < 0x80) {
      out += String.fromCharCode(b);
      i++;
      continue;
    }
    let need = -1;
    let lo = 0x80;
    let hi = 0xbf;
    if (b >= 0xc2 && b <= 0xdf) need = 1;
    else if (b >= 0xe0 && b <= 0xef) {
      need = 2;
      if (b === 0xe0) lo = 0xa0;
      else if (b === 0xed) hi = 0x9f;
    } else if (b >= 0xf0 && b <= 0xf4) {
      need = 3;
      if (b === 0xf0) lo = 0x90;
      else if (b === 0xf4) hi = 0x8f;
    }
    let ok = need > 0;
    if (ok) {
      for (let k = 1; k <= need; k++) {
        if (i + k >= n) {
          ok = false;
          break;
        }
        const c = bytes[i + k]!;
        const min = k === 1 ? lo : 0x80;
        const max = k === 1 ? hi : 0xbf;
        if (c < min || c > max) {
          ok = false;
          break;
        }
      }
    }
    if (!ok) {
      // The bytes of an invalid sequence are each escaped; a continuation
      // byte is never a valid start, so escaping one at a time is the same.
      out += String.fromCharCode(0xdc00 + b);
      i++;
      continue;
    }
    out += new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(i, i + need + 1));
    i += need + 1;
  }
  return out;
}

/** words[i] where words may be a generator, which Python cannot index. */
function index_words(words: Iterable<Token>, i: number): Token {
  if (!Array.isArray(words)) throw new TypeError("'generator' object is not subscriptable");
  return (words as Token[])[i]!;
}

export type SourceFilter = (path: PyPath, source: string) => string;
export type IncludeResolver = (
  path: PyPath,
  name: string,
  directories: readonly PyPath[],
  opening: Token,
) => PyPath | null | undefined;

export interface PreprocessorOptions {
  source_filter?: SourceFilter | null;
  include_resolver?: IncludeResolver | null;
  package_directives?: Token[] | null;
  include_depth?: number | null;
  expansion_steps?: number | null;
  builtin_includes?: boolean;
  builtin_used?: Set<string> | null;
  tafj_syntax?: boolean;
  tafc_strict?: boolean;
}

// --------------------------------------------------------- Preprocessor

export class Preprocessor {
  tafj_syntax: boolean;
  tafc_strict: boolean;
  builtin_includes: boolean;
  builtin_used: Set<string>;
  include_depth: number | null;
  expansion_steps: number | null;
  directories: readonly PyPath[];
  encoding: string;
  source_filter: SourceFilter | null;
  include_resolver: IncludeResolver | null;
  package_directives: Token[];
  package: Token | null;
  equates: Map<string, Token[]>;
  direct_definitions: Set<string>;

  constructor(
    directories: readonly PyPath[],
    encoding = 'utf-8',
    {
      source_filter = null,
      include_resolver = null,
      package_directives = null,
      include_depth = null,
      expansion_steps = null,
      builtin_includes = true,
      builtin_used = null,
      tafj_syntax = false,
      tafc_strict = false,
    }: PreprocessorOptions = {},
  ) {
    this.tafj_syntax = tafj_syntax;
    this.tafc_strict = tafc_strict;
    this.builtin_includes = builtin_includes;
    this.builtin_used = builtin_used == null ? new Set() : builtin_used;
    this.include_depth = include_depth;
    this.expansion_steps = expansion_steps;
    this.directories = directories;
    this.encoding = encoding;
    this.source_filter = source_filter;
    this.include_resolver = include_resolver;
    this.package_directives = package_directives == null ? [] : package_directives;
    this.package = null;
    this.equates = new Map();
    this.direct_definitions = new Set();
  }

  define(words: readonly Token[]): void {
    let i = 1;
    while (i < words.length) {
      const name = words[i]!;
      if (
        name.kind === 'name' &&
        i + 1 < words.length &&
        EQUATE_OPERATORS.has(words[i + 1]!.word) &&
        i + 2 >= words.length
      ) {
        break; // jpp takes EQU X TO with nothing after it, and defines nothing
      }
      if (
        name.kind !== 'name' ||
        i + 2 >= words.length ||
        !EQUATE_OPERATORS.has(words[i + 1]!.word)
      ) {
        directive_error(name, 'expected EQUATE name TO expression');
      }
      let end = i + 2;
      while (end < words.length) {
        if (
          words[end]!.word === ',' &&
          end + 2 < words.length &&
          words[end + 1]!.kind === 'name' &&
          EQUATE_OPERATORS.has(words[end + 2]!.word)
        ) {
          break;
        }
        end += 1;
      }
      if (end === i + 2) {
        directive_error(name, 'empty EQUATE expression');
      }
      let replacement = sliceList(words, i + 2, end);
      const literal = replacement[0]!;
      if (
        words[i + 1]!.word !== 'TO' &&
        replacement.length === 1 &&
        literal.kind === 'string' &&
        "\"'".includes(at(literal.word, 0))
      ) {
        replacement = [literal.replace({ kind: 'equate_text' })];
      }
      this.equates.set(name.word, replacement);
      this.direct_definitions.delete(name.word);
      i = end + 1;
    }
    if (words.length === 1) {
      directive_error(words[0]!, 'missing EQUATE definition');
    }
  }

  *expand(words: Iterable<Token>, stack: readonly string[] = []): Generator<Token> {
    let i = -1;
    for (const token of words) {
      i++;
      if (this.expansion_steps != null) {
        this.expansion_steps -= 1;
        if (this.expansion_steps < 0 || stack.length > 128) {
          throw new SourceLimitError(
            `${token.path}:${token.line}:${token.column}: ` + 'EQUATE expansion limit exceeded',
          );
        }
      }
      if (token.kind === 'equate_text') {
        const replacement: Token[] = [];
        // Preserve the column within the quoted text, including for lexer errors.
        const text = times(' ', token.column) + slice(token.word, 1, -1);
        lex_line(text, token.line, token.path, replacement, 0);
        yield* this.expand([...angle_tokens(replacement)], stack);
      } else if (token.kind === 'name' && this.equates.has(token.word)) {
        // The reference preprocessor skips EQUATE lookup for direct CALL names.
        if (
          (i > 0 && index_words(words, i - 1).word === 'CALL') ||
          (i > 1 &&
            index_words(words, i - 1).kind === 'bang_prefix' &&
            index_words(words, i - 2).word === 'CALL')
        ) {
          yield token;
          continue;
        }
        if (stack.includes(token.word)) {
          // As in the local reference (and the C preprocessor), a
          // name inside its own expansion stays a plain name: R19
          // writes EQU LC.Contract.LetterOfCredit.TfLcAdviseThurRef
          // TO LC.Contract.LetterOfCredit.TfLcAdviseThurRef.
          yield token;
          continue;
        }
        const replacement = this.equates.get(token.word)!;
        if (this.direct_definitions.has(token.word)) {
          yield* replacement;
        } else {
          yield* this.expand(replacement, [...stack, token.word]);
        }
      } else {
        yield token;
      }
    }
  }

  *expand_line(tokens: Token[]): Generator<Token> {
    let emitted = false;
    for (const [separator, statement] of split_statements(tokens)) {
      if (is_equate(statement)) {
        this.define(statement);
      } else if (statement.length > 0) {
        if (emitted) {
          yield separator!;
        }
        if (separator == null && statement.length === 1) {
          const expanded = [...this.expand(statement)];
          if (
            expanded.length === 1 &&
            expanded[0]!.kind === 'number' &&
            isdigit(expanded[0]!.word)
          ) {
            // A standalone EQUATE can expand to a bare numeric label.
            expanded[0] = statement[0]!.replace({
              word: expanded[0]!.word,
              kind: 'line_label',
            });
          }
          yield* expanded;
        } else {
          yield* this.expand(statement);
        }
        emitted = true;
      }
    }
  }

  directive(
    match: PyMatch,
    line: string,
    path: PyPath,
    n: number,
    conditions: ConditionalDirective[],
  ): void {
    const name = upper(match.group(1)!);
    const opening = new Token('#' + name, 'directive', n, 1, path);
    const active = conditions.length === 0 || conditions[conditions.length - 1]!.active;
    if (name === 'DEFINE' && !active) {
      return;
    }
    let offset = match.end();
    let symbol: string | null = null;
    if (['IFDEF', 'IFNDEF', 'DEFINE'].includes(name)) {
      const operand = reMatch(DIRECTIVE_SYMBOL, line, offset);
      if (!operand) {
        directive_error(opening, `expected a symbol after ${opening.word}`);
      }
      symbol = operand!.group(1)!;
      offset = operand!.end();
    }
    const args: Token[] = [];
    lex_line(times(' ', cp(line.slice(0, offset))) + line.slice(offset), n, path, args, 0);
    if (name === 'DEFINE') {
      if (args.length === 0) {
        directive_error(opening, 'expected a replacement after #DEFINE symbol');
      }
      if (!this.equates.has(symbol!)) {
        // The reference expands existing substitutions while reading #DEFINE.
        this.equates.set(symbol!, [...this.expand(angle_tokens(args))]);
        this.direct_definitions.add(symbol!);
      }
    } else {
      if (args.length > 0) {
        directive_error(args[0]!, `unexpected text after ${opening.word}`);
      }
      if (symbol !== null) {
        const matched = this.equates.has(symbol) === (name === 'IFDEF');
        conditions.push(new ConditionalDirective(opening, active && matched));
      } else if (conditions.length === 0) {
        directive_error(opening, `${opening.word} without matching #IFDEF or #IFNDEF`);
      } else {
        const previous = conditions.pop()!;
        if (name === 'ELSE') {
          if (previous.has_else) {
            directive_error(opening, 'duplicate #ELSE');
          }
          const parent_active =
            conditions.length === 0 || conditions[conditions.length - 1]!.active;
          conditions.push(
            new ConditionalDirective(previous.opening, parent_active && !previous.active, true),
          );
        }
      }
    }
  }

  package_directive(directive: PyMatch, line: string, path: PyPath, number: number): void {
    const kind = lower(directive.group(1)!);
    const opening = new Token(
      '$' + upper(kind),
      'directive',
      number,
      cp(line.slice(0, index(line, '$'))) + 1,
      path,
    );
    const name = reFullmatch(PACKAGE_ARGUMENT, line, directive.end());
    if (!name) {
      directive_error(opening, `expected a package name after ${opening.word}`);
    }
    // jpp takes a second $PACKAGE too; the first one names the unit.
    const token = new Token(
      name!.group(1)!,
      kind,
      number,
      cp(line.slice(0, name!.start(1))) + 1,
      path,
    );
    if (kind === 'package' && this.package === null) {
      this.package = token;
    }
    this.package_directives.push(token);
  }

  /** jpp looks for the file of an $INSERT or INCLUDE in a branch it
   * skips too, and stops when there is none (TAFC PB201214). */
  strict_inactive_include(line: string, path: PyPath, number: number): void {
    const include = reFullmatch(INCLUDE, line);
    if (!include || slice(lstrip(line), 0, 1) === '#') {
      return;
    }
    const name = include.group(include.lastindex!)!;
    const opening = new Token('\n', 'newline', number, 1, path);
    let found: boolean;
    if (this.include_resolver === null) {
      found = false;
      for (const directory of [path.parent, ...this.directories]) {
        if (host().isFile(directory.join(name))) {
          found = true;
          break;
        }
      }
    } else {
      found = this.include_resolver(path, name, this.directories, opening) != null;
    }
    if (!found && !(this.builtin_includes && builtin_includes().has(name))) {
      directive_error(
        opening,
        `TAFC rejects include file '${name}' not found in a skipped ` + 'branch (--tafc-strict)',
      );
    }
  }

  *read(path: PyPath, parents: readonly PyPath[] = []): Generator<Token> {
    let source: string;
    try {
      source = readText(path, this.encoding);
    } catch (error) {
      if (error instanceof PyUnicodeDecodeError) {
        const prefix = decode(error.object.subarray(0, error.start), this.encoding);
        const lines = prefix.replaceAll('\r\n', '\n').replaceAll('\r', '\n').split('\n');
        const byte = error.object[error.start]!;
        throw new SourceEncodingError(
          `${path}:${lines.length}:${cp(lines[lines.length - 1]!) + 1}: invalid UTF-8 at byte 0x${byte.toString(16).padStart(2, '0')}`,
        );
      }
      throw error;
    }
    if (this.source_filter !== null) {
      source = this.source_filter(path, source);
    }
    let words: Token[] = [];
    let parentheses = 0;
    const conditions: ConditionalDirective[] = [];
    const lines = source.split('\n');
    const joined = branch_continuations(lines);
    // Python's loop variable outlives the loop; source.split always gives
    // at least one line, so it is always set.
    let newline!: Token;
    for (let k = 0; k < lines.length; k++) {
      const n = k + 1;
      const line = lines[k]!;
      newline = new Token('\n', 'newline', n, cp(line) + 1, path);
      const directive = reMatch(DIRECTIVE, line);
      if (directive) {
        this.directive(directive, line, path, n, conditions);
        continue;
      }
      if (conditions.length > 0 && !conditions[conditions.length - 1]!.active) {
        if (this.tafc_strict && words.length === 0) {
          this.strict_inactive_include(line, path, n);
        }
        continue;
      }
      if (words.length === 0 && !this.tafj_syntax) {
        if (reMatch(UNKNOWN_DOLLAR_DIRECTIVE, line)) {
          break;
        }
      }
      const package_ = reMatch(PACKAGE_DIRECTIVE, line);
      if (package_ && words.length === 0) {
        this.package_directive(package_, line, path, n);
        continue;
      }
      const include = reFullmatch(INCLUDE, line);
      if (include && words.length === 0) {
        const group = include.lastindex!;
        let name = include.group(group)!;
        if (
          this.tafc_strict &&
          slice(lstrip(line), 0, 1) !== '#' &&
          line.slice(include.end(group)).slice(0, 1) === ';'
        ) {
          // jpp takes a ';' right after the name, and the comment
          // it starts, as part of the file name; after a space
          // the comment is a comment (TAFC PB201214).
          directive_error(
            newline.replace({ column: cp(line.slice(0, include.end(group))) + 1 }),
            "TAFC rejects ';' right after an include file name " + '(--tafc-strict)',
          );
        }
        const nul = name.indexOf('\0');
        if (nul >= 0) {
          source_nul_error(path, n, cp(line.slice(0, include.start(group))) + cp(name.slice(0, nul)));
        }
        if (this.encoding === 'latin-1') {
          name = fsdecode(encode(name, this.encoding));
        }
        const opening = newline.replace({ column: 1 });
        let child: PyPath | null = null;
        if (this.include_resolver === null) {
          for (const directory of [path.parent, ...this.directories]) {
            const candidate = directory.join(name);
            if (host().isFile(candidate)) {
              child = candidate;
              break;
            }
          }
        } else {
          child = this.include_resolver(path, name, this.directories, opening) ?? null;
        }
        if (child === null && this.builtin_includes) {
          child = builtin_includes().get(name) ?? null;
          if (child !== null) {
            this.builtin_used.add(name);
          }
        }
        if (child === null) {
          directive_error(opening, `include file '${name}' not found`);
        }
        if (this.include_depth != null && parents.length >= this.include_depth) {
          throw new SourceLimitError(`${path}:${n}:${opening.column}: include depth limit exceeded`);
        }
        const ancestors = [...parents, host().resolve(path)];
        const resolved = host().resolve(child!).toString();
        if (ancestors.some((ancestor) => ancestor.toString() === resolved)) {
          directive_error(newline.replace({ column: 1 }), `recursive include '${name}'`);
        }
        yield* this.read(child!, ancestors);
        continue;
      }
      let continued: boolean;
      [parentheses, continued] = lex_line(line, n, path, words, parentheses, {
        source_line: true,
      });
      if (
        continued ||
        (words.length > 0 &&
          words[words.length - 1]!.kind === 'symbol' &&
          words[words.length - 1]!.word === ',')
      ) {
        continue;
      }
      const tokens = [...angle_tokens(words)];
      yield* this.expand_line(tokens);
      if (!joined.has(n)) {
        yield newline;
      }
      words = [];
      parentheses = 0;
    }
    if (conditions.length > 0) {
      directive_error(conditions[conditions.length - 1]!.opening, 'missing #ENDIF');
    }
    if (words.length > 0) {
      const last = at([...split_statements(words)], -1)[1];
      // jpp ends an EQUATE list at a trailing comma (EQU X TO 2,).
      if (
        parentheses !== 0 ||
        !last.some(
          (token: Token) =>
            token.kind === 'name' &&
            ['CRT', 'DISPLAY', 'PRINT', 'EQU', 'EQUATE'].includes(token.word),
        )
      ) {
        directive_error(words[words.length - 1]!, 'unfinished comma continuation');
      }
      yield* this.expand_line([...angle_tokens(words)]);
      yield newline;
    }
    if (parents.length === 0) {
      yield newline.replace({ word: '', kind: 'eof' });
    }
  }
}
