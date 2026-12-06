// The part of Python's argparse the TAFC tools use, with the same usage,
// help and error text: optionals (store, store_true, nargs '?' with a
// const, nargs N, type, choices, defaults), positionals (nargs None, N,
// '+' and '*') and one required group of subcommands. The prog is the
// script's file name, as sys.argv[0] gives argparse.
//
// The parsing follows argparse's _parse_known_args: option strings are
// classified first (an unknown "-x" is an option, a negative number is
// not), positionals are consumed in chunks between options, and a
// subcommand takes every string after it. Help goes to stdout and exits
// with status 0; an error prints the usage and "PROG: error: MESSAGE" on
// stderr and exits with status 2.

import path from 'node:path';

/** A type conversion: returns the value or throws (argparse's
 * ValueError/TypeError) for "invalid NAME value: 'TEXT'". */
export type ArgType = { name: string; convert: (text: string) => unknown };

/** int(text): Python accepts surrounding whitespace and underscores
 * between digits, and a sign. */
export const INT: ArgType = {
  name: 'int',
  convert(text: string): number {
    const trimmed = text.trim();
    if (!/^[-+]?[0-9]+(_[0-9]+)*$/.test(trimmed)) throw new Error('invalid');
    return Number(trimmed.replaceAll('_', ''));
  },
};

/** Path(text): never fails. The value is the text. */
export const PATH: ArgType = { name: 'Path', convert: (text: string) => text };

type Nargs = null | '?' | '*' | '+' | number | 'PARSER';

type Action = {
  option_strings: string[];
  dest: string;
  nargs: Nargs;
  kind: 'store' | 'store_true' | 'help' | 'parsers';
  const?: unknown;
  default?: unknown;
  type?: ArgType;
  choices?: string[];
  required: boolean;
  help?: string;
  metavar?: string;
  /** For the subcommands: the parsers and their help, in order. */
  parsers?: Map<string, ArgumentParser>;
  choices_help?: [string, string | undefined][];
};

export class ParserExit {
  constructor(readonly status: number) {}
}

class ArgumentError {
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
  if (argument.metavar !== undefined) return argument.metavar;
  return argument.dest;
}

function repr(text: string): string {
  // repr() of a str without quotes or backslashes in it, which is all the
  // choices and values here hold; otherwise Python's quoting rules.
  if (!text.includes("'")) return `'${text.replaceAll('\\', '\\\\')}'`;
  if (!text.includes('"')) return `"${text.replaceAll('\\', '\\\\')}"`;
  return `'${text.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`;
}

// ------------------------------------------------------------- textwrap

// textwrap.TextWrapper.wordsep_re, with ASCII \w (the help is ASCII).
const LETTER = '[A-Za-z_]';
const WORDSEP_RE = new RegExp(
  '([\\t\\n\\x0b\\x0c\\r ]+' +
    '|(?<=[A-Za-z0-9_!"\'&.,?])-{2,}(?=[A-Za-z0-9_])' +
    '|[^\\t\\n\\x0b\\x0c\\r ]+?(?:' +
    `-(?:(?<=${LETTER}{2}-)|(?<=${LETTER}-${LETTER}-))(?=${LETTER}-?${LETTER})` +
    '|(?=[\\t\\n\\x0b\\x0c\\r ]|$)' +
    '|(?<=[A-Za-z0-9_!"\'&.,?])(?=-{2,}[A-Za-z0-9_])' +
    '))',
);

