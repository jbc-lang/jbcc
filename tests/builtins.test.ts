// A port of tests/test_builtins.py: built-in functions and statements,
// their diagnostics, and element-wise operations as TAFC PB201214 runs them.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import {
  CLI,
  ROOT,
  assert_unassigned_warning,
  check,
  compiler,
  expected_bytes,
  expected_text,
  run,
} from './support.ts';

const PROGRAMS = path.join(ROOT, 'tests/programs');

/** bytes `needle in haystack`. */
function contains(haystack: Buffer, needle: string | Buffer): boolean {
  return haystack.includes(Buffer.from(needle));
}

/** haystack.count(needle) for bytes. */
function count(haystack: Buffer, needle: string): number {
  const bytes = Buffer.from(needle);
  let n = 0;
  for (let at = haystack.indexOf(bytes); at !== -1; at = haystack.indexOf(bytes, at + bytes.length)) n++;
  return n;
}

/** bytes.splitlines() for \n-terminated output. */
function splitlines(data: Buffer): Buffer[] {
  const lines: Buffer[] = [];
  let start = 0;
  for (let at = data.indexOf(10); at !== -1; at = data.indexOf(10, start)) {
    lines.push(data.subarray(start, at));
    start = at + 1;
  }
  if (start < data.length) lines.push(data.subarray(start));
  return lines;
}

function expectBytes(actual: Buffer, wanted: Buffer | string): void {
  expect(actual.toString('latin1')).toBe(Buffer.from(wanted).toString('latin1'));
}

const EXE_ENV = { ...(process.env as Record<string, string>), CC_FLAGS: '-Wall -Wextra -Werror -pedantic' };

test.concurrent('test_ins_diagnostics', async () => {
  const c = compiler();
  for (const [name, diagnostic] of [
    ['ins_1.b', expected_text('ins-diagnostics.stderr')],
    ['ins_2.b', expected_text('ins-diagnostics_2.stderr')],
    ['ins_3.b', expected_text('ins-diagnostics_3.stderr')],
  ] as const) {
    const source = path.join(PROGRAMS, 'array-diagnostics', name);
    const result = await run([...CLI, source, '-o', c.c]);
    expect(result.returncode, name).not.toBe(0);
    expect(result.stderrText).toContain(source + diagnostic);
  }
  // A text position is 0 with a warning, as in TAFC PB201214.
  const source = path.join(PROGRAMS, 'array-diagnostics/ins-nonnumeric-index.b');
  const result = await c.run_native(source);
  expect(result.returncode, result.stderrText).toBe(0);
  expect(contains(result.stderr, 'warning: Non-numeric value -- ZERO USED')).toBe(true);
});

test.concurrent('test_insert_diagnostics', async () => {
  const c = compiler();
  for (const [name, message] of [
    ['insert_1.b', expected_text('insert-diagnostics.stderr')],
    ['insert_2.b', expected_text('insert-diagnostics_2.stderr')],
  ] as const) {
    const source = path.join(PROGRAMS, 'array-diagnostics', name);
    const result = await run([...CLI, source, '-o', c.c]);
    expect(result.returncode, name).not.toBe(0);
    expect(result.stderrText).toContain(source + message);
  }
  const source = path.join(PROGRAMS, 'array-diagnostics/insert-nonnumeric-index.b');
  const result = await c.run_native(source);
  expect(result.returncode, result.stderrText).toBe(0);
  expect(contains(result.stderr, 'warning: Non-numeric value -- ZERO USED')).toBe(true);
});

test.concurrent('test_delete_function_takes_text_index_as_zero', async () => {
  // Text that is not a number is position 0, as in TAFC
  // (tests/tafc/text-operands.b).
  const source = path.join(PROGRAMS, 'array-diagnostics/delete-nonnumeric-index.b');
  const result = await compiler().run_native(source);
  expect(result.returncode).toBe(0);
  expectBytes(result.stdout, 'a\n');
});

test.concurrent('test_extract_text_index_selects_nothing', async () => {
  // TAFC PB201214 gives '' (tests/tafc/fuzz-batch-1.b).
  const source = path.join(PROGRAMS, 'array-diagnostics/extract-nonnumeric-index.b');
  const result = await compiler().run_native(source);
  expect(result.returncode).toBe(0);
  expectBytes(result.stdout, '\n');
});

