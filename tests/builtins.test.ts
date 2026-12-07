// Built-in functions and statements, their diagnostics, and element-wise
// operations as TAFC PB201214 runs them. The pytest twin is
// tests/test_builtins.py.
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import {
  CLI,
  ROOT,
  expectUnassignedWarning,
  runOrThrow,
  nativeCompiler,
  expectedBytes,
  expectedText,
  run,
  expectBytes,
  withEnv,
} from './support.ts';
import { TAFC_OBSERVED } from './tafc_observed.ts';

// Clang compiles take longer than Bun's 5 s default when every core is busy.
setDefaultTimeout(60_000);

const PROGRAMS = path.join(ROOT, 'tests/programs');

/** Whether the bytes hold needle. */
function contains(haystack: Buffer, needle: string | Buffer): boolean {
  return haystack.includes(Buffer.from(needle));
}

/** How many times needle occurs in the bytes, without overlaps. */
function occurrences(haystack: Buffer, needle: string): number {
  const bytes = Buffer.from(needle);
  let n = 0;
  for (let at = haystack.indexOf(bytes); at !== -1; at = haystack.indexOf(bytes, at + bytes.length)) n++;
  return n;
}

/** The lines of \n-terminated output, without their \n. */
function outputLines(data: Buffer): Buffer[] {
  const lines: Buffer[] = [];
  let start = 0;
  for (let at = data.indexOf(10); at !== -1; at = data.indexOf(10, start)) {
    lines.push(data.subarray(start, at));
    start = at + 1;
  }
  if (start < data.length) lines.push(data.subarray(start));
  return lines;
}

const EXE_ENV = withEnv({ CC_FLAGS: '-Wall -Wextra -Werror -pedantic' });

test.concurrent('INS diagnostics', async () => {
  const c = nativeCompiler();
  for (const [name, diagnostic] of [
    ['ins_1.b', expectedText('ins-diagnostics.stderr')],
    ['ins_2.b', expectedText('ins-diagnostics_2.stderr')],
    ['ins_3.b', expectedText('ins-diagnostics_3.stderr')],
  ] as const) {
    const source = path.join(PROGRAMS, 'array-diagnostics', name);
    const result = await run([...CLI, source, '-o', c.cFile]);
    expect(result.status, name).not.toBe(0);
    expect(result.stderrText).toContain(source + diagnostic);
  }
  // A text position is 0 with a warning, as in TAFC PB201214.
  const source = path.join(PROGRAMS, 'array-diagnostics/ins-nonnumeric-index.b');
  const result = await c.compileAndRun(source);
  expect(result.status, result.stderrText).toBe(0);
  expect(contains(result.stderr, 'warning: Non-numeric value -- ZERO USED')).toBe(true);
});

test.concurrent('insert diagnostics', async () => {
  const c = nativeCompiler();
  for (const [name, message] of [
    ['insert_1.b', expectedText('insert-diagnostics.stderr')],
    ['insert_2.b', expectedText('insert-diagnostics_2.stderr')],
  ] as const) {
    const source = path.join(PROGRAMS, 'array-diagnostics', name);
    const result = await run([...CLI, source, '-o', c.cFile]);
    expect(result.status, name).not.toBe(0);
    expect(result.stderrText).toContain(source + message);
  }
  const source = path.join(PROGRAMS, 'array-diagnostics/insert-nonnumeric-index.b');
  const result = await c.compileAndRun(source);
  expect(result.status, result.stderrText).toBe(0);
  expect(contains(result.stderr, 'warning: Non-numeric value -- ZERO USED')).toBe(true);
});

test.concurrent('delete function takes text index as zero', async () => {
  // Text that is not a number is position 0, as in TAFC
  // (tests/tafc/text-operands.b).
  const source = path.join(PROGRAMS, 'array-diagnostics/delete-nonnumeric-index.b');
  const result = await nativeCompiler().compileAndRun(source);
  expect(result.status).toBe(0);
  expectBytes(result.stdout, 'a\n');
});

