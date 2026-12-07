// A port of tests/test_tafc_probes.py.
//
// jbcc against the output TAFC PB201214 printed for each probe in tests/tafc.
//
// The recorded output comes from `just tafc-probe --record` (observed reference
// runs; TAFC-CROSSCHECK.md). This test needs no Docker: it builds each probe
// with jbcc, under the emulation and jbcc options the probe names, and compares
// its stdout with TAFC's, without the warnings TAFC prints on stdout.
import { expect, test } from 'bun:test';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import * as crosscheck from '../tools/tafc_crosscheck/crosscheck.ts';
import { PyPath } from '../tools/py_path.ts';
import { split } from '../tools/py_compat.ts';
import { CLI, ROOT, check, compiler, run } from './support.ts';

function sorted_glob(directory: string, suffix: string): string[] {
  return readdirSync(path.join(ROOT, directory))
    .filter((name) => name.endsWith(suffix))
    .sort()
    .map((name) => path.join(ROOT, directory, name));
}

const PROBES = sorted_glob('tests/tafc', '.b');
// The snippets TAFC ran with the same output as jbcc
// (`just tafc-probe --record-same tests/snippets`).
const RECORDED_SNIPPETS = sorted_glob('tests/snippets', '.tafc.stdout');

// Differences kept on purpose; LANGUAGE-GAPS.md gives the reasons.
const KNOWN_DIFFERENCES = new Map<string, string>();

for (const probe of PROBES) {
  const name = path.basename(probe);
  const known = KNOWN_DIFFERENCES.get(name);
  if (known !== undefined) {
    test.skip(`test_probe_matches_tafc[${name}]`, () => {});
    continue;
  }
  test.concurrent(`test_probe_matches_tafc[${name}]`, async () => {
    const work = compiler().work;
    const data = crosscheck.assemble(new PyPath(probe));
    const options = crosscheck.OPTIONS_RE.exec(data);
    const extra = options ? split(Buffer.from(options[1]!, 'latin1').toString('utf8')) : [];
    const emulation = crosscheck.emulation_of(data);
    const [main, companions] = crosscheck.split_programs(data);
    for (const [companion, source] of companions) {
      writeFileSync(path.join(work, companion + '.b'), crosscheck.bufferOf(source));
      await check([...CLI, '--emulation', emulation, ...extra, '--exe', companion + '.b', '-o', companion], {
        cwd: work,
      });
    }
    const source = path.join(work, name);
    writeFileSync(source, crosscheck.bufferOf(main));
    const subroutines: string[] = [];
    for (const [sub_name, sub_source] of crosscheck.subroutines_of(data)) {
      subroutines.push(path.join(work, sub_name + '.b'));
      writeFileSync(subroutines[subroutines.length - 1]!, crosscheck.bufferOf(sub_source));
    }
    const binary = path.join(work, 'probe');
    await check([...CLI, '--emulation', emulation, ...extra, '--exe', source, ...subroutines, '-o', binary]);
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
      input: crosscheck.stdin_of(data) ?? Buffer.alloc(0),
      timeout: 30,
    });
    const expected = crosscheck.without_tafc_warnings(
      crosscheck.normalize(readFileSync(probe.replace(/\.b$/, '.tafc.stdout'))),
    );
    expect(crosscheck.normalize(result.stdout)).toBe(expected);
  });
}

for (const recorded of RECORDED_SNIPPETS) {
  // A snippet's expected output, which tests/snippets.test.ts compares
  // jbcc with, is the output TAFC printed for it.
  test.concurrent(`test_snippet_expects_what_tafc_printed[${path.basename(recorded)}]`, () => {
    const expected = recorded.slice(0, -'.tafc.stdout'.length) + '.stdout';
    expect(crosscheck.normalize(readFileSync(expected))).toBe(
      crosscheck.without_tafc_warnings(crosscheck.normalize(readFileSync(recorded))),
    );
  });
}
