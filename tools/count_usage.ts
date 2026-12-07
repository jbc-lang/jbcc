// Count the jBC a corpus uses, against its uses in the TAFC probes.
//
//     bun tools/count_usage.ts ../t24-extract/201201-R12/BP > /tmp/r12-usage.json
//     bun tools/count_usage.ts ../t24-extract/201201-R12/BP --top 40
//
// A port of tools/count_usage.py; see its docstring. jbcc's lexer reads
// every file of the folder that is not an `I_` include, without expanding
// includes, and counts statements, intrinsic functions, operators, the
// literal codes of OCONV, ICONV and FMT, and the forms of LOCATE;
// `tests/tafc/*.b` are counted the same way. The counts rank what to probe
// next (TAFC-PROBES.md). They come from tokens, not a parse, so they
// measure scale, not exact use. The report names only jBC keywords and
// codes, but keep it outside the repository, as for the corpus reports.
//
// multiprocessing.Pool becomes contiguous shards of the paths scanned by
// worker processes (Bun.spawn of this script with --worker). The shards'
// counts are merged in path order, which is what the Python gives with
// -j 1; with more jobs Python's imap_unordered merges in arrival order, so
// the order of equal counts can differ from run to run there. The units
// sets (unit_statements, unit_functions) are counted in first-use order
// where Python takes its set's hash order.

import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

import { setHost, type Token } from '../src/core.ts';
import { lexLine } from '../src/lexer.ts';
import { nodeHost } from '../src/node-host.ts';
import { PyPath } from '../src/path.ts';
import { isdigit, strip, upper } from './py_compat.ts';

export const ROOT = path.resolve(import.meta.dir, '..');

const OPERATOR_WORDS = new Set([
  'EQ',
  'NE',
  'LT',
  'GT',
  'LE',
  'GE',
  'AND',
  'OR',
  'MATCHES',
  'MATCH',
  'LIKE',
  'UNLIKE',
  'CAT',
]);
const CODE_FUNCTIONS = new Set(['OCONV', 'ICONV', 'FMT', 'OCONVS', 'ICONVS', 'FMTS']);
// A statement can start after these words as after a separator.
const STARTERS = new Set(['THEN', 'ELSE', 'DO', 'LOCKED', 'ON', 'ERROR']);
const ASSIGNMENTS = ['=', '<', '(', '+=', '-=', ':=', '*=', '/='];
const CODE_PREFIXES = [
  'MC/A',
  'MC/N',
  'MCT',
  'MCU',
  'MCL',
  'MCA',
  'MCN',
  'MCB',
  'MCC',
  'MCP',
  'MCD',
  'MCX',
  'MC',
  'MD',
  'ML',
  'MR',
  'MT',
  'MX',
  'MB',
  'MO',
  'MY',
  'D',
  'G',
  'L',
  'P',
  'R',
  'S',
  'T',
  'U',
  'W',
];
const KEYWORDS = new Map<string, string>();

/** collections.Counter: a Map from name to count, in first-seen order. */
export type Counter = Map<string, number>;
export type Counts = Map<string, Counter>;

function increment(counter: Counter, key: string, n = 1): void {
  counter.set(key, (counter.get(key) ?? 0) + n);
}

/** Counter.update(other). */
function update(counter: Counter, other: Iterable<[string, number]>): void {
  for (const [key, n] of other) increment(counter, key, n);
}

/** Counter.most_common(): by count, descending, ties in insertion order. */
function most_common(counter: Counter): [string, number][] {
  return [...counter].sort((a, b) => b[1] - a[1]);
}

export function load_keywords(file: string): void {
  for (const row of readFileSync(file, 'utf8').split(/\r\n|\r|\n/).slice(1)) {
    // str.splitlines() drops a trailing empty line; a blank row would fail
    // to unpack in the Python as it does here.
    const fields = row.split('\t');
    if (fields.length !== 3) {
      if (row === '') continue;
      throw new Error(`not enough values to unpack: ${JSON.stringify(row)}`);
    }
    KEYWORDS.set(fields[0]!, fields[1]!);
  }
}

function* lines_tokens(file: string): Generator<Token[]> {
  const text = readFileSync(file).toString('latin1');
  const source = new PyPath(file);
  let parentheses = 0;
  let n = 0;
  for (const line of text.replaceAll('\r', '').split('\n')) {
    n += 1;
    const words: Token[] = [];
    try {
      [parentheses] = lexLine(line, n, source, words, parentheses);
    } catch {
      parentheses = 0;
      continue;
    }
    if (words.length) {
      yield words;
    }
  }
}

