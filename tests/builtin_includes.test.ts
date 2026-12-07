// A port of tests/test_builtin_includes.py.
import { expect, test } from 'bun:test';
import { copyFileSync } from 'node:fs';
import path from 'node:path';

import { translate } from '../src/browser.ts';
import { setHost, type Host } from '../src/core.ts';
import { nodeHost } from '../src/node-host.ts';
import { ROOT, runOrThrow, nativeCompiler, jbcc, temporaryDirectory } from './support.ts';

const SOURCE = path.join(ROOT, 'tests/includes/uses-jbc-h.b');
const NOTE = "note: using jbcc's built-in JBC.h";

test.concurrent('test_builtin_jbc_h_is_used_when_none_is_found', async () => {
  const binary = path.join(nativeCompiler().directory, 'program');
  const build = await jbcc(['--exe', SOURCE, '-o', binary]);
  expect(build.status, build.stderrText).toBe(0);
  expect(build.stderrText).toContain(NOTE);
  expect((await runOrThrow([binary])).stdout.equals(Buffer.from('1\t10\t5\t/\n'))).toBe(true);
});

test.concurrent('test_jbc_h_on_the_include_path_wins', async () => {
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

test.concurrent('test_no_builtin_includes_reports_the_missing_header', async () => {
  const build = await jbcc([SOURCE, '--no-builtin-includes', '-o', path.join(nativeCompiler().directory, 'program.c')]);
  expect(build.status).not.toBe(0);
  expect(build.stderrText).toContain(`${SOURCE}:2:1: include file 'JBC.h' not found`);
});

/** translate([main.b], include_resolver=lambda *_: None) in process, as the
 * Python ran it in a subprocess; returns the C and what went to stderr. The
 * path is absolute instead of relative to the temporary directory: no
 * assertion depends on it. */
function browser_translate(source: string): { c: string; stderr: string } {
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

test('test_browser_translation_uses_the_builtin_jbc_h', () => {
  const { c, stderr } = browser_translate(SOURCE);
  expect(!c.includes('JIOCTL') && c.includes('jbc_')).toBe(true);
  expect(stderr).toContain(NOTE);
});

test('test_browser_translation_lowers_cache_declarations', () => {
  const { c } = browser_translate(path.join(ROOT, 'tests/snippets/cache.b'));
  expect(c.includes('jbc_cache_put(') && !c.includes('requires the jBASE C runtime')).toBe(true);
});

// The playground's terminal shows @(col, row) and SYSTEM(2) and (3) give
// its size; SLEEP, MSLEEP and RQM wait there as natively.
test('test_browser_translation_takes_the_terminal_statements', () => {
  const { c } = browser_translate(path.join(ROOT, 'tests/programs/browser-terminal.b'));
  expect(['jbc_cursor(', 'jbc_system(', 'jbc_sleep(', 'jbc_msleep('].every((call) => c.includes(call))).toBe(true);
});
