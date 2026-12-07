// jbcc against the output TAFC PB201214 printed for each probe in tests/tafc.
//
// The recorded output comes from `just tafc-probe --record` (observed reference
// runs; TAFC-CROSSCHECK.md). This test needs no Docker: it builds each probe
// with jbcc, under the emulation and jbcc options the probe names, and compares
// its stdout with TAFC's, without the warnings TAFC prints on stdout.
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import * as crosscheck from '../tools/tafc_crosscheck/crosscheck.ts';
import { CLI, ROOT, runOrThrow, nativeCompiler, run } from './support.ts';

// Clang compiles take longer than Bun's 5 s default when every core is busy.
setDefaultTimeout(60_000);

function sortedGlob(directory: string, suffix: string): string[] {
  return readdirSync(path.join(ROOT, directory))
    .filter((name) => name.endsWith(suffix))
    .sort()
    .map((name) => path.join(ROOT, directory, name));
}

const PROBES = sortedGlob('tests/tafc', '.b');
// The snippets TAFC ran with the same output as jbcc
// (`just tafc-probe --record-same tests/snippets`).
const RECORDED_SNIPPETS = sortedGlob('tests/snippets', '.tafc.stdout');

// Differences kept on purpose; LANGUAGE-GAPS.md gives the reasons.
const KNOWN_DIFFERENCES = new Map<string, string>();

describe('probe matches TAFC', () => {
  for (const probe of PROBES) {
    const name = path.basename(probe);
    const known = KNOWN_DIFFERENCES.get(name);
    if (known !== undefined) {
      test.skip(name, () => {});
      continue;
    }
    test.concurrent(name, async () => {
      const work = nativeCompiler().directory;
      const data = crosscheck.assemble(probe);
      const options = crosscheck.OPTIONS_RE.exec(data);
      const extra = options ? crosscheck.words(Buffer.from(options[1]!, 'latin1').toString('utf8')) : [];
      const emulation = crosscheck.emulationOf(data);
      const [main, companions] = crosscheck.splitPrograms(data);
      for (const [companion, source] of companions) {
        writeFileSync(path.join(work, companion + '.b'), crosscheck.bufferOf(source));
        await runOrThrow([...CLI, '--emulation', emulation, ...extra, '--exe', companion + '.b', '-o', companion], {
          cwd: work,
        });
      }
      const source = path.join(work, name);
      writeFileSync(source, crosscheck.bufferOf(main));
      const subroutines: string[] = [];
      for (const [subName, subSource] of crosscheck.subroutinesOf(data)) {
        subroutines.push(path.join(work, subName + '.b'));
        writeFileSync(subroutines[subroutines.length - 1]!, crosscheck.bufferOf(subSource));
      }
      const binary = path.join(work, 'probe');
      await runOrThrow([...CLI, '--emulation', emulation, ...extra, '--exe', source, ...subroutines, '-o', binary]);
      const env: Record<string, string> = {};
      for (const [k, v] of Object.entries(process.env)) {
        if (k !== 'COLUMNS' && k !== 'LINES' && v !== undefined) env[k] = v;
      }
      env.TERM = 'vt100';
      // Named saved lists, as TAFC keeps them in its &SAVEDLISTS& file.
      mkdirSync(path.join(work, 'lists'), { recursive: true });
      env.JBCC_LIST_DIR = path.join(work, 'lists');
      const result = await run([binary], {
        cwd: work,
        env,
        input: crosscheck.stdinOf(data) ?? Buffer.alloc(0),
        timeout: 30,
      });
      const expected = crosscheck.withoutTafcWarnings(
        crosscheck.normalize(readFileSync(probe.replace(/\.b$/, '.tafc.stdout'))),
      );
      expect(crosscheck.normalize(result.stdout)).toBe(expected);
    });
  }
});

describe('snippet expects what TAFC printed', () => {
  for (const recorded of RECORDED_SNIPPETS) {
    // A snippet's expected output, which tests/snippets.test.ts compares
    // jbcc with, is the output TAFC printed for it.
    test.concurrent(`${path.basename(recorded)}`, () => {
      const expected = recorded.slice(0, -'.tafc.stdout'.length) + '.stdout';
      expect(crosscheck.normalize(readFileSync(expected))).toBe(
        crosscheck.withoutTafcWarnings(crosscheck.normalize(readFileSync(recorded))),
      );
    });
  }
});
