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
import { at, index } from './py.ts';
import { trimSpaceStart } from './jbc-text.ts';
import { EQUATE_OPERATORS } from './tables.ts';
import {
  ConditionalDirective,
  DIRECTIVE,
  DIRECTIVE_SYMBOL,
  INCLUDE,
  PACKAGE_ARGUMENT,
  PACKAGE_DIRECTIVE,
  UNKNOWN_DOLLAR_DIRECTIVE,
  angleTokens,
  branchContinuations,
  directiveError,
  isEquate,
  lexLine,
  sourceNulError,
  splitStatements,
} from './lexer.ts';
import { builtinIncludes } from './linker.ts';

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
function indexWords(words: Iterable<Token>, i: number): Token {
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
  sourceFilter?: SourceFilter | null;
  includeResolver?: IncludeResolver | null;
  packageDirectives?: Token[] | null;
  includeDepth?: number | null;
  expansionSteps?: number | null;
  builtinIncludes?: boolean;
  builtinUsed?: Set<string> | null;
  tafjSyntax?: boolean;
  tafcStrict?: boolean;
}

// --------------------------------------------------------- Preprocessor

export class Preprocessor {
  tafjSyntax: boolean;
  tafcStrict: boolean;
  builtinIncludes: boolean;
  builtinUsed: Set<string>;
  includeDepth: number | null;
  expansionSteps: number | null;
  directories: readonly PyPath[];
  encoding: string;
  sourceFilter: SourceFilter | null;
  includeResolver: IncludeResolver | null;
  packageDirectives: Token[];
  package: Token | null;
  equates: Map<string, Token[]>;
  directDefinitions: Set<string>;

