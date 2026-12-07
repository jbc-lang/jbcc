// A port of tests/test_session.py: environment, invocation, EXECUTE and
// user-session system variables.
import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, realpathSync, utimesSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import path from 'node:path';

import { CLI, ROOT, runOrThrow, nativeCompiler, expectedBytes, expectedText, jbcc, run } from './support.ts';

// ------------------------------------------------------------- helpers

/** dict(os.environ, **set) without the names in drop. */
function environ(set: Record<string, string> = {}, drop: readonly string[] = []): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (value !== undefined) env[name] = value;
  }
  for (const name of drop) delete env[name];
  return Object.assign(env, set);
}

/** subprocess.Popen(...).communicate(timeout=5), keeping the child's pid. */
async function popen(
  command: readonly string[],
  { env, stdin }: { env?: Record<string, string>; stdin?: Buffer } = {},
): Promise<{ pid: number; status: number; stdout: Buffer; stderr: Buffer }> {
  const child = Bun.spawn([...command], {
    env: env ?? environ(),
    stdin: stdin === undefined ? 'ignore' : stdin,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
  const [stdout, stderr] = await Promise.all([
    new Response(child.stdout).arrayBuffer(),
    new Response(child.stderr).arrayBuffer(),
  ]);
  const code = await child.exited;
  clearTimeout(timer);
  if (child.signalCode) throw new Error(`${command.join(' ')} killed by ${child.signalCode}`);
  return { pid: child.pid, status: code, stdout: Buffer.from(stdout), stderr: Buffer.from(stderr) };
}

/** bytes.splitlines(): split at \n, \r\n and \r, dropping the ends. */
function splitlines(data: Buffer): Buffer[] {
  const lines: Buffer[] = [];
  let start = 0;
  let i = 0;
  while (i < data.length) {
    const byte = data[i]!;
    if (byte === 0x0a || byte === 0x0d) {
      lines.push(data.subarray(start, i));
      i += byte === 0x0d && data[i + 1] === 0x0a ? 2 : 1;
      start = i;
    } else {
      i += 1;
    }
  }
  if (start < data.length) lines.push(data.subarray(start));
  return lines;
}

/** bytes.split(b'\n'). */
function splitNewline(data: Buffer): Buffer[] {
  const parts: Buffer[] = [];
  let start = 0;
  for (let i = 0; i < data.length; i++) {
    if (data[i] === 0x0a) {
      parts.push(data.subarray(start, i));
      start = i + 1;
    }
  }
  parts.push(data.subarray(start));
  return parts;
}

function bytes(text: string): Buffer {
  return Buffer.from(text, 'latin1');
}

function utf8(text: string): Buffer {
  return Buffer.from(text, 'utf8');
}

function expectBytes(actual: Buffer, expected: Buffer, message?: string): void {
  expect(actual.toString('latin1'), message).toBe(expected.toString('latin1'));
}

/** (status, stdout, stderr) == (code, stdout, stderr). */
function expectRun(
  result: { status: number; stdout: Buffer; stderr: Buffer },
  code: number,
  stdout: Buffer,
  stderr: Buffer,
): void {
  expect([result.status, result.stdout.toString('latin1'), result.stderr.toString('latin1')]).toEqual([
    code,
    stdout.toString('latin1'),
    stderr.toString('latin1'),
  ]);
}

const EMPTY = Buffer.alloc(0);

/** pwd.getpwuid(os.getuid()).pw_name as bytes, or b'' without an entry. */
function posixUserName(): Buffer {
  try {
    return utf8(userInfo().username);
  } catch {
    return EMPTY;
  }
}

// ---------------------------------------------------------------- tests

test.concurrent('test_putenv', async () => {
  const c = nativeCompiler();
  const env = environ({ JBCC_TEST_PUTENV: 'inherited' }, ['JBCC_TEST_NEW_ENV']);
  const result = await c.compileAndRun(path.join(ROOT, 'tests/io/putenv.b'), { env });
  expect(result.status, result.stderrText).toBe(0);
  expectBytes(result.stdout, expectedBytes('putenv.stdout'));
});

test.concurrent('test_host_information_functions', async () => {
  // DELENV, DIR, GETUSERNAME and GETUSERGROUP read the host directly.
  const c = nativeCompiler();
  writeFileSync(path.join(c.directory, 'dir.txt'), '12345');
  mkdirSync(path.join(c.directory, 'sub'));
  const stamp = 1700000000; // 2023-11-14 22:13:20 UTC
  utimesSync(path.join(c.directory, 'dir.txt'), stamp, stamp);
  const env = environ({ TZ: 'UTC', JBCC_TEST_UID: String(process.getuid!()) });
  const result = await c.compileAndRun(path.join(ROOT, 'tests/io/host-info.b'), { cwd: c.directory, env });
  expect(result.status, result.stderrText).toBe(0);
  const lines = splitNewline(result.stdout).map((line) => line.toString('latin1'));
  expect(lines.slice(0, 3)).toEqual(['110', '[]00', '5\xfe20407\xfe80000\xfe']);
  expect(lines[3]!.startsWith('0\xfe') && lines[3]!.endsWith('\xfeD')).toBe(true);
  const info = userInfo();
  expect(lines.slice(4)).toEqual(['[]', utf8(info.username).toString('latin1'), String(info.gid), '[]', '']);
});

test.concurrent('test_getenv', async () => {
  const c = nativeCompiler();
  const env = environ({ JBCC_TEST_VALUE: 'two words', JBCC_TEST_EMPTY: '' }, ['JBCC_TEST_ABSENT']);
  const result = await c.compileAndRun(path.join(ROOT, 'tests/io/getenv.b'), { env });
  expect(result.status, result.stderrText).toBe(0);
  expectBytes(result.stdout, expectedBytes('getenv.stdout'));
});

test.concurrent('test_timezone_variable', async () => {
  const source = path.join(ROOT, 'tests/io/timezone.b');
  const cases: [Record<string, string>, Buffer][] = [
    [{ JBASE_TIMEZONE: 'Asia/Tokyo', TZ: 'UTC' }, bytes('[Asia/Tokyo]\n09:00:00\n')],
    [{ TZ: 'Asia/Tokyo' }, bytes('[Asia/Tokyo]\n09:00:00\n')],
    [{}, bytes('[]\n')],
  ];
  const c = nativeCompiler();
  for (const [envValues, expected] of cases) {
    const env = environ(envValues, ['JBASE_TIMEZONE', 'TZ']);
    const result = await c.compileAndRun(source, { env });
    const label = JSON.stringify(envValues);
    expect(result.status, `${label}: ${result.stderrText}`).toBe(0);
    expect(result.stdout.subarray(0, expected.length).toString('latin1'), label).toBe(expected.toString('latin1'));
  }
});

test.concurrent('test_timediff_month_mask', async () => {
  const c = nativeCompiler();
  const source = path.join(ROOT, 'tests/io/timediff-month-mask.b');
  // Month masks count calendar months, as TAFC PB201214 does
  // (tests/tafc/timediff.b).
  const result = await c.compileAndRun(source);
  expect([result.status, result.stderrText]).toEqual([0, '']);
  expectBytes(result.stdout, readFileSync(source.replace(/\.b$/, '.stdout')));
});

test.concurrent('test_invocation_sentence', async () => {
  const c = nativeCompiler();
  const routine = path.join(ROOT, 'tests/routines/get.sentence.b');
  const binary = path.join(c.directory, 'invocation');
  for (const [index, directRead] of [false, true].entries()) {
    const caseNumber = index + 1;
    const source = path.join(ROOT, 'tests/routines/invocation-sentence', `caller_${caseNumber}.b`);
    await runOrThrow([...CLI, '--exe', routine, source, '-o', binary]);
    for (const [variantIndex, args] of [[], ['42', 'two words', '', 'last']].entries()) {
      const variant = variantIndex + 1;
      const label = `direct_read=${directRead} args=${JSON.stringify(args)}`;
      const result = await run(['./invocation', ...args], { cwd: c.directory });
      expect(result.status, `${label}: ${result.stderrText}`).toBe(0);
      const expected = expectedBytes(`invocation-sentence_${caseNumber}_${variant}.stdout`);
      expectBytes(result.stdout, expected, label);
    }
  }
});

test.concurrent('test_command_system_variable_uses_the_invocation_in_a_subroutine', async () => {
  const c = nativeCompiler();
  const binary = path.join(c.directory, 'invocation');
  const directory = path.join(ROOT, 'tests/routines/command-system-variable-uses-the-invocation-in-a-subroutine');
  const source = path.join(directory, 'caller.b');
  const routine = path.join(directory, 'command.b');
  await runOrThrow([...CLI, '--exe', routine, source, '-o', binary]);
  for (const [index, args] of [[], ['first', 'two words', '', 'last']].entries()) {
    const variant = index + 1;
    const result = await run(['./invocation', ...args], { cwd: c.directory, timeout: 5 });
    const expected = expectedBytes(`command-system-variable-uses-the-invocation-in-a-subroutine_${variant}.stdout`);
    expectRun(result, 0, expected, EMPTY);
  }
});

test.concurrent('test_sentence_function_reads_invocation_in_a_subroutine', async () => {
  const c = nativeCompiler();
  const binary = path.join(c.directory, 'invocation');
  const directory = path.join(ROOT, 'tests/routines/sentence-function-reads-invocation-in-a-subroutine');
  const source = path.join(directory, 'caller.b');
  const routine = path.join(directory, 'show.b');
  await runOrThrow([...CLI, '--exe', source, routine, '-o', binary]);
  for (const [index, args] of [[], ['first', 'two words', '', 'last']].entries()) {
    const variant = index + 1;
    const expected = expectedBytes(`sentence-function-reads-invocation-in-a-subroutine_${variant}.stdout`);
    const result = await run(['./invocation', ...args], { cwd: c.directory, timeout: 5 });
    expectRun(result, 0, expected, EMPTY);
  }
});

test.concurrent('test_parasentence_uses_launch_context_or_invocation', async () => {
  const c = nativeCompiler();
  const sources = path.join(ROOT, 'tests/routines');
  const binary = path.join(c.directory, 'invocation');
  await runOrThrow([
    ...CLI,
    '--exe',
    path.join(sources, 'parasentence-main.b'),
    path.join(sources, 'show-parasentence.b'),
    '-o',
    binary,
  ]);
  for (const supplied of [null, '', 'NIGHTLY  REPORT']) {
    const env = environ({}, ['JBCC_PARASENTENCE']);
    if (supplied !== null) env.JBCC_PARASENTENCE = supplied;
    const invocation = './invocation two words';
    const expected = utf8(
      expectedText('parasentence-uses-launch-context-or-invocation.stdout', {
        value_1: supplied || invocation,
        invocation,
      }).repeat(2),
    );
    const result = await run(['./invocation', 'two words'], { cwd: c.directory, env, timeout: 5 });
    expectRun(result, 0, expected, EMPTY);
  }
});

test.concurrent('test_sentence_function_preserves_get_argument_cursor', async () => {
  const c = nativeCompiler();
  const binary = path.join(c.directory, 'args');
  const source = path.join(ROOT, 'tests/routines/sentence-function-preserves-get-argument-cursor.b');
  await runOrThrow([...CLI, '--exe', source, '-o', binary]);
  const result = await run([binary, 'one', 'two', 'three'], { timeout: 5 });
  expectRun(result, 0, expectedBytes('sentence-function-preserves-get-argument-cursor.stdout'), EMPTY);
});

test.concurrent('test_sentence_function_diagnostics', async () => {
  const c = nativeCompiler();
  let source = path.join(ROOT, 'tests/routines/sentence-function-diagnostics/sentence.b');
  const result = await jbcc([source, '-o', c.cFile]);
  expect(result.status).not.toBe(0);
  expect(result.stderr.includes(utf8(expectedText('sentence-function-diagnostics.stderr', { source })))).toBe(true);
  for (const fixtureName of ['sentence-variant-2_1.b', 'sentence-variant-2_2.b']) {
    source = path.join(ROOT, 'tests/routines/sentence-function-diagnostics', fixtureName);
    const ran = await c.compileAndRun(source);
    expect(ran.status, fixtureName).not.toBe(0);
    expect(
      ran.stderr.includes(utf8(expectedText('sentence-function-diagnostics_2.stderr', { source }))),
      `${fixtureName}: ${ran.stderrText}`,
    ).toBe(true);
  }
});

test.concurrent('test_get_argument_preserves_argv_and_shares_cursor_across_routines', async () => {
  const c = nativeCompiler();
  const binary = path.join(c.directory, 'args');
  const directory = path.join(ROOT, 'tests/routines/get-argument-preserves-argv-and-shares-cursor-across-routines');
  const source = path.join(directory, 'args.b');
  const routine = path.join(directory, 'next.b');
  await runOrThrow([...CLI, '--exe', source, routine, '-o', binary], {
    env: environ({ CC_FLAGS: '-Wall -Wextra -Werror -pedantic' }),
  });
  const result = await run([binary, 'first', 'two words', '', 'last'], { timeout: 5 });
  expectRun(result, 0, expectedBytes('get-argument-preserves-argv-and-shares-cursor-across-routines.stdout'), EMPTY);
});

test.concurrent('test_get_argument_failures_and_diagnostics', async () => {
  const c = nativeCompiler();
  const directory = path.join(ROOT, 'tests/routines/get-argument-failures-and-diagnostics');
  let source = path.join(directory, 'args.b');
  let result = await c.compileAndRun(source);
  expectRun(result, 0, expectedBytes('get-argument-failures-and-diagnostics.stdout'), EMPTY);
  source = path.join(directory, 'args-variant-2.b');
  result = await c.compileAndRun(source);
  expect(result.status).not.toBe(0);
  expect(
    result.stderr.includes(utf8(expectedText('get-argument-failures-and-diagnostics.stderr', { source }))),
    result.stderrText,
  ).toBe(true);
  source = path.join(directory, 'args-variant-3.b');
  result = await jbcc([source, '-o', c.cFile]);
  expect(result.status).not.toBe(0);
  expect(result.stderrText).toContain(expectedText('get-argument-failures-and-diagnostics_2.stderr', { source }));
});

test.concurrent('test_plain_execute_and_perform', async () => {
  const c = nativeCompiler();
  const result = await c.compileAndRun(path.join(ROOT, 'tests/programs/execute.b'));
  expect(result.status, result.stderrText).toBe(0);
  expectBytes(result.stdout, expectedBytes('plain-execute-and-perform.stdout'));
  expectBytes(result.stderr, expectedBytes('plain-execute-and-perform.stderr'));
});

test.concurrent('test_capturing', async () => {
  const c = nativeCompiler();
  const result = await c.compileAndRun(path.join(ROOT, 'tests/programs/capturing.b'));
  expect(result.status, result.stderrText).toBe(0);
  expectBytes(result.stdout, expectedBytes('capturing.stdout'));
  expectBytes(result.stderr, expectedBytes('capturing.stderr'));
});

test.concurrent('test_capture_from_pipe', async () => {
  const c = nativeCompiler();
  const source = path.join(ROOT, 'tests/programs/capture-from-pipe.b');
  const binary = path.join(c.directory, 'capture');
  await runOrThrow([...CLI, '--exe', source, '-o', binary]);
  const payload = Buffer.concat([Buffer.alloc(256 * 1024, 'x'), bytes('\r\n\xff')]);
  let result = await run([binary], { input: payload, timeout: 5 });
  expect(result.status, result.stderrText).toBe(0);
  expectBytes(result.stdout, bytes(payload.toString('latin1').replaceAll('\n', '\xfe')));
  result = await run([binary], { input: bytes('one\x00two'), timeout: 5 });
  // Byte 0 is kept, as TAFC keeps it (tests/tafc/nul-io.b).
  expectRun(result, 0, bytes('one\x00two'), EMPTY);
});

test.concurrent('test_exec_rejects_duplicate_returning_clause', async () => {
  const c = nativeCompiler();
  const source = path.join(ROOT, 'tests/programs/exec-rejects-duplicate-returning-clause.b');
  const result = await jbcc([source, '-o', c.cFile]);
  expect(result.status).not.toBe(0);
  expect(result.stderrText).toContain(expectedText('exec-rejects-duplicate-returning-clause.stderr', { source }));
});

test.concurrent('test_execute_large_stdout_and_stderr', async () => {
  const c = nativeCompiler();
  const source = path.join(ROOT, 'tests/programs/execute-large-stdout-and-stderr.b');
  const binary = path.join(c.directory, 'execute');
  await runOrThrow([...CLI, '--exe', source, '-o', binary]);
  const payload = Buffer.alloc(256 * 1024, 'x');
  const result = await run([binary], { input: payload, timeout: 5 });
  expect(result.status, result.stderrText).toBe(0);
  expectBytes(
    result.stdout,
    Buffer.concat([
      expectedBytes('execute-large-stdout-and-stderr.stdout'),
      bytes('1\xfe'.repeat(65536)),
      bytes('\n'),
      payload,
    ]),
  );
  expectBytes(result.stderr, EMPTY);
});

test.concurrent('test_execute_result_diagnostics', async () => {
  const c = nativeCompiler();
  for (const [fixtureName, repeated] of [
    ['execute_1.b', 'RETURNING'],
    ['execute_2.b', 'CAPTURING'],
    ['execute_3.b', 'RTNLIST'],
  ] as const) {
    const source = path.join(ROOT, 'tests/programs/execute-result-diagnostics', fixtureName);
    const result = await jbcc([source, '-o', c.cFile]);
    const column = readFileSync(source, 'utf8').lastIndexOf(repeated) + 1;
    expect(result.status, fixtureName).not.toBe(0);
    expect(
      result.stderr.includes(utf8(expectedText('execute-result-diagnostics.stderr', { source, column, repeated }))),
      `${fixtureName}: ${result.stderrText}`,
    ).toBe(true);
  }
  const source = path.join(ROOT, 'tests/programs/execute-result-diagnostics/execute-variant-2.b');
  // RETURNING keeps byte 0 from stderr: status 0, a field mark, byte 0.
  const result = await c.compileAndRun(source);
  expect([result.status, result.stdoutText], result.stderrText).toEqual([0, '30FE00\n']);
});

for (const fixtureName of ['select_1.b', 'select_2.b', 'select_3.b', 'select_4.b', 'select_5.b', 'select_6.b']) {
  test.concurrent(`test_execute_rtnlist_forms[${fixtureName.replace('_', '-').replace(/\.b$/, '')}]`, async () => {
    // Every RTNLIST form parses, runs the command and continues; the
    // variable form gets '' as in TAFC (tests/tafc/execute-passlist.b).
    const c = nativeCompiler();
    const marker = path.join(c.directory, 'child-ran');
    const source = path.join(ROOT, 'tests/programs/execute-rtnlist-forms', fixtureName);
    const result = await c.compileAndRun(source, { cwd: c.directory });
    expect(result.status, result.stderrText).toBe(0);
    expectBytes(result.stdout, expectedBytes('execute-rtnlist-forms.stdout'));
    expectBytes(result.stderr, EMPTY);
    expect(existsSync(marker)).toBe(true);
  });
}

test.concurrent('test_execute_child_program', async () => {
  const c = nativeCompiler();
  const child = path.join(ROOT, 'tests/programs/execute-child-program/child.b');
  await runOrThrow([...CLI, '--exe', child, '-o', path.join(c.directory, 'child')]);
  const main = path.join(ROOT, 'tests/programs/execute-child-program/main.b');
  const sub = path.join(ROOT, 'tests/programs/execute-child-program/sub.b');
  const binary = path.join(c.directory, 'main');
  await runOrThrow([...CLI, '--exe', main, sub, '-o', binary]);
  const result = await run([binary], { cwd: c.directory, input: bytes('hello\n'), timeout: 5 });
  expect(result.status, result.stderrText).toBe(0);
  expectBytes(result.stdout, expectedBytes('execute-child-program.stdout'));
  expectBytes(result.stderr, EMPTY);
});

for (const [fixtureName, messageFixture, id] of [
  ['command_1.b', 'execute-command-diagnostics.stderr', 'command-1'],
  ['command_2.b', 'execute-command-diagnostics_2.stderr', 'command-2'],
]) {
  test.concurrent(`test_execute_command_diagnostics[${id}]`, async () => {
    const c = nativeCompiler();
    const message = expectedText(messageFixture!);
    const source = path.join(ROOT, 'tests/programs/execute-command-diagnostics', fixtureName!);
    const result = await c.compileAndRun(source);
    expect(result.status).not.toBe(0);
    expect(
      result.stderr.includes(utf8(expectedText('execute-command-diagnostics_3.stderr', { source, message }))),
      result.stderrText,
    ).toBe(true);
  });
}

test.concurrent('test_account_path_uses_working_directory', async () => {
  const c = nativeCompiler();
  const source = path.join(ROOT, 'tests/programs/account-path-uses-working-directory.b');
  const cwd = path.join(c.directory, ...Array(4).fill('directory-' + 'x'.repeat(60)));
  mkdirSync(cwd, { recursive: true });
  const env = environ({ HOME: '/unused-home', PWD: '/unused-pwd' });
  const result = await c.compileAndRun(source, { env, cwd });
  expect(result.status, result.stderrText).toBe(0);
  expectBytes(result.stdout, utf8(realpathSync(cwd) + '\n'));
  expectBytes(result.stderr, EMPTY);
});

for (const [term, id] of [
  ['xterm-256color', 'xterm-256color'],
  ['', 'case-2'],
  [null, 'case-3'],
] as const) {
  test.concurrent(`test_terminal_type_aliases_follow_term[${id}]`, async () => {
    const c = nativeCompiler();
    const source = path.join(ROOT, 'tests/programs/terminal-type-aliases-follow-term.b');
    const env = term === null ? environ({}, ['TERM']) : environ({ TERM: term });
    const result = await c.compileAndRun(source, { env });
    expect(result.status, result.stderrText).toBe(0);
    const name = term || '';
    expectBytes(result.stdout, utf8(expectedText('terminal-type-aliases-follow-term.stdout', { value_1: name })));
    expectBytes(result.stderr, EMPTY);
  });
}

for (const [variant, setting] of [
  [1, '00042'],
  [2, '0'],
] as const) {
  test.concurrent(`test_port_number_aliases_use_startup_environment[${setting}]`, async () => {
    const c = nativeCompiler();
    const directory = path.join(ROOT, 'tests/programs/port-number-aliases-use-startup-environment');
    const main = path.join(directory, 'main.b');
    const routine = path.join(directory, 'show.port.b');
    const result = await c.compileAndRun([main, routine], { env: environ({ JBCPORTNO: setting }) });
    expect(result.status, result.stderrText).toBe(0);
    expectBytes(result.stdout, expectedBytes(`port-number-aliases-use-startup-environment_${variant}.stdout`));
    expectBytes(result.stderr, EMPTY);
  });
}

test.concurrent('test_pid_uses_native_process_id_with_port_override', async () => {
  const c = nativeCompiler();
  const source = path.join(ROOT, 'tests/programs/pid-uses-native-process-id-with-port-override.b');
  const binary = path.join(c.directory, 'pid');
  await runOrThrow([...CLI, source, '-o', c.cFile]);
  await runOrThrow(['cc', '-std=c99', '-Wall', '-Wextra', '-Werror', '-pedantic', c.cFile, '-o', binary]);
  const proc = await popen([binary], { env: environ({ JBCPORTNO: '0' }) });
  expect(proc.status, proc.stderr.toString()).toBe(0);
  expectBytes(
    proc.stdout,
    utf8(expectedText('pid-uses-native-process-id-with-port-override.stdout', { value_1: proc.pid })),
  );
  expectBytes(proc.stderr, EMPTY);
});

test.concurrent('test_user_root_is_shared_with_linked_routines_and_userstats', async () => {
  const c = nativeCompiler();
  const directory = path.join(ROOT, 'tests/programs/user-root-is-shared-with-linked-routines-and-userstats');
  const source = path.join(directory, 'main.b');
  const routine = path.join(directory, 'publish.b');
  const result = await c.compileAndRun([source, routine], { env: environ({ JBCPORTNO: '1' }) });
  expectRun(result, 0, expectedBytes('user-root-is-shared-with-linked-routines-and-userstats.stdout'), EMPTY);
});

test.concurrent('test_user_root_limit_counts_bytes', async () => {
  const c = nativeCompiler();
  const source = path.join(ROOT, 'tests/programs/user-root-limit-counts-bytes.b');
  const result = await c.compileAndRun(source);
  expectRun(result, 1, EMPTY, utf8(expectedText('user-root-limit-counts-bytes.stderr', { source })));
});

test.concurrent('test_userstats_native_snapshot_and_record_writes', async () => {
  const c = nativeCompiler();
  const binary = path.join(c.directory, 'stats');
  const directory = path.join(ROOT, 'tests/programs/userstats-native-snapshot-and-record-writes');
  const source = path.join(directory, 'main.b');
  const routine = path.join(directory, 'stats.b');
  const env = environ({ JBCPORTNO: '93', JBCLOGNAME: 'stats-user', TERM: 'stats-terminal' });
  await runOrThrow(
    [...CLI, '--exe', '--memory-file', 'F', '--memory-lock', 'F', 'held', source, routine, '-o', binary],
    {
      env: { ...env, CC_FLAGS: '-Wall -Wextra -Werror -pedantic' },
    },
  );
  const start = Math.floor(Date.now() / 1000);
  const proc = await popen([binary, 'two words'], { env });
  expect([proc.status, proc.stderr.toString('latin1')]).toEqual([0, '']);
  const lines = splitlines(proc.stdout).map((line) => line.toString('latin1'));
  expect(lines.slice(0, 2)).toEqual([
    expectedBytes('userstats-native-snapshot-and-record-writes.stdout').toString('latin1'),
    utf8(expectedText('userstats-native-snapshot-and-record-writes_2.stdout', { value_1: proc.pid })).toString(
      'latin1',
    ),
  ]);
  // int(lines[2]): Python's int() takes surrounding whitespace.
  const stamp = Number.parseInt(lines[2]!.trim(), 10);
  expect(String(stamp)).toBe(lines[2]!.trim());
  expect(start <= stamp).toBe(true);
  expect(stamp <= Math.floor(Date.now() / 1000)).toBe(true);
  expect(lines.slice(3)).toEqual(
    [
      expectedBytes('userstats-native-snapshot-and-record-writes_3.stdout'),
      expectedBytes('userstats-native-snapshot-and-record-writes_4.stdout'),
      utf8(expectedText('userstats-native-snapshot-and-record-writes_5.stdout', { binary })),
      expectedBytes('userstats-native-snapshot-and-record-writes_6.stdout'),
      utf8(routine),
    ].map((line) => line.toString('latin1')),
  );
});

test.concurrent('test_userstats_open_and_read_counters', async () => {
  const c = nativeCompiler();
  const source = path.join(ROOT, 'tests/programs/userstats-open-and-read-counters.b');
  const result = await c.compileAndRun(source, {
    options: ['--memory-file', 'F', '--memory-lock', 'F', 'held'],
    env: environ({ JBCPORTNO: '1' }),
  });
  expectRun(result, 0, expectedBytes('userstats-open-and-read-counters.stdout'), EMPTY);
});

test.concurrent('test_userstats_delete_and_clearfile_counters', async () => {
  const c = nativeCompiler();
  const source = path.join(ROOT, 'tests/programs/userstats-delete-and-clearfile-counters.b');
  const result = await c.compileAndRun(source, {
    options: ['--memory-file', 'F', '--memory-file', 'Busy', '--memory-lock', 'Busy', 'held'],
    env: environ({ JBCPORTNO: '1' }),
  });
  expectRun(result, 0, expectedBytes('userstats-delete-and-clearfile-counters.stdout'), EMPTY);
});

/** reader.read() that fails after seconds, as select() with a timeout. */
type ChunkReader = { read(): Promise<{ done: boolean; value?: Uint8Array }> };

async function readWithin(
  reader: ChunkReader,
  seconds: number,
  received: Buffer,
): Promise<{ done: boolean; value?: Uint8Array }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`no output within ${seconds} s after ${JSON.stringify(received.toString('latin1'))}`)),
      seconds * 1000,
    );
  });
  try {
    return await Promise.race([reader.read(), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

test.concurrent('test_userstats_execute_and_input_counters', async () => {
  const c = nativeCompiler();
  const binary = path.join(c.directory, 'terminal-stats');
  const source = path.join(ROOT, 'tests/programs/userstats-execute-and-input-counters.b');
  const env = environ({ JBCPORTNO: '1' });
  await runOrThrow([...CLI, '--exe', source, '-o', binary], {
    env: { ...env, CC_FLAGS: '-Wall -Wextra -Werror -pedantic' },
  });
  const proc = Bun.spawn([binary], { env, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' });
  try {
    const errorsPromise = new Response(proc.stderr).arrayBuffer();
    const reader = proc.stdout.getReader();
    const expected = expectedBytes('userstats-execute-and-input-counters.stdout');
    let received = Buffer.alloc(0);
    let rest = Buffer.alloc(0);
    while (received.length < expected.length) {
      const { done, value } = await readWithin(reader, 5, received);
      expect(!done && value!.length > 0, received.toString('latin1')).toBe(true);
      const chunk = Buffer.from(value!);
      const wanted = expected.length - received.length;
      received = Buffer.concat([received, chunk.subarray(0, wanted)]);
      rest = Buffer.concat([rest, chunk.subarray(wanted)]);
    }
    expectBytes(received, expected);
    proc.stdin.end();
    const chunks: Buffer[] = [rest];
    for (;;) {
      const { done, value } = await readWithin(reader, 5, Buffer.concat(chunks));
      if (done) break;
      chunks.push(Buffer.from(value!));
    }
    const output = Buffer.concat(chunks);
    const errors = Buffer.from(await errorsPromise);
    const code = await proc.exited;
    // INPUT at the end of the input stops with status 6, as TAFC
    // PB201214 does (tests/tafc/runtime-errors*.b).
    expect([code, output.toString('latin1')]).toEqual([
      6,
      expectedBytes('userstats-execute-and-input-counters_2.stdout').toString('latin1'),
    ]);
    expect(errors.toString('latin1').endsWith('INPUT reached the end of input\n')).toBe(true);
  } finally {
    if (proc.exitCode === null && proc.signalCode === null) proc.kill();
  }
});

test.concurrent('test_userstats_reports_invalid_port_at_reference', async () => {
  const c = nativeCompiler();
  const source = path.join(ROOT, 'tests/programs/userstats-reports-invalid-port-at-reference.b');
  const result = await c.compileAndRun(source, { env: environ({ JBCPORTNO: 'bad' }) });
  expect(result.status).not.toBe(0);
  expect(
    result.stderr.includes(utf8(expectedText('userstats-reports-invalid-port-at-reference.stderr', { source }))),
    result.stderrText,
  ).toBe(true);
});

test.concurrent('test_port_number_defaults_to_process_id', async () => {
  const c = nativeCompiler();
  const source = path.join(ROOT, 'tests/programs/port-number-defaults-to-process-id.b');
  const binary = path.join(c.directory, 'port');
  await runOrThrow([...CLI, '--exe', source, '-o', binary]);
  const env = environ({}, ['JBCPORTNO']);
  for (const empty of [false, true]) {
    if (empty) env.JBCPORTNO = '';
    const proc = await popen([binary], { env });
    expect(proc.status, `empty=${empty}: ${proc.stderr.toString()}`).toBe(0);
    expectBytes(proc.stdout, utf8(`${proc.pid}\n${proc.pid}\n`), `empty=${empty}`);
    expectBytes(proc.stderr, EMPTY, `empty=${empty}`);
  }
});

test.concurrent('test_invalid_port_number_reports_call_site', async () => {
  const c = nativeCompiler();
  const source = path.join(ROOT, 'tests/programs/invalid-port-number-reports-call-site.b');
  for (const setting of ['12-15', '42,43', '-1', '12.25', '9'.repeat(80)]) {
    const result = await c.compileAndRun(source, { env: environ({ JBCPORTNO: setting }) });
    expect(result.status, setting).not.toBe(0);
    expectBytes(result.stdout, expectedBytes('invalid-port-number-reports-call-site.stdout'), setting);
    expect(
      result.stderr.includes(utf8(expectedText('invalid-port-number-reports-call-site.stderr', { source }))),
      `${setting}: ${result.stderrText}`,
    ).toBe(true);
  }
});

for (const [name, legacy, expectedFixture, id] of [
  ['MainAccount', 'Fallback', 'who-uses-startup-login-name.stdout', 'mainaccount'],
  ['', 'GuideAccount', 'who-uses-startup-login-name_2.stdout', 'case-2'],
]) {
  test.concurrent(`test_who_uses_startup_login_name[${id}]`, async () => {
    const c = nativeCompiler();
    const main = path.join(ROOT, 'tests/programs/who-uses-startup-login-name/main.b');
    const routine = path.join(ROOT, 'tests/programs/who-uses-startup-login-name/show.login.b');
    const expected = expectedText(expectedFixture!);
    const env = environ({ JBCLOGNAME: name!, JBASICLOGNAME: legacy! });
    const result = await c.compileAndRun([main, routine], { env });
    expect(result.status, result.stderrText).toBe(0);
    expectBytes(result.stdout, utf8(expectedText('who-uses-startup-login-name_3.stdout', { expected })));
    expectBytes(result.stderr, EMPTY);
  });
}

test.concurrent('test_who_defaults_to_posix_user_name', async () => {
  const c = nativeCompiler();
  const source = path.join(ROOT, 'tests/programs/who-defaults-to-posix-user-name.b');
  const env = environ({ USER: 'different', LOGNAME: 'different' }, ['JBCLOGNAME', 'JBASICLOGNAME']);
  const expected = posixUserName();
  const result = await c.compileAndRun(source, { env });
  expect(result.status, result.stderrText).toBe(0);
  expectBytes(result.stdout, Buffer.concat([expected, bytes('\n')]));
  expectBytes(result.stderr, EMPTY);
});

for (const [override, unixName, account, login, id] of [
  ['Pseudo', 'Unix', 'Pseudo', 'Pseudo', 'pseudo'],
  ['', 'Unix', 'Unix', 'GuideLogin', 'case-2'],
  ['', '', 'GuideLogin', 'GuideLogin', 'case-3'],
]) {
  test.concurrent(`test_account_aliases_use_startup_account_name[${id}]`, async () => {
    const c = nativeCompiler();
    const directory = path.join(ROOT, 'tests/programs/account-aliases-use-startup-account-name');
    const main = path.join(directory, 'main.b');
    const routine = path.join(directory, 'show.account.b');
    const env = environ({ JBCLOGNAME: override!, LOGNAME: unixName!, JBASICLOGNAME: 'GuideLogin' });
    const result = await c.compileAndRun([main, routine], { env });
    expect(result.status, result.stderrText).toBe(0);
    expectBytes(
      result.stdout,
      utf8(expectedText('account-aliases-use-startup-account-name.stdout', { account, login })),
    );
    expectBytes(result.stderr, EMPTY);
  });
}

test.concurrent('test_account_defaults_to_posix_user_name', async () => {
  const c = nativeCompiler();
  const source = path.join(ROOT, 'tests/programs/account-defaults-to-posix-user-name.b');
  const env = environ({}, ['JBCLOGNAME', 'LOGNAME', 'JBASICLOGNAME']);
  const expected = posixUserName();
  const result = await c.compileAndRun(source, { env });
  expect(result.status, result.stderrText).toBe(0);
  const line = Buffer.concat([expected, bytes('\n')]);
  expectBytes(result.stdout, Buffer.concat([line, line]));
  expectBytes(result.stderr, EMPTY);
});