function code_class(code: string): string {
  code = upper(strip(code));
  if (!code) {
    return "''";
  }
  for (const prefix of CODE_PREFIXES) {
    if (code.startsWith(prefix)) {
      return prefix;
    }
  }
  return isdigit(code[0]!) ? 'width' : code.slice(0, 2);
}

/** The string literal that is the second argument of the call at i. */
function literal_code(words: Token[], i: number): string | null {
  let depth = 0;
  let after_comma = false;
  for (const token of words.slice(i + 1)) {
    if (token.word === '(') {
      depth += 1;
    } else if (token.word === ')') {
      depth -= 1;
      if (depth === 0) {
        return null;
      }
    } else if (token.word === ',' && depth === 1) {
      after_comma = true;
    } else if (after_comma) {
      return token.kind === 'string' && depth === 1 ? token.word.slice(1, -1) : null;
    }
  }
  return null;
}

export function scan(file: string): Counts {
  const counts: Counts = new Map();
  for (const key of ['statements', 'functions', 'operators', 'codes', 'code_classes', 'locate']) {
    counts.set(key, new Map());
  }
  const c = (key: string) => counts.get(key)!;
  const units = { statements: new Set<string>(), functions: new Set<string>() };
  for (const words of lines_tokens(file)) {
    let start = true;
    for (let i = 0; i < words.length; i++) {
      const token = words[i]!;
      const word = token.word;
      const kind = token.kind;
      const following = i + 1 < words.length ? words[i + 1]!.word : null;
      const fn = kind === 'name' && following === '(' && KEYWORDS.has(word);
      if (
        start &&
        i === 0 &&
        (kind === 'number' || (kind === 'name' && following === ':' && !KEYWORDS.has(word)))
      ) {
        continue; // a label
      }
      if (start && kind === 'name') {
        if (
          KEYWORDS.has(word) &&
          following !== '=' &&
          !(fn && KEYWORDS.get(word)!.startsWith('FUNC_PARM'))
        ) {
          increment(c('statements'), word);
          units.statements.add(word);
          if (word === 'LOCATE') {
            const rest = new Set(words.slice(i + 1).map((t) => t.word));
            let form = following === '(' ? 'LOCATE(' : 'LOCATE IN';
            form += rest.has('BY') ? ' BY' : '';
            form += rest.has('SETTING') ? ' SETTING' : '';
            increment(c('locate'), form);
          }
        } else if (following !== null && ASSIGNMENTS.includes(following)) {
          increment(c('statements'), 'assign ' + (following === '(' ? 'matrix(' : following));
        } else if (following === '[') {
          increment(c('statements'), 'assign substring');
        }
      }
      if (fn && (!start || KEYWORDS.get(word)!.startsWith('FUNC_PARM'))) {
        increment(c('functions'), word);
        units.functions.add(word);
      }
      if (kind === 'name' && CODE_FUNCTIONS.has(word) && following === '(') {
        const code = literal_code(words, i);
        if (code !== null) {
          increment(c('codes'), `${word} ${code}`);
          increment(c('code_classes'), `${word} ${code_class(code)}`);
        }
      }
      if (kind === 'symbol' && !['(', ')', ',', ';'].includes(word)) {
        increment(c('operators'), word);
        const previous = i ? words[i - 1]! : null;
        if (word === '<' && previous && previous.kind === 'name' && !KEYWORDS.has(previous.word)) {
          increment(c('operators'), '<> extraction');
        }
        if (word === '[' && previous && previous.kind === 'name') {
          increment(c('operators'), '[] substring');
        }
      }
      if (kind === 'name' && OPERATOR_WORDS.has(word)) {
        increment(c('operators'), word);
      }
      start = (kind === 'symbol' && word === ';') || (kind === 'name' && STARTERS.has(word));
    }
  }
  counts.set('unit_statements', new Map([...units.statements].map((w) => [w, 1])));
  counts.set('unit_functions', new Map([...units.functions].map((w) => [w, 1])));
  return counts;
}

/** Merge counts into result, as total()'s loop does. */
function merge(result: Counts, counts: Iterable<[string, Iterable<[string, number]>]>): void {
  for (const [key, counter] of counts) {
    if (!result.has(key)) result.set(key, new Map());
    update(result.get(key)!, counter);
  }
}

/** Scan files in order and merge their counts (no most_common yet). */
function scan_all(paths: string[]): Counts {
  const result: Counts = new Map();
  for (const file of paths) merge(result, scan(file));
  return result;
}

