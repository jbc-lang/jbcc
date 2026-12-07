// Every tests/snippets/*.b prints its .stdout, with status 0 and nothing on
// stderr. The pytest twin is tests/test_snippets.py.
import { setDefaultTimeout, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { ROOT, nativeCompiler } from './support.ts';

// Clang compiles take longer than Bun's 5 s default when every core is busy.
setDefaultTimeout(60_000);

const SNIPPETS = path.join(ROOT, 'tests/snippets');

for (const name of readdirSync(SNIPPETS)
  .filter((f) => f.endsWith('.b'))
  .sort()) {
  test.concurrent(`snippet ${name}`, async () => {
    const source = path.join(SNIPPETS, name);
    const result = await nativeCompiler().compileAndRun(source);
    expect(result.status, result.stderrText).toBe(0);
    expect(result.stdout.equals(readFileSync(source.replace(/\.b$/, '.stdout')))).toBe(true);
    expect(result.stderrText).toBe('');
  });
}