test.concurrent('test_del_diagnostics', async () => {
  const c = compiler();
  for (const [name, diagnostic] of [
    ['del_1.b', expected_text('del-diagnostics.stderr')],
    ['del_2.b', expected_text('del-diagnostics_2.stderr')],
    ['del_3.b', expected_text('del-diagnostics_3.stderr')],
  ] as const) {
    const source = path.join(PROGRAMS, 'array-diagnostics', name);
    const result = await run([...CLI, '--reject-unassigned-reads', source, '-o', c.c]);
    expect(result.returncode, name).not.toBe(0);
    expect(result.stderrText).toContain(source + diagnostic);
  }
  // A text position deletes nothing (tests/tafc/text-operands.b).
  const source = path.join(PROGRAMS, 'array-diagnostics/del-nonnumeric-index.b');
  const result = await c.run_native(source);
  expect(result.returncode).toBe(0);
  expectBytes(result.stdout, '1\n');
});

test.concurrent('test_precision_call_scope', async () => {
  const sources = path.join(ROOT, 'tests/routines/precision-scope');
  const result = await compiler().run_native([
    path.join(sources, 'main.b'),
    path.join(sources, 'change.b'),
    path.join(sources, 'local.b'),
  ]);
  expect(result.returncode, result.stderrText).toBe(0);
  expectBytes(result.stdout, expected_bytes('precision-call-scope.stdout'));
});

for (const [id, fixture_name] of [
  ['bad-1', 'bad_1.b'],
  ['bad-2', 'bad_2.b'],
  ['bad-3', 'bad_3.b'],
  ['bad-4', 'bad_4.b'],
]) {
  test.concurrent(`test_invalid_precision[${id}]`, async () => {
    const source = path.join(PROGRAMS, 'invalid-precision', fixture_name!);
    const result = await compiler().run_native(source);
    expect(result.returncode).not.toBe(0);
    expect(contains(result.stderr, expected_text('invalid-precision.stderr', { source })), result.stderrText).toBe(
      true,
    );
  });
}

test.concurrent('test_locate_starts_from_one', async () => {
  // TAFC searches from 1 when the start is 0, and truncates 1.5
  // (tests/tafc/locate-starts.b).
  const c = compiler();
  for (const fixture_name of ['main_2.b', 'main_3.b']) {
    const main = path.join(PROGRAMS, 'locate-diagnostics', fixture_name);
    const result = await c.run_native(main);
    expect(result.returncode).toBe(0);
    expectBytes(result.stdout, '1\n');
  }
});

test.concurrent('test_locate_subvalue_start_diagnostics', async () => {
  // TAFC drops a trailing zero coordinate, so <1,1,0> searches as <1,1>
  // (observed reference run, tests/tafc/locate-forms-*.b).
  const c = compiler();
  let main = path.join(PROGRAMS, 'locate-zero-subvalue.b');
  for (const emulation of ['prime', 'jbase']) {
    const result = await c.run_native(main, { options: ['--emulation', emulation] });
    expect(result.returncode, result.stderrText).toBe(0);
  }
  // Prime ignores a separate start after coordinates; jbase has two.
  main = path.join(PROGRAMS, 'locate-duplicate-start.b');
  const result = await run([...CLI, '--emulation', 'jbase', main, '-o', c.c]);
  expect(result.returncode).not.toBe(0);
  expect(result.stderrText).toContain(expected_text('locate-subvalue-start-diagnostics_2.stderr', { main }));
});

test.concurrent('test_unique_key_returns_distinct_uuid_strings', async () => {
  const result = await compiler().run_native(path.join(PROGRAMS, 'unique-key.b'));
  expect(result.returncode).toBe(0);
  expectBytes(result.stderr, '');
  const values = splitlines(result.stdout).map((line) => line.toString('latin1'));
  expect(values.length).toBe(5);
  expect(new Set(values).size).toBe(5);
  for (const value of values) {
    expect(value).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  }
});

test.concurrent('test_iconvs_and_oconvs_empty_mask_return_the_value', async () => {
  // As ICONV and OCONV do (TAFC PB201214, tests/tafc/fuzz-batch-1.b).
  const c = compiler();
  for (const name of ['iconvs-empty-mask.b', 'oconvs-empty-mask.b']) {
    const result = await c.run_native(path.join(PROGRAMS, name));
    expect(result.returncode).toBe(0);
    expectBytes(result.stdout, '\n');
  }
});

test.concurrent('test_oconv_date_past_9999_keeps_four_year_digits', async () => {
  // TAFC writes the year's last four digits (tests/tafc/text-operands.b).
  const source = path.join(PROGRAMS, 'oconv-diagnostics/date_7.b');
  const result = await compiler().run_native(source);
  expect(result.returncode).toBe(0);
  expectBytes(splitlines(result.stdout).at(-1)!, '01 JAN 0000');
});

