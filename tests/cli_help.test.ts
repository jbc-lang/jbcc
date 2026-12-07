// --help lists every option under its heading, each with a description.
import { expect, test } from 'bun:test';
import path from 'node:path';

import { CLI, ROOT, runOrThrow } from './support.ts';

async function help_text(command: readonly string[]): Promise<string> {
  const run = await runOrThrow([...command, '--help']);
  return run.stdoutText;
}

/** The options the help lists: the lines that start with an option. */
function listed_options(text: string): Set<string> {
  return new Set([...text.matchAll(/^ {2}(?:-\w, )?(-{1,2}[\w-]+)/gm)].map((m) => m[1]!));
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function described(text: string, option: string): boolean {
  // Each option sits on its own line with an indented description below.
  return new RegExp(`^ {2}(?:-\\w, )?${escapeRegExp(option)}\\b.*\\n {8}\\S`, 'm').test(text);
}

test.concurrent('test_jbcc_help_describes_every_option', async () => {
  const text = await help_text(CLI);
  expect(text.split('\n')[0]).toContain('[-- ARGUMENT ...]');
  for (const heading of ['input:', 'output and build:', 'diagnostics:', 'environment:']) {
    expect(text).toContain(`\n${heading}\n`);
  }
  const options = listed_options(text);
  for (const option of ['-I', '-o', '--exe', '--run', '--verbose', '--no-builtin-includes', '--memory-lock']) {
    expect(options.has(option), option).toBe(true);
  }
  for (const option of options) expect(described(text, option), option).toBe(true);
});

test.concurrent('test_check_corpus_help_describes_every_option', async () => {
  const text = await help_text(['bun', path.join(ROOT, 'tools/check_corpus.ts')]);
  for (const heading of [
    'general:',
    'T24 source handling:',
    'T24 selection and exclusion:',
    'T24 R19 components:',
    'T24 testing stubs:',
  ]) {
    expect(text).toContain(`\n${heading}\n`);
  }
  const options = listed_options(text);
  for (const option of ['--t24-stub-members', '--t24-relax-access', '-I', '-j']) {
    expect(options.has(option), option).toBe(true);
  }
  for (const option of options) expect(described(text, option), option).toBe(true);
});
