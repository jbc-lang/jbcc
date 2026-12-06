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
import { PyPath } from './path.ts';
import { dedent, PyOSError, pyInt, repr, strip } from './py.ts';
import { EMULATIONS, SOURCE_ENCODINGS } from './tables.ts';
import {
  build_executable,
  compile_program,
  type DriverSystem,
  type MemoryLock,
  run_driver_command,
} from './linker.ts';
import { nodeSystem } from './node-host.ts';

/** What main needs from the operating system besides the Host. */
export interface CliSystem extends DriverSystem {
  /** argparse's prog: os.path.basename(sys.argv[0]), normally 'jbcc'. */
  prog: string;
  /** NamedTemporaryFile(dir=path.parent, delete=False) written with
   * text as UTF-8, then os.replace onto path; the temporary file is
   * removed if anything fails. */
  writeFileAtomic(path: PyPath, text: string): void;
  /** Path.absolute(): the path joined to the working directory, not
   * normalized. */
  absolute(path: PyPath): PyPath;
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
  _format_action(action: Action): string {
    const lines = [`  ${format_invocation(action)}\n`];
    for (const line of (action.help ?? '').split('\n')) lines.push(`        ${line}\n`);
    return lines.join('') + '\n';
  }

  /** HelpFormatter._format_usage for jbcc's actions with prefix 'usage: '
   * and no usage given: the usage wrapped to the formatter's width. */
  _format_usage(actions: readonly Action[]): string {
    const prefix = 'usage: ';
    const text_width = 80;
    const prog = this.prog;
    const opt_parts: string[] = [];
    const pos_parts: string[] = [];
    for (const action of actions) {
      if (!action.option_strings.length) {
        pos_parts.push(format_args(action));
      } else if (action.nargs === 0) {
        opt_parts.push(`[${action.option_strings[0]}]`);
      } else {
        opt_parts.push(`[${action.option_strings[0]} ${format_args(action)}]`);
      }
    }
    const parts = [...opt_parts, ...pos_parts];
    let usage = [prog, ...parts].filter((part) => part).join(' ');
    if (prefix.length + usage.length > text_width) {
      const get_lines = (parts: readonly string[], indent: string, prefix: string | null = null): string[] => {
        const lines: string[] = [];
        let line: string[] = [];
        const indent_length = indent.length;
        let line_len = prefix !== null ? prefix.length - 1 : indent_length - 1;
        for (const part of parts) {
          if (line_len + 1 + part.length > text_width && line.length) {
            lines.push(indent + line.join(' '));
            line = [];
            line_len = indent_length - 1;
          }
          line.push(part);
          line_len += part.length + 1;
        }
        if (line.length) lines.push(indent + line.join(' '));
        if (prefix !== null) lines[0] = lines[0]!.slice(indent_length);
        return lines;
      };
      let lines: string[];
      if (prefix.length + prog.length <= 0.75 * text_width) {
        const indent = ' '.repeat(prefix.length + prog.length + 1);
        if (opt_parts.length) {
          lines = get_lines([prog, ...opt_parts], indent, prefix);
          lines.push(...get_lines(pos_parts, indent));
        } else if (pos_parts.length) {
          lines = get_lines([prog, ...pos_parts], indent, prefix);
        } else {
          lines = [prog];
        }
      } else {
        const indent = ' '.repeat(prefix.length);
        lines = get_lines([...opt_parts, ...pos_parts], indent);
        if (lines.length > 1) {
          lines = [...get_lines(opt_parts, indent), ...get_lines(pos_parts, indent)];
        }
        lines = [prog, ...lines];
      }
      usage = lines.join('\n');
    }
    return `${prefix}${usage}\n`;
  }
}

/** Dedent a help block written as an indented triple-quoted string. */
export function option_help(text: string): string {
  return strip(dedent(text), '\n');
}

