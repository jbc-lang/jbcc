// A port of tests/test_routines.py: programs linked with external
// subroutines and functions, and the build modes (--exe, --run).
import { expect, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { CLI, ROOT, runOrThrow, nativeCompiler, expectedBytes, expectedText, jbcc, run, type Run } from './support.ts';

const R = (...parts: string[]) => path.join(ROOT, 'tests/routines', ...parts);

/** shlex.quote */
function shlex_quote(text: string): string {
  if (text === '') return "''";
  if (/^[\w@%+=:,./-]+$/.test(text)) return text;
  return `'${text.replace(/'/g, `'"'"'`)}'`;
}

/** shlex.split (POSIX mode, no comments). */
function shlex_split(text: string): string[] {
  const words: string[] = [];
  let word = '';
  let inWord = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (/\s/.test(ch)) {
      if (inWord) words.push(word);
      word = '';
      inWord = false;
    } else if (ch === "'") {
      inWord = true;
      const end = text.indexOf("'", i + 1);
      if (end < 0) throw new Error('ValueError: No closing quotation');
      word += text.slice(i + 1, end);
      i = end;
    } else if (ch === '"') {
      inWord = true;
      i++;
      for (; i < text.length && text[i] !== '"'; i++) {
        if (text[i] === '\\' && i + 1 < text.length && '\\"$`\n'.includes(text[i + 1]!)) i++;
        word += text[i];
      }
      if (i >= text.length) throw new Error('ValueError: No closing quotation');
    } else if (ch === '\\') {
      inWord = true;
      if (i + 1 >= text.length) throw new Error('ValueError: No escaped character');
      word += text[++i];
    } else {
      inWord = true;
      word += ch;
    }
  }
  if (inWord) words.push(word);
  return words;
}

function expectRun(result: Run, code: number, stdout: Buffer, stderr: Buffer): void {
  expect([result.status, result.stdoutText, result.stderrText]).toEqual([
    code,
    stdout.toString('utf8'),
    stderr.toString('utf8'),
  ]);
  expect(result.stdout.equals(stdout)).toBe(true);
  expect(result.stderr.equals(stderr)).toBe(true);
}

const EMPTY = Buffer.alloc(0);

test.concurrent('test_logical_function_calls', async () => {
  const c = nativeCompiler();
  let main = R('logical-calls/main.b');
  const fn = R('logical-calls/bump.b');
  let result = await c.compileAndRun([main, fn]);
  expect(result.status, result.stderrText).toBe(0);
  expect(result.stdout.equals(expectedBytes('logical-function-calls.stdout'))).toBe(true);
  main = R('logical-calls/unassigned.b');
  result = await jbcc(['--reject-unassigned-reads', main, fn, '-o', c.cFile]);
  expect(result.status).not.toBe(0);
  expect(result.stderrText).toContain(expectedText('logical-function-calls.stderr', { main }));
});

test.concurrent('test_conditional_expression_calls', async () => {
  const c = nativeCompiler();
  let main = R('conditional-calls/main.b');
  const fn = R('conditional-calls/bump.b');
  let result = await c.compileAndRun([main, fn]);
  expectRun(result, 0, expectedBytes('conditional-expression-calls.stdout'), EMPTY);

  main = R('conditional-calls/unassigned.b');
  result = await jbcc(['--reject-unassigned-reads', main, fn, '-o', c.cFile]);
  expect(result.status).not.toBe(0);
  expect(result.stderrText).toContain(expectedText('conditional-expression-calls.stderr', { main }));
});