test.concurrent('extract text index selects nothing', async () => {
  // TAFC PB201214 gives '' (tests/tafc/fuzz-batch-1.b).
  const source = path.join(PROGRAMS, 'array-diagnostics/extract-nonnumeric-index.b');
  const result = await nativeCompiler().compileAndRun(source);
  expect(result.status).toBe(0);
  expectBytes(result.stdout, '\n');
});

test.concurrent('DEL diagnostics', async () => {
  const c = nativeCompiler();
  for (const [name, diagnostic] of [
    ['del_1.b', expectedText('del-diagnostics.stderr')],
    ['del_2.b', expectedText('del-diagnostics_2.stderr')],
    ['del_3.b', expectedText('del-diagnostics_3.stderr')],
  ] as const) {
    const source = path.join(PROGRAMS, 'array-diagnostics', name);
    const result = await run([...CLI, '--reject-unassigned-reads', source, '-o', c.cFile]);
    expect(result.status, name).not.toBe(0);
    expect(result.stderrText).toContain(source + diagnostic);
  }
  // A text position deletes nothing (tests/tafc/text-operands.b).
  const source = path.join(PROGRAMS, 'array-diagnostics/del-nonnumeric-index.b');
  const result = await c.compileAndRun(source);
  expect(result.status).toBe(0);
  expectBytes(result.stdout, '1\n');
});

test.concurrent('precision call scope', async () => {
  const sources = path.join(ROOT, 'tests/routines/precision-scope');
  const result = await nativeCompiler().compileAndRun([
    path.join(sources, 'main.b'),
    path.join(sources, 'change.b'),
    path.join(sources, 'local.b'),
  ]);
  expect(result.status, result.stderrText).toBe(0);
  expectBytes(result.stdout, expectedBytes('precision-call-scope.stdout'));
});

describe('invalid precision', () => {
  for (const [id, fixtureName] of [
    ['bad-1', 'bad_1.b'],
    ['bad-2', 'bad_2.b'],
    ['bad-3', 'bad_3.b'],
    ['bad-4', 'bad_4.b'],
  ] as const) {
    test.concurrent(id, async () => {
      const source = path.join(PROGRAMS, 'invalid-precision', fixtureName!);
      const result = await nativeCompiler().compileAndRun(source);
      expect(result.status).not.toBe(0);
      expect(contains(result.stderr, expectedText('invalid-precision.stderr', { source })), result.stderrText).toBe(
        true,
      );
    });
  }
});

test.concurrent('locate starts from one', async () => {
  // TAFC searches from 1 when the start is 0, and truncates 1.5
  // (tests/tafc/locate-starts.b).
  const c = nativeCompiler();
  for (const fixtureName of ['main_2.b', 'main_3.b']) {
    const main = path.join(PROGRAMS, 'locate-diagnostics', fixtureName);
    const result = await c.compileAndRun(main);
    expect(result.status).toBe(0);
    expectBytes(result.stdout, '1\n');
  }
});

test.concurrent('locate subvalue start diagnostics', async () => {
  // TAFC drops a trailing zero coordinate, so <1,1,0> searches as <1,1>
  // (observed reference run, tests/tafc/locate-forms-*.b).
  const c = nativeCompiler();
  let main = path.join(PROGRAMS, 'locate-zero-subvalue.b');
  for (const emulation of ['prime', 'jbase']) {
    const result = await c.compileAndRun(main, { options: ['--emulation', emulation] });
    expect(result.status, result.stderrText).toBe(0);
  }
  // Prime ignores a separate start after coordinates; jbase has two.
  main = path.join(PROGRAMS, 'locate-duplicate-start.b');
  const result = await run([...CLI, '--emulation', 'jbase', main, '-o', c.cFile]);
  expect(result.status).not.toBe(0);
  expect(result.stderrText).toContain(expectedText('locate-subvalue-start-diagnostics_2.stderr', { main }));
});

