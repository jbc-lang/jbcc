// compiler.py lines 7911-8214: the jbcc command line.
//
// Python's main builds an argparse.ArgumentParser. TypeScript has no
// argparse, so this module carries a small parser that follows CPython
// 3.15's argparse for exactly the options jbcc declares: the same option
// abbreviations, the same handling of values that look like options, the
// same error messages and exit status 2, and the same usage line. The
// filesystem, temporary directories and the C compiler are reached
// through a CliSystem, so that the differential harness can supply its
// own.

import {
  Diagnostic,
  host,
  printStderr,
  PyUnicodeDecodeError,
  SourceEncodingError,
} from './core.ts';
import { joinPath } from './paths.ts';
import { OSError, quoteText } from './errors.ts';
import { trimSpace } from './jbc-text.ts';
import { EMULATIONS, SOURCE_ENCODINGS } from './tables.ts';
import {
  buildExecutable,
  compileProgram,
  type DriverSystem,
  type MemoryLock,
  runDriverCommand,
} from './linker.ts';
import { nodeSystem } from './node-host.ts';

/** What main needs from the operating system besides the Host. */
export interface CliSystem extends DriverSystem {
  /** argparse's prog: os.path.basename(sys.argv[0]), normally 'jbcc'. */
  prog: string;
  /** NamedTemporaryFile(dir=path.parent, delete=False) written with
   * text as UTF-8, then os.replace onto path; the temporary file is
   * removed if anything fails. */
  writeFileAtomic(path: string, text: string): void;
  /** Path.absolute(): the path joined to the working directory, not
   * normalized. */
  absolute(path: string): string;
  /** Called right after compile_program returns or throws. */
  onProgram?(result: { source: string; libraries: string[] } | { error: unknown }): void;
}

/** argparse's sys.exit: a usage error (2) or --help (0). main throws it
 * after writing its text through the Host. */
export class CliExit {
  constructor(readonly exitCode: number) {}
}

// The module docstring, argparse's description.
const DESCRIPTION = 'Translate a subset of jBC to standalone C99.';

/** Each option on its own line, its description indented below it and a
 * blank line after it, as in cc --help. (argparse.RawTextHelpFormatter
 * with max_help_position=8 and width=80.) */
export class BlockHelpFormatter {
  constructor(readonly prog: string) {}

  /** RawTextHelpFormatter's action block plus the blank line. */
  _formatAction(action: Action): string {
    const lines = [`  ${formatInvocation(action)}\n`];
    for (const line of (action.help ?? '').split('\n')) lines.push(`        ${line}\n`);
    return lines.join('') + '\n';
  }

  /** HelpFormatter._format_usage for jbcc's actions with prefix 'usage: '
   * and no usage given: the usage wrapped to the formatter's width. */
  _formatUsage(actions: readonly Action[]): string {
    const prefix = 'usage: ';
    const textWidth = 80;
    const prog = this.prog;
    const optParts: string[] = [];
    const posParts: string[] = [];
    for (const action of actions) {
      if (!action.optionStrings.length) {
        posParts.push(formatArgs(action));
      } else if (action.nargs === 0) {
        optParts.push(`[${action.optionStrings[0]}]`);
      } else {
        optParts.push(`[${action.optionStrings[0]} ${formatArgs(action)}]`);
      }
    }
    const parts = [...optParts, ...posParts];
    let usage = [prog, ...parts].filter((part) => part).join(' ');
    if (prefix.length + usage.length > textWidth) {
      const getLines = (parts: readonly string[], indent: string, prefix: string | null = null): string[] => {
        const lines: string[] = [];
        let line: string[] = [];
        const indentLength = indent.length;
        let lineLen = prefix !== null ? prefix.length - 1 : indentLength - 1;
        for (const part of parts) {
          if (lineLen + 1 + part.length > textWidth && line.length) {
            lines.push(indent + line.join(' '));
            line = [];
            lineLen = indentLength - 1;
          }
          line.push(part);
          lineLen += part.length + 1;
        }
        if (line.length) lines.push(indent + line.join(' '));
        if (prefix !== null) lines[0] = lines[0]!.slice(indentLength);
        return lines;
      };
      let lines: string[];
      if (prefix.length + prog.length <= 0.75 * textWidth) {
        const indent = ' '.repeat(prefix.length + prog.length + 1);
        if (optParts.length) {
          lines = getLines([prog, ...optParts], indent, prefix);
          lines.push(...getLines(posParts, indent));
        } else if (posParts.length) {
          lines = getLines([prog, ...posParts], indent, prefix);
        } else {
          lines = [prog];
        }
      } else {
        const indent = ' '.repeat(prefix.length);
        lines = getLines([...optParts, ...posParts], indent);
        if (lines.length > 1) {
          lines = [...getLines(optParts, indent), ...getLines(posParts, indent)];
        }
        lines = [prog, ...lines];
      }
      usage = lines.join('\n');
    }
    return `${prefix}${usage}\n`;
  }
}