/** textwrap.wrap(text, width) with the defaults argparse uses. */
export function wrap(text: string, width: number): string[] {
  // expand_tabs and replace_whitespace: argparse has collapsed them already.
  const chunks = text.split(WORDSEP_RE).filter((chunk) => chunk);
  chunks.reverse();
  const lines: string[] = [];
  while (chunks.length) {
    let cur_line: string[] = [];
    let cur_len = 0;
    // drop_whitespace: no whitespace at the start of a line after the first
    if (chunks[chunks.length - 1]!.trim() === '' && lines.length) chunks.pop();
    while (chunks.length) {
      const l = chunks[chunks.length - 1]!.length;
      if (cur_len + l <= width) {
        cur_line.push(chunks.pop()!);
        cur_len += l;
      } else break;
    }
    if (chunks.length && chunks[chunks.length - 1]!.length > width) {
      // _handle_long_word: break_long_words, break_on_hyphens
      const space_left = width < 1 ? 1 : width - cur_len;
      const chunk = chunks[chunks.length - 1]!;
      let end = space_left;
      if (chunk.length > space_left) {
        const hyphen = chunk.lastIndexOf('-', space_left - 1);
        if (hyphen > 0 && [...chunk.slice(0, hyphen)].some((c) => c !== '-')) end = hyphen + 1;
      }
      if (cur_line.length === 0 || space_left > 0) {
        cur_line.push(chunk.slice(0, end));
        chunks[chunks.length - 1] = chunk.slice(end);
      }
    }
    if (cur_line.length && cur_line[cur_line.length - 1]!.trim() === '') {
      cur_len -= cur_line[cur_line.length - 1]!.length;
      cur_line.pop();
    }
    if (cur_line.length) lines.push(cur_line.join(''));
  }
  return lines;
}

// ------------------------------------------------------------ the parser

function terminal_columns(): number {
  const columns = Number.parseInt(process.env.COLUMNS ?? '', 10);
  if (columns > 0) return columns;
  return process.stdout.columns || 80;
}

export type ArgumentOptions = {
  action?: 'store' | 'store_true';
  nargs?: '?' | '*' | '+' | number;
  const?: unknown;
  default?: unknown;
  type?: ArgType;
  choices?: string[];
  help?: string;
  metavar?: string;
  dest?: string;
};

export class ArgumentParser {
  readonly actions: Action[] = [];
  readonly positionals: Action[] = [];
  readonly optionals: Action[] = [];

  constructor(
    readonly prog: string = path.basename(process.argv[1] ?? ''),
    readonly description: string | null = null,
  ) {
    this.add({
      option_strings: ['-h', '--help'],
      dest: 'help',
      nargs: 0,
      kind: 'help',
      required: false,
      help: 'show this help message and exit',
    });
  }

  private add(action: Action): Action {
    this.actions.push(action);
    (action.option_strings.length ? this.optionals : this.positionals).push(action);
    return action;
  }

  add_argument(name: string, options: ArgumentOptions = {}): void {
    if (name.startsWith('-')) {
      this.add({
        option_strings: [name],
        dest: options.dest ?? name.replace(/^-+/, '').replaceAll('-', '_'),
        nargs: options.action === 'store_true' ? 0 : (options.nargs ?? null),
        kind: options.action ?? 'store',
        const: options.const,
        default: options.action === 'store_true' ? (options.default ?? false) : (options.default ?? null),
        type: options.type,
        choices: options.choices,
        required: false,
        help: options.help,
        metavar: options.metavar,
      });
    } else {
      const nargs = options.nargs ?? null;
      this.add({
        option_strings: [],
        dest: name,
        nargs,
        kind: 'store',
        default: options.default ?? null,
        type: options.type,
        choices: options.choices,
        required: !(nargs === '?' || nargs === '*'),
        help: options.help,
        metavar: options.metavar,
      });
    }
  }

  /** add_subparsers(dest=..., required=True); add_parser on the result. */
  add_subparsers(dest: string): { add_parser: (name: string, help?: string) => ArgumentParser } {
    const action = this.add({
      option_strings: [],
      dest,
      nargs: 'PARSER',
      kind: 'parsers',
      required: true,
      parsers: new Map(),
      choices_help: [],
    });
    // The subcommands' prog: this prog and the positionals before them.
    const prefix = [this.prog, ...this.positionals.filter((a) => a !== action).map(format_args_of)].join(' ');
    return {
      add_parser: (name: string, help?: string) => {
        const parser = new ArgumentParser(`${prefix} ${name}`);
        action.parsers!.set(name, parser);
        action.choices_help!.push([name, help]);
        return parser;
      },
    };
  }