const WORKER_FLAG = '--worker';

export async function total(paths: string[], jobs: number, keywords: string): Promise<Counts> {
  let result: Counts;
  if (paths.length <= 50 || jobs <= 1) {
    KEYWORDS.clear();
    load_keywords(keywords);
    result = scan_all(paths);
  } else {
    // Contiguous shards, merged in order: the merge is then the sequential one.
    const shards: string[][] = [];
    const size = Math.ceil(paths.length / jobs);
    for (let at = 0; at < paths.length; at += size) shards.push(paths.slice(at, at + size));
    const outputs = await Promise.all(
      shards.map(async (shard) => {
        const worker = Bun.spawn(
          [process.execPath, path.join(import.meta.dir, 'count_usage.ts'), WORKER_FLAG, keywords],
          { stdin: 'pipe', stdout: 'pipe', stderr: 'inherit' },
        );
        worker.stdin.write(JSON.stringify(shard));
        await worker.stdin.end();
        const text = await new Response(worker.stdout).text();
        const code = await worker.exited;
        if (code !== 0) throw new Error(`count_usage worker exited with ${code}`);
        return JSON.parse(text) as [string, [string, number][]][];
      }),
    );
    result = new Map();
    for (const output of outputs) merge(result, output);
  }
  const ranked: Counts = new Map();
  for (const [key, counter] of result) ranked.set(key, new Map(most_common(counter)));
  return ranked;
}

/** A worker: the shard of paths comes on stdin as JSON, its merged counts
 * go to stdout as [key, [[name, count], ...]] pairs, in order. */
async function worker(keywords: string): Promise<void> {
  load_keywords(keywords);
  const paths = JSON.parse(await Bun.stdin.text()) as string[];
  const result = scan_all(paths);
  process.stdout.write(JSON.stringify([...result].map(([key, counter]) => [key, [...counter]])));
}

// ------------------------------------------------------------ formatting

/** Python's format(value, spec) for the specs table() uses: width with an
 * optional '>' (strings align left and numbers right by default). */
function pad(value: string | number, width: number, align?: '>'): string {
  const text = String(value);
  return align === '>' || typeof value === 'number' ? text.padStart(width) : text.padEnd(width);
}

function table(report: Report, top: number): void {
  const corpus = report.corpus;
  const probes = report.probes;
  const units: Record<string, string> = { statements: 'unit_statements', functions: 'unit_functions' };
  for (const key of ['statements', 'functions', 'operators', 'code_classes', 'codes', 'locate']) {
    console.log(`\n${key}: uses, units using, probe uses`);
    for (const [name, uses] of [...(corpus.get(key) ?? new Map())].slice(0, top)) {
      const in_units = corpus.get(units[key] ?? '')?.get(name) ?? '';
      console.log(
        `  ${pad(name, 30)} ${pad(uses, 9)} ${pad(in_units, 7, '>')} ${pad(probes.get(key)?.get(name) ?? 0, 6)}`,
      );
    }
  }
}

/** json.dumps(s) with ensure_ascii. */
export function jsonString(s: string): string {
  let out = '"';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    const code = s.charCodeAt(i);
    if (ch === '"') out += '\\"';
    else if (ch === '\\') out += '\\\\';
    else if (ch === '\n') out += '\\n';
    else if (ch === '\r') out += '\\r';
    else if (ch === '\t') out += '\\t';
    else if (ch === '\b') out += '\\b';
    else if (ch === '\f') out += '\\f';
    else if (code < 0x20 || code > 0x7e) out += '\\u' + code.toString(16).padStart(4, '0');
    else out += ch;
  }
  return out + '"';
}

export type Json = number | string | Json[] | Map<string, Json>;

/** json.dump(value, indent=indent): Python's layout and escapes, maps as
 * objects in their own order. */
export function jsonDump(value: Json, indent = 1, level = 0): string {
  if (typeof value === 'number') return String(value);
  if (typeof value === 'string') return jsonString(value);
  const inner = '\n' + ' '.repeat(indent * (level + 1));
  const outer = '\n' + ' '.repeat(indent * level);
  if (Array.isArray(value)) {
    if (!value.length) return '[]';
    return '[' + value.map((v) => inner + jsonDump(v, indent, level + 1)).join(',') + outer + ']';
  }
  if (!value.size) return '{}';
  const items = [...value].map(([k, v]) => inner + jsonString(k) + ': ' + jsonDump(v, indent, level + 1));
  return '{' + items.join(',') + outer + '}';
}

