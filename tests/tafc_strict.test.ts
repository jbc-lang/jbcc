// A port of tests/test_tafc_strict.py.
//
// --tafc-strict: jbcc refuses what TAFC PB201214's jcompile refuses.
//
// Each source in tests/programs/tafc-strict was compiled alone by TAFC
// (`just tafc-compile`, observed reference runs; UT-TAFC-COMPILE-CHECK.md):
// TAFC rejects those in rejects/ and takes those in accepts/. jbcc takes
// them all by default.
import { expect, test } from 'bun:test';
import { readdirSync } from 'node:fs';
import path from 'node:path';

import { Diagnostic, PyPath, setHost } from '../src/core.ts';
import { compile_unit } from '../src/linker.ts';
import { nodeHost } from '../src/node-host.ts';
import { ROOT, jbcc, tmp_path } from './support.ts';

setHost(nodeHost);

const SOURCES = path.join(ROOT, 'tests/programs/tafc-strict');

function sources(directory: string): string[] {
  return readdirSync(path.join(SOURCES, directory))
    .filter((name) => name.endsWith('.b'))
    .sort()
    .map((name) => path.join(SOURCES, directory, name));
}

const REJECTS = sources('rejects');
const ACCEPTS = sources('accepts');

// The sources are compiled alone, as jcompile -c compiles them: a lone
// subroutine, or a program whose CALL has no routine to link.
function compile_alone(source: string, options: { tafc_strict?: boolean } = {}) {
  const file = new PyPath(source);
  return compile_unit(file, [file.parent], 0, {
    separate_external_arities: true,
    defer_unassigned_reads: true,
    ...options,
  });
}

for (const source of REJECTS) {
  test(`test_tafc_strict_rejects[${path.basename(source, '.b')}]`, () => {
    compile_alone(source);
    let error: unknown;
    try {
      compile_alone(source, { tafc_strict: true });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(Diagnostic);
    const message = String(error);
    expect(message.startsWith(`${source}:`), message).toBe(true);
    expect(message.includes('TAFC rejects '), message).toBe(true);
    expect(message.endsWith('(--tafc-strict)'), message).toBe(true);
  });
}

for (const source of ACCEPTS) {
  test(`test_tafc_strict_accepts[${path.basename(source, '.b')}]`, () => {
    compile_alone(source);
    compile_alone(source, { tafc_strict: true });
  });
}

test.concurrent('test_tafc_strict_option', async () => {
  const source = path.join(SOURCES, 'rejects/write-else.b');
  const command = [source, '-o', path.join(tmp_path(), 'program.c')];
  expect((await jbcc(command)).returncode).toBe(0);
  const strict = await jbcc([...command, '--tafc-strict']);
  expect(strict.returncode).toBe(1);
  expect(strict.stderrText).toBe(`${source}:2:21: TAFC rejects ELSE after WRITE (--tafc-strict)\n`);
  const both = await jbcc([...command, '--tafc-strict', '--tafj-syntax']);
  expect(both.returncode).toBe(2);
  expect(both.stderrText).toContain('cannot be used together');
});