test.concurrent('unique key returns distinct UUID strings', async () => {
  const result = await nativeCompiler().compileAndRun(path.join(PROGRAMS, 'unique-key.b'));
  expect(result.status).toBe(0);
  expectBytes(result.stderr, '');
  const values = outputLines(result.stdout).map((line) => line.toString('latin1'));
  expect(values.length).toBe(5);
  expect(new Set(values).size).toBe(5);
  for (const value of values) {
    expect(value).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  }
});

test.concurrent('ICONVS and OCONVS empty mask return the value', async () => {
  // As ICONV and OCONV do (TAFC PB201214, tests/tafc/fuzz-batch-1.b).
  const c = nativeCompiler();
  for (const name of ['iconvs-empty-mask.b', 'oconvs-empty-mask.b']) {
    const result = await c.compileAndRun(path.join(PROGRAMS, name));
    expect(result.status).toBe(0);
    expectBytes(result.stdout, '\n');
  }
});

test.concurrent('OCONV date past 9999 keeps four year digits', async () => {
  // TAFC writes the year's last four digits (tests/tafc/text-operands.b).
  const source = path.join(PROGRAMS, 'oconv-diagnostics/date_7.b');
  const result = await nativeCompiler().compileAndRun(source);
  expect(result.status).toBe(0);
  expectBytes(outputLines(result.stdout).at(-1)!, '01 JAN 0000');
});

describe('STR repetition diagnostics', () => {
  for (const [id, fixtureName, messageFixture] of [
    ['repeat-2', 'repeat_2.b', 'str-repetition-diagnostics_2.stderr'],
  ] as const) {
    test.concurrent(id, async () => {
      const message = expectedText(messageFixture!);
      const source = path.join(PROGRAMS, 'str-repetition-diagnostics', fixtureName!);
      const result = await nativeCompiler().compileAndRun(source);
      expect(result.status).not.toBe(0);
      expect(
        contains(result.stderr, expectedText('str-repetition-diagnostics_3.stderr', { source, message })),
        result.stderrText,
      ).toBe(true);
    });
  }
});

test.concurrent('text counts are zero', async () => {
  // TAFC PB201214 takes a text count, length or position as 0 with a
  // warning and carries on (tests/tafc/functions-t24.b).
  const c = nativeCompiler();
  for (const name of [
    'str-repetition-diagnostics/repeat_1.b',
    'left-right-require-numeric-length/length_1.b',
    'left-right-require-numeric-length/length_2.b',
    'suffix-nonnumeric-length.b',
    'substring-nonnumeric-index.b',
    'substrings-requires-numeric-bounds/substrings_1.b',
    'substrings-requires-numeric-bounds/substrings_2.b',
    'index-diagnostics/index-variant-2.b',
  ]) {
    const source = path.join(PROGRAMS, name);
    const result = await c.compileAndRun(source);
    expect(result.status, `${source} ${result.stderrText}`).toBe(0);
    expect(contains(result.stderr, 'warning: Non-numeric value -- ZERO USED'), source).toBe(true);
  }
});

describe('counts requires two arguments', () => {
  for (const [id, fixtureName] of [
    ['counts-1', 'counts_1.b'],
    ['counts-2', 'counts_2.b'],
  ] as const) {
    test.concurrent(id, async () => {
      const source = path.join(PROGRAMS, 'counts-requires-two-arguments', fixtureName!);
      const result = await run([...CLI, source, '-o', nativeCompiler().cFile]);
      expect(result.status).not.toBe(0);
      expect(result.stderrText).toContain(expectedText('counts-requires-two-arguments.stderr', { source }));
    });
  }
});

