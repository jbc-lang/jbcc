// A port of tests/test_cli_help.py: --help describes every option in its
// usage line.
import { expect, test } from 'bun:test';
import path from 'node:path';

import { CLI, ROOT, check } from './support.ts';

async function help_text(command: readonly string[]): Promise<string> {
  const run = await check([...command, '--help']);
  return run.stdoutText;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function usageOf(text: string): string {
  const at = text.indexOf('\n\n');
  return at < 0 ? text : text.slice(0, at);
}

function options_in_usage(text: string): Set<string> {
  return new Set([...usageOf(text).matchAll(/\[(-{1,2}[\w-]+)/g)].map((m) => m[1]!));
}

function described(text: string, option: string): boolean {
  // Each option sits on its own line with an indented description below.
  return new RegExp(`^  ${escapeRegExp(option)}\\b.*\\n {8}\\S`, 'm').test(text);
}

test.concurrent('test_jbcc_help_describes_every_option', async () => {
  const text = await help_text(CLI);
  for (const heading of ['input:', 'output and build:', 'diagnostics:', 'environment:']) {
    expect(text).toContain(`\n${heading}\n`);
  }
  const options = options_in_usage(text);
  options.delete('-h');
  options.delete('--');
  for (const option of ['-I', '-o', '--exe', '--run', '--no-builtin-includes']) {
    expect(options.has(option), option).toBe(true);
  }
  expect(usageOf(text)).toContain('[-- ARGUMENT ...]');
  for (const option of options) expect(described(text, option), option).toBe(true);
});

// tools/check_corpus.py has not been ported, so its help still comes
// from Python.
test.concurrent('test_check_corpus_help_describes_every_option', async () => {
  const text = await help_text(['python3', path.join(ROOT, 'tools/check_corpus.py')]);
  for (const heading of [
    'general:',
    'T24 source handling:',
    'T24 selection and exclusion:',
    'T24 R19 components:',
    'T24 testing stubs:',
    'T24 flags:',
  ]) {
    expect(text).toContain(`\n${heading}\n`);
  }
  const options = options_in_usage(text);
  options.delete('-h');
  for (const option of ['--t24-stub-members', '--t24-relax-access', '-I']) {
    expect(options.has(option), option).toBe(true);
  }
  for (const option of options) expect(described(text, option), option).toBe(true);
});