export const HELP_EPILOG = option_help(`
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
  option_strings: string[];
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
    const name = get_action_name(this.argument);
    return name === null ? this.message : `argument ${name}: ${this.message}`;
  }
}

function get_action_name(argument: Action | null): string | null {
  if (argument === null) return null;
  if (argument.option_strings.length) return argument.option_strings.join('/');
  if (typeof argument.metavar === 'string') return argument.metavar;
  return argument.dest;
}

function format_args(action: Action): string {
  // _metavar_formatter: the metavar, the choices, or the default metavar
  // (dest for a positional, DEST for an option).
  const default_metavar = action.option_strings.length ? action.dest.toUpperCase() : action.dest;
  const metavar = action.metavar ?? (action.choices ? `{${action.choices.join(',')}}` : default_metavar);
  const names = typeof metavar === 'string' ? [metavar, metavar] : metavar;
  if (action.nargs === null) return names[0]!;
  if (action.nargs === '+') return `${names[0]} [${names[1]} ...]`;
  return names.slice(0, action.nargs).join(' ');
}

function format_invocation(action: Action): string {
  if (!action.option_strings.length) {
    const default_metavar = action.dest;
    const metavar = action.metavar ?? (action.choices ? `{${action.choices.join(',')}}` : default_metavar);
    return typeof metavar === 'string' ? metavar : metavar[0]!;
  }
  if (action.nargs === 0) return action.option_strings.join(', ');
  const args = format_args(action);
  return action.option_strings.map((option) => `${option} ${args}`).join(', ');
}

/** difflib.SequenceMatcher(None, a, b).ratio(), on code points. */
function sequence_ratio(a: readonly string[], b: readonly string[]): number {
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
  const find_longest_match = (alo: number, ahi: number, blo: number, bhi: number): [number, number, number] => {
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
    const [i, j, k] = find_longest_match(alo, ahi, blo, bhi);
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
function close_match(word: string, possibilities: readonly string[]): string | null {
  const b = [...word];
  let best: [number, string] | null = null;
  for (const x of possibilities) {
    const score = sequence_ratio([...x], b);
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
      option_strings: ['-h', '--help'],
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

  add_argument(group: Group | null, action: Action): void {
    this.actions.push(action);
    (group ?? (action.option_strings.length ? this.groups[1]! : this.groups[0]!)).actions.push(action);
  }

  add_argument_group(title: string, description?: string): Group {
    const group: Group = { title, description, actions: [] };
    this.groups.push(group);
    return group;
  }

  get option_string_actions(): Map<string, Action> {
    const map = new Map<string, Action>();
    for (const action of this.actions) for (const option of action.option_strings) map.set(option, action);
    return map;
  }

  format_usage(): string {
    if (this.usage !== null) return `usage: ${this.usage}\n`;
    return new BlockHelpFormatter(this.prog)._format_usage(this.actions);
  }

  format_help(): string {
    const formatter = new BlockHelpFormatter(this.prog);
    const blocks = [strip(this.format_usage(), '\n'), this.description];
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
      text += group.actions.map((action) => formatter._format_action(action)).join('');
      blocks.push(strip(text, '\n'));
    }
    blocks.push(this.epilog);
    return blocks.join('\n\n') + '\n';
  }

  print_usage_stderr(): void {
    host().writeStderr(this.format_usage());
  }

  error(message: string): never {
    this.print_usage_stderr();
    host().writeStderr(`${this.prog}: error: ${message}\n`);
    throw new CliExit(2);
  }

  parse_args(args: readonly string[]): Record<string, unknown> {
    const namespace: Record<string, unknown> = {};
    for (const action of this.actions) {
      if (action.kind !== 'help') namespace[action.dest] = action.default ?? null;
    }
    let extras: string[];
    try {
      extras = this.parse_known_args(args, namespace);
    } catch (error) {
      if (error instanceof ArgumentError) this.error(error.toString());
      throw error;
    }
    if (extras.length) this.error(`unrecognized arguments: ${extras.join(' ')}`);
    return namespace;
  }

  /** _parse_optional: null for a positional, else the option tuples. */
  parse_optional(arg_string: string): [Action | null, string, string | null, string | null][] | null {
    if (!arg_string) return null;
    if (arg_string[0] !== '-') return null;
    const actions = this.option_string_actions;
    const exact = actions.get(arg_string);
    if (exact !== undefined) return [[exact, arg_string, null, null]];
    if (arg_string.length === 1) return null;
    const eq = arg_string.indexOf('=');
    if (eq >= 0) {
      const option_string = arg_string.slice(0, eq);
      const action = actions.get(option_string);
      if (action !== undefined) return [[action, option_string, '=', arg_string.slice(eq + 1)]];
    }
    const option_tuples = this.get_option_tuples(arg_string);
    if (option_tuples.length) return option_tuples;
    // A negative number is a positional (no option looks like one).
    if (/^-\.?[0-9]/.test(arg_string)) return null;
    if (arg_string.includes(' ')) return null;
    return [[null, arg_string, null, null]];
  }

  get_option_tuples(option_string: string): [Action | null, string, string | null, string | null][] {
    const result: [Action | null, string, string | null, string | null][] = [];
    const actions = this.option_string_actions;
    const eq = option_string.indexOf('=');
    const option_prefix = eq >= 0 ? option_string.slice(0, eq) : option_string;
    const sep = eq >= 0 ? '=' : null;
    const explicit_arg = eq >= 0 ? option_string.slice(eq + 1) : null;
    if (option_string[1] === '-') {
      for (const [option, action] of actions) {
        if (option.startsWith(option_prefix)) result.push([action, option, sep, explicit_arg]);
      }
    } else {
      const short_option_prefix = option_string.slice(0, 2);
      const short_explicit_arg = option_string.slice(2);
      for (const [option, action] of actions) {
        if (option === short_option_prefix) {
          result.push([action, option, '', short_explicit_arg]);
        } else if (option.startsWith(option_prefix)) {
          result.push([action, option, sep, explicit_arg]);
        }
      }
    }
    return result;
  }

  nargs_pattern(action: Action): string {
    const option = action.option_strings.length > 0;
    if (action.nargs === null) return option ? '([A])' : '(-*A-*)';
    if (action.nargs === '+') return option ? '(A+)' : '(-*A[A-]*)';
    return option ? `([AO]{${action.nargs}})` : `((?:-*A){${action.nargs}}-*)`;
  }

  match_argument(action: Action, arg_strings_pattern: string): number {
    const match = new RegExp('^' + this.nargs_pattern(action)).exec(arg_strings_pattern);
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

  match_arguments_partial(actions: readonly Action[], arg_strings_pattern: string): number[] {
    for (let i = actions.length; i > 0; i--) {
      const pattern = actions
        .slice(0, i)
        .map((action) => this.nargs_pattern(action))
        .join('');
      const match = new RegExp('^' + pattern).exec(arg_strings_pattern);
      if (match !== null) {
        const result = match.slice(1).map((group) => (group ?? '').length);
        const end = match[0].length;
        if (end < arg_strings_pattern.length && arg_strings_pattern[end] === 'O') {
          while (result.length && !result[result.length - 1]) result.pop();
        }
        return result;
      }
    }
    return [];
  }

  get_value(action: Action, arg_string: string): unknown {
    if (action.type === 'int') {
      // type=int: int(arg_string), or "invalid int value: 'x'".
      try {
        return pyInt(arg_string);
      } catch {
        throw new ArgumentError(action, `invalid int value: ${repr(arg_string)}`);
      }
    }
    return action.type === 'path' ? new PyPath(arg_string) : arg_string;
  }

  check_value(action: Action, value: unknown): void {
    const choices = action.choices;
    if (choices === undefined) return;
    if (choices.includes(value as string)) return;
    const shown = choices.map((choice) => repr(choice)).join(', ');
    const closest = close_match(String(value), choices);
    const message =
      closest !== null
        ? `invalid choice: ${repr(String(value))}, maybe you meant ${repr(closest)}? (choose from ${shown})`
        : `invalid choice: ${repr(String(value))} (choose from ${shown})`;
    throw new ArgumentError(action, message);
  }

  get_values(action: Action, arg_strings: readonly string[]): unknown {
    if (arg_strings.length === 1 && action.nargs === null) {
      const value = this.get_value(action, arg_strings[0]!);
      this.check_value(action, value);
      return value;
    }
    const value = arg_strings.map((v) => this.get_value(action, v));
    for (const v of value) this.check_value(action, v);
    return value;
  }

  /** _parse_known_args with intermixed=False and no '--' (main splits
   * it off before parsing). */
  parse_known_args(arg_strings: readonly string[], namespace: Record<string, unknown>): string[] {
    const option_string_indices = new Map<number, [Action | null, string, string | null, string | null][]>();
    const arg_string_pattern_parts: string[] = [];
    for (let i = 0; i < arg_strings.length; i++) {
      const arg_string = arg_strings[i]!;
      if (arg_string === '--') {
        arg_string_pattern_parts.push('-');
        for (i++; i < arg_strings.length; i++) arg_string_pattern_parts.push('A');
        break;
      }
      const option_tuples = this.parse_optional(arg_string);
      if (option_tuples === null) {
        arg_string_pattern_parts.push('A');
      } else {
        option_string_indices.set(i, option_tuples);
        arg_string_pattern_parts.push('O');
      }
    }
    const arg_strings_pattern = arg_string_pattern_parts.join('');
    const seen_actions = new Set<Action>();

    const take_action = (action: Action, argument_strings: string[]): void => {
      seen_actions.add(action);
      const argument_values = this.get_values(action, argument_strings);
      switch (action.kind) {
        case 'help':
          host().writeStdout(this.format_help());
          throw new CliExit(0);
        case 'store':
          namespace[action.dest] = argument_values;
          break;
        case 'store_true':
          namespace[action.dest] = true;
          break;
        case 'store_false':
          namespace[action.dest] = false;
          break;
        case 'append':
          namespace[action.dest] = [...((namespace[action.dest] as unknown[] | null) ?? []), argument_values];
          break;
      }
    };

    const extras: string[] = [];

    const consume_optional = (start_index: number): number => {
      const option_tuples = option_string_indices.get(start_index)!;
      if (option_tuples.length > 1) {
        const options = option_tuples.map(([, option_string]) => option_string).join(', ');
        throw new ArgumentError(
          null,
          `ambiguous option: ${arg_strings[start_index]} could match ${options}`,
        );
      }
      let [action, option_string, sep, explicit_arg] = option_tuples[0]!;
      const action_tuples: [Action, string[]][] = [];
      let stop: number;
      for (;;) {
        if (action === null) {
          extras.push(arg_strings[start_index]!);
          return start_index + 1;
        }
        if (explicit_arg !== null) {
          const arg_count = this.match_argument(action, 'A');
          if (arg_count === 0 && option_string[1] !== '-' && explicit_arg !== '') {
            if (sep || explicit_arg[0] === '-') {
              throw new ArgumentError(action, `ignored explicit argument ${repr(explicit_arg)}`);
            }
            action_tuples.push([action, []]);
            const char = option_string[0]!;
            option_string = char + explicit_arg[0];
            const found = this.option_string_actions.get(option_string);
            if (found !== undefined) {
              action = found;
              explicit_arg = explicit_arg.slice(1);
              if (!explicit_arg) {
                sep = explicit_arg = null;
              } else if (explicit_arg[0] === '=') {
                sep = '=';
                explicit_arg = explicit_arg.slice(1);
              } else {
                sep = '';
              }
            } else {
              extras.push(char + explicit_arg);
              stop = start_index + 1;
              break;
            }
          } else if (arg_count === 1) {
            stop = start_index + 1;
            action_tuples.push([action, [explicit_arg]]);
            break;
          } else {
            throw new ArgumentError(action, `ignored explicit argument ${repr(explicit_arg)}`);
          }
        } else {
          const start = start_index + 1;
          const selected_patterns = arg_strings_pattern.slice(start);
          const arg_count = this.match_argument(action, selected_patterns);
          stop = start + arg_count;
          action_tuples.push([action, arg_strings.slice(start, stop)]);
          break;
        }
      }
      for (const [a, args] of action_tuples) take_action(a, args);
      return stop;
    };

    const positionals = this.actions.filter((action) => !action.option_strings.length);

    const consume_positionals = (start_index: number): number => {
      const selected_pattern = arg_strings_pattern.slice(start_index);
      const arg_counts = this.match_arguments_partial(positionals, selected_pattern);
      for (let k = 0; k < Math.min(positionals.length, arg_counts.length); k++) {
        const action = positionals[k]!;
        const arg_count = arg_counts[k]!;
        const args = arg_strings.slice(start_index, start_index + arg_count);
        const dash = arg_strings_pattern.slice(start_index, start_index + arg_count).indexOf('-');
        if (dash >= 0) args.splice(args.indexOf('--'), 1);
        start_index += arg_count;
        take_action(action, args);
      }
      positionals.splice(0, arg_counts.length);
      return start_index;
    };

    let start_index = 0;
    const max_option_string_index = option_string_indices.size ? Math.max(...option_string_indices.keys()) : -1;
    while (start_index <= max_option_string_index) {
      let next_option_string_index = start_index;
      while (next_option_string_index <= max_option_string_index) {
        if (option_string_indices.has(next_option_string_index)) break;
        next_option_string_index++;
      }
      if (start_index !== next_option_string_index) {
        const positionals_end_index = consume_positionals(start_index);
        if (positionals_end_index > start_index) {
          start_index = positionals_end_index;
          continue;
        } else {
          start_index = positionals_end_index;
        }
      }
      if (!option_string_indices.has(start_index)) {
        extras.push(...arg_strings.slice(start_index, next_option_string_index));
        start_index = next_option_string_index;
      }
      start_index = consume_optional(start_index);
    }
    const stop_index = consume_positionals(start_index);
    extras.push(...arg_strings.slice(stop_index));

    const required_actions: string[] = [];
    for (const action of this.actions) {
      if (!seen_actions.has(action) && action.required) required_actions.push(get_action_name(action)!);
    }
    if (required_actions.length) {
      throw new ArgumentError(null, `the following arguments are required: ${required_actions.join(', ')}`);
    }
    return extras;
  }
}

// ------------------------------------------------------------------ main

function is_reported_error(error: unknown): boolean {
  // except (Diagnostic, OSError, UnicodeError)
  return (
    error instanceof Diagnostic ||
    error instanceof PyOSError ||
    error instanceof SourceEncodingError ||
    error instanceof PyUnicodeDecodeError
  );
}

export function main(argv: readonly string[], system: CliSystem = nodeSystem): number {
  argv = [...argv];
  // Everything after the first -- belongs to the program that --run
  // starts, so split it off before argparse, which would take it as more
  // source files.
  let program_arguments: string[] = [];
  if (argv.includes('--')) {
    const split = argv.indexOf('--');
    [argv, program_arguments] = [argv.slice(0, split), argv.slice(split + 1)];
  }
  const cli = new ArgumentParser(system.prog, DESCRIPTION, HELP_EPILOG);
  cli.add_argument(null, {
    option_strings: [],
    dest: 'source',
    nargs: '+',
    kind: 'store',
    type: 'path',
    required: true,
    help: option_help(`
            jBC source files. The first is the main program; the others are
            the subroutines and functions it calls, linked into one program.
            `),
  });
  const inputs = cli.add_argument_group('input');
  cli.add_argument(inputs, {
    option_strings: ['-I'],
    dest: 'directories',
    nargs: null,
    kind: 'append',
    type: 'path',
    default: [],
    metavar: 'DIR',
    required: false,
    help: option_help(`
            Search DIR for $INSERT and INCLUDE files, after the including
            file's directory. Repeat it to search several directories in order.
            `),
  });
  cli.add_argument(inputs, {
    option_strings: ['--no-builtin-includes'],
    dest: 'builtin_includes',
    nargs: 0,
    kind: 'store_false',
    default: true,
    required: false,
    help: option_help(`
            Report a missing JBC.h instead of using jbcc's built-in copy. The
            built-in JBC.h defines only the constants the jBC guide's examples
            use, and jbcc says on stderr when it uses it. A JBC.h found on the
            include paths always wins.
            `),
  });
  cli.add_argument(inputs, {
    option_strings: ['--source-encoding'],
    dest: 'source_encoding',
    nargs: null,
    kind: 'store',
    choices: [...SOURCE_ENCODINGS.keys()],
    default: 'utf-8',
    required: false,
    help: option_help(`
            utf-8 (default) decodes the sources as UTF-8 and reports invalid
            bytes. bytes keeps every source byte as is, for older code pages
            such as the T24 sources.
            `),
  });
  cli.add_argument(inputs, {
    option_strings: ['--emulation'],
    dest: 'emulation',
    nargs: null,
    kind: 'store',
    choices: EMULATIONS,
    default: 'prime',
    required: false,
    help: option_help(`
            The jBASE emulation to follow, as JBCEMULATE names it. prime
            (default) is the emulation T24 runs under; jbase is jBASE's own.
            It decides, for example, the argument order of the CONVERT
            function, what LOCATE searches and the MATCH pattern codes.
            `),
  });
  const output = cli.add_argument_group('output and build');
  cli.add_argument(output, {
    option_strings: ['-o'],
    dest: 'o',
    nargs: null,
    kind: 'store',
    type: 'path',
    metavar: 'OUTPUT',
    required: false,
    help: option_help(`
            Write the C program, or with --exe the executable, to OUTPUT.
            Required unless --run is given.
            `),
  });
  cli.add_argument(output, {
    option_strings: ['--exe'],
    dest: 'exe',
    nargs: 0,
    kind: 'store_true',
    default: false,
    required: false,
    help: option_help(`
            Build a native executable with the C compiler named by CC, adding
            CC_FLAGS, instead of writing C.
            `),
  });
  cli.add_argument(output, {
    option_strings: ['--run'],
    dest: 'run',
    nargs: 0,
    kind: 'store_true',
    default: false,
    required: false,
    help: option_help(`
            Build a native executable and run it, passing on its exit status.
            Without -o the executable lives in a temporary directory.
            Arguments after -- go to the program, as SENTENCE() sees them:
            jbcc --run calc.b -- 3 4 +
            `),
  });
  cli.add_argument(output, {
    option_strings: ['-v', '--verbose'],
    dest: 'verbose',
    nargs: 0,
    kind: 'store_true',
    default: false,
    required: false,
    help: 'Print each external command, such as the C compiler, to stderr.',
  });
  const diagnostics = cli.add_argument_group('diagnostics');
  cli.add_argument(diagnostics, {
    option_strings: ['--tafj-syntax'],
    dest: 'tafj_syntax',
    nargs: 0,
    kind: 'store_true',
    default: false,
    required: false,
    help: option_help(`
            Accept what TAFJ, for which T24 R19 was written, takes and TAFC's
            jbccom refuses: a reserved word such as KEY, DATE or PROGRAM as a
            name, SELECT of an expression, and @COMPANYNO, @SYS_BELL and
            @USER_NO. By default jbcc refuses them, as jbccom does.
            `),
  });
  cli.add_argument(diagnostics, {
    option_strings: ['--tafc-strict'],
    dest: 'tafc_strict',
    nargs: 0,
    kind: 'store_true',
    default: false,
    required: false,
    help: option_help(`
            Also refuse what TAFC PB201214's jcompile refuses and jbcc takes
            by default, such as empty parentheses in SUBROUTINE NAME() and
            CALL NAME(), THEN or ELSE after WRITE, and OSBREAD without AT.
            `),
  });
  cli.add_argument(diagnostics, {
    option_strings: ['--defer-unassigned-reads'],
    dest: 'defer_unassigned_reads',
    nargs: 0,
    kind: 'store_true',
    default: false,
    required: false,
    help: option_help(`
            The default: when jbcc cannot prove that a variable is assigned
            before it is read, it warns and checks the read at runtime,
            which warns and uses '', as TAFC does.
            `),
  });
  cli.add_argument(diagnostics, {
    option_strings: ['--reject-unassigned-reads'],
    dest: 'reject_unassigned_reads',
    nargs: 0,
    kind: 'store_true',
    default: false,
    required: false,
    help: option_help(`
            Reject a program that reads a variable jbcc cannot prove is
            assigned, instead of checking the read at runtime.
            `),
  });
  const memory = cli.add_argument_group(
    'in-memory test backend',
    option_help(`
            Programs that OPEN files can run against empty in-memory files,
            without a database.
            `),
  );
  cli.add_argument(memory, {
    option_strings: ['--memory-file'],
    dest: 'memory_files',
    nargs: null,
    kind: 'append',
    default: [],
    metavar: 'NAME',
    required: false,
    help: 'Provide an empty in-memory file NAME. Repeatable.',
  });
  cli.add_argument(memory, {
    option_strings: ['--memory-dict'],
    dest: 'memory_dicts',
    nargs: null,
    kind: 'append',
    default: [],
    metavar: 'NAME',
    required: false,
    help: 'Provide an empty dictionary section for file NAME. Repeatable.',
  });
  cli.add_argument(memory, {
    option_strings: ['--memory-lock'],
    dest: 'memory_locks',
    nargs: 2,
    kind: 'append',
    default: [],
    metavar: ['FILE', 'KEY'],
    required: false,
    help: option_help(`
            Make record KEY of in-memory file FILE look locked by another
            process, to exercise LOCKED clauses. FILE must also be given with
            --memory-file. Repeatable.
            `),
  });
  const usage = cli.format_usage();
  cli.usage = usage.slice('usage: '.length).trimEnd() + ' [-- ARGUMENT ...]';
  const args = cli.parse_args(argv);
  const o = args.o as PyPath | null;
  const source = args.source as PyPath[];
  if (o === null && !args.run) {
    cli.error('the following arguments are required: -o');
  }
  if (args.tafc_strict && args.tafj_syntax) {
    cli.error('--tafc-strict and --tafj-syntax cannot be used together');
  }
  if (program_arguments.length && !args.run) {
    cli.error('arguments after -- need --run');
  }
  try {
    if (o !== null && source.some((p) => host().resolve(o).equals(host().resolve(p)))) {
      throw new Diagnostic('source and output paths must differ');
    }
    let result: string;
    let libraries: string[];
    try {
      [result, libraries] = compile_program(
        source,
        args.directories as PyPath[],
        args.memory_files as string[],
        args.memory_dicts as string[],
        args.memory_locks as MemoryLock[],
        {
          source_encoding: args.source_encoding as string,
          defer_unassigned_reads: !args.reject_unassigned_reads,
          builtin_includes: args.builtin_includes as boolean,
          emulation: args.emulation as string,
          unit_options: Object.fromEntries(
            (['tafj_syntax', 'tafc_strict'] as const).filter((name) => args[name]).map((name) => [name, true]),
          ),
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
        const binary = o ?? new PyPath(directory!).join('program');
        build_executable(result, binary, libraries, { verbose: args.verbose as boolean }, system);
        if (args.run) {
          const completed = run_driver_command(
            [String(system.absolute(binary)), ...program_arguments],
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
    if (is_reported_error(error)) {
      // print(error): str() of each of these is its message.
      printStderr((error as Error).message);
      return 1;
    }
    throw error;
  }
  return 0;
}