for (const [id, case_number, ending, status] of [
  ['case-1', 1, '', 0],
  ['stop', 2, 'STOP', 0],
  ['exit-7', 3, 'EXIT(7)', 7],
  ['abort', 4, 'ABORT', 0],
  ['debug', 5, 'DEBUG', 1],
] as const) {
  test.concurrent(`test_callonexit_dispatches_linked_callbacks[${id}]`, async () => {
    const save = R('exit-callbacks/save.b');
    const show = R('exit-callbacks/show.b');
    const wrong = R('exit-callbacks/wrong.b');
    const source = R('callonexit-dispatches-linked-callbacks', `exit_${case_number}.b`);
    const result = await nativeCompiler().compileAndRun([source, save, show, wrong]);
    expect(result.status, result.stderrText).toBe(status);
    expect(result.stdout.equals(expectedBytes('callonexit-dispatches-linked-callbacks.stdout'))).toBe(true);
    if (ending === 'DEBUG') {
      expect(result.stderr.includes(expectedBytes('callonexit-dispatches-linked-callbacks.stderr'))).toBe(true);
    } else {
      expect(result.stderrText).toBe('');
    }
  });
}

test.concurrent('test_external_subroutine', async () => {
  const result = await nativeCompiler().compileAndRun([R('caller.b'), R('get.status.b')]);
  expect(result.status, result.stderrText).toBe(0);
  expect(result.stdout.equals(expectedBytes('external-subroutine.stdout'))).toBe(true);
});

test.concurrent('test_bang_subroutine_names', async () => {
  const main = R('bang-subroutine-names/main.b');
  const plain = R('bang-subroutine-names/plain.b');
  const bang = R('bang-subroutine-names/bang.b');
  const result = await nativeCompiler().compileAndRun([main, plain, bang]);
  expect(result.status, result.stderrText).toBe(0);
  expect(result.stdout.equals(expectedBytes('bang-subroutine-names.stdout'))).toBe(true);
  expect(result.stderrText).toBe('');
});

test.concurrent('test_call_aliases_and_expression_arguments', async () => {
  const caller = R('call-aliases-and-expression-arguments/caller.b');
  const callee = R('call-aliases-and-expression-arguments/callee.b');
  const result = await nativeCompiler().compileAndRun([callee, caller]);
  expect(result.status, result.stderrText).toBe(0);
  expect(result.stdout.equals(expectedBytes('call-aliases-and-expression-arguments.stdout'))).toBe(true);
});

test.concurrent('test_indirect_call', async () => {
  const main = R('indirect-call/main.b');
  const work = R('indirect-call/work.b');
  const swtch = R('indirect-call/switch.b');
  const done = R('indirect-call/done.b');
  const result = await nativeCompiler().compileAndRun([main, work, swtch, done]);
  expect(result.status, result.stderrText).toBe(0);
  expect(result.stdout.equals(expectedBytes('indirect-call.stdout'))).toBe(true);
  expect(result.stderrText).toBe('');
});

test.concurrent('test_empty_actual_uses_local_storage_for_mat_formal', async () => {
  const main = R('empty-actual-uses-local-storage-for-mat-formal/main.b');
  const load = R('empty-actual-uses-local-storage-for-mat-formal/load.b');
  const scalar = R('empty-actual-uses-local-storage-for-mat-formal/scalar.b');
  const result = await nativeCompiler().compileAndRun([main, load, scalar]);
  expectRun(result, 0, expectedBytes('empty-actual-uses-local-storage-for-mat-formal.stdout'), EMPTY);
});

test.concurrent('test_empty_mat_actual_requires_dimension_before_use', async () => {
  const main = R('empty-mat-actual-requires-dimension-before-use/main.b');
  const load = R('empty-mat-actual-requires-dimension-before-use/load.b');
  const result = await nativeCompiler().compileAndRun([main, load]);
  expectRun(
    result,
    1,
    EMPTY,
    Buffer.from(expectedText('empty-mat-actual-requires-dimension-before-use.stderr', { load })),
  );
});