describe('COL positions require no arguments', () => {
  for (const [id, caseNumber, name] of [
    ['col1', 1, 'COL1'],
    ['col2', 2, 'COL2'],
  ] as const) {
    test.concurrent(id, async () => {
      const source = path.join(PROGRAMS, 'col-positions-require-no-arguments', `field-positions_${caseNumber}.b`);
      const result = await run([...CLI, source, '-o', nativeCompiler().cFile]);
      expect(result.status).not.toBe(0);
      expect(result.stderrText).toContain(
        expectedText('col-positions-require-no-arguments.stderr', { source, value_2: name }),
      );
    });
  }
});

describe('delimited bracket assignment diagnostics', () => {
  for (const [id, fixtureName, messageFixture] of [
    ['fields-3', 'fields_3.b', 'delimited-bracket-assignment-diagnostics_3.stderr'],
    ['fields-4', 'fields_4.b', 'delimited-bracket-assignment-diagnostics_4.stderr'],
  ] as const) {
    test.concurrent(id, async () => {
      const message = expectedText(messageFixture!);
      const source = path.join(PROGRAMS, 'delimited-bracket-assignment-diagnostics', fixtureName!);
      const result = await nativeCompiler().compileAndRun(source);
      expect(result.status).toBe(1);
      expectBytes(result.stdout, '');
      expectBytes(
        result.stderr,
        expectedText('delimited-bracket-assignment-diagnostics_5.stderr', { source, message }),
      );
    });
  }
});

test.concurrent('concatenation with an omitted right operand', async () => {
  const source = path.join(ROOT, 'tests/routines/concat-omitted-operand/main.b');
  const show = path.join(ROOT, 'tests/routines/concat-omitted-operand/show.b');
  const result = await nativeCompiler().compileAndRun([source, show]);
  expect(result.status).toBe(0);
  expectBytes(result.stdout, expectedBytes('concatenation-with-an-omitted-right-operand.stdout'));
  expectBytes(result.stderr, '');
});

test.concurrent('concatenation requires a left operand', async () => {
  const source = path.join(PROGRAMS, 'concat-missing-left.b');
  const result = await run([...CLI, source, '-o', nativeCompiler().cFile]);
  expect(result.status).toBe(1);
  expect(result.stderrText).toBe(expectedText('concatenation-requires-a-left-operand.stderr', { source }));
});

test.concurrent('ordered array comparisons', async () => {
  const source = path.join(ROOT, 'tests/routines/ordered-array-comparisons/main.b');
  const bump = path.join(ROOT, 'tests/routines/ordered-array-comparisons/bump.b');
  const result = await nativeCompiler().compileAndRun([source, bump]);
  expect(result.status).toBe(0);
  expectBytes(result.stdout, expectedBytes('ordered-array-comparisons.stdout'));
  expectBytes(result.stderr, '');
});

test.concurrent('DROUND returns text as it is', async () => {
  // tests/tafc/text-operands.b
  const source = path.join(PROGRAMS, 'dround-diagnostics/dround_1.b');
  const result = await nativeCompiler().compileAndRun(source);
  expect(result.status).toBe(0);
  expectBytes(result.stdout, 'text\n');
});

test.concurrent('string math nonnumeric operands warn', async () => {
  // TAFC PB201214 reads a nonnumeric SADD, SSUB, SMUL or SDIV operand as
  // 0 and goes on (tests/tafc/string-math.b).
  const c = nativeCompiler();
  const source = path.join(c.directory, 'string-math-nonnumeric.b');
  await Bun.write(source, "CRT SADD('x', 1):' ':SSUB(2, 'y'):' ':SMUL('text', 2):' ':SDIV('', 2)\n");
  const result = await c.compileAndRun(source);
  expect(result.status, result.stderrText).toBe(0);
  expectBytes(result.stdout, '1 2 0 0\n');
  expect(occurrences(result.stderr, 'warning: Non-numeric value -- ZERO USED')).toBe(3);
});

