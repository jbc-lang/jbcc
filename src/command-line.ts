// Command lines for jbcc and the tools: util.parseArgs, plus what it does
// not do itself: help text, values from a fixed list, integer values,
// options that take two values (--memory-lock FILE KEY) and counted
// positional arguments. Like cli.ts and node-host.ts, this module is for
// the command-line programs only; the compiler modules import nothing
// from node:.

import { parseArgs } from 'node:util';

interface OptionBase {
  /** A one-letter alias, as -o for --output. */
  short?: string;
  /** The heading the option is listed under in the help. */
  group?: string;
  /** The description in the help: one paragraph per line. */
  help: string;
}

/** An option without a value. */
export interface FlagOption extends OptionBase {
  type: 'boolean';
}

/** An option with one value: a string, an integer or a number. */
export interface ValueOption extends OptionBase {
  type: 'string' | 'integer' | 'number';
  /** The value's name in the help, as DIR in -I DIR. */
  value?: string;
  /** The values the option accepts. */
  choices?: readonly string[];
  /** Repeatable: the values are collected in a list. */
  multiple?: boolean;
  default?: string | number;
}

/** A repeatable option with two values, as --memory-lock FILE KEY. */
export interface PairOption extends OptionBase {
  type: 'pair';
  value: readonly [string, string];
}

export type Option = FlagOption | ValueOption | PairOption;

/** The positional arguments: their name in the help, how many may be
 * given, and their description. */
export interface Positionals {
  name: string;
  min: number;
  max: number;
  help?: string;
}

export interface Command<O extends Record<string, Option> = Record<string, Option>> {
  /** The program's name, as the usage line and the messages give it. */
  name: string;
  /** What follows the name on the usage line. */
  usage: string;
  description?: string;
  options: O;
  positionals?: Positionals;
  /** A description under the heading of a group of options. */
  groups?: Record<string, string>;
  /** Text after the options, such as examples. */
  epilog?: string;
  /** The version --version prints; without it there is no --version. */
  version?: string;
}

/** The value an option has after parsing. */
export type OptionValue<O extends Option> = O extends FlagOption
  ? boolean
  : O extends PairOption
    ? [string, string][]
    : O extends ValueOption
      ? O['multiple'] extends true
        ? O['type'] extends 'string'
          ? string[]
          : number[]
        : O['type'] extends 'integer' | 'number'
          ? O extends { default: number }
            ? number
            : number | undefined
          : O extends { default: string }
            ? string
            : string | undefined
      : never;

export type OptionValues<O extends Record<string, Option>> = { [K in keyof O]: OptionValue<O[K]> };

export interface ParsedCommandLine<O extends Record<string, Option>> {
  values: OptionValues<O>;
  positionals: string[];
}

/** Where the help and the usage errors go. */
export interface CommandOutput {
  writeStdout(text: string): void;
  writeStderr(text: string): void;
}

const processOutput: CommandOutput = {
  writeStdout: (text) => process.stdout.write(text),
  writeStderr: (text) => process.stderr.write(text),
};

/** The command line asked for help (status 0) or was wrong (status 2);
 * the help or the message has been written. */
export class CommandLineExit {
  constructor(readonly exitCode: number) {}
}

/** A command line that is wrong; parseCommandLine reports it. */
export class UsageError extends Error {}

/** An integer value: decimal digits with an optional sign. */
export function parseInteger(text: string): number | null {
  const value = Number(text.trim());
  return /^\s*[+-]?[0-9]+\s*$/.test(text) && Number.isSafeInteger(value) ? value : null;
}