test.concurrent('test_callc_subroutine_exists_checks_linked_subroutines', async () => {
  const c = nativeCompiler();
  let main = R('callc-subroutine-exists-checks-linked-subroutines/main.b');
  const subroutine = R('callc-subroutine-exists-checks-linked-subroutines/worker.b');
  const fn = R('callc-subroutine-exists-checks-linked-subroutines/compute.b');
  let result = await c.compileAndRun([main, subroutine, fn]);
  expectRun(result, 0, expectedBytes('callc-subroutine-exists-checks-linked-subroutines.stdout'), EMPTY);

  main = R('callc-subroutine-exists-checks-linked-subroutines/main-variant-2.b');
  result = await c.compileAndRun(main);
  expectRun(result, 0, expectedBytes('callc-subroutine-exists-checks-linked-subroutines_2.stdout'), EMPTY);
});

for (const [id, case_number, args, marker, message_fixture] of [
  ['worker', 1, "'WORKER'", ')', 'callc-subroutine-exists-requires-two-arguments.stderr'],
  ['worker-info-0', 2, "'WORKER', Info, 0", ', 0', 'callc-subroutine-exists-requires-two-arguments_2.stderr'],
] as const) {
  test.concurrent(`test_callc_subroutine_exists_requires_two_arguments[${id}]`, async () => {
    const message = expectedText(message_fixture);
    const statement = `CRT CALLC JBASESubroutineExist(${args})`;
    const source = R('callc-subroutine-exists-requires-two-arguments', `main_${case_number}.b`);
    const result = await jbcc([source, '-o', nativeCompiler().cFile]);
    expect(result.status).not.toBe(0);
    expect(result.stderrText).toContain(
      expectedText('callc-subroutine-exists-requires-two-arguments_3.stderr', {
        source,
        value_2: statement.lastIndexOf(marker) + 1,
        message,
      }),
    );
  });
}

test.concurrent('test_call_expands_equates_in_arguments_and_indirect_targets', async () => {
  const main = R('call-expands-equates-in-arguments-and-indirect-targets/main.b');
  const direct = R('call-expands-equates-in-arguments-and-indirect-targets/direct.b');
  const prefixed = R('call-expands-equates-in-arguments-and-indirect-targets/prefixed.b');
  const result = await nativeCompiler().compileAndRun([main, direct, prefixed]);
  expectRun(result, 0, expectedBytes('call-expands-equates-in-arguments-and-indirect-targets.stdout'), EMPTY);
});

test.concurrent('test_quoted_and_punctuated_direct_routine_names', async () => {
  const main = R('quoted-and-punctuated-direct-routine-names/main.b');
  const star = R('quoted-and-punctuated-direct-routine-names/star.b');
  const dashed = R('quoted-and-punctuated-direct-routine-names/dashed.b');
  const quoted_header = R('quoted-and-punctuated-direct-routine-names/quoted.b');
  const result = await nativeCompiler().compileAndRun([main, star, dashed, quoted_header]);
  expectRun(result, 0, expectedBytes('quoted-and-punctuated-direct-routine-names.stdout'), EMPTY);
});

test.concurrent('test_quoted_direct_target_preserves_whitespace_and_punctuation', async () => {
  const c = nativeCompiler();
  let main = R('quoted-direct-target-preserves-whitespace-and-punctuation/main.b');
  let result = await jbcc([main, '-o', c.cFile]);
  expect(result.status).toBe(1);
  expect(result.stderrText).toBe(
    expectedText('quoted-direct-target-preserves-whitespace-and-punctuation.stderr', { main }),
  );

  main = R('quoted-direct-target-preserves-whitespace-and-punctuation/main-variant-2.b');
  result = await jbcc([main, '-o', c.cFile]);
  expect(result.status).toBe(1);
  expect(result.stderrText).toBe(
    expectedText('quoted-direct-target-preserves-whitespace-and-punctuation_2.stderr', { main }),
  );
});