function trimNewlines(text: string): string {
  return text.replace(/^\n+|\n+$/g, '');
}

/** An integer option's value: decimal digits with an optional sign,
 * underscores between digits and white space around them. */
function parseInteger(text: string): number {
  const digits = trimSpace(text);
  const value = Number(digits.replaceAll('_', ''));
  if (!/^[+-]?[0-9]+(?:_[0-9]+)*$/.test(digits) || !Number.isSafeInteger(value)) {
    throw new Error(`not an integer: ${text}`);
  }
  return value;
}

/** text without the indentation its non-blank lines share; lines of
 * only spaces and tabs become empty. */
function dedent(text: string): string {
  const lines = text.split('\n');
  const blank = (line: string) => /^[ \t]*$/.test(line);
  let margin: string | null = null;
  for (const line of lines) {
    if (blank(line)) continue;
    const indent = /^[ \t]*/.exec(line)![0];
    if (margin === null || margin.startsWith(indent)) margin = indent;
    else {
      let i = 0;
      while (i < margin.length && i < indent.length && margin[i] === indent[i]) i++;
      margin = margin.slice(0, i);
    }
  }
  return lines.map((line) => (blank(line) ? '' : line.slice((margin ?? '').length))).join('\n');
}

/** Dedent a help block written as an indented triple-quoted string. */
export function optionHelp(text: string): string {
  return trimNewlines(dedent(text));
}

export const HELP_EPILOG = optionHelp(`
    environment:
      CC        C compiler for --exe and --run (default: cc)
      CC_FLAGS  extra flags for that compiler, split like a shell would

    examples:
      jbcc hello.b -o hello.c              translate to standalone C99
      jbcc --exe main.b util.b -o main     build a program and its routines
      jbcc --run hello.b                   build in a temporary directory and run
      jbcc --run -I include report.b       search include/ for INCLUDE files

    The README describes each statement, function and option in detail:
    https://github.com/jbc-lang/jbcc
    `);

// ------------------------------------------------------------- argparse

type Nargs = null | 0 | 2 | '+';

export interface Action {
  optionStrings: string[];
  dest: string;
  nargs: Nargs;
  kind: 'help' | 'store' | 'store_true' | 'store_false' | 'append';
  type?: 'path' | 'int';
  choices?: readonly string[];
  default?: unknown;
  metavar?: string | readonly string[];
  required: boolean;
  help?: string;
}

export interface Group {
  title: string;
  description?: string;
  actions: Action[];
}

/** argparse's error: the exception message, or "argument NAME: ..." */
export class ArgumentError {
  constructor(
    readonly argument: Action | null,
    readonly message: string,
  ) {}

  toString(): string {
    const name = getActionName(this.argument);
    return name === null ? this.message : `argument ${name}: ${this.message}`;
  }
}

function getActionName(argument: Action | null): string | null {
  if (argument === null) return null;
  if (argument.optionStrings.length) return argument.optionStrings.join('/');
  if (typeof argument.metavar === 'string') return argument.metavar;
  return argument.dest;
}

function formatArgs(action: Action): string {
  // _metavar_formatter: the metavar, the choices, or the default metavar
  // (dest for a positional, DEST for an option).
  const defaultMetavar = action.optionStrings.length ? action.dest.toUpperCase() : action.dest;
  const metavar = action.metavar ?? (action.choices ? `{${action.choices.join(',')}}` : defaultMetavar);
  const names = typeof metavar === 'string' ? [metavar, metavar] : metavar;
  if (action.nargs === null) return names[0]!;
  if (action.nargs === '+') return `${names[0]} [${names[1]} ...]`;
  return names.slice(0, action.nargs).join(' ');
}