test.concurrent('DIVS substitutes zero for zero divisors', async () => {
  const source = path.join(PROGRAMS, 'divs-substitutes-zero-for-zero-divisors.b');
  const result = await nativeCompiler().compileAndRun(source);
  expect(result.status, result.stderrText).toBe(0);
  expectBytes(result.stdout, expectedBytes('divs-substitutes-zero-for-zero-divisors.stdout'));
  // TAFC PB201214 prints no warning (tests/tafc/multivalue-functions.b).
  expectBytes(result.stderr, '');
});

describe('power domain and diagnostics', () => {
  for (const [id, fixtureName, column, messageFixture, continues] of [
    ['power-3', 'power_3.b', 9, 'power-domain-and-diagnostics_3.stderr', true],
  ] as const) {
    test.concurrent(id, async () => {
      const message = expectedText(messageFixture);
      const source = path.join(PROGRAMS, 'power-domain-and-diagnostics', fixtureName);
      const result = await nativeCompiler().compileAndRun(source);
      expect(result.status === 0).toBe(continues);
      expectBytes(result.stdout, continues ? '0\ndone\n' : '');
      expect(
        contains(result.stderr, expectedText('power-domain-and-diagnostics_5.stderr', { source, column, message })),
        result.stderrText,
      ).toBe(true);
    });
  }
});

test.concurrent('randomize wrong argument count', async () => {
  const source = path.join(PROGRAMS, 'randomize-wrong-argument-count.b');
  const result = await run([...CLI, source, '-o', nativeCompiler().cFile]);
  expect(result.status).not.toBe(0);
  expect(result.stderrText).toContain(expectedText('randomize-wrong-argument-count.stderr', { source }));
});

test.concurrent('BITXOR diagnostics', async () => {
  // Nonnumeric operands count as 0 (TAFC PB201214; see TAFC_OBSERVED).
  const source = path.join(PROGRAMS, 'bitxor-diagnostics/bitxor-variant-2.b');
  const result = await run([...CLI, source, '-o', nativeCompiler().cFile]);
  expect(result.status).not.toBe(0);
  expect(result.stderrText).toContain(expectedText('bitxor-diagnostics_2.stderr', { source }));
});

describe('MOD takes text as zero', () => {
  for (const [id, fixtureName, output] of [
    ['mod-1', 'mod_1.b', 'x\n'],
    ['mod-2', 'mod_2.b', '1\n'],
    ['mod-3', 'mod_3.b', '1\n'],
  ] as const) {
    test.concurrent(id, async () => {
      // TAFC takes text that is not a number as 0 (tests/tafc/mod-text.b);
      // a zero divisor returns the dividend as it is, text included
      // (tests/tafc/zero-divisors.b).
      const source = path.join(PROGRAMS, 'mod-requires-numeric-operands', fixtureName!);
      const result = await nativeCompiler().compileAndRun(source);
      expect(result.status).toBe(0);
      expectBytes(result.stdout, output!);
    });
  }
});

test.concurrent('trim takes the first character', async () => {
  // TAFC trims the first character of a longer string
  // (tests/tafc/trim-string.b).
  const source = path.join(PROGRAMS, 'trim-diagnostics/trim_2.b');
  const result = await nativeCompiler().compileAndRun(source);
  expect(result.status).toBe(0);
  expectBytes(result.stdout, '[ab][ab]\n');
});

test.concurrent('find diagnostics', async () => {
  const c = nativeCompiler();
  for (const [fixtureName, error] of [
    ['find_1.b', expectedText('find-diagnostics.stderr')],
    ['find_2.b', expectedText('find-diagnostics_2.stderr')],
    ['find_3.b', expectedText('find-diagnostics_3.stderr')],
  ] as const) {
    const source = path.join(PROGRAMS, 'find-diagnostics', fixtureName);
    const result = await run([...CLI, source, '-o', c.cFile]);
    expect(result.status).not.toBe(0);
    expect(result.stderrText).toContain(expectedText('find-diagnostics_4.stderr', { source, error }));
  }
  for (const [caseNumber, keyword, found] of [
    [1, 'FIND', '1\n'],
    [2, 'FINDSTR', ''],
  ] as const) {
    const source = path.join(PROGRAMS, 'find-diagnostics', `find-variant-2_${caseNumber}.b`);
    // Occurrence 0: FIND takes it as 1, FINDSTR finds nothing, as in TAFC
    // (tests/tafc/find-t24.b, tests/tafc/text-operands.b).
    const result = await c.compileAndRun(source);
    expect([result.status, result.stdout.toString('latin1'), keyword]).toEqual([0, found, keyword]);
  }
});

