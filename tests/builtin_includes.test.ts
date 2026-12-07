// jbcc's built-in JBC.h: used when no JBC.h is on the include path, by the
// browser build too, and left out with --no-builtin-includes. The pytest
// twin is tests/test_builtin_includes.py.
import { setDefaultTimeout, expect, test } from 'bun:test';
import { copyFileSync } from 'node:fs';
import path from 'node:path';

import { translate } from '../src/browser.ts';
import { setHost, type Host } from '../src/core.ts';
import { nodeHost } from '../src/node-host.ts';
import { ROOT, runOrThrow, nativeCompiler, jbcc, temporaryDirectory } from './support.ts';

// Clang compiles take longer than Bun's 5 s default when every core is busy.
setDefaultTimeout(60_000);

const SOURCE = path.join(ROOT, 'tests/includes/uses-jbc-h.b');
const NOTE = "note: using jbcc's built-in JBC.h";

test.concurrent('builtin JBC.h is used when none is found', async () => {
  const binary = path.join(nativeCompiler().directory, 'program');
  const build = await jbcc(['--exe', SOURCE, '-o', binary]);
  expect(build.status, build.stderrText).toBe(0);
  expect(build.stderrText).toContain(NOTE);
  expect((await runOrThrow([binary])).stdout.equals(Buffer.from('1\t10\t5\t/\n'))).toBe(true);
});

test.concurrent('JBC.h on the include path wins', async () => {
  const binary = path.join(nativeCompiler().directory, 'program');
  const build = await jbcc([
    '--reject-unassigned-reads',
    '--exe',
    SOURCE,
    '-I',
    path.join(ROOT, 'tests/includes/own'),
    '-o',
    binary,
  ]);
  expect(build.status).not.toBe(0);
  expect(build.stderrText).not.toContain(NOTE);
  expect(build.stderrText).toContain("unknown variable or unsupported function 'JIOCTL_COMMAND_FILESTATUS'");
});

test.concurrent('no builtin includes reports the missing header', async () => {
  const build = await jbcc([SOURCE, '--no-builtin-includes', '-o', path.join(nativeCompiler().directory, 'program.c')]);
  expect(build.status).not.toBe(0);
  expect(build.stderrText).toContain(`${SOURCE}:2:1: include file 'JBC.h' not found`);
});

/** Translate a copy of source as the browser build does, with no include
 * files at all; returns the C and what went to stderr. */
function browserTranslate(source: string): { c: string; stderr: string } {
  const directory = temporaryDirectory();
  const main = path.join(directory, 'main.b');
  copyFileSync(source, main);
  let stderr = '';
  const capturing: Host = { ...nodeHost, writeStderr: (text: string) => void (stderr += text) };
  setHost(capturing);
  try {
    const c = translate([main], { includeResolver: () => null });
    return { c, stderr };
  } finally {
    setHost(nodeHost);
  }
}

test('browser translation uses the builtin JBC.h', () => {
  const { c, stderr } = browserTranslate(SOURCE);
  expect(!c.includes('JIOCTL') && c.includes('jbc_')).toBe(true);
  expect(stderr).toContain(NOTE);
});

test('browser translation lowers cache declarations', () => {
  const { c } = browserTranslate(path.join(ROOT, 'tests/snippets/cache.b'));
  expect(c.includes('jbc_cache_put(') && !c.includes('requires the jBASE C runtime')).toBe(true);
});

// The playground's terminal shows @(col, row) and SYSTEM(2) and (3) give
// its size; SLEEP, MSLEEP and RQM wait there as natively.
test('browser translation takes the terminal statements', () => {
  const { c } = browserTranslate(path.join(ROOT, 'tests/programs/browser-terminal.b'));
  expect(['jbc_cursor(', 'jbc_system(', 'jbc_sleep(', 'jbc_msleep('].every((call) => c.includes(call))).toBe(true);
});