  // -------------------------------------------------------------- help

  private formatter_width(): number {
    return terminal_columns() - 2;
  }

  format_usage(): string {
    return `${this.usage_text()}\n`;
  }

  private usage_text(): string {
    const prefix = 'usage: ';
    const width = this.formatter_width();
    const prog = this.prog;
    const opt_parts = this.optionals.map(usage_part);
    const pos_parts = this.positionals.map(usage_part);
    const parts = [...opt_parts, ...pos_parts];
    let usage = [prog, ...parts].filter((part) => part).join(' ');
    const text_width = width;
    if (prefix.length + usage.length > text_width) {
      const get_lines = (parts: string[], indent: string, prefix: string | null = null): string[] => {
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
    return `${prefix}${usage}`;
  }

  format_help(): string {
    const width = this.formatter_width();
    const max_help_position = Math.min(24, Math.max(width - 20, 4));
    // _action_max_length over every item, with its indent.
    let action_max_length = 0;
    const items: [Action | null, string, number, string | undefined][] = [];
    const sections: [string, typeof items][] = [];
    for (const [title, actions] of [
      ['positional arguments', this.positionals],
      ['options', this.optionals],
    ] as const) {
      const section: typeof items = [];
      for (const action of actions) {
        section.push([action, invocation(action), 2, action.help]);
        if (action.kind === 'parsers') {
          for (const [name, help] of action.choices_help!) section.push([null, name, 4, help]);
        }
      }
      for (const [, header, indent] of section) action_max_length = Math.max(action_max_length, header.length + indent);
      if (section.length) sections.push([title, section]);
      items.push(...section);
    }
    const help_position = Math.min(action_max_length + 2, max_help_position);
    const help_width = Math.max(width - help_position, 11);
    const blocks = [this.usage_text()];
    if (this.description) {
      const text = this.description.replace(/[ \t\n\r\f\v]+/g, ' ').trim();
      blocks.push(wrap(text, width).join('\n'));
    }
    for (const [title, section] of sections) {
      let text = `${title}:\n`;
      for (const [, header, indent, help] of section) {
        const action_width = help_position - indent - 2;
        let indent_first: number;
        if (!help) {
          text += `${' '.repeat(indent)}${header}\n`;
          continue;
        } else if (header.length <= action_width) {
          text += `${' '.repeat(indent)}${header.padEnd(action_width)}  `;
          indent_first = 0;
        } else {
          text += `${' '.repeat(indent)}${header}\n`;
          indent_first = help_position;
        }
        const lines = wrap(help.replace(/[ \t\n\r\f\v]+/g, ' ').trim(), help_width);
        text += `${' '.repeat(indent_first)}${lines[0]}\n`;
        for (const line of lines.slice(1)) text += `${' '.repeat(help_position)}${line}\n`;
      }
      blocks.push(text.replace(/\n+$/, ''));
    }
    return blocks.join('\n\n') + '\n';
  }

  print_help(): void {
    process.stdout.write(this.format_help());
  }

  error(message: string): never {
    process.stderr.write(this.format_usage());
    process.stderr.write(`${this.prog}: error: ${message}\n`);
    throw new ParserExit(2);
  }

  // ----------------------------------------------------------- parsing

  /** parse_args(): the namespace, or it exits (help, an error). The exit
   * is a ParserExit, which run_main turns into the status. */
  parse_args(args: readonly string[] = process.argv.slice(2)): Record<string, any> {
    const namespace: Record<string, any> = {};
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

  private option_action(text: string): Action | undefined {
    return this.optionals.find((action) => action.option_strings.includes(text));
  }

  /** _parse_optional: null for a positional, else [action, option, explicit arg]. */
  private parse_optional(arg: string): [Action | null, string, string | null] | null {
    if (!arg || arg[0] !== '-') return null;
    const exact = this.option_action(arg);
    if (exact) return [exact, arg, null];
    if (arg.length === 1) return null;
    const eq = arg.indexOf('=');
    if (eq >= 0) {
      const action = this.option_action(arg.slice(0, eq));
      if (action) return [action, arg.slice(0, eq), arg.slice(eq + 1)];
    }
    const tuples = this.option_tuples(arg);
    if (tuples.length > 1) {
      const options = tuples.map(([, option]) => option).join(', ');
      this.error(`ambiguous option: ${arg.split('=')[0]} could match ${options}`);
    }
    if (tuples.length === 1) return tuples[0]!;
    // A negative number is a positional: no option looks like one.
    if (/^-\.?[0-9]/.test(arg)) return null;
    if (arg.includes(' ')) return null;
    return [null, arg, null];
  }

  private option_tuples(arg: string): [Action, string, string | null][] {
    const result: [Action, string, string | null][] = [];
    const eq = arg.indexOf('=');
    const prefix = eq >= 0 ? arg.slice(0, eq) : arg;
    const explicit = eq >= 0 ? arg.slice(eq + 1) : null;
    if (arg[1] === '-') {
      for (const action of this.optionals) {
        for (const option of action.option_strings) {
          if (option.startsWith(prefix)) result.push([action, option, explicit]);
        }
      }
    } else {
      const short = arg.slice(0, 2);
      for (const action of this.optionals) {
        for (const option of action.option_strings) {
          if (option === short) result.push([action, option, arg.slice(2)]);
          else if (option.startsWith(prefix) && option.length > 2 && option[1] !== '-') {
            result.push([action, option, explicit]);
          }
        }
      }
    }
    return result;
  }

  parse_known_args(arg_strings: readonly string[], namespace: Record<string, any>): string[] {
    for (const action of this.actions) {
      if (action.kind !== 'help' && !(action.dest in namespace)) namespace[action.dest] = action.default ?? null;
    }
    const seen = new Set<Action>();
    const extras: string[] = [];
    // The pattern of the strings: O an option, A an argument, - for '--'.
    const option_tuples = new Map<number, [Action | null, string, string | null]>();
    let pattern = '';
    for (let i = 0; i < arg_strings.length; i++) {
      const arg = arg_strings[i]!;
      if (arg === '--') {
        pattern += '-';
        for (let j = i + 1; j < arg_strings.length; j++) pattern += 'A';
        break;
      }
      const tuple = this.parse_optional(arg);
      if (tuple === null) pattern += 'A';
      else {
        option_tuples.set(i, tuple);
        pattern += 'O';
      }
    }

    const take_action = (action: Action, argument_strings: string[], option_string: string | null = null) => {
      seen.add(action);
      const value = this.get_values(action, argument_strings);
      if (action.kind === 'help') {
        this.print_help();
        throw new ParserExit(0);
      }
      if (action.kind === 'parsers') {
        const [name, ...rest] = value as string[];
        namespace[action.dest] = name;
        const parser = action.parsers!.get(name!)!;
        // The subparser's own parse_known_args reports its errors.
        let sub_extras: string[];
        try {
          sub_extras = parser.parse_known_args(rest, namespace);
        } catch (error) {
          if (error instanceof ArgumentError) parser.error(error.toString());
          throw error;
        }
        extras.push(...sub_extras);
        return;
      }
      void option_string;
      namespace[action.dest] = value;
    };

    const consume_optional = (start_index: number): number => {
      let [action, option_string, explicit_arg] = option_tuples.get(start_index)!;
      if (action === null) {
        extras.push(arg_strings[start_index]!);
        return start_index + 1;
      }
      if (explicit_arg !== null) {
        const arg_count = match_argument(action, 'A');
        if (arg_count === 1) {
          take_action(action, [explicit_arg], option_string);
          return start_index + 1;
        }
        throw new ArgumentError(action, `ignored explicit argument ${repr(explicit_arg)}`);
      }
      const start = start_index + 1;
      const arg_count = match_argument(action, pattern.slice(start));
      take_action(action, arg_strings.slice(start, start + arg_count), option_string);
      return start + arg_count;
    };

    let positionals = [...this.positionals];
    const consume_positionals = (start_index: number): number => {
      const arg_counts = match_arguments_partial(positionals, pattern.slice(start_index));
      let index = start_index;
      for (let i = 0; i < arg_counts.length; i++) {
        const action = positionals[i]!;
        const count = arg_counts[i]!;
        // The first '--' goes, except for a subcommand, which sees it.
        const args = arg_strings
          .slice(index, index + count)
          .filter((_, k) => action.nargs === 'PARSER' || pattern[index + k] !== '-');
        index += count;
        take_action(action, args);
      }
      positionals = positionals.slice(arg_counts.length);
      return index;
    };

    const option_indices = [...option_tuples.keys()];
    const max_option_index = option_indices.length ? Math.max(...option_indices) : -1;
    let start_index = 0;
    while (start_index <= max_option_index) {
      const next_option_index = Math.min(...option_indices.filter((i) => i >= start_index));
      if (start_index !== next_option_index) {
        const positionals_end_index = consume_positionals(start_index);
        if (positionals_end_index > start_index) {
          start_index = positionals_end_index;
          continue;
        }
        start_index = positionals_end_index;
      }
      if (!option_tuples.has(start_index)) {
        extras.push(...arg_strings.slice(start_index, next_option_index));
        start_index = next_option_index;
      }
      start_index = consume_optional(start_index);
    }
    const stop_index = consume_positionals(start_index);
    extras.push(...arg_strings.slice(stop_index));

    const required = this.actions.filter((action) => action.required && !seen.has(action));
    if (required.length) {
      this.error(
        `the following arguments are required: ${required.map((action) => get_action_name(action)).join(', ')}`,
      );
    }
    return extras;
  }

  private get_values(action: Action, strings: string[]): unknown {
    if (action.kind === 'store_true') return true;
    if (action.kind === 'help') return null;
    if (action.kind === 'parsers') {
      const name = strings[0]!;
      if (!action.parsers!.has(name)) {
        throw new ArgumentError(action, invalid_choice(name, [...action.parsers!.keys()]));
      }
      return strings;
    }
    if (action.nargs === '?' && strings.length === 0) {
      return action.option_strings.length ? action.const : action.default;
    }
    if (action.nargs === null || action.nargs === '?') {
      const value = this.convert(action, strings[0]!);
      this.check_value(action, value);
      return value;
    }
    const values = strings.map((text) => this.convert(action, text));
    for (const value of values) this.check_value(action, value);
    return values;
  }

  private convert(action: Action, text: string): unknown {
    if (!action.type) return text;
    try {
      return action.type.convert(text);
    } catch {
      throw new ArgumentError(action, `invalid ${action.type.name} value: ${repr(text)}`);
    }
  }

  private check_value(action: Action, value: unknown): void {
    if (action.choices && !action.choices.includes(value as string)) {
      throw new ArgumentError(action, invalid_choice(String(value), action.choices));
    }
  }
}

function invalid_choice(value: string, choices: string[]): string {
  const suggestion = close_match(value, choices);
  const args = choices.map(repr).join(', ');
  return suggestion === null
    ? `invalid choice: ${repr(value)} (choose from ${args})`
    : `invalid choice: ${repr(value)}, maybe you meant ${repr(suggestion)}? (choose from ${args})`;
}

/** The regex of the argument strings an action takes (_get_nargs_pattern). */
function nargs_pattern(action: Action): string {
  let pattern: string;
  const nargs = action.nargs;
  if (nargs === null) pattern = '(-*A-*)';
  else if (nargs === '?') pattern = '(-*A?-*)';
  else if (nargs === '*') pattern = '(-*[A-]*)';
  else if (nargs === '+') pattern = '(-*A[A-]*)';
  else if (nargs === 'PARSER') pattern = '(-*A[-AO]*)';
  else pattern = `(-*${Array(nargs).fill('A').join('-*')}-*)`;
  if (action.option_strings.length) pattern = pattern.replaceAll('-*', '').replaceAll('-', '');
  return pattern;
}

function match_argument(action: Action, pattern: string): number {
  const match = new RegExp(`^${nargs_pattern(action)}`).exec(pattern);
  if (match === null) {
    const nargs = action.nargs;
    if (nargs === null) throw new ArgumentError(action, 'expected one argument');
    if (nargs === '?') throw new ArgumentError(action, 'expected at most one argument');
    if (nargs === '+') throw new ArgumentError(action, 'expected at least one argument');
    throw new ArgumentError(action, `expected ${nargs} argument${nargs === 1 ? '' : 's'}`);
  }
  return match[1]!.length;
}

function match_arguments_partial(actions: Action[], pattern: string): number[] {
  for (let i = actions.length; i > 0; i--) {
    const regex = actions
      .slice(0, i)
      .map(nargs_pattern)
      .join('');
    const match = new RegExp(`^${regex}`).exec(pattern);
    if (match !== null) return match.slice(1).map((group) => group.length);
  }
  return [];
}

function metavar_of(action: Action): string {
  if (action.metavar !== undefined) return action.metavar;
  if (action.kind === 'parsers') return `{${[...action.parsers!.keys()].join(',')}}`;
  if (action.choices) return `{${action.choices.join(',')}}`;
  return action.option_strings.length ? action.dest.toUpperCase() : action.dest;
}

function format_args_of(action: Action): string {
  const metavar = metavar_of(action);
  const nargs = action.nargs;
  if (nargs === null) return metavar;
  if (nargs === '?') return `[${metavar}]`;
  if (nargs === '*') return `[${metavar} ...]`;
  if (nargs === '+') return `${metavar} [${metavar} ...]`;
  if (nargs === 'PARSER') return `${metavar} ...`;
  return Array(nargs).fill(metavar).join(' ');
}

function usage_part(action: Action): string {
  if (!action.option_strings.length) return format_args_of(action);
  const option = action.option_strings[0]!;
  const part = action.nargs === 0 ? option : `${option} ${format_args_of(action)}`;
  return action.required ? part : `[${part}]`;
}

function invocation(action: Action): string {
  if (!action.option_strings.length) return metavar_of(action);
  if (action.nargs === 0) return action.option_strings.join(', ');
  const args = format_args_of(action);
  return action.option_strings.map((option) => `${option} ${args}`).join(', ');
}

/** difflib.SequenceMatcher(None, a, b).ratio(), on code points (as in
 * src/cli.ts). */
function sequence_ratio(a: readonly string[], b: readonly string[]): number {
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
      if (best === null || score > best[0] || (score === best[0] && x > best[1])) best = [score, x];
    }
  }
  return best === null ? null : best[1];
}

/** sys.exit(main()) for a tool: main's number is the status (None is 0); a
 * SystemExit is a ParserExit or a SysExit. */
export async function run_main(main: () => unknown): Promise<never> {
  let status = 0;
  try {
    const result = await main();
    status = typeof result === 'number' ? result : 0;
  } catch (error) {
    if (error instanceof ParserExit) status = error.status;
    else if (error instanceof SysExit) {
      if (error.message_ !== null) process.stderr.write(`${error.message_}\n`);
      status = error.status;
    } else throw error;
  }
  // Let stdout drain before exiting.
  await new Promise<void>((resolve) => process.stdout.write('', () => resolve()));
  process.exit(status);
}

/** sys.exit(message): the message on stderr and status 1; sys.exit(n). */
export class SysExit {
  readonly status: number;
  readonly message_: string | null;

  constructor(code: string | number) {
    this.status = typeof code === 'number' ? code : 1;
    this.message_ = typeof code === 'number' ? null : code;
  }
}

/** sys.exit(code) */
export function sys_exit(code: string | number): never {
  throw new SysExit(code);
}