test.concurrent('test_indirect_call_diagnostics', async () => {
  const c = nativeCompiler();
  const fixtures = R('indirect-call-diagnostics');
  const sub = path.join(fixtures, 'update.b');
  const cases: [string, string, string[], string][] = [
    ['main_1.b', 'MISSING', [], expectedText('indirect-call-diagnostics.stderr')],
    ['main_2.b', 'update', [sub], expectedText('indirect-call-diagnostics.stderr')],
    ['main_3.b', 'UPDATE', [sub], expectedText('indirect-call-diagnostics_2.stderr')],
    ['main_4.b', 'UPDATE', [sub], expectedText('indirect-call-diagnostics_2.stderr')],
  ];
  for (const [fixture_name, name, units, message] of cases) {
    const main = path.join(fixtures, fixture_name);
    const result = await c.compileAndRun([main, ...units]);
    expect(result.status, fixture_name).not.toBe(0);
    expect(result.stdoutText, fixture_name).toBe('');
    const wanted = expectedText('indirect-call-diagnostics_3.stderr', { main, message, value_3: name });
    expect(result.stderr.includes(Buffer.from(wanted)), `${fixture_name}: ${result.stderrText}`).toBe(true);
  }
});

test.concurrent('test_indirect_call_through_matrix_element', async () => {
  const main = R('indirect-call-through-matrix-element/main.b');
  const add = R('indirect-call-through-matrix-element/add.b');
  const report = R('indirect-call-through-matrix-element/report.b');
  const change = R('indirect-call-through-matrix-element/change.b');
  const result = await nativeCompiler().compileAndRun([main, add, report, change]);
  expectRun(result, 0, expectedBytes('indirect-call-through-matrix-element.stdout'), EMPTY);
});

for (const [id, fixture_name, message_fixture] of [
  ['main-1', 'main_1.b', 'indirect-matrix-call-uses-normal-matrix-diagnostics.stderr'],
  ['main-2', 'main_2.b', 'indirect-matrix-call-uses-normal-matrix-diagnostics_2.stderr'],
] as const) {
  test.concurrent(`test_indirect_matrix_call_uses_normal_matrix_diagnostics[${id}]`, async () => {
    const message = expectedText(message_fixture);
    const source = R('indirect-matrix-call-uses-normal-matrix-diagnostics', fixture_name);
    const result = await nativeCompiler().compileAndRun(source);
    // A subscript out of range stops as TAFC PB201214 does, with status 99
    // and ARRAY_SUBS on stdout (tests/tafc/runtime-errors*.b).
    const out_of_range = result.stdout.subarray(0, 27).equals(Buffer.from(' ** Error [ ARRAY_SUBS ] **'));
    expect([result.status, out_of_range || result.stdout.length === 0]).toEqual([out_of_range ? 99 : 1, true]);
    const wanted = expectedText('indirect-matrix-call-uses-normal-matrix-diagnostics_3.stderr', { source, message });
    expect(result.stderr.includes(Buffer.from(wanted)), result.stderrText).toBe(true);
  });
}

test.concurrent('test_multiline_call', async () => {
  const caller = R('multiline-call/caller.b');
  const callee = R('multiline-call/callee.b');
  const result = await nativeCompiler().compileAndRun([caller, callee]);
  expect(result.status, result.stderrText).toBe(0);
  expect(result.stdout.equals(expectedBytes('multiline-call.stdout'))).toBe(true);
});

test.concurrent('test_external_function', async () => {
  const binary = path.join(nativeCompiler().directory, 'program');
  await runOrThrow([...CLI, '--exe', R('function.caller.b'), R('DOUBLE.IT'), '-o', binary]);
  expect((await runOrThrow([binary])).stdout.equals(expectedBytes('external-function.stdout'))).toBe(true);
});

test.concurrent('test_deffun_call_as_statement_discards_return_and_updates_argument', async () => {
  const main = R('deffun-call-as-statement-discards-return-and-updates-argument/main.b');
  const fn = R('deffun-call-as-statement-discards-return-and-updates-argument/function.b');
  const result = await nativeCompiler().compileAndRun([main, fn]);
  expectRun(result, 0, expectedBytes('deffun-call-as-statement-discards-return-and-updates-argument.stdout'), EMPTY);
});