for (const [id, fixture_name, message_fixture] of [
  ['repeat-2', 'repeat_2.b', 'str-repetition-diagnostics_2.stderr'],
]) {
  test.concurrent(`test_str_repetition_diagnostics[${id}]`, async () => {
    const message = expected_text(message_fixture!);
    const source = path.join(PROGRAMS, 'str-repetition-diagnostics', fixture_name!);
    const result = await compiler().run_native(source);
    expect(result.returncode).not.toBe(0);
    expect(
      contains(result.stderr, expected_text('str-repetition-diagnostics_3.stderr', { source, message })),
      result.stderrText,
    ).toBe(true);
  });
}

test.concurrent('test_text_counts_are_zero', async () => {
  // TAFC PB201214 takes a text count, length or position as 0 with a
  // warning and carries on (tests/tafc/functions-t24.b).
  const c = compiler();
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
    const result = await c.run_native(source);
    expect(result.returncode, `${source} ${result.stderrText}`).toBe(0);
    expect(contains(result.stderr, 'warning: Non-numeric value -- ZERO USED'), source).toBe(true);
  }
});

for (const [id, fixture_name] of [
  ['counts-1', 'counts_1.b'],
  ['counts-2', 'counts_2.b'],
]) {
  test.concurrent(`test_counts_requires_two_arguments[${id}]`, async () => {
    const source = path.join(PROGRAMS, 'counts-requires-two-arguments', fixture_name!);
    const result = await run([...CLI, source, '-o', compiler().c]);
    expect(result.returncode).not.toBe(0);
    expect(result.stderrText).toContain(expected_text('counts-requires-two-arguments.stderr', { source }));
  });
}

for (const [id, case_number, name] of [
  ['col1', 1, 'COL1'],
  ['col2', 2, 'COL2'],
] as const) {
  test.concurrent(`test_col_positions_require_no_arguments[${id}]`, async () => {
    const source = path.join(PROGRAMS, 'col-positions-require-no-arguments', `field-positions_${case_number}.b`);
    const result = await run([...CLI, source, '-o', compiler().c]);
    expect(result.returncode).not.toBe(0);
    expect(result.stderrText).toContain(
      expected_text('col-positions-require-no-arguments.stderr', { source, value_2: name }),
    );
  });
}

for (const [id, fixture_name, message_fixture] of [
  ['fields-3', 'fields_3.b', 'delimited-bracket-assignment-diagnostics_3.stderr'],
  ['fields-4', 'fields_4.b', 'delimited-bracket-assignment-diagnostics_4.stderr'],
]) {
  test.concurrent(`test_delimited_bracket_assignment_diagnostics[${id}]`, async () => {
    const message = expected_text(message_fixture!);
    const source = path.join(PROGRAMS, 'delimited-bracket-assignment-diagnostics', fixture_name!);
    const result = await compiler().run_native(source);
    expect(result.returncode).toBe(1);
    expectBytes(result.stdout, '');
    expectBytes(
      result.stderr,
      expected_text('delimited-bracket-assignment-diagnostics_5.stderr', { source, message }),
    );
  });
}

test.concurrent('test_concatenation_with_an_omitted_right_operand', async () => {
  const source = path.join(ROOT, 'tests/routines/concat-omitted-operand/main.b');
  const show = path.join(ROOT, 'tests/routines/concat-omitted-operand/show.b');
  const result = await compiler().run_native([source, show]);
  expect(result.returncode).toBe(0);
  expectBytes(result.stdout, expected_bytes('concatenation-with-an-omitted-right-operand.stdout'));
  expectBytes(result.stderr, '');
});

test.concurrent('test_concatenation_requires_a_left_operand', async () => {
  const source = path.join(PROGRAMS, 'concat-missing-left.b');
  const result = await run([...CLI, source, '-o', compiler().c]);
  expect(result.returncode).toBe(1);
  expect(result.stderrText).toBe(expected_text('concatenation-requires-a-left-operand.stderr', { source }));
});

test.concurrent('test_ordered_array_comparisons', async () => {
  const source = path.join(ROOT, 'tests/routines/ordered-array-comparisons/main.b');
  const bump = path.join(ROOT, 'tests/routines/ordered-array-comparisons/bump.b');
  const result = await compiler().run_native([source, bump]);
  expect(result.returncode).toBe(0);
  expectBytes(result.stdout, expected_bytes('ordered-array-comparisons.stdout'));
  expectBytes(result.stderr, '');
});