function formatInvocation(action: Action): string {
  if (!action.optionStrings.length) {
    const defaultMetavar = action.dest;
    const metavar = action.metavar ?? (action.choices ? `{${action.choices.join(',')}}` : defaultMetavar);
    return typeof metavar === 'string' ? metavar : metavar[0]!;
  }
  if (action.nargs === 0) return action.optionStrings.join(', ');
  const args = formatArgs(action);
  return action.optionStrings.map((option) => `${option} ${args}`).join(', ');
}

/** difflib.SequenceMatcher(None, a, b).ratio(), on code points. */
function sequenceRatio(a: readonly string[], b: readonly string[]): number {
  // __chain_b: b's positions per element, without the popular ones.
  const b2j = new Map<string, number[]>();
  b.forEach((elt, i) => {
    let indices = b2j.get(elt);
    if (indices === undefined) b2j.set(elt, (indices = []));
    indices.push(i);
  });
  const n = b.length;
  if (n >= 200) {
    const ntest = Math.floor(n / 100) + 1;
    for (const [elt, indices] of [...b2j]) if (indices.length > ntest) b2j.delete(elt);
  }
  const findLongestMatch = (alo: number, ahi: number, blo: number, bhi: number): [number, number, number] => {
    let besti = alo;
    let bestj = blo;
    let bestsize = 0;
    let j2len = new Map<number, number>();
    for (let i = alo; i < ahi; i++) {
      const newj2len = new Map<number, number>();
      for (const j of b2j.get(a[i]!) ?? []) {
        if (j < blo) continue;
        if (j >= bhi) break;
        const k = (j2len.get(j - 1) ?? 0) + 1;
        newj2len.set(j, k);
        if (k > bestsize) {
          besti = i - k + 1;
          bestj = j - k + 1;
          bestsize = k;
        }
      }
      j2len = newj2len;
    }
    while (besti > alo && bestj > blo && a[besti - 1] === b[bestj - 1]) {
      besti--;
      bestj--;
      bestsize++;
    }
    while (besti + bestsize < ahi && bestj + bestsize < bhi && a[besti + bestsize] === b[bestj + bestsize]) {
      bestsize++;
    }
    return [besti, bestj, bestsize];
  };
  let matches = 0;
  const queue: [number, number, number, number][] = [[0, a.length, 0, b.length]];
  while (queue.length) {
    const [alo, ahi, blo, bhi] = queue.pop()!;
    const [i, j, k] = findLongestMatch(alo, ahi, blo, bhi);
    if (k) {
      matches += k;
      if (alo < i && blo < j) queue.push([alo, i, blo, j]);
      if (i + k < ahi && j + k < bhi) queue.push([i + k, ahi, j + k, bhi]);
    }
  }
  const length = a.length + b.length;
  return length ? (2.0 * matches) / length : 1.0;
}

/** difflib.get_close_matches(word, possibilities, 1)[0], or null. */
function closeMatch(word: string, possibilities: readonly string[]): string | null {
  const b = [...word];
  let best: [number, string] | null = null;
  for (const x of possibilities) {
    const score = sequenceRatio([...x], b);
    if (score >= 0.6) {
      // heapq.nlargest(1, (score, x)): ties go to the greater string.
      if (best === null || score > best[0] || (score === best[0] && x > best[1])) best = [score, x];
    }
  }
  return best === null ? null : best[1];
}

export class ArgumentParser {
  readonly actions: Action[] = [];
  readonly groups: Group[];
  usage: string | null = null;

  constructor(
    readonly prog: string,
    readonly description: string,
    readonly epilog: string,
  ) {
    const help: Action = {
      optionStrings: ['-h', '--help'],
      dest: 'help',
      nargs: 0,
      kind: 'help',
      required: false,
      help: 'show this help message and exit',
    };
    this.actions.push(help);
    this.groups = [
      { title: 'positional arguments', actions: [] },
      { title: 'options', actions: [help] },
    ];
  }

  addArgument(group: Group | null, action: Action): void {
    this.actions.push(action);
    (group ?? (action.optionStrings.length ? this.groups[1]! : this.groups[0]!)).actions.push(action);
  }

  addArgumentGroup(title: string, description?: string): Group {
    const group: Group = { title, description, actions: [] };
    this.groups.push(group);
    return group;
  }

  get optionStringActions(): Map<string, Action> {
    const map = new Map<string, Action>();
    for (const action of this.actions) for (const option of action.optionStrings) map.set(option, action);
    return map;
  }

  formatUsage(): string {
    if (this.usage !== null) return `usage: ${this.usage}\n`;
    return new BlockHelpFormatter(this.prog)._formatUsage(this.actions);
  }