  constructor(
    directories: readonly PyPath[],
    encoding = 'utf-8',
    {
      sourceFilter = null,
      includeResolver = null,
      packageDirectives = null,
      includeDepth = null,
      expansionSteps = null,
      builtinIncludes = true,
      builtinUsed = null,
      tafjSyntax = false,
      tafcStrict = false,
    }: PreprocessorOptions = {},
  ) {
    this.tafjSyntax = tafjSyntax;
    this.tafcStrict = tafcStrict;
    this.builtinIncludes = builtinIncludes;
    this.builtinUsed = builtinUsed == null ? new Set() : builtinUsed;
    this.includeDepth = includeDepth;
    this.expansionSteps = expansionSteps;
    this.directories = directories;
    this.encoding = encoding;
    this.sourceFilter = sourceFilter;
    this.includeResolver = includeResolver;
    this.packageDirectives = packageDirectives == null ? [] : packageDirectives;
    this.package = null;
    this.equates = new Map();
    this.directDefinitions = new Set();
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
        directiveError(name, 'expected EQUATE name TO expression');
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
        directiveError(name, 'empty EQUATE expression');
      }
      let replacement = words.slice(i + 2, end);
      const literal = replacement[0]!;
      if (
        words[i + 1]!.word !== 'TO' &&
        replacement.length === 1 &&
        literal.kind === 'string' &&
        "\"'".includes(literal.word[0]!)
      ) {
        replacement = [literal.replace({ kind: 'equate_text' })];
      }
      this.equates.set(name.word, replacement);
      this.directDefinitions.delete(name.word);
      i = end + 1;
    }
    if (words.length === 1) {
      directiveError(words[0]!, 'missing EQUATE definition');
    }
  }

  *expand(words: Iterable<Token>, stack: readonly string[] = []): Generator<Token> {
    let i = -1;
    for (const token of words) {
      i++;
      if (this.expansionSteps != null) {
        this.expansionSteps -= 1;
        if (this.expansionSteps < 0 || stack.length > 128) {
          throw new SourceLimitError(
            `${token.path}:${token.line}:${token.column}: ` + 'EQUATE expansion limit exceeded',
          );
        }
      }
      if (token.kind === 'equate_text') {
        const replacement: Token[] = [];
        // Preserve the column within the quoted text, including for lexer errors.
        const text = ' '.repeat(token.column) + token.word.slice(1, -1);
        lexLine(text, token.line, token.path, replacement, 0);
        yield* this.expand([...angleTokens(replacement)], stack);
      } else if (token.kind === 'name' && this.equates.has(token.word)) {
        // The reference preprocessor skips EQUATE lookup for direct CALL names.
        if (
          (i > 0 && indexWords(words, i - 1).word === 'CALL') ||
          (i > 1 &&
            indexWords(words, i - 1).kind === 'bang_prefix' &&
            indexWords(words, i - 2).word === 'CALL')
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
        if (this.directDefinitions.has(token.word)) {
          yield* replacement;
        } else {
          yield* this.expand(replacement, [...stack, token.word]);
        }
      } else {
        yield token;
      }
    }
  }

  *expandLine(tokens: Token[]): Generator<Token> {
    let emitted = false;
    for (const [separator, statement] of splitStatements(tokens)) {
      if (isEquate(statement)) {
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
            /^[0-9]+$/.test(expanded[0]!.word)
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
    const name = match.group(1)!.toUpperCase();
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
        directiveError(opening, `expected a symbol after ${opening.word}`);
      }
      symbol = operand!.group(1)!;
      offset = operand!.end();
    }
    const args: Token[] = [];
    lexLine(' '.repeat(cp(line.slice(0, offset))) + line.slice(offset), n, path, args, 0);
    if (name === 'DEFINE') {
      if (args.length === 0) {
        directiveError(opening, 'expected a replacement after #DEFINE symbol');
      }
      if (!this.equates.has(symbol!)) {
        // The reference expands existing substitutions while reading #DEFINE.
        this.equates.set(symbol!, [...this.expand(angleTokens(args))]);
        this.directDefinitions.add(symbol!);
      }
    } else {
      if (args.length > 0) {
        directiveError(args[0]!, `unexpected text after ${opening.word}`);
      }
      if (symbol !== null) {
        const matched = this.equates.has(symbol) === (name === 'IFDEF');
        conditions.push(new ConditionalDirective(opening, active && matched));
      } else if (conditions.length === 0) {
        directiveError(opening, `${opening.word} without matching #IFDEF or #IFNDEF`);
      } else {
        const previous = conditions.pop()!;
        if (name === 'ELSE') {
          if (previous.hasElse) {
            directiveError(opening, 'duplicate #ELSE');
          }
          const parentActive =
            conditions.length === 0 || conditions[conditions.length - 1]!.active;
          conditions.push(
            new ConditionalDirective(previous.opening, parentActive && !previous.active, true),
          );
        }
      }
    }
  }

  packageDirective(directive: PyMatch, line: string, path: PyPath, number: number): void {
    const kind = directive.group(1)!.toLowerCase();
    const opening = new Token(
      '$' + kind.toUpperCase(),
      'directive',
      number,
      cp(line.slice(0, line.indexOf('$'))) + 1,
      path,
    );
    const name = reFullmatch(PACKAGE_ARGUMENT, line, directive.end());
    if (!name) {
      directiveError(opening, `expected a package name after ${opening.word}`);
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
    this.packageDirectives.push(token);
  }

  /** jpp looks for the file of an $INSERT or INCLUDE in a branch it
   * skips too, and stops when there is none (TAFC PB201214). */
  strictInactiveInclude(line: string, path: PyPath, number: number): void {
    const include = reFullmatch(INCLUDE, line);
    if (!include || trimSpaceStart(line).startsWith('#')) {
      return;
    }
    const name = include.group(include.lastindex!)!;
    const opening = new Token('\n', 'newline', number, 1, path);
    let found: boolean;
    if (this.includeResolver === null) {
      found = false;
      for (const directory of [path.parent, ...this.directories]) {
        if (host().isFile(directory.join(name))) {
          found = true;
          break;
        }
      }
    } else {
      found = this.includeResolver(path, name, this.directories, opening) != null;
    }
    if (!found && !(this.builtinIncludes && builtinIncludes().has(name))) {
      directiveError(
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
    if (this.sourceFilter !== null) {
      source = this.sourceFilter(path, source);
    }
    let words: Token[] = [];
    let parentheses = 0;
    const conditions: ConditionalDirective[] = [];
    const lines = source.split('\n');
    const joined = branchContinuations(lines);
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
        if (this.tafcStrict && words.length === 0) {
          this.strictInactiveInclude(line, path, n);
        }
        continue;
      }
      if (words.length === 0 && !this.tafjSyntax) {
        if (reMatch(UNKNOWN_DOLLAR_DIRECTIVE, line)) {
          break;
        }
      }
      const package_ = reMatch(PACKAGE_DIRECTIVE, line);
      if (package_ && words.length === 0) {
        this.packageDirective(package_, line, path, n);
        continue;
      }
      const include = reFullmatch(INCLUDE, line);
      if (include && words.length === 0) {
        const group = include.lastindex!;
        let name = include.group(group)!;
        if (
          this.tafcStrict &&
          !trimSpaceStart(line).startsWith('#') &&
          line.slice(include.end(group)).slice(0, 1) === ';'
        ) {
          // jpp takes a ';' right after the name, and the comment
          // it starts, as part of the file name; after a space
          // the comment is a comment (TAFC PB201214).
          directiveError(
            newline.replace({ column: cp(line.slice(0, include.end(group))) + 1 }),
            "TAFC rejects ';' right after an include file name " + '(--tafc-strict)',
          );
        }
        const nul = name.indexOf('\0');
        if (nul >= 0) {
          sourceNulError(path, n, cp(line.slice(0, include.start(group))) + cp(name.slice(0, nul)));
        }
        if (this.encoding === 'latin-1') {
          name = fsdecode(encode(name, this.encoding));
        }
        const opening = newline.replace({ column: 1 });
        let child: PyPath | null = null;
        if (this.includeResolver === null) {
          for (const directory of [path.parent, ...this.directories]) {
            const candidate = directory.join(name);
            if (host().isFile(candidate)) {
              child = candidate;
              break;
            }
          }
        } else {
          child = this.includeResolver(path, name, this.directories, opening) ?? null;
        }
        if (child === null && this.builtinIncludes) {
          child = builtinIncludes().get(name) ?? null;
          if (child !== null) {
            this.builtinUsed.add(name);
          }
        }
        if (child === null) {
          directiveError(opening, `include file '${name}' not found`);
        }
        if (this.includeDepth != null && parents.length >= this.includeDepth) {
          throw new SourceLimitError(`${path}:${n}:${opening.column}: include depth limit exceeded`);
        }
        const ancestors = [...parents, host().resolve(path)];
        const resolved = host().resolve(child!).toString();
        if (ancestors.some((ancestor) => ancestor.toString() === resolved)) {
          directiveError(newline.replace({ column: 1 }), `recursive include '${name}'`);
        }
        yield* this.read(child!, ancestors);
        continue;
      }
      let continued: boolean;
      [parentheses, continued] = lexLine(line, n, path, words, parentheses, {
        sourceLine: true,
      });
      if (
        continued ||
        (words.length > 0 &&
          words[words.length - 1]!.kind === 'symbol' &&
          words[words.length - 1]!.word === ',')
      ) {
        continue;
      }
      const tokens = [...angleTokens(words)];
      yield* this.expandLine(tokens);
      if (!joined.has(n)) {
        yield newline;
      }
      words = [];
      parentheses = 0;
    }
    if (conditions.length > 0) {
      directiveError(conditions[conditions.length - 1]!.opening, 'missing #ENDIF');
    }
    if (words.length > 0) {
      const last = [...splitStatements(words)].at(-1)![1];
      // jpp ends an EQUATE list at a trailing comma (EQU X TO 2,).
      if (
        parentheses !== 0 ||
        !last.some(
          (token: Token) =>
            token.kind === 'name' &&
            ['CRT', 'DISPLAY', 'PRINT', 'EQU', 'EQUATE'].includes(token.word),
        )
      ) {
        directiveError(words[words.length - 1]!, 'unfinished comma continuation');
      }
      yield* this.expandLine([...angleTokens(words)]);
      yield newline;
    }
    if (parents.length === 0) {
      yield newline.replace({ word: '', kind: 'eof' });
    }
  }
}