test.concurrent('test_dround_returns_text_as_it_is', async () => {
  // tests/tafc/text-operands.b
  const source = path.join(PROGRAMS, 'dround-diagnostics/dround_1.b');
  const result = await compiler().run_native(source);
  expect(result.returncode).toBe(0);
  expectBytes(result.stdout, 'text\n');
});

test.concurrent('test_string_math_nonnumeric_operands_warn', async () => {
  // TAFC PB201214 reads a nonnumeric SADD, SSUB, SMUL or SDIV operand as
  // 0 and goes on (tests/tafc/string-math.b).
  const c = compiler();
  const source = path.join(c.work, 'string-math-nonnumeric.b');
  await Bun.write(source, "CRT SADD('x', 1):' ':SSUB(2, 'y'):' ':SMUL('text', 2):' ':SDIV('', 2)\n");
  const result = await c.run_native(source);
  expect(result.returncode, result.stderrText).toBe(0);
  expectBytes(result.stdout, '1 2 0 0\n');
  expect(count(result.stderr, 'warning: Non-numeric value -- ZERO USED')).toBe(3);
});

test.concurrent('test_divs_substitutes_zero_for_zero_divisors', async () => {
  const source = path.join(PROGRAMS, 'divs-substitutes-zero-for-zero-divisors.b');
  const result = await compiler().run_native(source);
  expect(result.returncode, result.stderrText).toBe(0);
  expectBytes(result.stdout, expected_bytes('divs-substitutes-zero-for-zero-divisors.stdout'));
  // TAFC PB201214 prints no warning (tests/tafc/multivalue-functions.b).
  expectBytes(result.stderr, '');
});

for (const [id, fixture_name, column, message_fixture, continues] of [
  ['power-3', 'power_3.b', 9, 'power-domain-and-diagnostics_3.stderr', true],
] as const) {
  test.concurrent(`test_power_domain_and_diagnostics[${id}]`, async () => {
    const message = expected_text(message_fixture);
    const source = path.join(PROGRAMS, 'power-domain-and-diagnostics', fixture_name);
    const result = await compiler().run_native(source);
    expect(result.returncode === 0).toBe(continues);
    expectBytes(result.stdout, continues ? '0\ndone\n' : '');
    expect(
      contains(result.stderr, expected_text('power-domain-and-diagnostics_5.stderr', { source, column, message })),
      result.stderrText,
    ).toBe(true);
  });
}

test.concurrent('test_randomize_wrong_argument_count', async () => {
  const source = path.join(PROGRAMS, 'randomize-wrong-argument-count.b');
  const result = await run([...CLI, source, '-o', compiler().c]);
  expect(result.returncode).not.toBe(0);
  expect(result.stderrText).toContain(expected_text('randomize-wrong-argument-count.stderr', { source }));
});

test.concurrent('test_bitxor_diagnostics', async () => {
  // Nonnumeric operands count as 0 (TAFC PB201214; see TAFC_OBSERVED).
  const source = path.join(PROGRAMS, 'bitxor-diagnostics/bitxor-variant-2.b');
  const result = await run([...CLI, source, '-o', compiler().c]);
  expect(result.returncode).not.toBe(0);
  expect(result.stderrText).toContain(expected_text('bitxor-diagnostics_2.stderr', { source }));
});

for (const [id, fixture_name, output] of [
  ['mod-1', 'mod_1.b', 'x\n'],
  ['mod-2', 'mod_2.b', '1\n'],
  ['mod-3', 'mod_3.b', '1\n'],
]) {
  test.concurrent(`test_mod_takes_text_as_zero[${id}]`, async () => {
    // TAFC takes text that is not a number as 0 (tests/tafc/mod-text.b);
    // a zero divisor returns the dividend as it is, text included
    // (tests/tafc/zero-divisors.b).
    const source = path.join(PROGRAMS, 'mod-requires-numeric-operands', fixture_name!);
    const result = await compiler().run_native(source);
    expect(result.returncode).toBe(0);
    expectBytes(result.stdout, output!);
  });
}

test.concurrent('test_trim_takes_the_first_character', async () => {
  // TAFC trims the first character of a longer string
  // (tests/tafc/trim-string.b).
  const source = path.join(PROGRAMS, 'trim-diagnostics/trim_2.b');
  const result = await compiler().run_native(source);
  expect(result.returncode).toBe(0);
  expectBytes(result.stdout, '[ab][ab]\n');
});