/** text broken into lines of at most width characters, at spaces. */
export function wrapText(text: string, width: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/ +/).filter((word) => word)) {
    if (line && line.length + 1 + word.length > width) {
      lines.push(line);
      line = word;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function optionName(name: string): string {
  return name.length === 1 ? `-${name}` : `--${name}`;
}

function optionNames(name: string, option: Option): string {
  const names = option.short && option.short !== name ? [`-${option.short}`] : [];
  names.push(optionName(name));
  return names.join(', ');
}

function optionInvocation(name: string, option: Option): string {
  const names = optionNames(name, option);
  if (option.type === 'boolean') return names;
  if (option.type === 'pair') return `${names} ${option.value.join(' ')}`;
  const value = option.value ?? (option.choices ? `{${option.choices.join(',')}}` : name.toUpperCase());
  return `${names} ${value}`;
}

/** The help block of one option: its invocation, then its description
 * indented below it, and a blank line. */
function helpBlock(invocation: string, help: string): string {
  const lines = [`  ${invocation}`];
  for (const paragraph of help.split('\n')) {
    for (const line of wrapText(paragraph, 72)) lines.push(`        ${line}`);
  }
  return lines.join('\n') + '\n';
}

export function usageLine(command: Command): string {
  return `usage: ${command.name} ${command.usage}`;
}

export function formatHelp(command: Command): string {
  const sections = [usageLine(command)];
  if (command.description) sections.push(command.description);
  if (command.positionals?.help) {
    sections.push(`arguments:\n${helpBlock(command.positionals.name, command.positionals.help)}`.trimEnd());
  }
  const groups = new Map<string, string[]>();
  for (const [name, option] of Object.entries(command.options)) {
    const title = option.group ?? 'options';
    let blocks = groups.get(title);
    if (blocks === undefined) groups.set(title, (blocks = []));
    blocks.push(helpBlock(optionInvocation(name, option), option.help));
  }
  // --help heads the ungrouped options, or ends the help in a group of its own.
  const help = [helpBlock('-h, --help', 'Show this help and exit.')];
  if (command.version !== undefined) help.push(helpBlock('--version', 'Show the version and exit.'));
  if (groups.has('options')) groups.get('options')!.unshift(...help);
  else groups.set('options', help);
  for (const [title, blocks] of groups) {
    const description = command.groups?.[title];
    const intro = description
      ? `${wrapText(description, 78)
          .map((line) => `  ${line}\n`)
          .join('')}\n`
      : '';
    sections.push(`${title}:\n${intro}${blocks.join('\n')}`.trimEnd());
  }
  if (command.epilog) sections.push(command.epilog);
  return sections.join('\n\n') + '\n';
}

/** Report a usage error: the message, the usage line and where to find
 * the help, on stderr; then exit with status 2. */
export function usageError(command: Command, message: string, output: CommandOutput = processOutput): never {
  output.writeStderr(
    `${command.name}: ${message}\n${usageLine(command)}\nRun '${command.name} --help' for the options.\n`,
  );
  throw new CommandLineExit(2);
}

/** Parse argv by command: the help on --help (CommandLineExit 0), a usage
 * error (CommandLineExit 2), or the values and positional arguments. */
export function parseCommandLine<O extends Record<string, Option>>(
  command: Command<O>,
  argv: readonly string[],
  output: CommandOutput = processOutput,
): ParsedCommandLine<O> {
  try {
    return parse(command, argv, output);
  } catch (error) {
    if (error instanceof UsageError) usageError(command, error.message, output);
    const code = (error as { code?: unknown } | null)?.code;
    if (error instanceof TypeError && typeof code === 'string' && code.startsWith('ERR_PARSE_ARGS')) {
      // Node's first sentence, as "Unknown option '--x'" or "Option '-o, --o <value>' argument missing".
      const unknown = /^Unknown option '([^']*)'/.exec(error.message);
      usageError(command, unknown ? `unknown option '${unknown[1]}'` : error.message.split('\n')[0]!, output);
    }
    throw error;
  }
}

function parse<O extends Record<string, Option>>(
  command: Command<O>,
  argv: readonly string[],
  output: CommandOutput,
): ParsedCommandLine<O> {
  type ParseOptions = NonNullable<Parameters<typeof parseArgs>[0]>['options'] & {};
  const options: ParseOptions = { help: { type: 'boolean', short: 'h' } };
  if (command.version !== undefined) options['version'] = { type: 'boolean' };
  for (const [name, option] of Object.entries(command.options)) {
    options[name] = {
      type: option.type === 'boolean' ? 'boolean' : 'string',
      multiple: option.type === 'pair' || (option.type !== 'boolean' && option.multiple === true),
      ...(option.short || name.length === 1 ? { short: option.short ?? name } : {}),
    };
  }
  const { values, positionals, tokens } = parseArgs({
    args: [...argv],
    options,
    allowPositionals: true,
    strict: true,
    tokens: true,
  });
  if (values.help) {
    output.writeStdout(formatHelp(command));
    throw new CommandLineExit(0);
  }
  if (values['version']) {
    output.writeStdout(`${command.name} ${command.version}\n`);
    throw new CommandLineExit(0);
  }
  // A pair option's second value is the argument after its first.
  const taken = new Set<number>();
  const pairs = new Map<string, [string, string][]>();
  tokens.forEach((token, i) => {
    if (token.kind !== 'option') return;
    const option = command.options[token.name];
    if (option?.type !== 'pair') return;
    const next = tokens[i + 1];
    if (next?.kind !== 'positional') {
      throw new UsageError(`${optionName(token.name)} takes two values, ${option.value.join(' ')}`);
    }
    taken.add(next.index);
    let list = pairs.get(token.name);
    if (list === undefined) pairs.set(token.name, (list = []));
    list.push([token.value!, next.value]);
  });
  const rest = tokens.flatMap((token) => (token.kind === 'positional' && !taken.has(token.index) ? [token.value] : []));
  if (rest.length !== positionals.length - taken.size) throw new Error('positional arguments miscounted');

  const result: Record<string, unknown> = {};
  for (const [name, option] of Object.entries(command.options)) {
    const value = values[name];
    if (option.type === 'boolean') {
      result[name] = value === true;
      continue;
    }
    if (option.type === 'pair') {
      result[name] = pairs.get(name) ?? [];
      continue;
    }
    const check = (text: string): string | number => {
      if (option.choices && !option.choices.includes(text)) {
        throw new UsageError(`${optionName(name)} takes one of ${option.choices.join(', ')}, not '${text}'`);
      }
      if (option.type === 'string') return text;
      if (option.type === 'number') {
        const number = text.trim() === '' ? NaN : Number(text);
        if (!Number.isFinite(number)) throw new UsageError(`${optionName(name)} takes a number, not '${text}'`);
        return number;
      }
      const integer = parseInteger(text);
      if (integer === null) throw new UsageError(`${optionName(name)} takes an integer, not '${text}'`);
      return integer;
    };
    if (option.multiple) result[name] = ((value ?? []) as string[]).map(check);
    else result[name] = value === undefined ? option.default : check(value as string);
  }
  const positional = command.positionals ?? { name: '', min: 0, max: 0 };
  if (rest.length < positional.min) throw new UsageError(`missing ${positional.name}`);
  if (rest.length > positional.max) throw new UsageError(`unexpected argument '${rest[positional.max]}'`);
  return { values: result as OptionValues<O>, positionals: rest };
}