test.concurrent('test_function_arguments_and_returns', async () => {
  const main = R('function-arguments-and-returns/main.b');
  const inc = R('function-arguments-and-returns/INC');
  const empty = R('function-arguments-and-returns/EMPTY');
  const result = await nativeCompiler().compileAndRun([empty, inc, main]);
  expect(result.status, result.stderrText).toBe(0);
  expect(result.stdout.equals(expectedBytes('function-arguments-and-returns.stdout'))).toBe(true);
});

test.concurrent('test_matrix_parameters', async () => {
  const main = R('matrix-parameters/main.b');
  const sub = R('matrix-parameters/relay.b');
  const func = R('matrix-parameters/edit.b');
  const result = await nativeCompiler().compileAndRun([main, sub, func]);
  expect(result.status, result.stderrText).toBe(0);
  expect(result.stdout.equals(expectedBytes('matrix-parameters.stdout'))).toBe(true);
});

test.concurrent('test_matrix_parameter_diagnostics', async () => {
  const c = nativeCompiler();
  for (const case_number of [1, 2]) {
    const main = R('matrix-parameter-diagnostics', `main_${case_number}.b`);
    const sub = R('matrix-parameter-diagnostics', `sub_${case_number}.b`);
    const result = await jbcc([main, sub, '-o', c.cFile]);
    expect(result.status).not.toBe(0);
    expect(result.stderrText).toContain(expectedText('matrix-parameter-diagnostics.stderr', { main }));
  }
  const main = R('matrix-parameter-diagnostics/main-variant-2.b');
  // DIM of a MAT parameter keeps the caller's matrix, as in TAFC
  // (tests/tafc/mat-param-dim.b).
  let sub = R('matrix-parameter-diagnostics/sub-variant-2_1.b');
  let result = await c.compileAndRun([main, sub]);
  expectRun(result, 0, EMPTY, EMPTY);
  for (const [fixture_name, message] of [
    ['sub-variant-2_2.b', expectedText('matrix-parameter-diagnostics_4.stderr')],
    ['sub-variant-2_3.b', expectedText('matrix-parameter-diagnostics_5.stderr')],
  ] as const) {
    sub = R('matrix-parameter-diagnostics', fixture_name);
    result = await c.compileAndRun([main, sub]);
    expect(result.status).not.toBe(0);
    const wanted = expectedText('matrix-parameter-diagnostics_2.stderr', { sub });
    expect(result.stderr.includes(Buffer.from(wanted)), result.stderrText).toBe(true);
    expect(result.stderr.includes(Buffer.from(message)), result.stderrText).toBe(true);
  }
});

for (const n of [1, 2, 3, 4]) {
  const fixture_name = `main_${n}.b`;
  const message_fixture = n === 1 ? 'function-diagnostics.stderr' : `function-diagnostics_${n}.stderr`;
  test.concurrent(`test_function_diagnostics[main-${n}]`, async () => {
    const definition = R('DOUBLE.IT');
    const message = expectedText(message_fixture);
    const main = R('function-diagnostics', fixture_name);
    const result = await jbcc([main, definition, '-o', nativeCompiler().cFile]);
    expect(result.status).not.toBe(0);
    expect(result.stderrText).toContain(main + message);
  });
}

const BAD_ROUTINE_REFERENCES: [number, number][] = [
  [1, 1],
  [2, 2],
  [3, 3],
  [4, 4],
  [5, 5],
  [6, 6],
  [7, 7],
  [8, 8],
  [9, 9],
  [10, 10],
  [11, 11],
  [12, 12],
  [13, 13],
  [14, 9],
  [15, 14],
  [16, 5],
  [17, 15],
  [18, 16],
];

