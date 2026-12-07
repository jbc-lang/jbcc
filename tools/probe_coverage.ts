// How much of the jBC that T24 uses has been checked against TAFC.
//
//     bun tools/probe_coverage.ts > /tmp/coverage.md
//     bun tools/probe_coverage.ts --corpus ../t24-extract/201201-R12/BP
//
// A port of tools/probe_coverage.py; see its docstring. The corpus side
// counts, with count_usage.ts, the statements, intrinsic functions,
// operators and OCONV/ICONV/FMT code classes that the pre-component T24
// releases use (R07, R10, R12 and R13 by default). The evidence side counts
// the same things in the jBC whose output TAFC PB201214 has confirmed: the
// recorded probes (`tests/tafc/*.b`), the programs in TAFC_OBSERVED
// (tests/tafc_observed.ts, which tests/builtins.test.ts runs; the Python
// reads tests/test_builtins.py), and the jBC guide's code blocks that
// `just tafc-guide` last found the same in TAFC and jbcc.
//
// An item is covered when the evidence uses it at least once. The report
// gives, for each table, the share of distinct items covered and the share
// of corpus uses that fall on covered items, then the uncovered items by
// uses. Coverage says a construct was run in TAFC at least once, not that
// every edge of it was; TAFC-PROBES.md has what each probe checks. As with
// the usage counts, keep the report outside the repository.

import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { setHost } from '../src/core.ts';
import { nodeHost } from '../src/node-host.ts';
import { PyPath } from '../src/path.ts';
import { sliceList } from './py_compat.ts';
import { TAFC_OBSERVED } from '../tests/tafc_observed.ts';
import * as count_usage from './count_usage.ts';

const ROOT = count_usage.ROOT;
const EXTRACT = path.join(path.dirname(ROOT), 't24-extract');
const DEFAULT_CORPORA = [
  path.join(EXTRACT, '200707-R07/GLOBUS.BP'),
  path.join(EXTRACT, '200707-R07/SENSITIVE.BP'),
  path.join(EXTRACT, '201001-R10'),
  path.join(EXTRACT, '201201-R12/BP'),
  path.join(EXTRACT, '201307-R13/T24.BP'),
  path.join(EXTRACT, '201307-R13/SENSITIVE.BP'),
];
const TABLES = ['statements', 'functions', 'operators', 'code_classes'];
// What count_usage counts from tokens but is not a construct of its own:
// clause words that start a line or meet a parenthesis, and symbols from
// text the lexer does not take as jBC (braces of C code, a lone point).
const NOT_CONSTRUCTS: Record<string, Set<string>> = {
  statements: new Set(['THEN', 'ELSE', 'LOCKED', 'ON', 'DO', 'TO', 'END']),
  functions: new Set([
    'TO',
    'IF',
    'THEN',
    'ELSE',
    'UNTIL',
    'WHILE',
    'IN',
    'STEP',
    'UNIT',
    'ON',
    'FROM',
    'SETTING',
    'BY',
    'DO',
  ]),
  operators: new Set(['{', '}', '.', '|', "'", '?', '~', '@']),
};

function isFile(p: string): boolean {
  return statSync(p, { throwIfNoEntry: false })?.isFile() ?? false;
}

function isDir(p: string): boolean {
  return statSync(p, { throwIfNoEntry: false })?.isDirectory() ?? false;
}

/** The source units of flat corpus folders, as count_usage takes them. */
function corpus_units(folders: string[]): string[] {
  return folders.flatMap((folder) => count_usage.folder_units(folder));
}

/** The programs whose expected output came from TAFC (TAFC_OBSERVED). */
function observed_programs(): string[] {
  return TAFC_OBSERVED.map(([name]) => path.join(ROOT, 'tests/programs', name));
}

/** Python's str.encode('latin-1', errors='replace'). */
function latin1Replace(text: string): Uint8Array {
  const bytes: number[] = [];
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    bytes.push(code <= 0xff ? code : 0x3f);
  }
  return Uint8Array.from(bytes);
}