  formatHelp(): string {
    const formatter = new BlockHelpFormatter(this.prog);
    const blocks = [trimNewlines(this.formatUsage()), this.description];
    for (const group of this.groups) {
      if (!group.actions.length) continue;
      let text = `${group.title}:\n`;
      if (group.description) {
        text += group.description
          .split('\n')
          .map((line) => `  ${line}\n`)
          .join('');
        text += '\n';
      }
      text += group.actions.map((action) => formatter._formatAction(action)).join('');
      blocks.push(trimNewlines(text));
    }
    blocks.push(this.epilog);
    return blocks.join('\n\n') + '\n';
  }

  printUsageStderr(): void {
    host().writeStderr(this.formatUsage());
  }

  error(message: string): never {
    this.printUsageStderr();
    host().writeStderr(`${this.prog}: error: ${message}\n`);
    throw new CliExit(2);
  }

  parseArgs(args: readonly string[]): Record<string, unknown> {
    const namespace: Record<string, unknown> = {};
    for (const action of this.actions) {
      if (action.kind !== 'help') namespace[action.dest] = action.default ?? null;
    }
    let extras: string[];
    try {
      extras = this.parseKnownArgs(args, namespace);
    } catch (error) {
      if (error instanceof ArgumentError) this.error(error.toString());
      throw error;
    }
    if (extras.length) this.error(`unrecognized arguments: ${extras.join(' ')}`);
    return namespace;
  }

  /** _parse_optional: null for a positional, else the option tuples. */
  parseOptional(argString: string): [Action | null, string, string | null, string | null][] | null {
    if (!argString) return null;
    if (argString[0] !== '-') return null;
    const actions = this.optionStringActions;
    const exact = actions.get(argString);
    if (exact !== undefined) return [[exact, argString, null, null]];
    if (argString.length === 1) return null;
    const eq = argString.indexOf('=');
    if (eq >= 0) {
      const optionString = argString.slice(0, eq);
      const action = actions.get(optionString);
      if (action !== undefined) return [[action, optionString, '=', argString.slice(eq + 1)]];
    }
    const optionTuples = this.getOptionTuples(argString);
    if (optionTuples.length) return optionTuples;
    // A negative number is a positional (no option looks like one).
    if (/^-\.?[0-9]/.test(argString)) return null;
    if (argString.includes(' ')) return null;
    return [[null, argString, null, null]];
  }

  getOptionTuples(optionString: string): [Action | null, string, string | null, string | null][] {
    const result: [Action | null, string, string | null, string | null][] = [];
    const actions = this.optionStringActions;
    const eq = optionString.indexOf('=');
    const optionPrefix = eq >= 0 ? optionString.slice(0, eq) : optionString;
    const sep = eq >= 0 ? '=' : null;
    const explicitArg = eq >= 0 ? optionString.slice(eq + 1) : null;
    if (optionString[1] === '-') {
      for (const [option, action] of actions) {
        if (option.startsWith(optionPrefix)) result.push([action, option, sep, explicitArg]);
      }
    } else {
      const shortOptionPrefix = optionString.slice(0, 2);
      const shortExplicitArg = optionString.slice(2);
      for (const [option, action] of actions) {
        if (option === shortOptionPrefix) {
          result.push([action, option, '', shortExplicitArg]);
        } else if (option.startsWith(optionPrefix)) {
          result.push([action, option, sep, explicitArg]);
        }
      }
    }
    return result;
  }

  nargsPattern(action: Action): string {
    const option = action.optionStrings.length > 0;
    if (action.nargs === null) return option ? '([A])' : '(-*A-*)';
    if (action.nargs === '+') return option ? '(A+)' : '(-*A[A-]*)';
    return option ? `([AO]{${action.nargs}})` : `((?:-*A){${action.nargs}}-*)`;
  }

  matchArgument(action: Action, argStringsPattern: string): number {
    const match = new RegExp('^' + this.nargsPattern(action)).exec(argStringsPattern);
    if (match === null) {
      const message =
        action.nargs === null
          ? 'expected one argument'
          : action.nargs === '+'
            ? 'expected at least one argument'
            : `expected ${action.nargs} arguments`;
      throw new ArgumentError(action, message);
    }
    return match[1]!.length;
  }