test.concurrent('swap diagnostics', async () => {
  const source = path.join(PROGRAMS, 'swap-diagnostics/swap.b');
  const result = await run([...CLI, source, '-o', nativeCompiler().cFile]);
  expect(result.status).not.toBe(0);
  expect(contains(result.stderr, expectedText('swap-diagnostics.stderr', { source })), result.stderrText).toBe(true);
});

test.concurrent('EREPLACE diagnostics', async () => {
  const source = path.join(PROGRAMS, 'ereplace-diagnostics/ereplace.b');
  const result = await run([...CLI, source, '-o', nativeCompiler().cFile]);
  expect(result.status).not.toBe(0);
  expect(contains(result.stderr, expectedText('ereplace-diagnostics.stderr', { source })), result.stderrText).toBe(
    true,
  );
});

test.concurrent('change diagnostics', async () => {
  const c = nativeCompiler();
  for (const [fixtureName, error] of [
    ['change_1.b', expectedText('change-diagnostics.stderr')],
    ['change_2.b', expectedText('change-diagnostics_2.stderr')],
  ] as const) {
    const source = path.join(PROGRAMS, 'change-diagnostics', fixtureName);
    const result = await run([...CLI, '--reject-unassigned-reads', source, '-o', c.cFile]);
    expect(result.status).not.toBe(0);
    expect(result.stderrText).toContain(expectedText('change-diagnostics_3.stderr', { source, error }));
  }
});

describe('string mutations check conditionally assigned targets', () => {
  for (const [id, caseNumber, statement, expectedFixture] of [
    [
      'convert-a-to-x-in-value',
      1,
      "CONVERT 'a' TO 'x' IN Value",
      'string-mutations-check-conditionally-assigned-targets.stdout',
    ],
    [
      'change-aa-to-x-in-value-2',
      2,
      "CHANGE 'aa' TO 'x' IN Value<2>",
      'string-mutations-check-conditionally-assigned-targets_2.stdout',
    ],
  ] as const) {
    test.concurrent(id, async () => {
      const c = nativeCompiler();
      const binary = path.join(c.directory, 'mutate');
      const expected = expectedBytes(expectedFixture);
      const source = path.join(
        PROGRAMS,
        'string-mutations-check-conditionally-assigned-targets',
        `mutate_${caseNumber}.b`,
      );
      await runOrThrow([...CLI, '--exe', source, '-o', binary], { env: EXE_ENV });
      const found = await run([binary, 'found'], { timeout: 5 });
      expect(found.status).toBe(0);
      expectBytes(found.stdout, expected);
      expectBytes(found.stderr, '');
      const missing = await run([binary, 'missing'], { timeout: 5 });
      const column = statement.indexOf('Value') + 1;
      expectUnassignedWarning(
        missing,
        expectedText('string-mutations-check-conditionally-assigned-targets.stderr', { source, column }),
      );
    });
  }
});

test.concurrent('NEG substitutes zero', async () => {
  const source = path.join(PROGRAMS, 'neg-substitutes-zero.b');
  const result = await nativeCompiler().compileAndRun(source);
  expect(result.status, result.stderrText).toBe(0);
  expectBytes(result.stdout, expectedBytes('neg-substitutes-zero.stdout'));
  expectBytes(result.stderr, expectedText('neg-substitutes-zero.stderr', { source }));
});

