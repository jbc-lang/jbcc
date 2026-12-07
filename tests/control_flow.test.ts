// Control flow: the example programs, STOP and ABORT, loops, FOR, jumps and
// RETURN TO, CLEAR, COMMON, DIM and matrices, and the definite-assignment
// checks along these paths. The pytest twin is tests/test_control_flow.py.
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import {
  CLI,
  ROOT,
  type Run,
  expectRunMatches,
  expectUnassignedWarning,
  runOrThrow,
  nativeCompiler,
  expectedBytes,
  expectedText,
  expectRun,
  jbcc,
  latin1,
  run,
  withEnv,
} from './support.ts';

// Clang compiles take longer than Bun's 5 s default when every core is busy.
setDefaultTimeout(60_000);

// ------------------------------------------------------------- helpers

/** Expect the bytes to hold needle. */
function expectBytesIn(haystack: Buffer, needle: string): void {
  expect(haystack.includes(Buffer.from(needle)), `${JSON.stringify(needle)} not in\n${haystack.toString('utf8')}`).toBe(
    true,
  );
}

/** The lines of text, split at every line break Unicode knows (\n, \r\n,
 * \r, \v, \f, \x1c-\x1e, U+0085, U+2028, U+2029), without them. */
function textLines(text: string): string[] {
  const lines = text.split(/\r\n|[\n\r\v\f\x1c\x1d\x1e\x85\u2028\u2029]/);
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/** The stdout of a command that must succeed. */
async function stdoutOf(command: readonly string[]): Promise<Buffer> {
  return (await runOrThrow(command)).stdout;
}

/** Run executable with its own argv (argv[0] included). */
async function runAs(executable: string, argv: readonly string[]): Promise<Run> {
  const child = Bun.spawn([executable, ...argv.slice(1)], {
    argv0: argv[0],
    stdout: 'pipe',
    stderr: 'pipe',
    stdin: 'ignore',
  });
  const [stdout, stderr] = await Promise.all([
    new Response(child.stdout).arrayBuffer(),
    new Response(child.stderr).arrayBuffer(),
  ]);
  const status = await child.exited;
  const out = Buffer.from(stdout);
  const err = Buffer.from(stderr);
  return {
    status,
    stdout: out,
    stderr: err,
    stdoutText: out.toString('utf8'),
    stderrText: err.toString('utf8'),
  };
}

const STRICT_ENV = (): Record<string, string> => withEnv({ CC_FLAGS: '-Wall -Wextra -Werror -pedantic' });

const P = (...parts: string[]): string => path.join(ROOT, ...parts);

// --------------------------------------------------------------- tests

test.concurrent('MATBUILD diagnostics', async () => {
  const c = nativeCompiler();
  let source = P('tests/programs/matbuild-missing-array.b');
  const build = await jbcc([source, '-o', c.cFile]);
  expect(build.status).not.toBe(0);
  expect(build.stderrText).toContain(expectedText('matbuild-diagnostics.stderr', { source }));
  for (const [fixtureName, message] of [
    ['matbuild_2.b', expectedText('matbuild-diagnostics_3.stderr')],
    ['matbuild_3.b', expectedText('matbuild-diagnostics_4.stderr')],
  ] as const) {
    source = P('tests/routines/matbuild-diagnostics', fixtureName);
    const result = await c.compileAndRun(source);
    expect(result.status).not.toBe(0);
    expectBytesIn(result.stderr, expectedText('matbuild-diagnostics_5.stderr', { source, message }));
  }
});

test.concurrent('MATPARSE diagnostics', async () => {
  const c = nativeCompiler();
  let source = P('tests/programs/matparse-missing-array.b');
  const build = await jbcc([source, '-o', c.cFile]);
  expect(build.status).not.toBe(0);
  expect(build.stderrText).toContain(expectedText('matparse-diagnostics.stderr', { source }));
  for (const [fixtureName, message] of [
    ['matparse_1.b', expectedText('matparse-diagnostics_2.stderr')],
    ['matparse_2.b', expectedText('matparse-diagnostics_3.stderr')],
  ] as const) {
    source = P('tests/routines/matparse-diagnostics', fixtureName);
    const result = await c.compileAndRun(source);
    expect(result.status).not.toBe(0);
    expectBytesIn(result.stderr, expectedText('matparse-diagnostics_4.stderr', { source, message }));
  }
});

describe('example program', () => {
  for (const program of ['fibonacci', 'factorial', 'rule110', 'fizzbuzz', 'sieve', 'hanoi', 'polish-calc', 'maze']) {
    test.concurrent(program, async () => {
      const source = P('tests/programs', `${program}.b`);
      const result = await nativeCompiler().compileAndRun(source);
      expectRun(result, 0, expectedBytes(`${program}.stdout`), '');
    });
  }
});

describe('polish calc takes its expression from the command line', () => {
  for (const [args, code, expected] of [
    [['3', '4', '+', '2', 'x'], 0, '3 4 + 2 x = 14\n'],
    [['3 4 + 2 *'], 0, '3 4 + 2 * = 14\n'],
    [['2', '10', '^', '1', '-'], 0, '2 10 ^ 1 - = 1023\n'],
    [['5', 'dup', 'x', 'neg'], 0, '5 dup x neg = -25\n'],
    [['1', '2', 'swap', '-'], 0, '1 2 swap - = 1\n'],
    [['1.5', '2.25', '+'], 0, '1.5 2.25 + = 3.75\n'],
    [['1', '0', '/'], 1, '1 0 /: division by zero\n'],
    [['1', '+'], 1, '1 +: + needs 2 numbers, the stack has 1\n'],
    [['1', '2'], 1, '1 2: 2 numbers left on the stack: 1 2\n'],
    [['1', 'foo'], 1, '1 foo: unknown token foo\n'],
  ] as const) {
    test.concurrent(`${args.join(' ')}`, async () => {
      const source = P('tests/programs/polish-calc.b');
      const result = await nativeCompiler().compileAndRun(source, { args });
      expectRun(result, code, expected, '');
    });
  }
});

test.concurrent('run passes the arguments after double dash to the program', async () => {
  // Everything after the first -- goes to the program, a later -- too.
  const c = nativeCompiler();
  const source = P('tests/programs/polish-calc.b');
  for (const [args, expected] of [
    [
      ['6', '7', 'x'],
      [0, '6 7 x = 42\n'],
    ],
    [[], [0, '1 2 + = 3\n']],
    [
      ['1', '--'],
      [1, '1 --: unknown token --\n'],
    ],
  ] as const) {
    const result = await run([...CLI, '--run', source, '--', ...args], { cwd: c.directory, timeout: 30 });
    expect([result.status, latin1(result.stdout)], result.stderrText).toEqual([expected[0], latin1(expected[1])]);
  }
});

test.concurrent('arguments after double dash need run', async () => {
  const c = nativeCompiler();
  const source = P('tests/programs/polish-calc.b');
  const result = await jbcc([source, '-o', c.cFile, '--', '1']);
  expect(result.status).toBe(2);
  expect(result.stderrText).toContain('arguments after -- need --run');
  expect(existsSync(c.cFile)).toBe(false);
});

const MAZE_5_BY_3_SEED_42 = `\
+  +--+--+--+--+
|     |        |
+--+  +  +--+  +
|     |     |  |
+  +--+--+  +  +
|           |  |
+--+--+--+--+  +
`;

describe('maze takes size and seed from the command line', () => {
  for (const [args, code, expected] of [
    [['5', '3', '42'], 0, MAZE_5_BY_3_SEED_42],
    [['1', '1'], 0, '+  +\n|  |\n+  +\n'],
    [['0'], 1, 'usage: maze [width [height [seed]]]\n'],
  ] as const) {
    test.concurrent(`${args.join(' ')}`, async () => {
      const source = P('tests/programs/maze.b');
      const result = await nativeCompiler().compileAndRun(source, { args });
      expectRun(result, code, expected, '');
    });
  }
});

describe('example program with input', () => {
  for (const program of ['map-coloring']) {
    test.concurrent(program, async () => {
      // A program in its own folder, with NAME.input as standard input and
      // NAME.output as the exact expected standard output.
      const folder = P('tests/programs', program);
      const result = await nativeCompiler().compileAndRun(path.join(folder, `${program}.b`), {
        stdin: readFileSync(path.join(folder, `${program}.input`)),
      });
      expectRun(result, 0, readFileSync(path.join(folder, `${program}.output`)), '');
    });
  }
});

test.concurrent('exit status from subroutine', async () => {
  const c = nativeCompiler();
  const main = P('tests/routines/exit-status/main.b');
  let sub = P('tests/routines/exit-status/finish.b');
  let result = await c.compileAndRun([main, sub]);
  expect(result.status, result.stderrText).toBe(23);
  expect(latin1(result.stdout)).toBe(latin1(expectedBytes('exit-status-from-subroutine.stdout')));
  // EXIT('bad') exits with 0 after a warning, as in TAFC PB201214.
  sub = P('tests/routines/exit-status/finish-invalid-value.b');
  result = await c.compileAndRun([main, sub]);
  expect(result.status, result.stderrText).toBe(0);
  expectBytesIn(result.stderr, 'warning: Non-numeric value -- ZERO USED');
});

test.concurrent('STOP and ABORT from main', async () => {
  // TAFC PB201214 (tests/tafc/group1-functions.b): STOP and ABORT end
  // with status 0; a message it knows prints on stdout and ends with its
  // number less 150, and any other is reported on stderr as not found.
  const c = nativeCompiler();
  for (const [fixtureName, status, stdout, stderr] of [
    ['main_1.b', 0, 'before\n', '!!! Error message cannot read file not found !!!\n'],
    ['main_2.b', 0, 'before\n', ''],
    ['main_3.b', 51, 'before\n ** Error [ 201 ] ** \nUnable to open file file\n', ''],
  ] as const) {
    const source = P('tests/programs/stop-and-abort-from-main', fixtureName);
    const result = await c.compileAndRun(source);
    expectRun(result, status, stdout, stderr);
  }
});

describe('STOP and ABORT from routine', () => {
  for (const [id, fixtureName, status, stdout, stderr] of [
    ['finish-1', 'finish_1.b', 51, ' ** Error [ 201 ] ** \nUnable to open file data\n', ''],
    ['finish-2', 'finish_2.b', 0, '', '!!! Error message missing not found !!!\n'],
  ] as const) {
    test.concurrent(id, async () => {
      const main = P('tests/routines/stop-and-abort/main.b');
      const sub = P('tests/programs/stop-and-abort-from-routine', fixtureName);
      const result = await nativeCompiler().compileAndRun([main, sub]);
      expectRun(result, status, stdout, stderr);
    });
  }
});

test.concurrent('STOP missing message argument', async () => {
  const c = nativeCompiler();
  const source = P('tests/programs/stop-missing-message-argument.b');
  const result = await jbcc([source, '-o', c.cFile]);
  expect(result.status).not.toBe(0);
  expect(result.stderrText).toContain(expectedText('stop-missing-message-argument.stderr', { source }));
});

test.concurrent('mismatched next counter', async () => {
  const c = nativeCompiler();
  const source = P('tests/programs/mismatched-next.b');
  const binary = path.join(c.directory, 'program');
  const build = await jbcc(['--exe', source, '-o', binary]);
  expect(build.status, build.stderrText).toBe(0);
  expect(textLines(build.stderrText)).toEqual([
    expectedText('mismatched-next-counter.stderr', { source }),
    expectedText('mismatched-next-counter_2.stderr', { source }),
  ]);
  const result = await run([binary], { timeout: 5 });
  expect(result.status, result.stderrText).toBe(0);
  expect(latin1(result.stdout)).toBe(latin1(expectedBytes('mismatched-next-counter.stdout')));
});

describe('loop exit control flow diagnostics', () => {
  for (const [id, caseNumber, keyword] of [
    ['exit', 1, 'EXIT'],
    ['break', 2, 'BREAK'],
  ] as const) {
    test.concurrent(id, async () => {
      const c = nativeCompiler();
      const binary = path.join(c.directory, 'program');
      let source = P('tests/programs/loop-exit-control-flow-diagnostics', `exit_${caseNumber}.b`);
      const result = await c.compileAndRun(source);
      expectUnassignedWarning(result, expectedText('loop-exit-control-flow-diagnostics.stderr', { source }));
      source = P('tests/programs/loop-exit-control-flow-diagnostics', `exit-variant-2_${caseNumber}.b`);
      const build = await jbcc(['--exe', source, '-o', binary]);
      expect(build.status, build.stderrText).toBe(0);
      expect(build.stderrText).toContain(
        expectedText('loop-exit-control-flow-diagnostics_2.stderr', { source, keyword }),
      );
      expect(latin1(await stdoutOf([binary]))).toBe(latin1(expectedBytes('loop-exit-control-flow-diagnostics.stdout')));
    });
  }
});

test.concurrent('scalar reads after loop check earlier iterations', async () => {
  const c = nativeCompiler();
  const source = P('tests/programs/loop-scalar-read.b');
  const binary = path.join(c.directory, 'loop');
  await runOrThrow([...CLI, '--exe', source, '-o', binary], { env: STRICT_ENV() });
  for (const [limit, expected] of [
    ['-1', [0, '', '']],
    ['0', [1, '', expectedText('scalar-reads-after-loop-check-earlier-iterations.stderr', { source })]],
    ['2', [0, expectedBytes('scalar-reads-after-loop-check-earlier-iterations.stdout'), '']],
    ['3', [0, expectedBytes('scalar-reads-after-loop-check-earlier-iterations_2.stdout'), '']],
  ] as const) {
    const result = await run([binary, limit], { timeout: 5 });
    expectRunMatches(result, expected as [number, Buffer | string, Buffer | string]);
  }
});

test.concurrent('continue outside loop', async () => {
  const c = nativeCompiler();
  const source = P('tests/programs/continue-outside-loop.b');
  const binary = path.join(c.directory, 'program');
  const build = await jbcc(['--exe', source, '-o', binary]);
  expect(build.status, build.stderrText).toBe(0);
  expect(build.stderrText).toContain(expectedText('continue-outside-loop.stderr', { source }));
  expect(latin1(await stdoutOf([binary]))).toBe(latin1(expectedBytes('continue-outside-loop.stdout')));
});

test.concurrent('stray end after final end warns', async () => {
  const c = nativeCompiler();
  const source = P('tests/programs/stray-end-after-final-end.b');
  const binary = path.join(c.directory, 'program');
  const build = await jbcc(['--exe', source, '-o', binary]);
  expect(build.status, build.stderrText).toBe(0);
  expect(build.stderrText).toContain(`${source}:6:1: warning: END after the final END ignored`);
  expect(latin1(await stdoutOf([binary]))).toBe('ran\n');
});

test.concurrent('text after final end is an error', async () => {
  const c = nativeCompiler();
  const source = P('tests/programs/text-after-final-end.b');
  const build = await jbcc([source, '-o', path.join(c.directory, 'program.c')]);
  expect(build.status).not.toBe(0);
  expect(build.stderrText).toContain(`${source}:3:1: unexpected text after final END`);
});

test.concurrent('loop control does not use the GOSUB callers loop', async () => {
  // The 201015.001 reference emits no jump for either statement here.
  const c = nativeCompiler();
  const source = P('tests/programs/gosub-loop-control.b');
  const binary = path.join(c.directory, 'program');
  const build = await jbcc(['--exe', source, '-o', binary]);
  expect(build.status, build.stderrText).toBe(0);
  expect(textLines(build.stderrText)).toEqual([
    expectedText('loop-control-does-not-use-the-gosub-callers-loop.stderr', { source }),
    expectedText('loop-control-does-not-use-the-gosub-callers-loop_2.stderr', { source }),
  ]);
  const result = await run([binary], { timeout: 5 });
  expectRun(result, 0, expectedBytes('loop-control-does-not-use-the-gosub-callers-loop.stdout'), '');
});

test.concurrent('conditional expression requires else', async () => {
  const c = nativeCompiler();
  const source = P('tests/programs/conditional-missing-else.b');
  const result = await jbcc([source, '-o', c.cFile]);
  expect(result.status).not.toBe(0);
  expect(result.stderrText).toContain(expectedText('conditional-expression-requires-else.stderr', { source }));
});

test.concurrent('CLEAR resets local storage and preserves shared slots', async () => {
  const main = P('tests/routines/clear-storage/main.b');
  const reset = P('tests/routines/clear-storage/reset.b');
  const result = await nativeCompiler().compileAndRun([main, reset]);
  expectRun(result, 0, expectedBytes('clear-resets-local-storage-and-preserves-shared-slots.stdout'), '');
});

test.concurrent('CLEAR requires a path that initializes the local', async () => {
  const c = nativeCompiler();
  const source = P('tests/programs/clear-unassigned-local.b');
  const result = await jbcc(['--reject-unassigned-reads', source, '-o', c.cFile]);
  expect(result.status).toBe(1);
  expect(result.stderrText).toBe(expectedText('clear-requires-a-path-that-initializes-the-local.stderr', { source }));
});

test.concurrent('increment and decrement expression values', async () => {
  const source = P('tests/programs/increment-and-decrement-expression-values/step.b');
  const routine = P('tests/programs/increment-and-decrement-expression-values/show-steps.b');
  const result = await nativeCompiler().compileAndRun([source, routine]);
  expectRun(result, 0, expectedBytes('increment-and-decrement-expression-values.stdout'), '');
});

test.concurrent('increment and decrement diagnostics', async () => {
  const c = nativeCompiler();
  for (const [fixtureName, message] of [
    ['step_1.b', expectedText('increment-and-decrement-diagnostics.stderr')],
    ['step_2.b', expectedText('increment-and-decrement-diagnostics_2.stderr')],
    ['step_3.b', expectedText('increment-and-decrement-diagnostics_3.stderr')],
    ['step_4.b', expectedText('increment-and-decrement-diagnostics_4.stderr')],
  ] as const) {
    const source = P('tests/programs/increment-and-decrement-diagnostics', fixtureName);
    const result = await jbcc(['--reject-unassigned-reads', source, '-o', c.cFile]);
    expect(result.status).not.toBe(0);
    expect(result.stderrText).toContain(
      expectedText('increment-and-decrement-diagnostics_5.stderr', { source, message }),
    );
  }

  const source = P('tests/programs/increment-and-decrement-diagnostics/step-variant-2.b');
  // Integers do not overflow: TAFC PB201214 computes past the 64-bit limit.
  const result = await c.compileAndRun(source);
  expect([result.status, latin1(result.stderr)]).toEqual([0, '']);
});

test.concurrent('spaced concatenating assignment requires initial value', async () => {
  const c = nativeCompiler();
  const source = P('tests/programs/spaced-concatenating-assignment-requires-initial-value.b');
  const result = await jbcc(['--reject-unassigned-reads', source, '-o', c.cFile]);
  expect(result.status).not.toBe(0);
  expect(result.stderrText).toContain(
    expectedText('spaced-concatenating-assignment-requires-initial-value.stderr', { source }),
  );
});

describe('compound assignment checks conditionally assigned target', () => {
  for (const [id, fixtureName, expectedFixture] of [
    ['compound-1', 'compound_1.b', 'compound-assignment-checks-conditionally-assigned-target.stdout'],
    ['compound-2', 'compound_2.b', 'compound-assignment-checks-conditionally-assigned-target_2.stdout'],
    ['compound-3', 'compound_3.b', 'compound-assignment-checks-conditionally-assigned-target_3.stdout'],
  ] as const) {
    test.concurrent(id, async () => {
      const c = nativeCompiler();
      const binary = path.join(c.directory, 'compound');
      const expected = expectedBytes(expectedFixture);
      const source = P('tests/programs/compound-assignment-checks-conditionally-assigned-target', fixtureName);
      await runOrThrow([...CLI, '--exe', source, '-o', binary], { env: STRICT_ENV() });
      const hit = await run([binary, 'hit'], { timeout: 5 });
      expectRun(hit, 0, expected, '');
      const miss = await run([binary, 'miss'], { timeout: 5 });
      expectUnassignedWarning(
        miss,
        expectedText('compound-assignment-checks-conditionally-assigned-target.stderr', { source }),
      );
    });
  }
});

test.concurrent('indexed jump selector', async () => {
  const c = nativeCompiler();
  const fn = P('tests/programs/indexed-jump-selector/pick.b');
  let source = P('tests/programs/indexed-jump-selector/dispatch.b');
  let result = await c.compileAndRun([source, fn]);
  expect(result.status, result.stderrText).toBe(0);
  expect(latin1(result.stdout)).toBe(latin1(expectedBytes('indexed-jump-selector.stdout')));
  // TAFC takes text as 0, out of range, and truncates a fraction
  // (tests/tafc/text-operands.b); ON GOTO out of range goes on at the
  // next statement with no message (tests/tafc/on-goto-range.b).
  for (const [fixtureName, stderr] of [
    ['dispatch-variant-2_1.b', ''],
    ['dispatch-variant-2_2.b', ''],
  ] as const) {
    source = P('tests/programs/indexed-jump-selector', fixtureName);
    result = await c.compileAndRun(source);
    expect(result.status).toBe(0);
    expect(result.stderr.includes(Buffer.from(stderr)) && Boolean(stderr || result.stderr.length === 0)).toBe(true);
  }
});

test.concurrent('indexed jump range', async () => {
  const c = nativeCompiler();
  const source = P('tests/programs/indexed-jump-range.b');
  let result = await c.compileAndRun(source);
  expect(result.status).toBe(0);
  expect(latin1(result.stdout)).toBe(latin1(expectedBytes('indexed-jump-range.stdout')));
  // Only ON GOSUB warns and takes a label; ON GOTO goes on.
  const expected = [`${source}:1:1: warning: ON selector out of range, using label 1`];
  expect(textLines(result.stderrText)).toEqual(expected);
  const binary = path.join(c.directory, 'pick');
  const env = withEnv({ CC_FLAGS: '-DJBCC_ON_FALLTHROUGH' });
  await runOrThrow([...CLI, '--exe', source, '-o', binary], { env });
  result = await run([binary]);
  expect(result.status).toBe(0);
  expect(latin1(result.stdout)).toBe(latin1(expectedBytes('indexed-jump-range_2.stdout')));
  expect(latin1(result.stderr)).toBe('');
});

test.concurrent('jump discards step when reentering a completed for', async () => {
  const source = P('tests/programs/jump-discards-step-when-reentering-a-completed-for.b');
  const result = await nativeCompiler().compileAndRun(source);
  expect(result.status).toBe(1);
  expect(latin1(result.stdout)).toBe(
    latin1(expectedBytes('jump-discards-step-when-reentering-a-completed-for.stdout')),
  );
  expect(latin1(result.stderr)).toBe(
    latin1(expectedText('jump-discards-step-when-reentering-a-completed-for.stderr', { source })),
  );
});

test.concurrent('next after jump requires assigned counter', async () => {
  const source = P('tests/programs/next-after-jump-requires-assigned-counter.b');
  const result = await nativeCompiler().compileAndRun(source);
  expect(
    result.stdout
      .subarray(0, expectedBytes('next-after-jump-requires-assigned-counter.stdout').length)
      .equals(expectedBytes('next-after-jump-requires-assigned-counter.stdout')),
  ).toBe(true);
  expectUnassignedWarning(result, expectedText('next-after-jump-requires-assigned-counter.stderr', { source }));
});

test.concurrent('return to unwinds subroutine', async () => {
  const main = P('tests/programs/return-to-unwinds-subroutine/main.b');
  const sub = P('tests/programs/return-to-unwinds-subroutine/sub.b');
  const result = await nativeCompiler().compileAndRun([main, sub]);
  expect(result.status, result.stderrText).toBe(0);
  expect(latin1(result.stdout)).toBe(latin1(expectedBytes('return-to-unwinds-subroutine.stdout')));
});

test.concurrent('return to without caller', async () => {
  const main = P('tests/programs/return-to-without-caller.b');
  const result = await nativeCompiler().compileAndRun(main);
  expect(result.status).not.toBe(0);
  expectBytesIn(result.stderr, expectedText('return-to-without-caller.stderr', { main }));
});

test.concurrent('return to bypasses for header with explicit step', async () => {
  const main = P('tests/programs/return-to-bypasses-for-header-with-explicit-step.b');
  const result = await nativeCompiler().compileAndRun(main);
  expectRun(
    result,
    1,
    expectedBytes('return-to-bypasses-for-header-with-explicit-step.stdout'),
    expectedText('return-to-bypasses-for-header-with-explicit-step.stderr', { main }),
  );
});

test.concurrent('deferred convert target fails only when reached', async () => {
  const c = nativeCompiler();
  const source = P('tests/programs/deferred-convert-target.b');
  const binary = path.join(c.directory, 'program');
  const command = [...CLI, '--exe', source, '-o', binary];
  const strict = await run([...command, '--reject-unassigned-reads']);
  expect(strict.status).toBe(1);
  expect(strict.stderrText).toContain(`${source}:3:28: unassigned variable 'Display'`);
  const deferred = await runOrThrow([...command, '--defer-unassigned-reads']);
  expect(deferred.stderrText).toContain(
    `${source}:3:28: warning: read of 'Display' before assignment is ` + 'deferred to runtime',
  );
  const skipped = await runAs(binary, ['program', '0']);
  expect([skipped.status, latin1(skipped.stdout)]).toEqual([0, '1,5\n']);
  const reached = await runAs(binary, ['program', '1']);
  // TAFC warns, uses '' and continues (TAFC-CROSSCHECK.md section 3).
  expect(reached.status).toBe(0);
  expectBytesIn(reached.stderr, "warning: unassigned variable 'Display' -- NULL USED");
});

test.concurrent('deferred scalar read warns and fails only when reached', async () => {
  const c = nativeCompiler();
  const source = P('tests/programs/deferred-scalar-read-warns-and-fails-only-when-reached.b');
  const binary = path.join(c.directory, 'program');
  const command = [...CLI, '--exe', source, '-o', binary];
  const strict = await run([...command, '--reject-unassigned-reads']);
  expect(strict.status).toBe(1);
  expect(strict.stderrText).toBe(
    expectedText('deferred-scalar-read-warns-and-fails-only-when-reached.stderr', { source }),
  );
  const deferred = await runOrThrow([...command, '--defer-unassigned-reads']);
  expect(deferred.stderrText).toBe(
    expectedText('deferred-scalar-read-warns-and-fails-only-when-reached_2.stderr', { source }),
  );
  for (const [flag, expected] of [
    ['0', [0, expectedBytes('deferred-scalar-read-warns-and-fails-only-when-reached.stdout'), '']],
    ['1', [1, '', expectedText('deferred-scalar-read-warns-and-fails-only-when-reached_3.stderr', { source })]],
  ] as const) {
    const result = await run([binary], {
      timeout: 5,
      env: withEnv({ JBCC_TEST_DEFERRED_READ: flag }),
    });
    expectRunMatches(result, expected as [number, Buffer | string, Buffer | string]);
  }
});

test.concurrent('deferred compound assignment checks previous value when reached', async () => {
  const c = nativeCompiler();
  const source = P('tests/programs/deferred-compound-assignment.b');
  const binary = path.join(c.directory, 'program');
  const command = [...CLI, '--exe', source, '-o', binary];
  const strict = await run([...command, '--reject-unassigned-reads']);
  expect([strict.status, strict.stderrText]).toEqual([
    1,
    expectedText('deferred-compound-assignment-checks-previous-value-when-reached.stderr', { source }),
  ]);
  const deferred = await runOrThrow([...command, '--defer-unassigned-reads']);
  expect(textLines(deferred.stderrText)).toEqual([
    expectedText('deferred-compound-assignment-checks-previous-value-when-reached_2.stderr', { source }),
    expectedText('deferred-compound-assignment-checks-previous-value-when-reached_3.stderr', { source }),
  ]);
  for (const [mode, expected] of [
    ['skip', [0, expectedBytes('deferred-compound-assignment-checks-previous-value-when-reached.stdout'), '']],
    [
      'add',
      [1, '', expectedText('deferred-compound-assignment-checks-previous-value-when-reached.stderr', { source })],
    ],
    [
      'append',
      [1, '', expectedText('deferred-compound-assignment-checks-previous-value-when-reached_4.stderr', { source })],
    ],
  ] as const) {
    const result = await run([binary, mode], { timeout: 5 });
    expectRunMatches(result, expected as [number, Buffer | string, Buffer | string]);
  }
});

test.concurrent('deferred reads still reject unknown functions', async () => {
  const c = nativeCompiler();
  const source = P('tests/programs/deferred-reads-still-reject-unknown-functions.b');
  const result = await jbcc(['--defer-unassigned-reads', source, '-o', c.cFile]);
  expect(result.status).toBe(1);
  expect(result.stderrText).toBe(expectedText('deferred-reads-still-reject-unknown-functions.stderr', { source }));
});

test.concurrent('COMMON storage', async () => {
  const c = nativeCompiler();
  const caller = P('tests/routines/common-storage/caller.b');
  let sub = P('tests/routines/common-storage/sub.b');
  let result = await c.compileAndRun([caller, sub]);
  expect(result.status, result.stderrText).toBe(0);
  expect(latin1(result.stdout)).toBe(latin1(expectedBytes('common-storage.stdout')));
  // A unit may give a COMMON matrix other dimensions; the first stay
  // (TAFC, tests/tafc/common-dims.b).
  sub = P('tests/routines/common-storage/sub-variant-2.b');
  result = await c.compileAndRun([caller, sub]);
  expectRun(result, 0, 'caller\tmatrix\t0\t0\n', '');
});

describe('conflicting COMMON declarations', () => {
  for (const fixtureName of ['conflict_1.b', 'conflict_2.b', 'conflict_3.b', 'conflict_4.b']) {
    test.concurrent(`${fixtureName.replace('_', '-').replace('.b', '')}`, async () => {
      const c = nativeCompiler();
      const source = P('tests/routines/conflicting-common-declarations', fixtureName);
      const result = await jbcc([source, '-o', c.cFile]);
      expect(result.status).not.toBe(0);
      expect(result.stderrText).toContain(expectedText('conflicting-common-declarations.stderr', { source }));
    });
  }
});

test.concurrent('COMMON member keeps first slot when dimensioned later', async () => {
  const main = P('tests/routines/common-member-keeps-first-slot-when-dimensioned-later/main.b');
  const sub = P('tests/routines/common-member-keeps-first-slot-when-dimensioned-later/update.b');
  const result = await nativeCompiler().compileAndRun([main, sub]);
  expectRun(result, 0, expectedBytes('common-member-keeps-first-slot-when-dimensioned-later.stdout'), '');
});

test.concurrent('repeated include reuses COMMON matrix slots', async () => {
  const main = P('tests/routines/repeated-include-reuses-common-matrix-slots/main.b');
  const sub = P('tests/routines/repeated-include-reuses-common-matrix-slots/check.b');
  const result = await nativeCompiler().compileAndRun([main, sub]);
  expect(result.status, result.stderrText).toBe(0);
  expect(latin1(result.stdout)).toBe(latin1(expectedBytes('repeated-include-reuses-common-matrix-slots.stdout')));
  expect(latin1(result.stderr)).toBe('');
});

describe('repeated COMMON matrix keeps first dimensions', () => {
  for (const fixtureName of ['bad.b', 'bad-variant-2_1.b', 'bad-variant-2_2.b']) {
    test.concurrent(fixtureName, async () => {
      // TAFC keeps the dimensions a COMMON matrix was first given
      // (tests/tafc/common-dims.b).
      const source = P('tests/routines/repeated-common-matrix-keeps-first-dimensions', fixtureName);
      const result = await nativeCompiler().compileAndRun(source);
      expectRun(result, 0, '', '');
    });
  }
});

test.concurrent('DIM reuses named and unnamed COMMON matrix slots', async () => {
  const main = P('tests/routines/dim-reuses-named-and-unnamed-common-matrix-slots/main.b');
  const sub = P('tests/routines/dim-reuses-named-and-unnamed-common-matrix-slots/update.b');
  const result = await nativeCompiler().compileAndRun([main, sub]);
  expect(result.status, result.stderrText).toBe(0);
  expect(latin1(result.stdout)).toBe(latin1(expectedBytes('dim-reuses-named-and-unnamed-common-matrix-slots.stdout')));
  expect(latin1(result.stderr)).toBe('');
});

test.concurrent('DIM rejects a COMMON matrix rank change', async () => {
  const c = nativeCompiler();
  const source = P('tests/routines/dim-rejects-a-common-matrix-rank-change.b');
  const result = await jbcc([source, '-o', c.cFile]);
  expect(result.status).toBe(1);
  expect(result.stderrText).toBe(expectedText('dim-rejects-a-common-matrix-rank-change.stderr', { source }));
});

describe('COMMON matrix subscript mismatches report when reached', () => {
  for (const [id, fixtureName] of [
    ['subscripts-1', 'subscripts_1.b'],
    ['subscripts-2', 'subscripts_2.b'],
  ] as const) {
    test.concurrent(id, async () => {
      const source = P('tests/routines/common-matrix-subscript-mismatches-report-when-reached', fixtureName);
      const result = await nativeCompiler().compileAndRun(source);
      expect([result.status, latin1(result.stdout)]).toEqual([
        1,
        latin1(expectedBytes('common-matrix-subscript-mismatches-report-when-reached.stdout')),
      ]);
      expect(latin1(result.stderr)).toBe(
        latin1(expectedText('common-matrix-subscript-mismatches-report-when-reached.stderr', { source })),
      );
    });
  }
});

describe('DIM keeps COMMON matrix dimensions', () => {
  for (const n of [1, 2, 3, 4, 5]) {
    test.concurrent(`shape-${n}`, async () => {
      const source = P('tests/routines/dim-keeps-common-matrix-dimensions', `shape_${n}.b`);
      const result = await nativeCompiler().compileAndRun(source);
      expectRun(result, 0, '', '');
    });
  }
});

test.concurrent('runtime COMMON dimensions', async () => {
  const main = P('tests/routines/runtime-common-dimensions/main.b');
  const sub = P('tests/routines/runtime-common-dimensions/change.b');
  const result = await nativeCompiler().compileAndRun([main, sub]);
  expect(result.status, result.stderrText).toBe(0);
  expect(latin1(result.stdout)).toBe(latin1(expectedBytes('runtime-common-dimensions.stdout')));
});

test.concurrent('local dimensions per invocation', async () => {
  const main = P('tests/routines/local-dimensions-per-invocation/main.b');
  const routine = P('tests/routines/local-dimensions-per-invocation/nested.b');
  const bump = P('tests/routines/local-dimensions-per-invocation/bump.b');
  const result = await nativeCompiler().compileAndRun([main, routine, bump]);
  expect(result.status, result.stderrText).toBe(0);
  expect(latin1(result.stdout)).toBe(latin1(expectedBytes('local-dimensions-per-invocation.stdout')));
});

test.concurrent('forward matrix declarations follow execution order', async () => {
  const main = P('tests/routines/forward-matrix-declarations-follow-execution-order/main.b');
  const routine = P('tests/routines/forward-matrix-declarations-follow-execution-order/check.b');
  const result = await nativeCompiler().compileAndRun([main, routine]);
  expectRun(result, 0, expectedBytes('forward-matrix-declarations-follow-execution-order.stdout'), '');
});

test.concurrent('scalar can be used before a later local DIM', async () => {
  const c = nativeCompiler();
  let main = P('tests/routines/scalar-can-be-used-before-a-later-local-dim/main.b');
  const routine = P('tests/routines/scalar-can-be-used-before-a-later-local-dim/append.b');
  let result = await c.compileAndRun([main, routine]);
  expectRun(result, 0, expectedBytes('scalar-can-be-used-before-a-later-local-dim.stdout'), '');

  main = P('tests/routines/scalar-can-be-used-before-a-later-local-dim/main-variant-2.b');
  result = await jbcc([main, '-o', c.cFile]);
  expect(result.status).not.toBe(0);
  expect(result.stderrText).toContain(expectedText('scalar-can-be-used-before-a-later-local-dim.stderr', { main }));
});

test.concurrent('forward matrix errors use reference location', async () => {
  const c = nativeCompiler();
  let source = P('tests/routines/forward-matrix-errors-use-reference-location/forward.b');
  let result = await c.compileAndRun(source);
  expect(result.status).toBe(1);
  expect(latin1(result.stderr)).toBe(
    latin1(expectedText('forward-matrix-errors-use-reference-location.stderr', { source })),
  );

  source = P('tests/routines/forward-matrix-errors-use-reference-location/forward-variant-2.b');
  result = await jbcc([source, '-o', c.cFile]);
  expect(result.status).toBe(1);
  expect(result.stderrText).toBe(expectedText('forward-matrix-errors-use-reference-location_2.stderr', { source }));
});

test.concurrent('repeated local DIM reuses storage from either path', async () => {
  const caller = P('tests/routines/repeated-local-dim-reuses-storage-from-either-path/main.b');
  const routine = P('tests/routines/repeated-local-dim-reuses-storage-from-either-path/store.b');
  const result = await nativeCompiler().compileAndRun([caller, routine]);
  expect(result.status, result.stderrText).toBe(0);
  expect(latin1(result.stdout)).toBe(
    latin1(expectedBytes('repeated-local-dim-reuses-storage-from-either-path.stdout')),
  );
  expect(latin1(result.stderr)).toBe('');
});

test.concurrent('repeated local DIM changes rank', async () => {
  // TAFC PB201214 takes DIM A(11) after DIM A(2,3)
  // (tests/tafc/matrix-shapes.b).
  const source = P('tests/routines/repeated-local-dim-changes-rank.b');
  const result = await nativeCompiler().compileAndRun(source);
  expect([result.status, latin1(result.stdout)]).toEqual([0, '']);
});

describe('repeated local DIM resizes', () => {
  for (const n of [1, 2, 3]) {
    test.concurrent(`shape-${n}`, async () => {
      // TAFC resizes a local matrix whose DIM runs again (tests/tafc/dim-again.b).
      const source = P('tests/routines/repeated-local-dim-resizes', `shape_${n}.b`);
      const result = await nativeCompiler().compileAndRun(source);
      expectRun(result, 0, expectedBytes('repeated-local-dim-resizes.stdout'), '');
    });
  }
});

describe('local dimension errors', () => {
  for (const [id, caseNumber, locationFixture] of [
    ['n-1.5-dim-a-n', 1, 'local-dimension-errors.stderr'],
    ['n-50000-dim-a-n-n', 2, 'local-dimension-errors_2.stderr'],
    ['n-2-if-0-then-dim-a-n-mat-a-0', 3, 'local-dimension-errors_3.stderr'],
    ['n-2-dim-a-n-n-3-a-n-1', 5, 'local-dimension-errors_5.stderr'],
  ] as const) {
    test.concurrent(id, async () => {
      const location = expectedText(locationFixture);
      const source = P('tests/routines/local-dimension-errors', `bad_${caseNumber}.b`);
      const result = await nativeCompiler().compileAndRun(source);
      expect(result.status).not.toBe(0);
      expectBytesIn(result.stderr, source + location);
    });
  }
});

describe('runtime COMMON dimension errors', () => {
  for (const [id, caseNumber, locationFixture] of [
    ['n-1.5-common-a-n', 1, 'runtime-common-dimension-errors.stderr'],
    ['n-50000-common-a-n-n', 2, 'runtime-common-dimension-errors_2.stderr'],
    ['n-2-if-0-then-common-a-n-mat-a-0', 3, 'runtime-common-dimension-errors_3.stderr'],
  ] as const) {
    test.concurrent(id, async () => {
      const location = expectedText(locationFixture);
      const source = P('tests/routines/runtime-common-dimension-errors', `bad_${caseNumber}.b`);
      const result = await nativeCompiler().compileAndRun(source);
      expect(result.status).not.toBe(0);
      expectBytesIn(result.stderr, source + location);
    });
  }
});

test.concurrent('COMMON runtime shape across routines', async () => {
  const main = P('tests/routines/common-runtime-shape-across-routines/main.b');
  const sub = P('tests/routines/common-runtime-shape-across-routines/sub.b');
  const result = await nativeCompiler().compileAndRun([main, sub]);
  expectRun(result, 0, '', '');
});

describe('dimension run again in a loop', () => {
  for (const directory of ['local-dimension-errors', 'runtime-common-dimension-errors']) {
    test.concurrent(directory, async () => {
      // A local DIM resizes and a COMMON matrix keeps its first dimensions.
      const source = P('tests/routines', directory, 'bad_4.b');
      const result = await nativeCompiler().compileAndRun(source);
      expectRun(result, 0, '', '');
    });
  }
});

test.concurrent('assignment predicates on arguments', async () => {
  const caller = P('tests/programs/assignment-predicates-on-arguments/caller.b');
  const sub = P('tests/programs/assignment-predicates-on-arguments/init.b');
  const result = await nativeCompiler().compileAndRun([caller, sub]);
  expect(result.status, result.stderrText).toBe(0);
  expect(latin1(result.stdout)).toBe(latin1(expectedBytes('assignment-predicates-on-arguments.stdout')));
});

test.concurrent('expression reads after conditional assignment are checked at runtime', async () => {
  const c = nativeCompiler();
  const binary = path.join(c.directory, 'guard');
  const source = P('tests/programs/expression-reads-after-conditional-assignment-are-checked-at-runtime.b');
  await runOrThrow([...CLI, '--exe', source, '-o', binary], { env: STRICT_ENV() });
  const name = 'expression-reads-after-conditional-assignment-are-checked-at-runtime';
  for (const [argument, expected] of [
    ['hit', [0, expectedBytes(`${name}.stdout`), '']],
    ['skip', [0, expectedBytes(`${name}_2.stdout`), '']],
    ['broken', [1, '', expectedText(`${name}.stderr`, { source })]],
  ] as const) {
    const result = await run([binary, argument], { timeout: 5 });
    expectRunMatches(result, expected as [number, Buffer | string, Buffer | string]);
  }
});

test.concurrent('scalar reads after case are checked at runtime', async () => {
  const c = nativeCompiler();
  const binary = path.join(c.directory, 'case');
  const source = P('tests/programs/scalar-reads-after-case-are-checked-at-runtime.b');
  await runOrThrow([...CLI, '--exe', source, '-o', binary], { env: STRICT_ENV() });
  const unassigned: [number, Buffer | string, Buffer | string] = [
    1,
    '',
    expectedText('scalar-reads-after-case-are-checked-at-runtime.stderr', { source }),
  ];
  for (const [argument, expected] of [
    ['alpha', [0, expectedBytes('scalar-reads-after-case-are-checked-at-runtime.stdout'), '']],
    ['beta', [0, expectedBytes('scalar-reads-after-case-are-checked-at-runtime_2.stdout'), '']],
    ['skip', [0, '', '']],
    ['absent', unassigned],
    ['other', unassigned],
  ] as const) {
    const result = await run([binary, argument], { timeout: 5 });
    expectRunMatches(result, expected as [number, Buffer | string, Buffer | string]);
  }
});

describe('case assignment diagnostics exclude unreachable and sibling arms', () => {
  for (const n of [1, 2, 3]) {
    test.concurrent(`case-${n}`, async () => {
      const name = 'case-assignment-diagnostics-exclude-unreachable-and-sibling-arms';
      const location = expectedText(n === 1 ? `${name}.stderr` : `${name}_${n}.stderr`);
      const source = P('tests/programs', name, `case_${n}.b`);
      const result = await jbcc(['--reject-unassigned-reads', source, '-o', nativeCompiler().cFile]);
      expect(result.status).not.toBe(0);
      expect(result.stderrText).toContain(expectedText(`${name}_4.stderr`, { source, location }));
    });
  }
});

test.concurrent('scalar reads after for are checked at runtime', async () => {
  const c = nativeCompiler();
  const binary = path.join(c.directory, 'for-loop');
  const source = P('tests/programs/scalar-reads-after-for-are-checked-at-runtime.b');
  await runOrThrow([...CLI, '--exe', source, '-o', binary], { env: STRICT_ENV() });
  const name = 'scalar-reads-after-for-are-checked-at-runtime';
  const unassigned: [number, Buffer | string, Buffer | string] = [1, '', expectedText(`${name}.stderr`, { source })];
  for (const [bound, expected] of [
    ['-1', [0, '', '']],
    ['0', unassigned],
    ['1', [0, expectedBytes(`${name}.stdout`), '']],
    ['2', [0, expectedBytes(`${name}_2.stdout`), '']],
    ['3', unassigned],
    ['4', unassigned],
    ['5', unassigned],
    ['6', [0, expectedBytes(`${name}_2.stdout`), '']],
  ] as const) {
    const result = await run([binary, bound], { timeout: 5 });
    expectRunMatches(result, expected as [number, Buffer | string, Buffer | string]);
  }
});

describe('for reads check values from earlier iterations', () => {
  for (const [id, caseNumber, branch] of [
    ['if-i-1-then-value-first-else-value-i', 1, "IF I = 1 THEN Value = 'first' ELSE Value := ':' : I"],
    ['if-i-1-then-value-i-else-value-first', 2, "IF I # 1 THEN Value := ':' : I ELSE Value = 'first'"],
  ] as const) {
    test.concurrent(id, async () => {
      const c = nativeCompiler();
      const binary = path.join(c.directory, 'iteration');
      const source = P('tests/programs/for-reads-check-values-from-earlier-iterations', `iteration_${caseNumber}.b`);
      await runOrThrow([...CLI, '--exe', source, '-o', binary], { env: STRICT_ENV() });
      const hit = await run([binary, '1'], { timeout: 5 });
      expectRun(hit, 0, expectedBytes('for-reads-check-values-from-earlier-iterations.stdout'), '');
      const miss = await run([binary, '2'], { timeout: 5 });
      const index = branch.indexOf('Value :=');
      if (index < 0) throw new Error('ValueError: substring not found');
      const column = index + 1;
      expectUnassignedWarning(
        miss,
        expectedText('for-reads-check-values-from-earlier-iterations.stderr', { source, column }),
      );
    });
  }
});

describe('for reads without an initializer are compile errors', () => {
  for (const [id, fixtureName, column] of [
    ['iteration-1', 'iteration_1.b', 5],
    ['iteration-2', 'iteration_2.b', 1],
    ['iteration-3', 'iteration_3.b', 9],
  ] as const) {
    test.concurrent(id, async () => {
      const source = P('tests/programs/for-reads-without-an-initializer-are-compile-errors', fixtureName);
      const result = await jbcc(['--reject-unassigned-reads', source, '-o', nativeCompiler().cFile]);
      expect(result.status).not.toBe(0);
      expect(result.stderrText).toContain(
        expectedText('for-reads-without-an-initializer-are-compile-errors.stderr', { source, column }),
      );
      expect(result.stderrText).toContain(expectedText('for-reads-without-an-initializer-are-compile-errors_2.stderr'));
    });
  }
});

describe('assignment probe does not initialize', () => {
  for (const [id, fixtureName, locationFixture] of [
    ['probe-1', 'probe_1.b', 'assignment-probe-does-not-initialize.stderr'],
    ['probe-3', 'probe_3.b', 'assignment-probe-does-not-initialize_3.stderr'],
  ] as const) {
    test.concurrent(id, async () => {
      const location = expectedText(locationFixture);
      const source = P('tests/programs/assignment-probe-does-not-initialize', fixtureName);
      const result = await jbcc(['--reject-unassigned-reads', source, '-o', nativeCompiler().cFile]);
      expect(result.status).not.toBe(0);
      expect(result.stderrText).toContain(source + location);
    });
  }
});

test.concurrent('matrix assignment diagnostics', async () => {
  // An unassigned element copies as unassigned, as in TAFC
  // (tests/tafc/unassigned-matrix.b).
  const c = nativeCompiler();
  let source = P('tests/routines/matrix-assignment-diagnostics/main.b');
  let result = await c.compileAndRun(source);
  expect([result.status, latin1(result.stdout)]).toEqual([0, '']);
  source = P('tests/routines/matrix-assignment-diagnostics/main-variant-2.b');
  result = await c.compileAndRun(source);
  expect([result.status, latin1(result.stdout)]).toEqual([0, '']);
});

test.concurrent('matrix fill evaluates expression once', async () => {
  const source = P('tests/routines/matrix-fill-evaluates-expression-once/main.b');
  const fn = P('tests/routines/matrix-fill-evaluates-expression-once/BUMP');
  const result = await nativeCompiler().compileAndRun([source, fn]);
  expect(result.status, result.stderrText).toBe(0);
  expect(latin1(result.stdout)).toBe(latin1(expectedBytes('matrix-fill-evaluates-expression-once.stdout')));
});

test.concurrent('matrix element argument and bounds', async () => {
  const c = nativeCompiler();
  let main = P('tests/routines/matrix-element-argument-and-bounds/main.b');
  const callee = P('tests/routines/matrix-element-argument-and-bounds/put.b');
  let result = await c.compileAndRun([main, callee]);
  expect(latin1(result.stdout)).toBe(latin1(expectedBytes('matrix-element-argument-and-bounds.stdout')));
  main = P('tests/routines/matrix-element-argument-and-bounds/main-variant-2.b');
  result = await c.compileAndRun(main);
  expect(result.status).not.toBe(0);
  expectBytesIn(result.stderr, expectedText('matrix-element-argument-and-bounds.stderr', { main }));
});