  matchArgumentsPartial(actions: readonly Action[], argStringsPattern: string): number[] {
    for (let i = actions.length; i > 0; i--) {
      const pattern = actions
        .slice(0, i)
        .map((action) => this.nargsPattern(action))
        .join('');
      const match = new RegExp('^' + pattern).exec(argStringsPattern);
      if (match !== null) {
        const result = match.slice(1).map((group) => (group ?? '').length);
        const end = match[0].length;
        if (end < argStringsPattern.length && argStringsPattern[end] === 'O') {
          while (result.length && !result[result.length - 1]) result.pop();
        }
        return result;
      }
    }
    return [];
  }

  getValue(action: Action, argString: string): unknown {
    if (action.type === 'int') {
      // type=int: int(arg_string), or "invalid int value: 'x'".
      try {
        return parseInteger(argString);
      } catch {
        throw new ArgumentError(action, `invalid int value: ${quoteText(argString)}`);
      }
    }
    // A path argument is printed in diagnostics as pathlib prints it.
    return action.type === 'path' ? joinPath(argString) : argString;
  }

  checkValue(action: Action, value: unknown): void {
    const choices = action.choices;
    if (choices === undefined) return;
    if (choices.includes(value as string)) return;
    const shown = choices.map((choice) => quoteText(choice)).join(', ');
    const closest = closeMatch(String(value), choices);
    const message =
      closest !== null
        ? `invalid choice: ${quoteText(String(value))}, maybe you meant ${quoteText(closest)}? (choose from ${shown})`
        : `invalid choice: ${quoteText(String(value))} (choose from ${shown})`;
    throw new ArgumentError(action, message);
  }

  getValues(action: Action, argStrings: readonly string[]): unknown {
    if (argStrings.length === 1 && action.nargs === null) {
      const value = this.getValue(action, argStrings[0]!);
      this.checkValue(action, value);
      return value;
    }
    const value = argStrings.map((v) => this.getValue(action, v));
    for (const v of value) this.checkValue(action, v);
    return value;
  }