test.concurrent('NEGS warns for nonnumeric elements', async () => {
  const source = path.join(PROGRAMS, 'negs-warns-for-nonnumeric-elements.b');
  const result = await nativeCompiler().compileAndRun(source);
  expect(result.status, result.stderrText).toBe(0);
  expectBytes(result.stdout, expectedBytes('negs-warns-for-nonnumeric-elements.stdout'));
  const warning = expectedText('negs-warns-for-nonnumeric-elements.stderr', { source });
  expectBytes(result.stderr, warning.repeat(2));
});

test.concurrent('ABS diagnostics', async () => {
  // ABS of text that is not a number returns it unchanged, as TAFC
  // PB201214 does (tests/tafc/abs-non-numeric.b); a wrong argument count
  // is a compile error.
  const source = path.join(PROGRAMS, 'abs-diagnostics/abs-variant-2.b');
  const result = await run([...CLI, source, '-o', nativeCompiler().cFile]);
  expect(result.status).not.toBe(0);
  expect(result.stderrText).toContain(expectedText('abs-diagnostics_2.stderr', { source }));
});

test.concurrent('implicit format reports uninitialized mask at read', async () => {
  const source = path.join(PROGRAMS, 'implicit-format-reports-uninitialized-mask-at-read.b');
  const result = await nativeCompiler().compileAndRun(source);
  expectUnassignedWarning(
    result,
    expectedText('implicit-format-reports-uninitialized-mask-at-read.stderr', { source }),
  );
});

test.concurrent('index diagnostics', async () => {
  const source = path.join(PROGRAMS, 'index-diagnostics/index.b');
  const result = await run([...CLI, source, '-o', nativeCompiler().cFile]);
  expect(result.status).not.toBe(0);
  expect(result.stderrText).toContain(expectedText('index-diagnostics.stderr', { source }));
});

test.concurrent('division by zero', async () => {
  const source = path.join(PROGRAMS, 'division-by-zero.b');
  const result = await nativeCompiler().compileAndRun(source);
  // TAFC warns and continues (TAFC-CROSSCHECK.md section 3).
  expect(result.status).toBe(0);
  expect(contains(result.stderr, expectedText('division-by-zero.stderr', { source })), result.stderrText).toBe(true);
});

describe('DIV takes text and zero divisors as zero', () => {
  for (const fixtureName of ['div_1.b', 'div_2.b', 'div_3.b']) {
    test.concurrent(fixtureName, async () => {
      const source = path.join(PROGRAMS, 'div-requires-nonzero-numeric-operands', fixtureName);
      const result = await nativeCompiler().compileAndRun(source);
      // TAFC PB201214 gives 0 for text without a warning
      // (tests/tafc/zero-positions.b); for DIV(7, 0.0) it prints 0.0inf,
      // for which jbcc gives 0.
      expect(result.status).toBe(0);
      expectBytes(result.stdout, '0\n');
      expectBytes(result.stderr, '');
    });
  }
});

test.concurrent('compound division by zero', async () => {
  const source = path.join(PROGRAMS, 'compound-division-by-zero.b');
  const result = await nativeCompiler().compileAndRun(source);
  // TAFC warns and continues (TAFC-CROSSCHECK.md section 3).
  expect(result.status).toBe(0);
  expect(contains(result.stderr, expectedText('compound-division-by-zero.stderr', { source })), result.stderrText).toBe(
    true,
  );
});

