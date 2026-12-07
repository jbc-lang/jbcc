// How much of the jBC that T24 uses has been checked against TAFC.
//
//     bun tools/probe_coverage.ts > /tmp/coverage.md
//     bun tools/probe_coverage.ts --corpus ../t24-extract/201201-R12/BP
//
// The corpus side counts, with countUsage.ts, the statements, intrinsic functions,
// operators and OCONV/ICONV/FMT code classes that the pre-component T24
// releases use (R07, R10, R12 and R13 by default). The evidence side counts
// the same things in the jBC whose output TAFC PB201214 has confirmed: the
// recorded probes (`tests/tafc/*.b`), the programs in TAFC_OBSERVED
// (tests/tafc_observed.ts, which tests/builtins.test.ts runs), and the jBC guide's code blocks that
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

import { type Command, parseCommandLine } from '../src/command-line.ts';
import { setHost } from '../src/core.ts';
import { nodeHost } from '../src/node-host.ts';
import { joinPath } from '../src/paths.ts';
import { TAFC_OBSERVED } from '../tests/tafc_observed.ts';
import * as countUsage from './count_usage.ts';
import { runTool } from './tafc_crosscheck/tool.ts';

const ROOT = countUsage.ROOT;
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
function corpusUnits(folders: string[]): string[] {
  return folders.flatMap((folder) => countUsage.folderUnits(folder));
}

/** The programs whose expected output came from TAFC (TAFC_OBSERVED). */
function observedPrograms(): string[] {
  return TAFC_OBSERVED.map(([name]) => path.join(ROOT, 'tests/programs', name));
}

/** text as latin-1 bytes, '?' for a character past U+00FF. */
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
function guideBlocks(report: string, directory: string): string[] {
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
function coverage(corpus: countUsage.Counts, evidence: countUsage.Counts): Row[] {
  const rows: Row[] = [];
  for (const table of TABLES) {
    const noise = NOT_CONSTRUCTS[table] ?? new Set<string>();
    const used = new Map([...(corpus.get(table) ?? new Map<string, number>())].filter(([name]) => !noise.has(name)));
    const seen = evidence.get(table) ?? new Map<string, number>();
    const covered = new Set([...used.keys()].filter((name) => seen.get(name)));
    let uses = 0;
    for (const n of used.values()) uses += n;
    let coveredUses = 0;
    for (const name of covered) coveredUses += used.get(name)!;
    const gaps = [...used].filter(([name]) => !covered.has(name));
    rows.push([table, used.size, covered.size, uses, coveredUses, gaps]);
  }
  return rows;
}

/** x with one decimal: the double's exact value, rounded half to even
 * (toFixed rounds a tie away from zero). */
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

/** n with thousands separators. */
function thousands(n: number): string {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function report(rows: Row[], sources: [string, number][], top: number): string {
  const lines = ["# TAFC coverage of T24's jBC", ''];
  lines.push(...sources.map(([name, count]) => `- ${name}: ${count} files`));
  lines.push('', '| Table | Items | Covered | Uses | Uses covered |', '|---|---:|---:|---:|---:|');
  let allUses = 0;
  let allCovered = 0;
  for (const [table, items, covered, uses, coveredUses] of rows) {
    allUses += uses;
    allCovered += coveredUses;
    lines.push(
      `| ${table} | ${items} | ${covered} (${percent(covered, items)}) ` +
        `| ${thousands(uses)} | ${percent(coveredUses, uses)} |`,
    );
  }
  lines.push(`| all | | | ${thousands(allUses)} | ${percent(allCovered, allUses)} |`);
  for (const [table, , , uses, , gaps] of rows) {
    lines.push('', `## Uncovered ${table}, by uses`, '');
    if (!gaps.length) {
      lines.push('None.');
    }
    for (const [name, n] of gaps.slice(0, top)) {
      lines.push(`- \`${name}\`: ${thousands(n)} (${percent(n, uses)})`);
    }
    if (gaps.length > top) {
      let rest = 0;
      for (const [, n] of gaps.slice(top)) rest += n;
      lines.push(`- ${gaps.length - top} more: ${thousands(rest)} (${percent(rest, uses)})`);
    }
  }
  return lines.join('\n') + '\n';
}

const COMMAND = {
  name: 'probe_coverage.ts',
  usage: '[--corpus DIR ...] [--guide-report FILE] [--keywords FILE] [-j JOBS] [--top N] [--json]',
  description: 'How much of the jBC that T24 uses TAFC has confirmed.',
  options: {
    corpus: {
      type: 'string',
      multiple: true,
      value: 'DIR',
      help: 'A flat folder of T24 sources. Repeatable; by default the R07 to R13 folders of ../t24-extract.',
    },
    'guide-report': {
      type: 'string',
      value: 'FILE',
      default: path.join(ROOT, '.cache/tafc/guide/report.json'),
      help: 'The report of the last `just tafc-guide` (default .cache/tafc/guide/report.json).',
    },
    keywords: {
      type: 'string',
      value: 'FILE',
      default: path.join(path.dirname(ROOT), 'jbc-language/spec/keywords.tsv'),
      help: "The jBC keywords (default the jbc-language checkout's spec/keywords.tsv).",
    },
    jobs: { type: 'integer', short: 'j', default: 8, help: 'Count with JOBS processes (default 8).' },
    top: { type: 'integer', value: 'N', default: 25, help: 'List the N most used uncovered items (default 25).' },
    json: { type: 'boolean', help: 'Print the rows as JSON.' },
  },
} as const satisfies Command;

async function main(argv: string[]): Promise<void> {
  const { values: args } = parseCommandLine(COMMAND, argv);
  // The folders as the report names them.
  const folders = args.corpus.length ? args.corpus.map((folder) => joinPath(folder)) : DEFAULT_CORPORA.filter(isDir);
  const units = corpusUnits(folders);
  const scratch = mkdtempSync(path.join(os.tmpdir(), 'probe-coverage-'));
  let probes: string[];
  let observed: string[];
  let guide: string[];
  let evidence: countUsage.Counts;
  try {
    const tafc = path.join(ROOT, 'tests/tafc');
    probes = readdirSync(tafc)
      .filter((name) => name.endsWith('.b'))
      .map((name) => path.join(tafc, name))
      .sort();
    observed = observedPrograms().filter(isFile);
    guide = guideBlocks(args['guide-report'], scratch);
    evidence = await countUsage.total([...probes, ...observed, ...guide], args.jobs, args.keywords);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  const corpus = await countUsage.total(units, args.jobs, args.keywords);
  const rows = coverage(corpus, evidence);
  if (args.json) {
    const json = rows.map(([table, items, covered, uses, coveredUses, gaps]) => ({
      table,
      items,
      covered,
      uses,
      covered_uses: coveredUses,
      gaps: Object.fromEntries(gaps),
    }));
    process.stdout.write(JSON.stringify(json, null, 1));
    return;
  }
  const sources: [string, number][] = folders.map((folder) => [folder, corpusUnits([folder]).length]);
  sources.push(
    ['tests/tafc probes', probes.length],
    ['TAFC_OBSERVED programs', observed.length],
    ['guide blocks the same in TAFC', guide.length],
  );
  process.stdout.write(report(rows, sources, args.top));
}

if (import.meta.main) {
  setHost(nodeHost);
  await runTool(() => main(process.argv.slice(2)));
}
