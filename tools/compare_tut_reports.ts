/**
 * Compare two `just tut` reports: the counts, and the tests that passed in
 * the first and not the second, or the other way round.
 *
 *     bun tools/compare_tut_reports.ts BASELINE.json NEW.json
 *
 * Exits with status 1 when a test that passed in the baseline no longer
 * does, so that the parked R19 unit tests can serve as a regression check
 * (TUT.md, "Status: parked"). The reports name corpus files: keep them
 * outside the repository, as under .cache/tut-reports/.
 *
 * A port of tools/compare_tut_reports.py.
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';

import { sorted } from './py_compat.ts';

const PROG = path.basename(import.meta.path);
const USAGE = `usage: ${PROG} [-h] baseline new\n`;
const HELP = `${USAGE}
Compare two \`just tut\` reports.

positional arguments:
  baseline
  new

options:
  -h, --help  show this help message and exit
`;

// any: a report's JSON, as json.loads gives it
type Report = any;

/** The report, keeping the text of its "seconds" number, so that it
 * prints as Python prints the float json.loads makes of it (5.0, not 5). */
function load(file: string): Report {
  let seconds: string | undefined;
  const report = JSON.parse(
    readFileSync(file, 'utf8'),
    function (this: unknown, key, value, context?: { source?: string }) {
      if (key === 'seconds' && typeof value === 'number' && context?.source !== undefined) seconds = context.source;
      return value;
    },
  );
  if (report && typeof report === 'object' && typeof report.seconds === 'number' && seconds !== undefined) {
    report.seconds = seconds;
  }
  return report;
}

/** str(value) for what a report holds. */
function str(value: unknown): string {
  if (value === null) return 'None';
  if (value === true) return 'True';
  if (value === false) return 'False';
  return String(value);
}

/** text[:n] by code point. */
function head(text: string, n: number): string {
  return [...text].slice(0, n).join('');
}

function main(argv: string[]): number {
  const positional: string[] = [];
  let only = false;
  for (const a of argv) {
    if (!only && (a === '-h' || a === '--help')) {
      process.stdout.write(HELP);
      return 0;
    }
    if (!only && a === '--') {
      only = true;
      continue;
    }
    if (!only && a.startsWith('-') && a !== '-') {
      process.stderr.write(`${USAGE}${PROG}: error: unrecognized arguments: ${a}\n`);
      return 2;
    }
    positional.push(a);
  }
  if (positional.length < 2) {
    const missing = ['baseline', 'new'].slice(positional.length).join(', ');
    process.stderr.write(`${USAGE}${PROG}: error: the following arguments are required: ${missing}\n`);
    return 2;
  }
  if (positional.length > 2) {
    process.stderr.write(`${USAGE}${PROG}: error: unrecognized arguments: ${positional.slice(2).join(' ')}\n`);
    return 2;
  }
  const old = load(positional[0]!);
  const neu = load(positional[1]!);
  for (const [name, report] of [
    ['baseline', old],
    ['new', neu],
  ] as const) {
    const counts = Object.entries(report.counts)
      .map(([state, n]) => `${str(n)} ${state}`)
      .join(', ');
    process.stdout.write(`${name}: ${counts} (${str('seconds' in report ? report.seconds : '?')} s)\n`);
  }
  const tests: Record<string, Report> = old.tests;
  const state = (entries: Record<string, Report>, t: string): unknown =>
    Object.hasOwn(entries, t) ? entries[t].state : undefined;
  const lost = sorted(
    Object.keys(tests).filter((t) => tests[t].state === 'passed' && state(neu.tests, t) !== 'passed'),
  );
  const gained = sorted(
    Object.keys(neu.tests).filter((t) => neu.tests[t].state === 'passed' && state(tests, t) !== 'passed'),
  );
  process.stdout.write(`gained ${gained.length}, lost ${lost.length}\n`);
  for (const test of lost) {
    const entry = Object.hasOwn(neu.tests, test) ? neu.tests[test] : {};
    const detail = 'detail' in entry ? entry.detail : '';
    process.stdout.write(`  lost ${test}: ${str('state' in entry ? entry.state : 'missing')} ${head(detail, 160)}\n`);
  }
  return lost.length ? 1 : 0;
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