test.concurrent('insert locations', async () => {
  const c = nativeCompiler();
  const fixtures = path.join(PROGRAMS, 'insert-locations');
  const source = path.join(fixtures, 'main.b');
  for (const [variant, location] of [
    ['1', expectedText('insert-locations.stderr')],
    ['2', expectedText('insert-locations_2.stderr')],
  ] as const) {
    const header = path.join(fixtures, variant, 'I_BROKEN');
    const result = await run([...CLI, '-I', path.dirname(header), source, '-o', c.cFile]);
    expect(result.status, variant).not.toBe(0);
    expect(result.stderrText).toContain(header + location);
  }
  const header = path.join(fixtures, '3', 'I_BROKEN');
  const result = await c.compileAndRun(path.join(fixtures, 'main-variant-2.b'), {
    options: ['-I', path.dirname(header)],
  });
  expect(contains(result.stderr, expectedText('insert-locations_3.stderr', { header })), result.stderrText).toBe(true);
});

test.concurrent('remove shared cursor', async () => {
  const caller = path.join(PROGRAMS, 'remove-shared-cursor/caller.b');
  const sub = path.join(PROGRAMS, 'remove-shared-cursor/take.b');
  const result = await nativeCompiler().compileAndRun([caller, sub]);
  expect(result.status, result.stderrText).toBe(0);
  expectBytes(result.stdout, expectedBytes('remove-shared-cursor.stdout'));
});

describe('remove expression diagnostics', () => {
  for (const [id, fixtureName, messageFixture] of [
    ['bad-1', 'bad_1.b', 'remove-expression-diagnostics.stderr'],
    ['bad-2', 'bad_2.b', 'remove-expression-diagnostics_2.stderr'],
  ] as const) {
    test.concurrent(id, async () => {
      const message = expectedText(messageFixture!);
      const source = path.join(PROGRAMS, 'remove-expression-diagnostics', fixtureName!);
      const result = await run([...CLI, '--reject-unassigned-reads', source, '-o', nativeCompiler().cFile]);
      expect(result.status).not.toBe(0);
      expect(result.stderrText).toContain(source + message);
    });
  }
});

describe('remove checks conditionally assigned source', () => {
  for (const [id, fixtureName, column] of [
    ['statement-first', 'statement-first.b', 19],
    ['expression-first', 'expression-first.b', 16],
  ] as const) {
    test.concurrent(id, async () => {
      const c = nativeCompiler();
      const binary = path.join(c.directory, 'remove');
      const fixtures = path.join(PROGRAMS, 'remove-checks-conditionally-assigned-source');
      const source = path.join(fixtures, fixtureName);
      await runOrThrow([...CLI, '--exe', source, '-o', binary], { env: EXE_ENV });
      const hit = await run([binary, 'hit'], { timeout: 5 });
      expect(hit.status).toBe(0);
      expectBytes(hit.stdout, expectedBytes('remove-checks-conditionally-assigned-source.stdout'));
      expectBytes(hit.stderr, '');
      const miss = await run([binary, 'miss'], { timeout: 5 });
      expectUnassignedWarning(
        miss,
        expectedText('remove-checks-conditionally-assigned-source.stderr', { source, column }),
      );
    });
  }
});

// Element-wise operations, REUSE and integer overflow as TAFC PB201214 runs
// them under prime (observed reference run; TAFC-CROSSCHECK.md sections 2
// and 3). A missing or empty element is 0, a nonnumeric one warns and is
// 0, a zero divisor warns and gives 0, REUSE of a dynamic array has no
// effect, and integers do not overflow. Each program's .stdout holds TAFC's
// output without its warning lines, which jbcc writes to stderr. The
// programs are listed in tests/tafc_observed.ts (tools/probe_coverage.ts
// reads them too).
describe('element operations follow TAFC', () => {
  for (const [name, warns] of TAFC_OBSERVED) {
    test.concurrent(name, async () => {
      const source = path.join(PROGRAMS, name);
      const result = await nativeCompiler().compileAndRun(source);
      expect(result.status, result.stderrText).toBe(0);
      expectBytes(result.stdout, readFileSync(source.replace(/\.b$/, '.stdout')));
      if (warns) {
        expect(contains(result.stderr, 'warning')).toBe(true);
      } else {
        expectBytes(result.stderr, '');
      }
    });
  }
});
