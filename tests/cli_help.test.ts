// --help lists every option under its heading, each with a description.
import { setDefaultTimeout, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { CLI, ROOT, runOrThrow } from './support.ts';

// Clang compiles take longer than Bun's 5 s default when every core is busy.
setDefaultTimeout(60_000);

async function helpText(command: readonly string[]): Promise<string> {
  const run = await runOrThrow([...command, '--help']);
  return run.stdoutText;
}

/** The options the help lists: the lines that start with an option. */
function listedOptions(text: string): Set<string> {
  return new Set([...text.matchAll(/^ {2}(?:-\w, )?(-{1,2}[\w-]+)/gm)].map((m) => m[1]!));
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function described(text: string, option: string): boolean {
  // Each option sits on its own line with an indented description below.
  return new RegExp(`^ {2}(?:-\\w, )?${escapeRegExp(option)}\\b.*\\n {8}\\S`, 'm').test(text);
}

test.concurrent('jbcc help describes every option', async () => {
  const text = await helpText(CLI);
  expect(text.split('\n')[0]).toContain('[-- ARGUMENT ...]');
  for (const heading of ['input:', 'output and build:', 'diagnostics:', 'environment:']) {
    expect(text).toContain(`\n${heading}\n`);
  }
  const options = listedOptions(text);
  for (const option of ['-I', '-o', '--exe', '--run', '--verbose', '--no-builtin-includes', '--memory-lock']) {
    expect(options.has(option), option).toBe(true);
  }
  for (const option of options) expect(described(text, option), option).toBe(true);
});

test.concurrent('jbcc --version prints the package version', async () => {
  const { version } = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as { version: string };
  const run = await runOrThrow([...CLI, '--version']);
  expect(run.stdoutText).toBe(`jbcc ${version}\n`);
});

test.concurrent('check corpus help describes every option', async () => {
  const text = await helpText(['bun', path.join(ROOT, 'tools/check_corpus.ts')]);
  for (const heading of [
    'general:',
    'T24 source handling:',
    'T24 selection and exclusion:',
    'T24 R19 components:',
    'T24 testing stubs:',
  ]) {
    expect(text).toContain(`\n${heading}\n`);
  }
  const options = listedOptions(text);
  for (const option of ['--t24-stub-members', '--t24-relax-access', '-I', '-j']) {
    expect(options.has(option), option).toBe(true);
  }
  for (const option of options) expect(described(text, option), option).toBe(true);
});