  /** _parse_known_args with intermixed=False and no '--' (main splits
   * it off before parsing). */
  parseKnownArgs(argStrings: readonly string[], namespace: Record<string, unknown>): string[] {
    const optionStringIndices = new Map<number, [Action | null, string, string | null, string | null][]>();
    const argStringPatternParts: string[] = [];
    for (let i = 0; i < argStrings.length; i++) {
      const argString = argStrings[i]!;
      if (argString === '--') {
        argStringPatternParts.push('-');
        for (i++; i < argStrings.length; i++) argStringPatternParts.push('A');
        break;
      }
      const optionTuples = this.parseOptional(argString);
      if (optionTuples === null) {
        argStringPatternParts.push('A');
      } else {
        optionStringIndices.set(i, optionTuples);
        argStringPatternParts.push('O');
      }
    }
    const argStringsPattern = argStringPatternParts.join('');
    const seenActions = new Set<Action>();

    const takeAction = (action: Action, argumentStrings: string[]): void => {
      seenActions.add(action);
      const argumentValues = this.getValues(action, argumentStrings);
      switch (action.kind) {
        case 'help':
          host().writeStdout(this.formatHelp());
          throw new CliExit(0);
        case 'store':
          namespace[action.dest] = argumentValues;
          break;
        case 'store_true':
          namespace[action.dest] = true;
          break;
        case 'store_false':
          namespace[action.dest] = false;
          break;
        case 'append':
          namespace[action.dest] = [...((namespace[action.dest] as unknown[] | null) ?? []), argumentValues];
          break;
      }
    };

    const extras: string[] = [];

    const consumeOptional = (startIndex: number): number => {
      const optionTuples = optionStringIndices.get(startIndex)!;
      if (optionTuples.length > 1) {
        const options = optionTuples.map(([, optionString]) => optionString).join(', ');
        throw new ArgumentError(
          null,
          `ambiguous option: ${argStrings[startIndex]} could match ${options}`,
        );
      }
      let [action, optionString, sep, explicitArg] = optionTuples[0]!;
      const actionTuples: [Action, string[]][] = [];
      let stop: number;
      for (;;) {
        if (action === null) {
          extras.push(argStrings[startIndex]!);
          return startIndex + 1;
        }
        if (explicitArg !== null) {
          const argCount = this.matchArgument(action, 'A');
          if (argCount === 0 && optionString[1] !== '-' && explicitArg !== '') {
            if (sep || explicitArg[0] === '-') {
              throw new ArgumentError(action, `ignored explicit argument ${quoteText(explicitArg)}`);
            }
            actionTuples.push([action, []]);
            const char = optionString[0]!;
            optionString = char + explicitArg[0];
            const found = this.optionStringActions.get(optionString);
            if (found !== undefined) {
              action = found;
              explicitArg = explicitArg.slice(1);
              if (!explicitArg) {
                sep = explicitArg = null;
              } else if (explicitArg[0] === '=') {
                sep = '=';
                explicitArg = explicitArg.slice(1);
              } else {
                sep = '';
              }
            } else {
              extras.push(char + explicitArg);
              stop = startIndex + 1;
              break;
            }
          } else if (argCount === 1) {
            stop = startIndex + 1;
            actionTuples.push([action, [explicitArg]]);
            break;
          } else {
            throw new ArgumentError(action, `ignored explicit argument ${quoteText(explicitArg)}`);
          }
        } else {
          const start = startIndex + 1;
          const selectedPatterns = argStringsPattern.slice(start);
          const argCount = this.matchArgument(action, selectedPatterns);
          stop = start + argCount;
          actionTuples.push([action, argStrings.slice(start, stop)]);
          break;
        }
      }
      for (const [a, args] of actionTuples) takeAction(a, args);
      return stop;
    };

    const positionals = this.actions.filter((action) => !action.optionStrings.length);

    const consumePositionals = (startIndex: number): number => {
      const selectedPattern = argStringsPattern.slice(startIndex);
      const argCounts = this.matchArgumentsPartial(positionals, selectedPattern);
      for (let k = 0; k < Math.min(positionals.length, argCounts.length); k++) {
        const action = positionals[k]!;
        const argCount = argCounts[k]!;
        const args = argStrings.slice(startIndex, startIndex + argCount);
        const dash = argStringsPattern.slice(startIndex, startIndex + argCount).indexOf('-');
        if (dash >= 0) args.splice(args.indexOf('--'), 1);
        startIndex += argCount;
        takeAction(action, args);
      }
      positionals.splice(0, argCounts.length);
      return startIndex;
    };

    let startIndex = 0;
    const maxOptionStringIndex = optionStringIndices.size ? Math.max(...optionStringIndices.keys()) : -1;
    while (startIndex <= maxOptionStringIndex) {
      let nextOptionStringIndex = startIndex;
      while (nextOptionStringIndex <= maxOptionStringIndex) {
        if (optionStringIndices.has(nextOptionStringIndex)) break;
        nextOptionStringIndex++;
      }
      if (startIndex !== nextOptionStringIndex) {
        const positionalsEndIndex = consumePositionals(startIndex);
        if (positionalsEndIndex > startIndex) {
          startIndex = positionalsEndIndex;
          continue;
        } else {
          startIndex = positionalsEndIndex;
        }
      }
      if (!optionStringIndices.has(startIndex)) {
        extras.push(...argStrings.slice(startIndex, nextOptionStringIndex));
        startIndex = nextOptionStringIndex;
      }
      startIndex = consumeOptional(startIndex);
    }
    const stopIndex = consumePositionals(startIndex);
    extras.push(...argStrings.slice(stopIndex));

    const requiredActions: string[] = [];
    for (const action of this.actions) {
      if (!seenActions.has(action) && action.required) requiredActions.push(getActionName(action)!);
    }
    if (requiredActions.length) {
      throw new ArgumentError(null, `the following arguments are required: ${requiredActions.join(', ')}`);
    }
    return extras;
  }
}

// ------------------------------------------------------------------ main

function isReportedError(error: unknown): boolean {
  // except (Diagnostic, OSError, UnicodeError)
  return (
    error instanceof Diagnostic ||
    error instanceof OSError ||
    error instanceof SourceEncodingError ||
    error instanceof PyUnicodeDecodeError
  );
}