// --------------------------------------------------------------- the CLI

type Report = { units: number; corpus: Counts; probes: Counts };

const PROG = path.basename(import.meta.path);
const USAGE = `usage: ${PROG} [-h] [--probes PROBES] [--keywords KEYWORDS] [-j JOBS]
                      [--top TOP]
                      corpus
`;
const HELP = `${USAGE}
Count the jBC a corpus uses, against its uses in the TAFC probes.

positional arguments:
  corpus               a flat folder of jBC sources

options:
  -h, --help           show this help message and exit
  --probes PROBES
  --keywords KEYWORDS
  -j, --jobs JOBS
  --top TOP            print the top N of each table instead of JSON
`;

/** argparse's exit on a usage error. */
export function usageError(usage: string, prog: string, message: string): never {
  process.stderr.write(`${usage}${prog}: error: ${message}\n`);
  process.exit(2);
}

/** int() of an argparse type=int argument. */
export function intArgument(usage: string, prog: string, text: string): number {
  if (!/^\s*[-+]?\d+(_\d+)*\s*$/.test(text)) usageError(usage, prog, `argument invalid int value: '${text}'`);
  return Number(text.replaceAll('_', '').trim());
}

/** The sorted files of a folder that are not I_ includes. */
export function folder_units(folder: string): string[] {
  return readdirSync(folder)
    .map((name) => path.join(folder, name))
    .sort()
    .filter((p) => statSync(p, { throwIfNoEntry: false })?.isFile() && !path.basename(p).startsWith('I_'));
}

async function main(argv: string[]): Promise<void> {
  const args: { corpus?: string; probes: string; keywords: string; jobs: number; top?: number } = {
    probes: path.join(ROOT, 'tests/tafc'),
    keywords: path.join(path.dirname(ROOT), 'jbc-language/spec/keywords.tsv'),
    jobs: 8,
  };
  const options: Record<string, 'probes' | 'keywords' | 'jobs' | 'top'> = {
    '--probes': 'probes',
    '--keywords': 'keywords',
    '-j': 'jobs',
    '--jobs': 'jobs',
    '--top': 'top',
  };
  const names: Record<string, string> = {
    probes: '--probes',
    keywords: '--keywords',
    jobs: '-j/--jobs',
    top: '--top',
  };
  for (let i = 0; i < argv.length; i++) {
    let a = argv[i]!;
    if (a === '-h' || a === '--help') {
      process.stdout.write(HELP);
      process.exit(0);
    }
    let value: string | undefined;
    const eq = a.indexOf('=');
    if (a.startsWith('--') && eq > 0) {
      value = a.slice(eq + 1);
      a = a.slice(0, eq);
    } else if (a.startsWith('-j') && a.length > 2) {
      value = a.slice(2);
      a = '-j';
    }
    const option = options[a];
    if (option) {
      if (value === undefined) {
        if (i + 1 >= argv.length) usageError(USAGE, PROG, `argument ${names[option]}: expected one argument`);
        value = argv[++i]!;
      }
      if (option === 'jobs' || option === 'top') {
        args[option] = intArgument(USAGE, PROG, value);
      } else {
        args[option] = value;
      }
    } else if (a.startsWith('-') && a !== '-') {
      usageError(USAGE, PROG, `unrecognized arguments: ${a}`);
    } else if (args.corpus === undefined) {
      args.corpus = a;
    } else {
      usageError(USAGE, PROG, `unrecognized arguments: ${a}`);
    }
  }
  if (args.corpus === undefined) usageError(USAGE, PROG, 'the following arguments are required: corpus');
  const paths = folder_units(args.corpus);
  const probes = readdirSync(args.probes)
    .filter((name) => name.endsWith('.b'))
    .map((name) => path.join(args.probes, name))
    .sort();
  const report: Report = {
    units: paths.length,
    corpus: await total(paths, args.jobs, args.keywords),
    probes: await total(probes, args.jobs, args.keywords),
  };
  if (args.top) {
    console.log(`${report.units} units`);
    table(report, args.top);
  } else {
    process.stdout.write(
      jsonDump(
        new Map<string, Json>([
          ['units', report.units],
          ['corpus', report.corpus],
          ['probes', report.probes],
        ]),
      ),
    );
  }
}

if (import.meta.main) {
  setHost(nodeHost);
  if (process.argv[2] === WORKER_FLAG) await worker(process.argv[3]!);
  else await main(process.argv.slice(2));
}