test.concurrent('test_find_diagnostics', async () => {
  const c = compiler();
  for (const [fixture_name, error] of [
    ['find_1.b', expected_text('find-diagnostics.stderr')],
    ['find_2.b', expected_text('find-diagnostics_2.stderr')],
    ['find_3.b', expected_text('find-diagnostics_3.stderr')],
  ] as const) {
    const source = path.join(PROGRAMS, 'find-diagnostics', fixture_name);
    const result = await run([...CLI, source, '-o', c.c]);
    expect(result.returncode).not.toBe(0);
    expect(result.stderrText).toContain(expected_text('find-diagnostics_4.stderr', { source, error }));
  }
  for (const [case_number, keyword, found] of [
    [1, 'FIND', '1\n'],
    [2, 'FINDSTR', ''],
  ] as const) {
    const source = path.join(PROGRAMS, 'find-diagnostics', `find-variant-2_${case_number}.b`);
    // Occurrence 0: FIND takes it as 1, FINDSTR finds nothing, as in TAFC
    // (tests/tafc/find-t24.b, tests/tafc/text-operands.b).
    const result = await c.run_native(source);
    expect([result.returncode, result.stdout.toString('latin1'), keyword]).toEqual([0, found, keyword]);
  }
});

test.concurrent('test_swap_diagnostics', async () => {
  const source = path.join(PROGRAMS, 'swap-diagnostics/swap.b');
  const result = await run([...CLI, source, '-o', compiler().c]);
  expect(result.returncode).not.toBe(0);
  expect(contains(result.stderr, expected_text('swap-diagnostics.stderr', { source })), result.stderrText).toBe(true);
});

test.concurrent('test_ereplace_diagnostics', async () => {
  const source = path.join(PROGRAMS, 'ereplace-diagnostics/ereplace.b');
  const result = await run([...CLI, source, '-o', compiler().c]);
  expect(result.returncode).not.toBe(0);
  expect(contains(result.stderr, expected_text('ereplace-diagnostics.stderr', { source })), result.stderrText).toBe(
    true,
  );
});

test.concurrent('test_change_diagnostics', async () => {
  const c = compiler();
  for (const [fixture_name, error] of [
    ['change_1.b', expected_text('change-diagnostics.stderr')],
    ['change_2.b', expected_text('change-diagnostics_2.stderr')],
  ] as const) {
    const source = path.join(PROGRAMS, 'change-diagnostics', fixture_name);
    const result = await run([...CLI, '--reject-unassigned-reads', source, '-o', c.c]);
    expect(result.returncode).not.toBe(0);
    expect(result.stderrText).toContain(expected_text('change-diagnostics_3.stderr', { source, error }));
  }
});

