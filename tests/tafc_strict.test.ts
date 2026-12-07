// --tafc-strict: jbcc refuses what TAFC PB201214's jcompile refuses. The
// pytest twin is tests/test_tafc_strict.py.
//
// Each source in tests/programs/tafc-strict was compiled alone by TAFC
// (`just tafc-compile`, observed reference runs; UT-TAFC-COMPILE-CHECK.md):
// TAFC rejects those in rejects/ and takes those in accepts/. jbcc takes
// them all by default.
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { readdirSync } from 'node:fs';
import path from 'node:path';

import { Diagnostic, setHost } from '../src/core.ts';
import { compileUnit } from '../src/linker.ts';
import { nodeHost } from '../src/node-host.ts';
import { ROOT, jbcc, temporaryDirectory } from './support.ts';

// Clang compiles take longer than Bun's 5 s default when every core is busy.
setDefaultTimeout(60_000);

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
function compileAlone(source: string, options: { tafcStrict?: boolean } = {}) {
  return compileUnit(source, [path.dirname(source)], 0, {
    separateExternalArities: true,
    deferUnassignedReads: true,
    ...options,
  });
}

describe('TAFC strict rejects', () => {
  for (const source of REJECTS) {
    test(`${path.basename(source, '.b')}`, () => {
      compileAlone(source);
      let error: unknown;
      try {
        compileAlone(source, { tafcStrict: true });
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
});

describe('TAFC strict accepts', () => {
  for (const source of ACCEPTS) {
    test(`${path.basename(source, '.b')}`, () => {
      compileAlone(source);
      compileAlone(source, { tafcStrict: true });
    });
  }
});

test.concurrent('TAFC strict option', async () => {
  const source = path.join(SOURCES, 'rejects/write-else.b');
  const command = [source, '-o', path.join(temporaryDirectory(), 'program.c')];
  expect((await jbcc(command)).status).toBe(0);
  const strict = await jbcc([...command, '--tafc-strict']);
  expect(strict.status).toBe(1);
  expect(strict.stderrText).toBe(`${source}:2:21: TAFC rejects ELSE after WRITE (--tafc-strict)\n`);
  const both = await jbcc([...command, '--tafc-strict', '--tafj-syntax']);
  expect(both.status).toBe(2);
  expect(both.stderrText).toContain('cannot be used together');
});
