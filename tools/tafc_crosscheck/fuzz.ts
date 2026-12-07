// A port of tools/tafc_crosscheck/fuzz.py.
//
// Random differential testing of jbcc against TAFC PB201214.
//
//     bun tools/tafc_crosscheck/fuzz.ts --seed 1 --programs 50
//     just tafc-fuzz --seed 7 --programs 100 --emulation jbase
//
// Each generated program prints many independent expressions, one per line,
// as `CRT 'E17|' : (expression)`, so that a difference points at the one
// expression that gave it. The expressions put the builtins and operators
// T24 uses to awkward values: '', numbers held as text, leading zeros and
// signs, 1E3, blanks, numbers past 64 bits and dynamic arrays with marks.
// They leave out what cannot be compared: the clock, RND, I/O and anything
// with a side effect (TAFC evaluates operands right to left).
//
// The programs run in TAFC and in jbcc through crosscheck.ts (one container
// for the batch). The report, .cache/tafc/fuzz/report.json and report.txt,
// lists every expression whose line differs, grouped by its outermost
// function or operator; known differences (KNOWN below, as TAFC-PROBES.md
// keeps them) are counted apart. The same seed gives the same programs:
// pyrandom.ts is CPython's random, so also the same programs as fuzz.py.
//
// The expressions are ASCII (they come from the lists below), so the
// patterns over an expression use ASCII classes; the patterns over TAFC's
// and jbcc's output use Python's Unicode classes.

import { mkdirSync, writeFileSync } from 'node:fs';

import { partition, reprString, sliceList, strip, upper } from '../py_compat.ts';
import { ArgumentParser, INT, run_main } from './argparse.ts';
import * as crosscheck from './crosscheck.ts';
import { Random } from './pyrandom.ts';

export const WORK = crosscheck.CACHE.join('fuzz');

// Values as jBC source: plain and awkward scalars, then dynamic arrays.
export const SCALARS = [
  "''",
  '0',
  '1',
  '-1',
  '2',
  '10',
  "'0'",
  "'1'",
  "'-1'",
  "'007'",
  "'1.50'",
  '1.5',
  '-0.5',
  "'.5'",
  "'5.'",
  "'+3'",
  "'-0'",
  "'1E3'",
  "' 12 '",
  "'12abc'",
  "'abc'",
  "'ABC def'",
  "'a b  c'",
  "'99999999999999999999'",
  "'-123456789012345678901'",
  "'0.000001'",
  "'3.14159'",
  "'x'",
  "' '",
  "'2.5'",
  "'-2.5'",
  '100',
  "'1,234'",
  "'$5'",
  "'a.b.c'",
  "'TAB'",
];
export const ARRAYS = [
  "('a':@FM:'b')",
  '(1:@VM:2:@VM:3)',
  "('1':@SM:'2':@VM:'3')",
  "('':@FM:'x')",
  "(5:@FM:'':@FM:7)",
  "('b':@VM:'a':@VM:'c')",
  '(1:@FM:2:@VM:3:@SM:4)',
  "('x':@FM)",
  "(@FM:'y')",
  "('10':@VM:'9')",
];
export const SMALL = ['0', '1', '2', '3', '-1', "''", "'2'", '1.5', "'x'", '5', '100'];
export const DELIMITERS = ["'.'", "','", "' '", "''", "'ab'", '@FM', '@VM', "'-'"];
export const OCONV_CODES = [
  "'MD2'",
  "'MD0'",
  "'MR2'",
  "'MD2,'",
  "'MR2,$'",
  "'MD3-'",
  "'ML2'",
  "'D'",
  "'D2/'",
  "'D4'",
  "'DE'",
  "'D2-'",
  "'DQ'",
  "'DW'",
  "'DMA'",
  "'MT'",
  "'MTS'",
  "'MTH'",
  "'MCU'",
  "'MCL'",
  "'MCT'",
  "'MCN'",
  "'MCA'",
  "'MC/N'",
  "'MCP'",
  "'MCDX'",
  "'MCXD'",
  "'G0.1'",
  "'G1.1'",
  "'L0,3'",
  "'R1,10'",
  "''",
  "'MX'",
];
export const ICONV_CODES = [
  "'MD2'",
  "'MD0'",
  "'MR2'",
  "'D'",
  "'D2/'",
  "'DE'",
  "'MT'",
  "'MTS'",
  "'MCU'",
  "'MCN'",
  "'MCDX'",
  "'MCXD'",
  "''",
  "'MX'",
];
export const FMT_MASKS = [
  "'10L'",
  "'10R'",
  "'5R2'",
  "'R2,'",
  "'L#5'",
  "'R#5'",
  "'10R0'",
  "'R2$,'",
  "'8''0''R'",
  "'MD2'",
  "'R(###-###)'",
  "'5T'",
  "'0R'",
  "'L'",
  "'R'",
  "'3L'",
  "'12R2Z'",
  "'R2C'",
  "'R2D'",
  "'R2E'",
];
export const PATTERNS = ["'1N'", "'3N'", "'0N'", "'1A0X'", "'2A'", "'0X'", "'1N0N'", "'...'", "'1A'"];