for (const [id, case_number, statement, expected_fixture] of [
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
  test.concurrent(`test_string_mutations_check_conditionally_assigned_targets[${id}]`, async () => {
    const c = compiler();
    const binary = path.join(c.work, 'mutate');
    const expected = expected_bytes(expected_fixture);
    const source = path.join(
      PROGRAMS,
      'string-mutations-check-conditionally-assigned-targets',
      `mutate_${case_number}.b`,
    );
    await check([...CLI, '--exe', source, '-o', binary], { env: EXE_ENV });
    const found = await run([binary, 'found'], { timeout: 5 });
    expect(found.returncode).toBe(0);
    expectBytes(found.stdout, expected);
    expectBytes(found.stderr, '');
    const missing = await run([binary, 'missing'], { timeout: 5 });
    const column = statement.indexOf('Value') + 1;
    assert_unassigned_warning(
      missing,
      expected_text('string-mutations-check-conditionally-assigned-targets.stderr', { source, column }),
    );
  });
}

test.concurrent('test_neg_substitutes_zero', async () => {
  const source = path.join(PROGRAMS, 'neg-substitutes-zero.b');
  const result = await compiler().run_native(source);
  expect(result.returncode, result.stderrText).toBe(0);
  expectBytes(result.stdout, expected_bytes('neg-substitutes-zero.stdout'));
  expectBytes(result.stderr, expected_text('neg-substitutes-zero.stderr', { source }));
});

test.concurrent('test_negs_warns_for_nonnumeric_elements', async () => {
  const source = path.join(PROGRAMS, 'negs-warns-for-nonnumeric-elements.b');
  const result = await compiler().run_native(source);
  expect(result.returncode, result.stderrText).toBe(0);
  expectBytes(result.stdout, expected_bytes('negs-warns-for-nonnumeric-elements.stdout'));
  const warning = expected_text('negs-warns-for-nonnumeric-elements.stderr', { source });
  expectBytes(result.stderr, warning.repeat(2));
});

test.concurrent('test_abs_diagnostics', async () => {
  // ABS of text that is not a number returns it unchanged, as TAFC
  // PB201214 does (tests/tafc/abs-non-numeric.b); a wrong argument count
  // is a compile error.
  const source = path.join(PROGRAMS, 'abs-diagnostics/abs-variant-2.b');
  const result = await run([...CLI, source, '-o', compiler().c]);
  expect(result.returncode).not.toBe(0);
  expect(result.stderrText).toContain(expected_text('abs-diagnostics_2.stderr', { source }));
});

test.concurrent('test_implicit_format_reports_uninitialized_mask_at_read', async () => {
  const source = path.join(PROGRAMS, 'implicit-format-reports-uninitialized-mask-at-read.b');
  const result = await compiler().run_native(source);
  assert_unassigned_warning(
    result,
    expected_text('implicit-format-reports-uninitialized-mask-at-read.stderr', { source }),
  );
});

test.concurrent('test_index_diagnostics', async () => {
  const source = path.join(PROGRAMS, 'index-diagnostics/index.b');
  const result = await run([...CLI, source, '-o', compiler().c]);
  expect(result.returncode).not.toBe(0);
  expect(result.stderrText).toContain(expected_text('index-diagnostics.stderr', { source }));
});

test.concurrent('test_division_by_zero', async () => {
  const source = path.join(PROGRAMS, 'division-by-zero.b');
  const result = await compiler().run_native(source);
  // TAFC warns and continues (TAFC-CROSSCHECK.md section 3).
  expect(result.returncode).toBe(0);
  expect(contains(result.stderr, expected_text('division-by-zero.stderr', { source })), result.stderrText).toBe(true);
});

for (const fixture_name of ['div_1.b', 'div_2.b', 'div_3.b']) {
  test.concurrent(`test_div_takes_text_and_zero_divisors_as_zero[${fixture_name}]`, async () => {
    const source = path.join(PROGRAMS, 'div-requires-nonzero-numeric-operands', fixture_name);
    const result = await compiler().run_native(source);
    // TAFC PB201214 gives 0 for text without a warning
    // (tests/tafc/zero-positions.b); for DIV(7, 0.0) it prints 0.0inf,
    // for which jbcc gives 0.
    expect(result.returncode).toBe(0);
    expectBytes(result.stdout, '0\n');
    expectBytes(result.stderr, '');
  });
}

test.concurrent('test_compound_division_by_zero', async () => {
  const source = path.join(PROGRAMS, 'compound-division-by-zero.b');
  const result = await compiler().run_native(source);
  // TAFC warns and continues (TAFC-CROSSCHECK.md section 3).
  expect(result.returncode).toBe(0);
  expect(
    contains(result.stderr, expected_text('compound-division-by-zero.stderr', { source })),
    result.stderrText,
  ).toBe(true);
});

test.concurrent('test_insert_locations', async () => {
  const c = compiler();
  const fixtures = path.join(PROGRAMS, 'insert-locations');
  const source = path.join(fixtures, 'main.b');
  for (const [variant, location] of [
    ['1', expected_text('insert-locations.stderr')],
    ['2', expected_text('insert-locations_2.stderr')],
  ] as const) {
    const header = path.join(fixtures, variant, 'I_BROKEN');
    const result = await run([...CLI, '-I', path.dirname(header), source, '-o', c.c]);
    expect(result.returncode, variant).not.toBe(0);
    expect(result.stderrText).toContain(header + location);
  }
  const header = path.join(fixtures, '3', 'I_BROKEN');
  const result = await c.run_native(path.join(fixtures, 'main-variant-2.b'), {
    options: ['-I', path.dirname(header)],
  });
  expect(contains(result.stderr, expected_text('insert-locations_3.stderr', { header })), result.stderrText).toBe(
    true,
  );
});

test.concurrent('test_remove_shared_cursor', async () => {
  const caller = path.join(PROGRAMS, 'remove-shared-cursor/caller.b');
  const sub = path.join(PROGRAMS, 'remove-shared-cursor/take.b');
  const result = await compiler().run_native([caller, sub]);
  expect(result.returncode, result.stderrText).toBe(0);
  expectBytes(result.stdout, expected_bytes('remove-shared-cursor.stdout'));
});

for (const [id, fixture_name, message_fixture] of [
  ['bad-1', 'bad_1.b', 'remove-expression-diagnostics.stderr'],
  ['bad-2', 'bad_2.b', 'remove-expression-diagnostics_2.stderr'],
]) {
  test.concurrent(`test_remove_expression_diagnostics[${id}]`, async () => {
    const message = expected_text(message_fixture!);
    const source = path.join(PROGRAMS, 'remove-expression-diagnostics', fixture_name!);
    const result = await run([...CLI, '--reject-unassigned-reads', source, '-o', compiler().c]);
    expect(result.returncode).not.toBe(0);
    expect(result.stderrText).toContain(source + message);
  });
}

for (const [id, fixture_name, column] of [
  ['statement-first', 'statement-first.b', 19],
  ['expression-first', 'expression-first.b', 16],
] as const) {
  test.concurrent(`test_remove_checks_conditionally_assigned_source[${id}]`, async () => {
    const c = compiler();
    const binary = path.join(c.work, 'remove');
    const fixtures = path.join(PROGRAMS, 'remove-checks-conditionally-assigned-source');
    const source = path.join(fixtures, fixture_name);
    await check([...CLI, '--exe', source, '-o', binary], { env: EXE_ENV });
    const hit = await run([binary, 'hit'], { timeout: 5 });
    expect(hit.returncode).toBe(0);
    expectBytes(hit.stdout, expected_bytes('remove-checks-conditionally-assigned-source.stdout'));
    expectBytes(hit.stderr, '');
    const miss = await run([binary, 'miss'], { timeout: 5 });
    assert_unassigned_warning(
      miss,
      expected_text('remove-checks-conditionally-assigned-source.stderr', { source, column }),
    );
  });
}

// Element-wise operations, REUSE and integer overflow as TAFC PB201214 runs
// them under prime (observed reference run; TAFC-CROSSCHECK.md sections 2
// and 3). A missing or empty element is 0, a nonnumeric one warns and is
// 0, a zero divisor warns and gives 0, REUSE of a dynamic array has no
// effect, and integers do not overflow. Each program's .stdout holds TAFC's
// output without its warning lines, which jbcc writes to stderr.
const TAFC_OBSERVED: [string, boolean][] = [
  // jbcc stopped on these and TAFC PB201214 runs on (TAFC-PROBES.md
  // batch 18, tests/tafc/math-domains.b, tests/tafc/fmt-odd-masks.b).
  ['compare-invalid-justification.b', false],
  ['abss-diagnostics.b', false],
  ['rnd-invalid-bound/rnd_1.b', false],
  ['smul-diagnostics/smul_3.b', false],
  ['smul-diagnostics/smul_4.b', false],
  ['trim-diagnostics/trim_1.b', false],
  ['exp-diagnostics/exp_3.b', false],
  ['exp-diagnostics/exp_1.b', false],
  ['exp-diagnostics/exp_2.b', false],
  ['ereplace-diagnostics/ereplace-variant-2.b', false],
  ['hexadecimal-conversion-diagnostics/hex_2.b', false],
  ['hexadecimal-conversion-diagnostics/hex_1.b', false],
  ['power-domain-and-diagnostics/power_2.b', false],
  ['power-domain-and-diagnostics/power_4.b', false],
  ['fmts-invalid-mask/fmts_2.b', false],
  ['dround-diagnostics/dround_2.b', false],
  ['dround-diagnostics/dround_3.b', false],
  ['dround-diagnostics/dround_4.b', false],
  ['catalogue-diagnostics/bitcheck-zero.b', false],
  ['catalogue-diagnostics/fdiv-zero.b', false],
  ['catalogue-diagnostics/bitset-range.b', false],
  ['catalogue-diagnostics/changetimestamp-fraction.b', false],
  ['catalogue-diagnostics/fadd-null.b', false],
  ['catalogue-diagnostics/asin-domain.b', false],
  ['change-diagnostics/change-variant-2.b', false],
  ['fold-invalid-width/fold_2.b', false],
  ['fold-invalid-width/fold_1.b', false],
  ['fold-invalid-width/fold_3.b', false],
  ['matchfield-invalid-field/matchfield_3.b', false],
  ['fmt-diagnostics/fmt_4.b', false],
  ['fmt-diagnostics/fmt_3.b', false],
  ['fmt-diagnostics/fmt_6.b', false],
  ['fmt-diagnostics/fmt_2.b', false],
  ['fmt-diagnostics/fmt_5.b', false],
  ['fmt-diagnostics/fmt_1.b', false],
  ['sdiv-diagnostics/sdiv_4.b', false],
  ['sdiv-diagnostics/sdiv_3.b', false],
  ['sdiv-diagnostics/sdiv_2.b', false],
  ['sdiv-diagnostics/sdiv_5.b', false],
  ['sqrt-diagnostics/sqrt_4.b', false],
  ['sqrt-diagnostics/sqrt_3.b', false],
  ['sqrt-diagnostics/sqrt_2.b', false],
  ['sqrt-diagnostics/sqrt_1.b', false],
  ['swap-diagnostics/swap-variant-2.b', false],
  ['spaces-diagnostics/spaces_6.b', false],
  ['spaces-diagnostics/spaces_2.b', false],
  ['spaces-diagnostics/spaces_3.b', false],
  ['spaces-diagnostics/spaces_4.b', false],
  ['ln-diagnostics/ln_4.b', false],
  ['ln-diagnostics/ln_3.b', false],
  ['ln-diagnostics/ln_2.b', false],
  ['ln-diagnostics/ln_5.b', false],
  ['ln-diagnostics/ln_1.b', false],
  ['adds-diagnostics/adds_1.b', false],
  ['adds-diagnostics/adds_2.b', false],
  ['adds-diagnostics/adds_3.b', false],
  ['muls-diagnostics/muls_1.b', false],
  ['muls-diagnostics/muls_2.b', false],
  ['muls-diagnostics/muls_3.b', false],
  ['subs-diagnostics/subs_1.b', false],
  ['subs-diagnostics/subs_2.b', false],
  ['subs-diagnostics/subs_3.b', false],
  ['subs-diagnostics/subs_4.b', false],
  ['divs-diagnostics/divs_1.b', false],
  ['divs-diagnostics/divs_2.b', false],
  ['infix-reuse-division-reports-invalid-operands/reuse_1.b', false],
  ['infix-reuse-division-reports-invalid-operands/reuse_2.b', false],
  ['infix-reuse-division-reports-invalid-operands/reuse_3.b', false],
  ['integer-limits/numbers_1.b', false],
  ['integer-limits/numbers_2.b', true],
  ['fmts-invalid-mask/fmts_1.b', false],
  ['char-byte-range-diagnostics/char_3.b', false],
  ['iconv-diagnostics/date_1.b', false],
  ['iconv-diagnostics/date_2.b', false],
  ['iconv-diagnostics/date_3.b', false],
  ['iconv-diagnostics/date_4.b', false],
  ['iconv-diagnostics/date_5.b', false],
  ['iconv-diagnostics/date_6.b', false],
  ['iconv-diagnostics/date_7.b', false],
  ['iconv-diagnostics/date_8.b', false],
  ['iconv-diagnostics/date_9.b', false],
  ['iconv-diagnostics/date_10.b', false],
  // A pair that is not hex makes a byte too, as in TAFC
  // (tests/tafc/conversion-hex-input.b).
  ['iconv-diagnostics/date_11.b', false],
  // A 00 pair is byte 0, as in TAFC.
  ['iconv-diagnostics/date_12.b', false],
  // jbcc's own result: TAFC gives 32767.
  ['iconv-diagnostics/date_13.b', false],
  ['oconv-diagnostics/date_1.b', false],
  ['oconv-diagnostics/date_2.b', false],
  ['oconv-diagnostics/date_3.b', false],
  ['oconv-diagnostics/date_4.b', false],
  ['oconv-diagnostics/date_5.b', false],
  ['oconv-diagnostics/date_6.b', false],
  ['catalogue-diagnostics/chars-range.b', false],
  ['sum-overflow.b', false],
  ['eqs-reuse-array.b', false],
  ['infix-reuse-requires-scalar.b', false],
  ['les-reuse-array.b', false],
  ['splice-reuse-array.b', false],
  ['bitxor-diagnostics/bitxor_1.b', false],
  ['bitxor-diagnostics/bitxor_2.b', false],
  ['delimited-bracket-assignment-diagnostics/fields_1.b', false],
  ['divs.b', false],
  ['infix-division-reuse.b', false],
];

for (const [name, warns] of TAFC_OBSERVED) {
  test.concurrent(`test_element_operations_follow_tafc[${name}]`, async () => {
    const source = path.join(PROGRAMS, name);
    const result = await compiler().run_native(source);
    expect(result.returncode, result.stderrText).toBe(0);
    expectBytes(result.stdout, readFileSync(source.replace(/\.b$/, '.stdout')));
    if (warns) {
      expect(contains(result.stderr, 'warning')).toBe(true);
    } else {
      expectBytes(result.stderr, '');
    }
  });
}