export function main(argv: readonly string[], system: CliSystem = nodeSystem): number {
  argv = [...argv];
  // Everything after the first -- belongs to the program that --run
  // starts, so split it off before argparse, which would take it as more
  // source files.
  let programArguments: string[] = [];
  if (argv.includes('--')) {
    const split = argv.indexOf('--');
    [argv, programArguments] = [argv.slice(0, split), argv.slice(split + 1)];
  }
  const cli = new ArgumentParser(system.prog, DESCRIPTION, HELP_EPILOG);
  cli.addArgument(null, {
    optionStrings: [],
    dest: 'source',
    nargs: '+',
    kind: 'store',
    type: 'path',
    required: true,
    help: optionHelp(`
            jBC source files. The first is the main program; the others are
            the subroutines and functions it calls, linked into one program.
            `),
  });
  const inputs = cli.addArgumentGroup('input');
  cli.addArgument(inputs, {
    optionStrings: ['-I'],
    dest: 'directories',
    nargs: null,
    kind: 'append',
    type: 'path',
    default: [],
    metavar: 'DIR',
    required: false,
    help: optionHelp(`
            Search DIR for $INSERT and INCLUDE files, after the including
            file's directory. Repeat it to search several directories in order.
            `),
  });
  cli.addArgument(inputs, {
    optionStrings: ['--no-builtin-includes'],
    dest: 'builtin_includes',
    nargs: 0,
    kind: 'store_false',
    default: true,
    required: false,
    help: optionHelp(`
            Report a missing JBC.h instead of using jbcc's built-in copy. The
            built-in JBC.h defines only the constants the jBC guide's examples
            use, and jbcc says on stderr when it uses it. A JBC.h found on the
            include paths always wins.
            `),
  });
  cli.addArgument(inputs, {
    optionStrings: ['--source-encoding'],
    dest: 'source_encoding',
    nargs: null,
    kind: 'store',
    choices: [...SOURCE_ENCODINGS.keys()],
    default: 'utf-8',
    required: false,
    help: optionHelp(`
            utf-8 (default) decodes the sources as UTF-8 and reports invalid
            bytes. bytes keeps every source byte as is, for older code pages
            such as the T24 sources.
            `),
  });
  cli.addArgument(inputs, {
    optionStrings: ['--emulation'],
    dest: 'emulation',
    nargs: null,
    kind: 'store',
    choices: EMULATIONS,
    default: 'prime',
    required: false,
    help: optionHelp(`
            The jBASE emulation to follow, as JBCEMULATE names it. prime
            (default) is the emulation T24 runs under; jbase is jBASE's own.
            It decides, for example, the argument order of the CONVERT
            function, what LOCATE searches and the MATCH pattern codes.
            `),
  });
  const output = cli.addArgumentGroup('output and build');
  cli.addArgument(output, {
    optionStrings: ['-o'],
    dest: 'o',
    nargs: null,
    kind: 'store',
    type: 'path',
    metavar: 'OUTPUT',
    required: false,
    help: optionHelp(`
            Write the C program, or with --exe the executable, to OUTPUT.
            Required unless --run is given.
            `),
  });
  cli.addArgument(output, {
    optionStrings: ['--exe'],
    dest: 'exe',
    nargs: 0,
    kind: 'store_true',
    default: false,
    required: false,
    help: optionHelp(`
            Build a native executable with the C compiler named by CC, adding
            CC_FLAGS, instead of writing C.
            `),
  });
  cli.addArgument(output, {
    optionStrings: ['--run'],
    dest: 'run',
    nargs: 0,
    kind: 'store_true',
    default: false,
    required: false,
    help: optionHelp(`
            Build a native executable and run it, passing on its exit status.
            Without -o the executable lives in a temporary directory.
            Arguments after -- go to the program, as SENTENCE() sees them:
            jbcc --run calc.b -- 3 4 +
            `),
  });
  cli.addArgument(output, {
    optionStrings: ['-v', '--verbose'],
    dest: 'verbose',
    nargs: 0,
    kind: 'store_true',
    default: false,
    required: false,
    help: 'Print each external command, such as the C compiler, to stderr.',
  });
  const diagnostics = cli.addArgumentGroup('diagnostics');
  cli.addArgument(diagnostics, {
    optionStrings: ['--tafj-syntax'],
    dest: 'tafj_syntax',
    nargs: 0,
    kind: 'store_true',
    default: false,
    required: false,
    help: optionHelp(`
            Accept what TAFJ, for which T24 R19 was written, takes and TAFC's
            jbccom refuses: a reserved word such as KEY, DATE or PROGRAM as a
            name, SELECT of an expression, and @COMPANYNO, @SYS_BELL and
            @USER_NO. By default jbcc refuses them, as jbccom does.
            `),
  });
  cli.addArgument(diagnostics, {
    optionStrings: ['--tafc-strict'],
    dest: 'tafc_strict',
    nargs: 0,
    kind: 'store_true',
    default: false,
    required: false,
    help: optionHelp(`
            Also refuse what TAFC PB201214's jcompile refuses and jbcc takes
            by default, such as empty parentheses in SUBROUTINE NAME() and
            CALL NAME(), THEN or ELSE after WRITE, and OSBREAD without AT.
            `),
  });
  cli.addArgument(diagnostics, {
    optionStrings: ['--defer-unassigned-reads'],
    dest: 'defer_unassigned_reads',
    nargs: 0,
    kind: 'store_true',
    default: false,
    required: false,
    help: optionHelp(`
            The default: when jbcc cannot prove that a variable is assigned
            before it is read, it warns and checks the read at runtime,
            which warns and uses '', as TAFC does.
            `),
  });
  cli.addArgument(diagnostics, {
    optionStrings: ['--reject-unassigned-reads'],
    dest: 'reject_unassigned_reads',
    nargs: 0,
    kind: 'store_true',
    default: false,
    required: false,
    help: optionHelp(`
            Reject a program that reads a variable jbcc cannot prove is
            assigned, instead of checking the read at runtime.
            `),
  });
  const memory = cli.addArgumentGroup(
    'in-memory test backend',
    optionHelp(`
            Programs that OPEN files can run against empty in-memory files,
            without a database.
            `),
  );
  cli.addArgument(memory, {
    optionStrings: ['--memory-file'],
    dest: 'memory_files',
    nargs: null,
    kind: 'append',
    default: [],
    metavar: 'NAME',
    required: false,
    help: 'Provide an empty in-memory file NAME. Repeatable.',
  });
  cli.addArgument(memory, {
    optionStrings: ['--memory-dict'],
    dest: 'memory_dicts',
    nargs: null,
    kind: 'append',
    default: [],
    metavar: 'NAME',
    required: false,
    help: 'Provide an empty dictionary section for file NAME. Repeatable.',
  });
  cli.addArgument(memory, {
    optionStrings: ['--memory-lock'],
    dest: 'memory_locks',
    nargs: 2,
    kind: 'append',
    default: [],
    metavar: ['FILE', 'KEY'],
    required: false,
    help: optionHelp(`
            Make record KEY of in-memory file FILE look locked by another
            process, to exercise LOCKED clauses. FILE must also be given with
            --memory-file. Repeatable.
            `),
  });
  const usage = cli.formatUsage();
  cli.usage = usage.slice('usage: '.length).trimEnd() + ' [-- ARGUMENT ...]';
  const args = cli.parseArgs(argv);
  const o = args.o as string | null;
  const source = args.source as string[];
  if (o === null && !args.run) {
    cli.error('the following arguments are required: -o');
  }
  if (args.tafc_strict && args.tafj_syntax) {
    cli.error('--tafc-strict and --tafj-syntax cannot be used together');
  }
  if (programArguments.length && !args.run) {
    cli.error('arguments after -- need --run');
  }
  try {
    if (o !== null && source.some((p) => host().resolve(o) === host().resolve(p))) {
      throw new Diagnostic('source and output paths must differ');
    }
    let result: string;
    let libraries: string[];
    try {
      [result, libraries] = compileProgram(
        source,
        args.directories as string[],
        args.memory_files as string[],
        args.memory_dicts as string[],
        args.memory_locks as MemoryLock[],
        {
          sourceEncoding: args.source_encoding as string,
          deferUnassignedReads: !args.reject_unassigned_reads,
          builtinIncludes: args.builtin_includes as boolean,
          emulation: args.emulation as string,
          unitOptions: {
            ...(args.tafj_syntax ? { tafjSyntax: true } : {}),
            ...(args.tafc_strict ? { tafcStrict: true } : {}),
          },
        },
      );
    } catch (error) {
      system.onProgram?.({ error });
      throw error;
    }
    system.onProgram?.({ source: result, libraries });
    if (args.exe || args.run) {
      const directory = o === null ? system.makeTempDir({ prefix: 'jbcc-' }) : null;
      try {
        const binary = o ?? joinPath(directory!, 'program');
        buildExecutable(result, binary, libraries, { verbose: args.verbose as boolean }, system);
        if (args.run) {
          const completed = runDriverCommand(
            [system.absolute(binary), ...programArguments],
            { verbose: args.verbose as boolean },
            system,
          );
          const status = completed.returncode;
          return status >= 0 ? status : 128 - status;
        }
      } finally {
        if (directory !== null) system.removeDir(directory);
      }
      return 0;
    }
    system.writeFileAtomic(o!, result);
  } catch (error) {
    if (isReportedError(error)) {
      // print(error): str() of each of these is its message.
      printStderr((error as Error).message);
      return 1;
    }
    throw error;
  }
  return 0;
}