/** The guide's code blocks that the last `just tafc-guide` found the
 * same in TAFC and jbcc, written out as files. */
function guide_blocks(report: string, directory: string): string[] {
  if (!isFile(report)) {
    return [];
  }
  const paths: string[] = [];
  for (const entry of JSON.parse(readFileSync(report, 'utf8')) as {
    category: string;
    program: string;
    code: string;
  }[]) {
    if (entry.category === 'same') {
      const file = path.join(directory, `${entry.program}.b`);
      writeFileSync(file, latin1Replace(entry.code));
      paths.push(file);
    }
  }
  return paths;
}

type Row = [string, number, number, number, number, [string, number][]];

/** Rows of (table, items, covered items, uses, covered uses, gaps). */
function coverage(corpus: count_usage.Counts, evidence: count_usage.Counts): Row[] {
  const rows: Row[] = [];
  for (const table of TABLES) {
    const noise = NOT_CONSTRUCTS[table] ?? new Set<string>();
    const used = new Map(
      [...(corpus.get(table) ?? new Map<string, number>())].filter(([name]) => !noise.has(name)),
    );
    const seen = evidence.get(table) ?? new Map<string, number>();
    const covered = new Set([...used.keys()].filter((name) => seen.get(name)));
    let uses = 0;
    for (const n of used.values()) uses += n;
    let covered_uses = 0;
    for (const name of covered) covered_uses += used.get(name)!;
    const gaps = [...used].filter(([name]) => !covered.has(name));
    rows.push([table, used.size, covered.size, uses, covered_uses, gaps]);
  }
  return rows;
}

/** Python's f'{x:.1f}': the double's exact value, rounded half to even. */
function fixed1(x: number): string {
  // x is a share in 0..100: toFixed(60) writes its binary value exactly.
  const [whole, fraction] = x.toFixed(60).split('.') as [string, string];
  let scaled = BigInt(whole + fraction[0]);
  const rest = fraction.slice(1).replace(/0+$/, '');
  if (rest > '5' || (rest === '5' && scaled % 2n === 1n)) scaled += 1n;
  const text = scaled.toString().padStart(2, '0');
  return `${text.slice(0, -1)}.${text.slice(-1)}`;
}

function percent(part: number, whole: number): string {
  return whole ? `${fixed1((100 * part) / whole)}%` : '-';
}

