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
 */

import { readFileSync } from 'node:fs';

import { type Command, CommandLineExit, parseCommandLine } from '../src/command-line.ts';
import { compareCodePoints } from '../src/jbc-text.ts';

const COMMAND: Command = {
  name: 'compare_tut_reports.ts',
  usage: 'BASELINE NEW',
  description: 'Compare two `just tut` reports.',
  options: {},
  positionals: { name: 'BASELINE NEW', min: 2, max: 2, help: 'The two reports run_tuts.ts wrote.' },
};

interface TestEntry {
  state?: string;
  detail?: string;
}

interface Report {
  counts: Record<string, number>;
  seconds?: number;
  tests: Record<string, TestEntry>;
}

function load(file: string): Report {
  // JSON boundary: a report run_tuts.ts wrote.
  return JSON.parse(readFileSync(file, 'utf8')) as Report;
}

/** text's first n code points. */
function head(text: string, n: number): string {
  return [...text].slice(0, n).join('');
}

function passed(tests: Record<string, TestEntry>, test: string): boolean {
  return Object.hasOwn(tests, test) && tests[test]!.state === 'passed';
}

function main(argv: string[]): number {
  let files: string[];
  try {
    files = parseCommandLine(COMMAND, argv).positionals;
  } catch (error) {
    if (error instanceof CommandLineExit) return error.exitCode;
    throw error;
  }
  const old = load(files[0]!);
  const neu = load(files[1]!);
  for (const [name, report] of [
    ['baseline', old],
    ['new', neu],
  ] as const) {
    const counts = Object.entries(report.counts)
      .map(([state, n]) => `${n} ${state}`)
      .join(', ');
    process.stdout.write(`${name}: ${counts} (${report.seconds ?? '?'} s)\n`);
  }
  const lost = Object.keys(old.tests)
    .filter((t) => passed(old.tests, t) && !passed(neu.tests, t))
    .sort(compareCodePoints);
  const gained = Object.keys(neu.tests)
    .filter((t) => passed(neu.tests, t) && !passed(old.tests, t))
    .sort(compareCodePoints);
  process.stdout.write(`gained ${gained.length}, lost ${lost.length}\n`);
  for (const test of lost) {
    const entry = Object.hasOwn(neu.tests, test) ? neu.tests[test]! : {};
    process.stdout.write(`  lost ${test}: ${entry.state ?? 'missing'} ${head(entry.detail ?? '', 160)}\n`);
  }
  return lost.length ? 1 : 0;
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
