// Count the jBC a corpus uses, against its uses in the TAFC probes.
//
//     bun tools/count_usage.ts ../t24-extract/201201-R12/BP > /tmp/r12-usage.json
//     bun tools/count_usage.ts ../t24-extract/201201-R12/BP --top 40
//
// jbcc's lexer reads every file of the folder that is not an `I_` include, without expanding
// includes, and counts statements, intrinsic functions, operators, the
// literal codes of OCONV, ICONV and FMT, and the forms of LOCATE;
// `tests/tafc/*.b` are counted the same way. The counts rank what to probe
// next (TAFC-PROBES.md). They come from tokens, not a parse, so they
// measure scale, not exact use. The report names only jBC keywords and
// codes, but keep it outside the repository, as for the corpus reports.
//
// With more than one job, worker processes (this script with --worker)
// scan contiguous shards of the paths, and their counts are merged in path
// order, so the report is the same for any number of jobs: each table is
// ranked by count, ties in first-use order.

import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

import { type Command, parseCommandLine } from '../src/command-line.ts';
import { setHost, type Token } from '../src/core.ts';
import { lexLine } from '../src/lexer.ts';
import { nodeHost } from '../src/node-host.ts';
import { runTool } from './tafc_crosscheck/tool.ts';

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

/** A count per name, in first-seen order. */
export type Counter = Map<string, number>;
export type Counts = Map<string, Counter>;

function increment(counter: Counter, key: string, n = 1): void {
  counter.set(key, (counter.get(key) ?? 0) + n);
}

/** Add other's counts to counter. */
function update(counter: Counter, other: Iterable<[string, number]>): void {
  for (const [key, n] of other) increment(counter, key, n);
}

/** The entries by count, descending, ties in first-seen order. */
function mostCommon(counter: Counter): [string, number][] {
  return [...counter].sort((a, b) => b[1] - a[1]);
}

export function loadKeywords(file: string): void {
  // A header row, then name, kind and description, tab-separated.
  for (const row of readFileSync(file, 'utf8')
    .split(/\r\n|\r|\n/)
    .slice(1)) {
    if (row === '') continue;
    const fields = row.split('\t');
    if (fields.length !== 3) throw new Error(`${file}: not a keyword row: ${JSON.stringify(row)}`);
    KEYWORDS.set(fields[0]!, fields[1]!);
  }
}

function* linesTokens(file: string): Generator<Token[]> {
  const text = readFileSync(file).toString('latin1');
  let parentheses = 0;
  let n = 0;
  for (const line of text.replaceAll('\r', '').split('\n')) {
    n += 1;
    const words: Token[] = [];
    try {
      [parentheses] = lexLine(line, n, file, words, parentheses);
    } catch {
      parentheses = 0;
      continue;
    }
    if (words.length) {
      yield words;
    }
  }
}

function codeClass(code: string): string {
  code = code.trim().toUpperCase();
  if (!code) {
    return "''";
  }
  for (const prefix of CODE_PREFIXES) {
    if (code.startsWith(prefix)) {
      return prefix;
    }
  }
  return /^[0-9]/.test(code) ? 'width' : code.slice(0, 2);
}