/** f'{n:,}' */
function thousands(n: number): string {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function report(rows: Row[], sources: [string, number][], top: number): string {
  const lines = ["# TAFC coverage of T24's jBC", ''];
  lines.push(...sources.map(([name, count]) => `- ${name}: ${count} files`));
  lines.push('', '| Table | Items | Covered | Uses | Uses covered |', '|---|---:|---:|---:|---:|');
  let all_uses = 0;
  let all_covered = 0;
  for (const [table, items, covered, uses, covered_uses] of rows) {
    all_uses += uses;
    all_covered += covered_uses;
    lines.push(
      `| ${table} | ${items} | ${covered} (${percent(covered, items)}) ` +
        `| ${thousands(uses)} | ${percent(covered_uses, uses)} |`,
    );
  }
  lines.push(`| all | | | ${thousands(all_uses)} | ${percent(all_covered, all_uses)} |`);
  for (const [table, , , uses, , gaps] of rows) {
    lines.push('', `## Uncovered ${table}, by uses`, '');
    if (!gaps.length) {
      lines.push('None.');
    }
    for (const [name, n] of sliceList(gaps, 0, top)) {
      lines.push(`- \`${name}\`: ${thousands(n)} (${percent(n, uses)})`);
    }
    if (gaps.length > top) {
      let rest = 0;
      for (const [, n] of sliceList(gaps, top)) rest += n;
      lines.push(`- ${gaps.length - top} more: ${thousands(rest)} (${percent(rest, uses)})`);
    }
  }
  return lines.join('\n') + '\n';
}

const PROG = path.basename(import.meta.path);
const USAGE = `usage: ${PROG} [-h] [--corpus CORPUS] [--guide-report GUIDE_REPORT]
                         [--keywords KEYWORDS] [-j JOBS] [--top TOP] [--json]
`;
const HELP = `${USAGE}
How much of the jBC that T24 uses TAFC has confirmed.

options:
  -h, --help            show this help message and exit
  --corpus CORPUS       a flat folder of T24 sources (repeatable; default R07
                        to R13)
  --guide-report GUIDE_REPORT
  --keywords KEYWORDS
  -j, --jobs JOBS
  --top TOP
  --json                print the rows as JSON
`;

async function main(argv: string[]): Promise<void> {
  const args: {
    corpus: string[] | null;
    guide_report: string;
    keywords: string;
    jobs: number;
    top: number;
    json: boolean;
  } = {
    corpus: null,
    guide_report: path.join(ROOT, '.cache/tafc/guide/report.json'),
    keywords: path.join(path.dirname(ROOT), 'jbc-language/spec/keywords.tsv'),
    jobs: 8,
    top: 25,
    json: false,
  };
  const options: Record<string, string> = {
    '--corpus': '--corpus',
    '--guide-report': '--guide-report',
    '--keywords': '--keywords',
    '-j': '-j/--jobs',
    '--jobs': '-j/--jobs',
    '--top': '--top',
  };
  for (let i = 0; i < argv.length; i++) {
    let a = argv[i]!;
    if (a === '-h' || a === '--help') {
      process.stdout.write(HELP);
      process.exit(0);
    }
    if (a === '--json') {
      args.json = true;
      continue;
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
    if (!option) count_usage.usageError(USAGE, PROG, `unrecognized arguments: ${argv[i]}`);
    if (value === undefined) {
      if (i + 1 >= argv.length) count_usage.usageError(USAGE, PROG, `argument ${option}: expected one argument`);
      value = argv[++i]!;
    }
    if (a === '--corpus') (args.corpus ??= []).push(value);
    else if (a === '--guide-report') args.guide_report = value;
    else if (a === '--keywords') args.keywords = value;
    else if (a === '--top') args.top = count_usage.intArgument(USAGE, PROG, value);
    else args.jobs = count_usage.intArgument(USAGE, PROG, value);
  }
  // str(Path(folder)) as the report names it.
  const folders = args.corpus ? args.corpus.map((folder) => String(new PyPath(folder))) : DEFAULT_CORPORA.filter(isDir);
  const units = corpus_units(folders);
  const scratch = mkdtempSync(path.join(os.tmpdir(), 'probe-coverage-'));
  let probes: string[];
  let observed: string[];
  let guide: string[];
  let evidence: count_usage.Counts;
  try {
    const tafc = path.join(ROOT, 'tests/tafc');
    probes = readdirSync(tafc)
      .filter((name) => name.endsWith('.b'))
      .map((name) => path.join(tafc, name))
      .sort();
    observed = observed_programs().filter(isFile);
    guide = guide_blocks(args.guide_report, scratch);
    evidence = await count_usage.total([...probes, ...observed, ...guide], args.jobs, args.keywords);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  const corpus = await count_usage.total(units, args.jobs, args.keywords);
  const rows = coverage(corpus, evidence);
  if (args.json) {
    process.stdout.write(
      count_usage.jsonDump(
        rows.map(
          ([table, items, covered, uses, covered_uses, gaps]) =>
            new Map<string, count_usage.Json>([
              ['table', table],
              ['items', items],
              ['covered', covered],
              ['uses', uses],
              ['covered_uses', covered_uses],
              ['gaps', new Map(gaps)],
            ]),
        ),
      ),
    );
    return;
  }
  const sources: [string, number][] = folders.map((folder) => [folder, corpus_units([folder]).length]);
  sources.push(
    ['tests/tafc probes', probes.length],
    ['TAFC_OBSERVED programs', observed.length],
    ['guide blocks the same in TAFC', guide.length],
  );
  process.stdout.write(report(rows, sources, args.top));
}

if (import.meta.main) {
  setHost(nodeHost);
  await main(process.argv.slice(2));
}