for (const [n, m] of BAD_ROUTINE_REFERENCES) {
  const fixture_name = `main_${n}.b`;
  const message_fixture = m === 1 ? 'bad-routine-references.stderr' : `bad-routine-references_${m}.stderr`;
  test.concurrent(`test_bad_routine_references[main-${n}]`, async () => {
    const sub = R('bad-routine-references/sub.b');
    const message = expectedText(message_fixture);
    const main = R('bad-routine-references', fixture_name);
    const result = await jbcc([main, sub, '-o', nativeCompiler().cFile]);
    expect(result.status).not.toBe(0);
    expect(result.stderrText).toContain(message);
  });
}

test.concurrent('test_multi_unit_program_requires_package_aware_linkage', async () => {
  const main = path.join(ROOT, 'tests/snippets/package-directives.b');
  const routine = R('show-parasentence.b');
  const result = await jbcc([main, routine, '-o', nativeCompiler().cFile]);
  expect([result.status, result.stderrText]).toEqual([
    1,
    expectedText('multi-unit-program-requires-package-aware-linkage.stderr', { main }),
  ]);
});

for (const program of ['quine', 'quine2']) {
  test.concurrent(`test_quine[${program}]`, async () => {
    const source = path.join(ROOT, 'tests/programs', `${program}.b`);
    const result = await nativeCompiler().compileAndRun(source);
    expect(result.status, result.stderrText).toBe(0);
    expect(result.stdout.equals(readFileSync(source))).toBe(true);
  });
}

test.concurrent('test_seqx_resolves_as_external_function', async () => {
  const source = R('seqx-resolves-as-external-function/main.b');
  const fn = R('seqx-resolves-as-external-function/seqx.b');
  const result = await nativeCompiler().compileAndRun([source, fn]);
  expectRun(result, 0, expectedBytes('seqx-resolves-as-external-function.stdout'), EMPTY);
});

test.concurrent('test_executable_mode', async () => {
  const c = nativeCompiler();
  const binary = path.join(c.directory, 'output with spaces');
  const cmd = [...CLI, '--exe', path.join(ROOT, 'tests/snippets/coercion.b'), '-o', binary];
  const env: Record<string, string> = { ...(process.env as Record<string, string>) };
  delete env.CC;
  delete env.CC_FLAGS;
  await runOrThrow(cmd, { env });
  const expected = readFileSync(binary);
  expect(
    (await runOrThrow([binary])).stdout.equals(readFileSync(path.join(ROOT, 'tests/snippets/coercion.stdout'))),
  ).toBe(true);

  // The Python ran a Python wrapper with sys.executable; this one runs a
  // JavaScript wrapper with bun.
  const wrapper = path.join(c.directory, 'check flags.js');
  writeFileSync(
    wrapper,
    "if (!process.argv.includes('--argument with spaces')) throw new Error('AssertionError');\nprocess.exit(42);\n",
  );
  env.CC = shlex_quote(process.execPath) + ' ' + shlex_quote(wrapper);
  env.CC_FLAGS = "'--argument with spaces'";
  const result = await run([...CLI, '--run', '-v', ...cmd.slice(CLI.length + 1)], { env });
  expect(result.status).not.toBe(0);
  const lines = result.stderrText.split(/\r\n|\r|\n/);
  if (lines.at(-1) === '') lines.pop();
  expect(lines.length, result.stderrText).toBe(2);
  const [command, diagnostic] = lines as [string, string];
  const args = shlex_split(command);
  expect(args.slice(0, 2)).toEqual([process.execPath, wrapper]);
  expect(args).toContain('--argument with spaces');
  expect(diagnostic).toContain(expectedText('executable-mode.stderr'));
  expect(result.stdoutText).toBe('');
  expect(readFileSync(binary).equals(expected)).toBe(true);
});