/** The string literal that is the second argument of the call at i. */
function literalCode(words: Token[], i: number): string | null {
  let depth = 0;
  let afterComma = false;
  for (const token of words.slice(i + 1)) {
    if (token.word === '(') {
      depth += 1;
    } else if (token.word === ')') {
      depth -= 1;
      if (depth === 0) {
        return null;
      }
    } else if (token.word === ',' && depth === 1) {
      afterComma = true;
    } else if (afterComma) {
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
  for (const words of linesTokens(file)) {
    let start = true;
    for (let i = 0; i < words.length; i++) {
      const token = words[i]!;
      const word = token.word;
      const kind = token.kind;
      const following = i + 1 < words.length ? words[i + 1]!.word : null;
      const fn = kind === 'name' && following === '(' && KEYWORDS.has(word);
      if (start && i === 0 && (kind === 'number' || (kind === 'name' && following === ':' && !KEYWORDS.has(word)))) {
        continue; // a label
      }
      if (start && kind === 'name') {
        if (KEYWORDS.has(word) && following !== '=' && !(fn && KEYWORDS.get(word)!.startsWith('FUNC_PARM'))) {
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
        const code = literalCode(words, i);
        if (code !== null) {
          increment(c('codes'), `${word} ${code}`);
          increment(c('code_classes'), `${word} ${codeClass(code)}`);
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

/** Add counts to result, table by table. */
function merge(result: Counts, counts: Iterable<[string, Iterable<[string, number]>]>): void {
  for (const [key, counter] of counts) {
    if (!result.has(key)) result.set(key, new Map());
    update(result.get(key)!, counter);
  }
}

/** Scan files in order and merge their counts, not yet ranked. */
function scanAll(paths: string[]): Counts {
  const result: Counts = new Map();
  for (const file of paths) merge(result, scan(file));
  return result;
}

const WORKER_FLAG = '--worker';

export async function total(paths: string[], jobs: number, keywords: string): Promise<Counts> {
  let result: Counts;
  if (paths.length <= 50 || jobs <= 1) {
    KEYWORDS.clear();
    loadKeywords(keywords);
    result = scanAll(paths);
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
  for (const [key, counter] of result) ranked.set(key, new Map(mostCommon(counter)));
  return ranked;
}

/** A worker: the shard of paths comes on stdin as JSON, its merged counts
 * go to stdout as [key, [[name, count], ...]] pairs, in order. */
async function worker(keywords: string): Promise<void> {
  loadKeywords(keywords);
  const paths = JSON.parse(await Bun.stdin.text()) as string[];
  const result = scanAll(paths);
  process.stdout.write(JSON.stringify([...result].map(([key, counter]) => [key, [...counter]])));
}

// ------------------------------------------------------------ formatting

/** value padded to width: strings on the left, numbers and right-aligned
 * values on the right. */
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
      const inUnits = corpus.get(units[key] ?? '')?.get(name) ?? '';
      console.log(
        `  ${pad(name, 30)} ${pad(uses, 9)} ${pad(inUnits, 7, '>')} ${pad(probes.get(key)?.get(name) ?? 0, 6)}`,
      );
    }
  }
}

/** Counts as JSON: each table an object, its names in rank order. */
export function countsJson(counts: Counts): Record<string, Record<string, number>> {
  return Object.fromEntries([...counts].map(([key, counter]) => [key, Object.fromEntries(counter)]));
}

// --------------------------------------------------------------- the CLI

type Report = { units: number; corpus: Counts; probes: Counts };

const COMMAND = {
  name: 'count_usage.ts',
  usage: 'CORPUS [--probes DIR] [--keywords FILE] [-j JOBS] [--top N]',
  description: 'Count the jBC a corpus uses, against its uses in the TAFC probes.',
  options: {
    probes: {
      type: 'string',
      value: 'DIR',
      default: path.join(ROOT, 'tests/tafc'),
      help: 'The TAFC probes, the .b files of DIR (default tests/tafc).',
    },
    keywords: {
      type: 'string',
      value: 'FILE',
      default: path.join(path.dirname(ROOT), 'jbc-language/spec/keywords.tsv'),
      help: "The jBC keywords (default the jbc-language checkout's spec/keywords.tsv).",
    },
    jobs: { type: 'integer', short: 'j', default: 8, help: 'Scan with JOBS processes (default 8).' },
    top: { type: 'integer', value: 'N', help: 'Print the top N of each table instead of JSON.' },
  },
  positionals: { name: 'CORPUS', min: 1, max: 1, help: 'A flat folder of jBC sources.' },
} as const satisfies Command;

/** The sorted files of a folder that are not I_ includes. */
export function folderUnits(folder: string): string[] {
  return readdirSync(folder)
    .map((name) => path.join(folder, name))
    .sort()
    .filter((p) => statSync(p, { throwIfNoEntry: false })?.isFile() && !path.basename(p).startsWith('I_'));
}

async function main(argv: string[]): Promise<void> {
  const { values: args, positionals } = parseCommandLine(COMMAND, argv);
  const paths = folderUnits(positionals[0]!);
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
      JSON.stringify(
        { units: report.units, corpus: countsJson(report.corpus), probes: countsJson(report.probes) },
        null,
        1,
      ),
    );
  }
}

if (import.meta.main) {
  setHost(nodeHost);
  if (process.argv[2] === WORKER_FLAG) await worker(process.argv[3]!);
  else await runTool(() => main(process.argv.slice(2)));
}