// name: argument kinds. v any value, n a small number, d a delimiter, o an
// OCONV code, i an ICONV code, f a FMT mask, p a pattern.
export const FUNCTIONS = new Map<string, string | null>([
  ['LEN', 'v'],
  ['TRIM', 'v'],
  ['TRIMF', 'v'],
  ['TRIMB', 'v'],
  ['UPCASE', 'v'],
  ['DOWNCASE', 'v'],
  ['ABS', 'v'],
  ['INT', 'v'],
  ['NEG', 'v'],
  ['NOT', 'v'],
  ['NUM', 'v'],
  ['ALPHA', 'v'],
  ['SEQ', 'v'],
  ['SQUOTE', 'v'],
  ['DQUOTE', 'v'],
  ['DCOUNT', 'vd'],
  ['COUNT', 'vd'],
  ['INDEX', 'vdn'],
  ['FIELD', 'vdn'],
  ['LEFT', 'vn'],
  ['RIGHT', 'vn'],
  ['STR', 'vn'],
  ['SPACE', 'n'],
  ['MOD', 'vn'],
  ['REM', 'vn'],
  ['CHAR', 'n'],
  ['FMT', 'vf'],
  ['OCONV', 'vo'],
  ['ICONV', 'vi'],
  ['EXTRACT', 'vnn'],
  ['REPLACE', 'vnnn;v'],
  ['INSERT', 'vnnn;v'],
  ['DELETE', 'vnnn'],
  ['SUM', 'v'],
  ['MAXIMUM', 'v'],
  ['MINIMUM', 'v'],
  ['SORT', 'v'],
  ['ADDS', 'vv'],
  ['SUBS', 'vv'],
  ['MULS', 'vv'],
  ['DIVS', 'vv'],
  ['CATS', 'vv'],
  ['SPLICE', 'vdv'],
  ['CHANGE', 'vvv'],
  ['EREPLACE', 'vvv'],
  ['SWAP', 'vvv'],
  ['CONVERT', 'vvv'],
  ['FOLD', 'vn'],
  ['DROUND', 'vn'],
  ['SADD', 'vv'],
  ['SSUB', 'vv'],
  ['SMUL', 'vv'],
  ['SDIV', 'vv'],
  ['SQRT', 'v'],
  ['ABSS', 'v'],
  ['NEGS', 'v'],
  ['LENS', 'v'],
  ['TRIMS', 'v'],
  ['MATCHFIELD', 'vpn'],
  ['COL1', ''],
  ['COL2', ''],
  ['OCONVS', 'vo'],
  ['ICONVS', 'vi'],
  ['FMTS', 'vf'],
  ['EQS', 'vv'],
  ['NES', 'vv'],
  ['LTS', 'vv'],
  ['GTS', 'vv'],
  ['LES', 'vv'],
  ['GES', 'vv'],
  ['ANDS', 'vv'],
  ['ORS', 'vv'],
  ['NOTS', 'v'],
  ['SPACES', 'v'],
  ['REUSE', null],
  ['QUOTE', 'v'],
  ['DTX', 'n'],
  ['XTD', 'v'],
]);
export const BINARY = ['+', '-', '*', '/', ':', '=', '#', 'LE', 'GE', 'AND', 'OR', 'MATCHES', 'EQ', 'NE', 'LT', 'GT'];
// Differences TAFC-PROBES.md keeps; matched against an expression's text.
export const KNOWN: [RegExp, string][] = [
  // r"\['x'|, 'x'\]"
  [/\['x'|, 'x'\]/, 'text as a substring position: TAFC reads a stale number'],
  // r"\bSTR\([^;]*, 'x'\)$"
  [/\bSTR\([^;]*, 'x'\)(?=\n?$)/, "text as STR's count: TAFC reads a stale number"],
  // r"\bCHAR\('|\bCHAR\(\("
  [/\bCHAR\('|\bCHAR\(\(/, 'CHAR of text or an array: TAFC reads a stale number'],
  // r"^INSERT\(.*, -?\d*\.\d+[,;]"
  [
    /^INSERT\([^\n]*, -?[0-9]*\.[0-9]+[,;]/,
    'INSERT with a fractional position: TAFC can ask for garbage sizes and crash',
  ],
  // r"^INSERT\('?([^',;]*)'?, [^;]*; '?\1'?\)$"
  [
    /^INSERT\('?([^',;]*)'?, [^;]*; '?\1'?\)(?=\n?$)/,
    'INSERT of a literal equal to its source: TAFC shares the constant',
  ],
  // r"\b[IO]CONVS?\('?-?\d{19,}'?, '(D|MT)"
  [/\b[IO]CONVS?\('?-?[0-9]{19,}'?, '(D|MT)/, 'a date or time past 64 bits: TAFC crashes or gives garbage'],
];
// A literal TAFC reads as a whole decimal or hexadecimal number.
// r"^'?[-+]?\d+'?$"
export const DECIMAL_LITERAL = /^'?[-+]?[0-9]+'?(?=\n?$)/;
// r"^'?[0-9A-Fa-f]+'?$"
export const HEX_LITERAL = /^'?[0-9A-Fa-f]+'?(?=\n?$)/;

/** Why TAFC's value for this expression is garbage, or null: a
 * hexadecimal conversion of what it cannot read gives uninitialised
 * bytes. ICONV turns MCD and MCX round, and MX reads hexadecimal. */
export function garbage(expression: string): string | null {
  // re.fullmatch(r"(DTX)\((.*)\)", expression)
  let match = /^(DTX)\(([^\n]*)\)$/.exec(expression);
  if (match && !DECIMAL_LITERAL.test(match[2]!)) return 'DTX of text or an array gives garbage in TAFC';
  // re.fullmatch(r"(OCONVS?|ICONVS?)\((.*), '(MX|MCD|MCDX|MCX|MCXD)'\)", expression)
  match = /^(OCONVS?|ICONVS?)\(([^\n]*), '(MX|MCD|MCDX|MCX|MCXD)'\)$/.exec(expression);
  if (!match) return null;
  const [, fn, value, code] = match as unknown as [string, string, string, string];
  if (code === 'MX' && fn.startsWith('O')) return null;
  // ICONV MX reads hexadecimal like OCONV MCX; TAFC decodes every pair of
  // anything else with arithmetic jbcc does not model (TAFC-PROBES.md W13).
  const reading_decimal = code !== 'MX' && (code === 'MCD' || code === 'MCDX') === fn.startsWith('O');
  const pattern = reading_decimal ? DECIMAL_LITERAL : HEX_LITERAL;
  if (!pattern.test(value)) return `${fn} ${code} of what it cannot read gives garbage in TAFC`;
  return null;
}

const STR_SPACE = '[\\t-\\r\\x1c-\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]';
// r"^\s*[-+]?(\d+(\.\d*)?|\.\d+)?\s*$" (over output: Unicode \s and \d)
export const NUMBER = new RegExp(`^${STR_SPACE}*[-+]?(\\p{Nd}+(\\.\\p{Nd}*)?|\\.\\p{Nd}+)?${STR_SPACE}*(?=\\n?$)`, 'u');

/** {(number, index): output}, keyed by key(number, index). */
export type Outputs = Map<string, string>;

export function key(number: number, index: number): string {
  return `${number},${index}`;
}

/** Why TAFC's value is garbage when a count or position of this node is
 * text or an array: TAFC then reads a stale number. null otherwise. A
 * literal is read as written; an expression by TAFC's value for it. */
export function stale_count(node: Node, theirs: Outputs, number: number, nodes: readonly Node[]): string | null {
  const index = new Map<Node, number>(nodes.map((item, i) => [item, i]));
  // Garbage inside an argument makes this value garbage too.
  for (const child of node.children) {
    const reason = stale_count(child, theirs, number, nodes);
    if (reason) return reason;
  }
  for (const item of node.counts) {
    let value: string | undefined;
    if (item instanceof Node) {
      const i = index.get(item);
      if (i === undefined) throw new Error('KeyError');
      value = theirs.get(key(number, i));
    } else {
      value = item.startsWith("'") ? item.slice(1, -1) : item;
    }
    if (value !== undefined && !NUMBER.test(value)) {
      return 'text or an array as a count or position: TAFC reads a stale number';
    }
    if (value !== undefined && [...value.split('.')[0]!.replace(/\P{Nd}/gu, '')].length > 18) {
      return "a position past 64 bits from arithmetic: TAFC's conversion varies";
    }
  }
  return null;
}

/** Why TAFC's value differs here when a division by zero inside gave
 * 0.0nan or 0.0inf in TAFC, or null. Which of 0, 0.0nan and 0.0inf TAFC
 * gives depends on whether each operand holds a whole number, a decimal
 * or text, and TAFC compares a NaN as false either way; jbcc gives 0
 * (TAFC-PROBES.md W3). */
export function zero_division(
  node: Node,
  theirs: Outputs,
  ours: Outputs,
  number: number,
  nodes: readonly Node[],
): string | null {
  for (const item of node.nodes()) {
    const k = key(number, nodes.indexOf(item));
    const values = (theirs.get(k) || '') + (ours.get(k) || '');
    if (/0\.0(nan|inf)/.test(values)) {
      return "division by zero: TAFC's 0.0nan or 0.0inf, deliberately 0 in jbcc";
    }
  }
  return null;
}

/** Why INT's -0 in TAFC is known, or null: INT of a value between -1
 * and 0 is -0 or 0 in TAFC depending on where the value came from; jbcc
 * gives 0 (TAFC-PROBES.md W6). */
export function negative_zero(expression: string, tafc: string | undefined, jbcc: string | undefined): string | null {
  if (expression.startsWith('INT(') && tafc === '-0' && jbcc === '0') {
    return "INT between -1 and 0: TAFC's -0 depends on the value's source";
  }
  return null;
}

export function known_reason(expression: string): string | null {
  const reason = KNOWN.find(([pattern]) => pattern.test(expression))?.[1] ?? null;
  return reason || garbage(expression);
}

/** An expression: its jBC text and the expressions inside it. */
export class Node {
  readonly children: Node[];
  // The arguments used as counts or positions, literals or nodes.
  readonly counts: (Node | string)[];

  constructor(
    readonly text: string,
    children: readonly (Node | string)[] = [],
    counts: readonly (Node | string)[] = [],
  ) {
    this.children = children.filter((child): child is Node => child instanceof Node);
    this.counts = [...counts];
  }

  /** This expression and those inside it, innermost first. */
  *nodes(): IterableIterator<Node> {
    for (const child of this.children) yield* child.nodes();
    yield this;
  }
}

export function text(item: Node | string): string {
  return item instanceof Node ? item.text : item;
}

export class Generator {
  readonly random: Random;

  constructor(
    seed: number,
    // Top-level expressions use only these functions when given.
    readonly functions: string[] | null = null,
  ) {
    this.random = new Random(seed);
  }

  pick<T>(items: readonly T[]): T {
    return this.random.choice(items);
  }

  value(depth: number): Node | string {
    const roll = this.random.random();
    if (depth <= 0 || roll < 0.45) return this.pick(SCALARS);
    if (roll < 0.65) return this.pick(ARRAYS);
    return this.expression(depth - 1);
  }

  argument(kind: string, depth: number): Node | string {
    if (kind === 'v') return this.value(depth);
    if (kind === 'n') return this.random.random() < 0.8 ? this.pick(SMALL) : this.value(depth);
    const lists: Record<string, string[]> = {
      d: DELIMITERS,
      o: OCONV_CODES,
      i: ICONV_CODES,
      f: FMT_MASKS,
      p: PATTERNS,
    };
    if (!(kind in lists)) throw new Error(`KeyError: '${kind}'`);
    return this.pick(lists[kind]!);
  }

  expression(depth = 2, top = false): Node {
    let roll = this.random.random();
    if (top && this.functions && this.functions.length) roll = 0.0;
    if (roll < 0.6) {
      let names = [...FUNCTIONS].filter(([, kinds]) => kinds).map(([n]) => n);
      if (top && this.functions && this.functions.length) names = this.functions;
      const name = this.pick(names);
      const [before, , after] = partition(FUNCTIONS.get(name)!, ';');
      const args = [...before].map((kind) => this.argument(kind, depth));
      const rest = [...after].map((kind) => this.argument(kind, depth));
      const counts = [...before].flatMap((kind, i) => (kind === 'n' ? [args[i]!] : []));
      if (name === 'EXTRACT' && this.random.random() < 0.5) {
        const source = this.pick(ARRAYS);
        return new Node(`${source}<${args.slice(1).map(text).join(', ')}>`, args, args.slice(1));
      }
      let inside = args.map(text).join(', ');
      if (rest.length) inside += '; ' + rest.map(text).join(', ');
      return new Node(`${name}(${inside})`, [...args, ...rest], counts);
    }
    if (roll < 0.85) {
      const operator = this.pick(BINARY);
      const left = this.value(depth);
      const right = operator === 'MATCHES' ? this.pick(PATTERNS) : this.value(depth);
      return new Node(`(${text(left)} ${operator} ${text(right)})`, [left, right]);
    }
    const source = this.pick([...SCALARS, ...ARRAYS]);
    const start = this.pick(SMALL);
    if (this.random.random() < 0.5) return new Node(`${source}[${start}]`, [], [start]);
    const length = this.pick(SMALL);
    return new Node(`${source}[${start}, ${length}]`, [], [start, length]);
  }

  /** The program's source and its expressions: for each top-level
   * expression, its nodes innermost first, each printed on its own
   * line as E<expression>.<node>. */
  program(lines: number, emulation: string): [string, Node[][], number | null] {
    const precision = this.pick([null, null, 0, 2, 9]);
    const body = [`* tafc-emulation: ${emulation}`];
    if (precision !== null) body.push(`PRECISION ${precision}`);
    const expressions: Node[][] = [];
    for (let number = 1; number <= lines; number++) {
      const nodes = [...this.expression(2, true).nodes()];
      expressions.push(nodes);
      nodes.forEach((node, index) => body.push(`CRT 'E${number}.${index}|' : (${node.text})`));
    }
    body.push("CRT 'END|'");
    return [body.join('\n') + '\n', expressions, precision];
  }
}

/** The innermost expression that differs while every expression inside
 * it agrees: where the difference starts. */
export function smallest(
  nodes: readonly Node[],
  theirs: Outputs,
  ours: Outputs,
  number: number,
): [Node, string] | [null, null] {
  const position = new Map<Node, number>(nodes.map((node, index) => [node, index]));
  for (let index = 0; index < nodes.length; index++) {
    const node = nodes[index]!;
    const k = key(number, index);
    if (!theirs.has(k) || theirs.get(k) === ours.get(k)) continue;
    const inside = node.children.map((child) => position.get(child)!);
    if (inside.every((i) => theirs.get(key(number, i)) === ours.get(key(number, i)))) return [node, k];
  }
  return [null, null];
}

/** {line number: output} from the E<n>| lines of a program's stdout. */
export function outputs(output: string): Outputs {
  const found: Outputs = new Map();
  let current: string | null = null;
  for (const line of output.split('\n')) {
    // re.match(r"E(\d+)\.(\d+)\|", line)
    const match = /^E([0-9]+)\.([0-9]+)\|/.exec(line);
    if (match) {
      current = key(Number(match[1]), Number(match[2]));
      found.set(current, line.slice(match[0].length));
    } else if (line.startsWith('END|')) {
      current = null;
    } else if (current !== null) {
      found.set(current, found.get(current) + '\n' + line);
    }
  }
  return found;
}

/** A value for the report, cut short when it is long. */
export function shown(value: string, limit = 80): string {
  const chars = [...value];
  if (chars.length <= limit) return reprString(value);
  return `${reprString(chars.slice(0, limit).join(''))}... (${chars.length} characters)`;
}

export function head(expression: string): string {
  let match = /^\(?([A-Z0-9_]+)\(/.exec(expression);
  if (match) return match[1]!;
  match = /^\(([^\n]*?) (\+|-|\*|\/|:|=|#|<=|>=|<|>|AND|OR|MATCHES|EQ|NE|LT|GT) /.exec(expression);
  if (match) return 'operator ' + match[2];
  if (expression.includes('[')) return 'substring';
  if (expression.includes('<')) return 'extraction';
  return 'other';
}

type Difference = {
  program: string;
  line: number;
  precision: number | null;
  expression: string;
  top: string;
  tafc: string;
  jbcc: string;
  stop?: boolean;
};

export async function main(): Promise<void> {
  const parser = new ArgumentParser(undefined, 'Random differential testing of jbcc against TAFC PB201214.');
  parser.add_argument('--seed', { type: INT, default: 1 });
  parser.add_argument('--programs', { type: INT, default: 50 });
  parser.add_argument('--lines', { type: INT, default: 20, help: 'top-level expressions per program' });
  parser.add_argument('--emulation', { choices: ['prime', 'jbase'], default: 'prime' });
  parser.add_argument('--jobs', { type: INT, default: 8 });
  parser.add_argument('--tafc-jobs', { type: INT, default: 2 });
  parser.add_argument('--examples', { type: INT, default: 4, help: 'examples per group' });
  parser.add_argument('--functions', {
    help: 'comma-separated functions every top-level expression uses, as REPLACE,INSERT,DELETE',
  });
  const args = parser.parse_args();
  let functions: string[] | null = null;
  if (args.functions) {
    functions = (args.functions as string).split(',').map((name) => upper(strip(name)));
    const unknown = functions.filter((name) => !FUNCTIONS.get(name));
    if (unknown.length) parser.error(`unknown functions: ${unknown.join(', ')}`);
  }
  await crosscheck.ensure_baked_image();

  const generator = new Generator(args.seed, functions);
  const sources: crosscheck.Source[] = [];
  const programs = new Map<string, [Node[][], number | null]>();
  for (let number = 1; number <= args.programs; number++) {
    const name = `F${String(number).padStart(4, '0')}`;
    const [source, expressions, precision] = generator.program(args.lines, args.emulation);
    sources.push([name, crosscheck.bytesOf(Buffer.from(source, 'utf8')), name]);
    programs.set(name, [expressions, precision]);
  }
  const options: crosscheck.Options = { jobs: args.jobs, tafc_jobs: args.tafc_jobs, tarball: null };
  const results = await crosscheck.execute(crosscheck.prepare(sources, WORK), WORK, options);

  const differences: Difference[] = [];
  const known = new Map<string, number>();
  const broken: { program: string; tafc: string; jbcc: string }[] = [];
  let compared = 0;
  for (const row of results) {
    const name = row.program;
    const [expressions, precision] = programs.get(name)!;
    const [tafc, jbcc] = [row.tafc, row.jbcc];
    if (tafc.compile_status !== 0 || jbcc.compile_status !== 0) {
      broken.push({
        program: name,
        tafc: [...tafc.compile_log].slice(0, 300).join(''),
        jbcc: [...jbcc.compile_log].slice(0, 300).join(''),
      });
      continue;
    }
    const [theirs, ours] = [outputs(tafc.stdout || ''), outputs(jbcc.stdout || '')];
    // Where jbcc stopped and TAFC ran on: report that expression once,
    // with jbcc's error, and compare only what came before it.
    const order: [number, number][] = [];
    expressions.forEach((nodes, n) => {
      for (let i = 0; i < nodes.length; i++) order.push([n + 1, i]);
    });
    const stop = order.find(([n, i]) => theirs.has(key(n, i)) && !ours.has(key(n, i))) ?? null;
    if (stop) {
      const node = expressions[stop[0] - 1]![stop[1]]!;
      const error = crosscheck.splitlines(strip(jbcc.stderr || ''));
      differences.push({
        program: name,
        line: stop[0],
        precision,
        expression: node.text,
        top: expressions[stop[0] - 1]!.at(-1)!.text,
        tafc: theirs.get(key(...stop))!,
        jbcc: `(stopped: ${error.length ? error.at(-1) : 'no message'})`,
        stop: true,
      });
    }
    for (let number = 1; number <= expressions.length; number++) {
      const nodes = expressions[number - 1]!;
      if (stop && number >= stop[0]) break;
      const top = key(number, nodes.length - 1);
      if (!theirs.has(top)) continue; // TAFC stopped before it
      compared += 1;
      if (theirs.get(top) === ours.get(top)) continue;
      let [node, k] = smallest(nodes, theirs, ours, number);
      if (node === null) [node, k] = [nodes.at(-1)!, top];
      const expression = node.text;
      const reason =
        known_reason(expression) ||
        stale_count(node, theirs, number, nodes) ||
        zero_division(node, theirs, ours, number, nodes) ||
        negative_zero(expression, theirs.get(k!), ours.get(k!));
      if (reason) {
        known.set(reason, (known.get(reason) ?? 0) + 1);
        continue;
      }
      differences.push({
        program: name,
        line: number,
        precision,
        expression,
        top: nodes.at(-1)!.text,
        tafc: theirs.get(k!)!,
        jbcc: ours.get(k!) ?? '(missing: jbcc stopped)',
      });
    }
  }

  // A stop is always jbcc's problem, even where TAFC's value is garbage:
  // TAFC runs on, so stops have a group of their own.
  const groups = new Map<string, Difference[]>();
  for (const entry of differences) {
    const group = entry.stop ? 'jbcc stops' : head(entry.expression);
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group)!.push(entry);
  }
  mkdirSync(String(WORK), { recursive: true });
  writeFileSync(
    String(WORK.join('report.json')),
    crosscheck.json_dumps({
      seed: args.seed,
      emulation: args.emulation,
      compared,
      differences,
      known: Object.fromEntries(known),
      broken,
    }),
  );
  let knownTotal = 0;
  for (const value of known.values()) knownTotal += value;
  const lines = [
    `Seed ${args.seed}, ${args.emulation}: ${args.programs} programs, ${compared} expressions compared, ` +
      `${differences.length} differ, ${knownTotal} known, ${broken.length} programs did not compile`,
  ];
  for (const [group, entries] of [...groups].sort((a, b) => b[1].length - a[1].length)) {
    lines.push(`\n== ${group}: ${entries.length}`);
    for (const entry of sliceList(entries, 0, args.examples)) {
      const precision = entry.precision === null ? '' : ` [PRECISION ${entry.precision}]`;
      lines.push(`  ${entry.expression}${precision}`);
      lines.push(`    tafc ${shown(entry.tafc)}`);
      lines.push(`    jbcc ${shown(entry.jbcc)}`);
    }
  }
  for (const program of broken.slice(0, 5)) {
    lines.push(`\nDid not compile: ${program.program}\n  tafc: ${program.tafc}\n  jbcc: ${program.jbcc}`);
  }
  const report = lines.join('\n') + '\n';
  writeFileSync(String(WORK.join('report.txt')), report, 'utf8');
  process.stdout.write(report);
}

if (import.meta.main) await run_main(main);