for (const [keep_output, verbose] of [
  [true, false],
  [true, true],
  [false, true],
] as const) {
  test.concurrent(`test_run_mode[${keep_output ? 'True' : 'False'}-${verbose ? 'True' : 'False'}]`, async () => {
    const c = nativeCompiler();
    const root = R('exit-status');
    // pytest's tmp_path is a real path, as the CLI's cwd is.
    const binary = path.join(realpathSync(c.directory), 'output with spaces');
    const flags = verbose ? ['-v'] : [];
    const output = keep_output ? ['-o', path.basename(binary)] : [];
    const env = { ...(process.env as Record<string, string>), CC: 'cc', CC_FLAGS: '', TMPDIR: c.directory };
    const result = await run(
      [...CLI, '--run', ...flags, ...output, path.join(root, 'main.b'), path.join(root, 'finish.b')],
      { cwd: c.directory, env, timeout: 10 },
    );
    expect(result.status, result.stderrText).toBe(23);
    expect(result.stdout.equals(expectedBytes('exit-status-from-subroutine.stdout'))).toBe(true);
    if (keep_output) {
      expect(existsSync(binary) && statSync(binary).isFile()).toBe(true);
    } else {
      expect(readdirSync(c.directory)).toEqual([]);
    }
    if (verbose) {
      const lines = result.stderrText.split(/\r\n|\r|\n/);
      if (lines.at(-1) === '') lines.pop();
      expect(lines.length, result.stderrText).toBe(2);
      const [compile_line, run_line] = lines as [string, string];
      expect(shlex_split(compile_line).slice(0, 2)).toEqual(['cc', '-std=c99']);
      const words = shlex_split(run_line);
      expect(words.length).toBe(1);
      const executable = words[0]!;
      if (keep_output) {
        expect(executable).toBe(binary);
      } else {
        expect(path.dirname(path.dirname(executable))).toBe(c.directory);
      }
    } else {
      expect(result.stderrText).toBe('');
    }
  });
}

test.concurrent('test_executable_mode_links_math_with_exit_callbacks', async () => {
  const work = nativeCompiler().directory;
  const source = path.join(ROOT, 'tests/programs/executable-math-and-exit.b');
  // A JavaScript port of tests/io/check-math-link.py: a C compiler that
  // insists on -lm and then runs cc.
  const wrapper = path.join(work, 'check-math-link.js');
  writeFileSync(
    wrapper,
    [
      'const args = process.argv.slice(2);',
      "if (!args.includes('-lm')) throw new Error('AssertionError: ' + JSON.stringify(args));",
      "const child = require('node:child_process').spawnSync('cc', args, { stdio: 'inherit' });",
      'process.exit(child.status ?? 1);',
      '',
    ].join('\n'),
  );
  const binary = path.join(work, 'program');
  const cc = shlex_quote(process.execPath) + ' ' + shlex_quote(wrapper);
  const env = { ...(process.env as Record<string, string>), CC: cc, CC_FLAGS: '-Wall -Wextra -Werror -pedantic' };
  await runOrThrow([...CLI, '--exe', source, '-o', binary], { env });
  const result = await runOrThrow([binary], { timeout: 5 });
  expect(result.stdout.equals(expectedBytes('executable-mode-links-math-with-exit-callbacks.stdout'))).toBe(true);
  expect(result.stderrText).toBe('');
});

test.concurrent('test_common_scalar_dimensioned_in_routines', async () => {
  const c = nativeCompiler();
  const fixture = R('common-scalar-dimensioned');
  const fill = path.join(fixture, 'fill.linked.b');
  let result = await c.compileAndRun([path.join(fixture, 'main.b'), fill, path.join(fixture, 'show.linked.b')]);
  expectRun(result, 0, expectedBytes('common-scalar-dimensioned-in-routines.stdout'), EMPTY);

  // Another DIM keeps the COMMON matrix's first dimensions, as in TAFC.
  const resize = path.join(fixture, 'resize.linked.b');
  result = await c.compileAndRun([path.join(fixture, 'resize.b'), fill, resize]);
  expectRun(result, 0, EMPTY, EMPTY);
});
