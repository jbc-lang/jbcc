// A port of tests/test_io.py: sequential, OS, record, list, printer and
// tape I/O statements.
import { expect, test } from 'bun:test';
import { dlopen, FFIType } from 'bun:ffi';
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import path from 'node:path';

import { CLI, ROOT, runOrThrow, nativeCompiler, expectedBytes, expectedText, jbcc, type Run } from './support.ts';

// ---------------------------------------------------------------- helpers

const latin1 = (data: Buffer | Uint8Array): string => Buffer.from(data).toString('latin1');

const b = (text: string): Buffer => Buffer.from(text, 'latin1');

/** dict(os.environ, **extra). */
function env(extra: Record<string, string>): Record<string, string> {
  return { ...(process.env as Record<string, string>), ...extra };
}

/** assert (run.returncode, run.stdout, run.stderr) == (code, stdout, stderr). */
function expectRun(run: Run, code: number, stdout: Buffer, stderr: Buffer): void {
  expect([run.status, latin1(run.stdout), latin1(run.stderr)]).toEqual([code, latin1(stdout), latin1(stderr)]);
}

/** assert a == b for bytes. */
function expectBytes(actual: Buffer, expected: Buffer): void {
  expect(latin1(actual)).toBe(latin1(expected));
}

/** assert text.encode() in haystack. */
function expectContains(haystack: Buffer, text: string): void {
  if (!haystack.includes(Buffer.from(text, 'utf8'))) {
    throw new Error(`${JSON.stringify(text)} not in ${JSON.stringify(haystack.toString('utf8'))}`);
  }
}

/** Path.glob with a single-level pattern given as a regex. */
function glob(directory: string, pattern: RegExp): string[] {
  return readdirSync(directory)
    .filter((name) => pattern.test(name))
    .map((name) => path.join(directory, name));
}

function touch(file: string): void {
  closeSync(openSync(file, 'a'));
}

async function mkfifo(file: string): Promise<void> {
  await runOrThrow(['mkfifo', file]);
}

let flockFn: ((fd: number, operation: number) => number) | undefined;

/** Hold fcntl.flock(LOCK_EX) on file, opened with mode, while fn runs. */
async function withFlock<T>(file: string, mode: 'r' | 'w', fn: () => Promise<T>): Promise<T> {
  if (!flockFn) {
    const libc = dlopen(process.platform === 'darwin' ? '/usr/lib/libSystem.B.dylib' : 'libc.so.6', {
      flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
    });
    flockFn = libc.symbols.flock as (fd: number, operation: number) => number;
  }
  const fd = openSync(file, mode);
  try {
    if (flockFn(fd, 2 /* LOCK_EX */) !== 0) throw new Error(`flock ${file} failed`);
    return await fn();
  } finally {
    closeSync(fd);
  }
}

/** bytes.splitlines(). */
function splitlines(data: Buffer): string[] {
  const lines = latin1(data).split(/\r\n|\r|\n/);
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

const io = (name: string): string => path.join(ROOT, 'tests/io', name);

// ------------------------------------------------------------------ tests

test.concurrent('test_display_alias_uses_screen_and_crt_formatting', async () => {
  const c = nativeCompiler();
  let source = io('display-screen-formatting.b');
  const result = await c.compileAndRun(source, { env: env({ JBCC_PRINT_DIR: c.directory }) });
  expectRun(result, 0, expectedBytes('display-alias-uses-screen-and-crt-formatting.stdout'), b(''));
  expect(glob(c.directory, /^unit-.*-/).map((job) => latin1(readFileSync(job)))).toEqual(['printer\n']);

  source = io('display-unassigned.b');
  const compiled = await jbcc(['--reject-unassigned-reads', source, '-o', c.cFile]);
  expect(compiled.status).not.toBe(0);
  expect(compiled.stderrText).toContain(
    expectedText('display-alias-uses-screen-and-crt-formatting.stderr', { source }),
  );
});

test.concurrent('test_footing_reserves_rows_and_closes_printer_page', async () => {
  const c = nativeCompiler();
  const source = io('footing-printer-page.b');
  const run = await c.compileAndRun(source, { env: env({ JBCC_PRINT_DIR: c.directory }) });
  expect(run.status, run.stderrText).toBe(0);
  expectBytes(run.stdout, expectedBytes('footing-reserves-rows-and-closes-printer-page.stdout'));
  const jobs = glob(c.directory, /^unit-2-/);
  expect(jobs.length).toBe(1);
  expectBytes(readFileSync(jobs[0]!), b('body\n' + '\n'.repeat(22) + 'Job    1\n'));
  expectBytes(run.stderr, b(''));
});

test.concurrent('test_sequential_block_io', async () => {
  const c = nativeCompiler();
  writeFileSync(path.join(c.directory, 'input'), b('a\r\n\xfeend'));
  writeFileSync(path.join(c.directory, 'binary'), b('x\0yz'));
  const result = await c.compileAndRun(io('block-io.b'), { cwd: c.directory });
  expect(result.status, result.stderrText).toBe(0);
  expectBytes(result.stderr, b(''));
  expectBytes(result.stdout, expectedBytes('sequential-block-io.stdout'));
  expectBytes(readFileSync(path.join(c.directory, 'output')), b('AXB'));
  expectBytes(readFileSync(path.join(c.directory, 'input')), b('a\r\n\xfeend'));
});

for (const [fixture_name, message_fixture, id] of [
  ['invalid_1.b', 'block-io-operand-diagnostics.stderr', 'invalid-1'],
  ['invalid_2.b', 'block-io-operand-diagnostics_2.stderr', 'invalid-2'],
  ['invalid_3.b', 'block-io-operand-diagnostics_2.stderr', 'invalid-3'],
  ['invalid_4.b', 'block-io-operand-diagnostics_3.stderr', 'invalid-4'],
] as const) {
  test.concurrent(`test_block_io_operand_diagnostics[${id}]`, async () => {
    const c = nativeCompiler();
    const message = expectedText(message_fixture);
    const source = path.join(ROOT, 'tests/io/block-io-operand-diagnostics', fixture_name);
    const result = await c.compileAndRun(source, { cwd: c.directory });
    expect(result.status).not.toBe(0);
    expectContains(result.stderr, expectedText('block-io-operand-diagnostics_4.stderr', { source, message }));
  });
}

test.concurrent('test_sequential_create_and_truncate', async () => {
  const c = nativeCompiler();
  writeFileSync(path.join(c.directory, 'zero'), b('old content'));
  writeFileSync(path.join(c.directory, 'input'), b('keep\n' + 'discard\n'.repeat(2000)));
  const result = await c.compileAndRun(io('seq-create.b'), { cwd: c.directory });
  expect(result.status, result.stderrText).toBe(0);
  expectBytes(result.stdout, expectedBytes('sequential-create-and-truncate.stdout'));
  expectBytes(readFileSync(path.join(c.directory, 'new')), b('winner\n'));
  expectBytes(readFileSync(path.join(c.directory, 'input')), b('keep\nreplacement\n'));
  expectBytes(readFileSync(path.join(c.directory, 'empty')), b(''));
  expectBytes(readFileSync(path.join(c.directory, 'zero')), b(''));
});

test.concurrent('test_create_null_handle', async () => {
  const c = nativeCompiler();
  const result = await c.compileAndRun(io('create-null-handle.b'), { cwd: c.directory });
  expectRun(result, 0, b('failed\n'), b(''));
});

test.concurrent('test_flush_sequential_file', async () => {
  const c = nativeCompiler();
  const result = await c.compileAndRun(io('flush-sequential-file.b'), { cwd: c.directory });
  expect(result.status, result.stderrText).toBe(0);
  expectBytes(result.stdout, expectedBytes('flush-sequential-file.stdout'));
  expectBytes(result.stderr, b(''));
});

test.concurrent('test_osopen_access_modes_and_osclose_aliases', async () => {
  const c = nativeCompiler();
  const directory = path.join(c.directory, 'search');
  mkdirSync(directory);
  const data = path.join(directory, 'payload');
  writeFileSync(data, b('old\nsecond\n'));
  const result = await c.compileAndRun(io('osopen-access-modes.b'), {
    env: env({ JEDIFILEPATH: directory }),
    cwd: c.directory,
  });
  expectRun(result, 0, expectedBytes('osopen-access-modes-and-osclose-aliases.stdout'), b(''));
  expectBytes(readFileSync(data), b('new\nsecond\n'));
  expect(existsSync(path.join(c.directory, 'missing'))).toBe(false);
});

test.concurrent('test_osclose_invalid_handle_reports_location', async () => {
  const c = nativeCompiler();
  const source = io('osclose-invalid-handle.b');
  const result = await c.compileAndRun(source, { cwd: c.directory });
  expect(result.status).not.toBe(0);
  expectContains(result.stderr, expectedText('osclose-invalid-handle-reports-location.stderr', { source }));
});

test.concurrent('test_osbread_offsets_short_reads_and_nul_conversion', async () => {
  const c = nativeCompiler();
  writeFileSync(path.join(c.directory, 'data'), b('X\0Y\nline\nz'));
  const result = await c.compileAndRun(io('osbread-offsets.b'), { cwd: c.directory });
  expectRun(result, 0, expectedBytes('osbread-offsets-short-reads-and-nul-conversion.stdout'), b(''));
});

test.concurrent('test_osbread_error_arms_and_diagnostic', async () => {
  const c = nativeCompiler();
  touch(path.join(c.directory, 'data'));
  const source = io('osbread-errors.b');
  const result = await c.compileAndRun(source, { cwd: c.directory });
  expect(result.status).not.toBe(0);
  expectBytes(result.stdout, expectedBytes('osbread-error-arms-and-diagnostic.stdout'));
  expectContains(result.stderr, expectedText('osbread-error-arms-and-diagnostic.stderr', { source }));
});

test.concurrent('test_osbwrite_round_trips_bytes_and_advances_cursor', async () => {
  const c = nativeCompiler();
  const data = path.join(c.directory, 'data');
  writeFileSync(data, b('0123456789'));
  const result = await c.compileAndRun(io('osbwrite-offsets.b'), { cwd: c.directory });
  expectRun(result, 0, expectedBytes('osbwrite-round-trips-bytes-and-advances-cursor.stdout'), b(''));
  expectBytes(readFileSync(data), b('01A\x00BC6Z89\x00\x00Q'));
});

test.concurrent('test_osbwrite_error_arms_and_diagnostic', async () => {
  const c = nativeCompiler();
  const data = path.join(c.directory, 'data');
  writeFileSync(data, b('unchanged'));
  const source = io('osbwrite-errors.b');
  const result = await c.compileAndRun(source, { cwd: c.directory });
  expect(result.status).not.toBe(0);
  expectBytes(result.stdout, expectedBytes('osbwrite-error-arms-and-diagnostic.stdout'));
  expectContains(result.stderr, expectedText('osbwrite-error-arms-and-diagnostic.stderr', { source }));
  expectBytes(readFileSync(data), b('unchanged'));
});

test.concurrent('test_oswrite_replaces_appends_and_creates_regular_files', async () => {
  const c = nativeCompiler();
  const directory = path.join(c.directory, 'search');
  mkdirSync(directory);
  const data = path.join(directory, 'payload');
  writeFileSync(data, b('old contents that should be replaced'));
  writeFileSync(path.join(c.directory, 'empty'), b('old'));
  const result = await c.compileAndRun(io('oswrite-regular-files.b'), {
    env: env({ JEDIFILEPATH: directory }),
    cwd: c.directory,
  });
  expectRun(result, 0, expectedBytes('oswrite-replaces-appends-and-creates-regular-files.stdout'), b(''));
  expectBytes(readFileSync(data), b('new\x80\n\ntail\n'));
  expectBytes(readFileSync(path.join(c.directory, 'new')), b('created\n'));
  expectBytes(readFileSync(path.join(c.directory, 'empty')), b(''));
  expect(existsSync(path.join(c.directory, 'payload'))).toBe(false);
});

test.concurrent('test_oswrite_reports_errors_before_truncating_a_locked_file', async () => {
  const c = nativeCompiler();
  const data = path.join(c.directory, 'data');
  writeFileSync(data, b('unchanged'));
  const source = io('oswrite-lock-errors.b');
  const result = await withFlock(data, 'r', () => c.compileAndRun(source, { cwd: c.directory }));
  expect(result.status).not.toBe(0);
  expectBytes(result.stdout, expectedBytes('oswrite-reports-errors-before-truncating-a-locked-file.stdout'));
  expectContains(
    result.stderr,
    expectedText('oswrite-reports-errors-before-truncating-a-locked-file.stderr', { source }),
  );
  expectBytes(readFileSync(data), b('unchanged'));
});

test.concurrent('test_osdelete_path_resolution_and_status', async () => {
  const c = nativeCompiler();
  const directory = path.join(c.directory, 'search');
  mkdirSync(directory);
  for (const file of [
    path.join(c.directory, 'local'),
    path.join(directory, 'local'),
    path.join(directory, 'payload'),
    path.join(directory, 'explicit'),
    path.join(directory, 'search'),
  ]) {
    writeFileSync(file, b('data'));
  }
  const source = io('osdelete-path-resolution.b');
  const search_path = `:${path.join(c.directory, 'missing')}::${directory}:`;
  const result = await c.compileAndRun(source, { cwd: c.directory, env: env({ JEDIFILEPATH: search_path }) });
  expectRun(result, 0, expectedBytes('osdelete-path-resolution-and-status.stdout'), b(''));
  expect(existsSync(path.join(c.directory, 'local'))).toBe(false);
  expect(existsSync(path.join(directory, 'payload'))).toBe(false);
  expect(existsSync(path.join(directory, 'explicit'))).toBe(false);
  expectBytes(readFileSync(path.join(directory, 'local')), b('data'));
  expectBytes(readFileSync(path.join(directory, 'search')), b('data'));
});

test.concurrent('test_osdelete_missing_file_and_diagnostics', async () => {
  const c = nativeCompiler();
  let source = io('osdelete-missing.b');
  const result = await c.compileAndRun(source, { cwd: c.directory, env: env({ JEDIFILEPATH: '' }) });
  expectRun(result, 0, expectedBytes('osdelete-missing-file-and-diagnostics.stdout'), b(''));

  source = io('osdelete-invalid-clause.b');
  const compiled = await jbcc([source, '-o', c.cFile]);
  expect(compiled.status).not.toBe(0);
  expect(compiled.stderrText).toContain(expectedText('osdelete-missing-file-and-diagnostics_2.stderr', { source }));
});

test.concurrent('test_deleteseq_removes_files_and_reports_status', async () => {
  const c = nativeCompiler();
  const readonly = path.join(c.directory, 'ro');
  mkdirSync(readonly);
  writeFileSync(path.join(readonly, 'c.txt'), 'three');
  chmodSync(readonly, 0o555);
  let result: Run;
  try {
    result = await c.compileAndRun(io('deleteseq.b'), { cwd: c.directory });
  } finally {
    chmodSync(readonly, 0o755);
  }
  expectRun(result, 0, expectedBytes('deleteseq-removes-files-and-reports-status.stdout'), b(''));
  expect(readFileSync(path.join(readonly, 'c.txt'), 'utf8')).toBe('three');
  expect(existsSync(path.join(c.directory, 'a.txt'))).toBe(false);
  expect(existsSync(path.join(c.directory, 'b.txt'))).toBe(false);
});

test.concurrent('test_chdir_changes_the_working_directory', async () => {
  const c = nativeCompiler();
  mkdirSync(path.join(c.directory, 'sub'));
  const result = await c.compileAndRun(io('chdir.b'), { cwd: c.directory });
  expectRun(result, 0, expectedBytes('chdir-changes-the-working-directory.stdout'), b(''));
  expect(readFileSync(path.join(c.directory, 'sub/marker'), 'utf8')).toBe('x\n');
  expect(readFileSync(path.join(c.directory, 'top'), 'utf8')).toBe('y\n');
});

test.concurrent('test_osread_regular_file_and_error_arms', async () => {
  const c = nativeCompiler();
  const directory = path.join(c.directory, 'search');
  mkdirSync(directory);
  writeFileSync(path.join(directory, 'payload'), b('a'.repeat(5000) + '\n\0z\n\n'));
  touch(path.join(c.directory, 'empty'));
  await mkfifo(path.join(c.directory, 'fifo'));
  const source = io('osread-regular-file.b');
  const result = await c.compileAndRun(source, {
    cwd: c.directory,
    env: env({ JEDIFILEPATH: `missing-first:${directory}` }),
  });
  expectRun(result, 0, expectedBytes('osread-regular-file-and-error-arms.stdout'), b(''));
});

test.concurrent('test_osread_fatal_error_requires_handler', async () => {
  const c = nativeCompiler();
  const source = io('osread-unhandled-error.b');
  const result = await c.compileAndRun(source, { cwd: c.directory });
  expect(result.status).not.toBe(0);
  expectBytes(result.stdout, b(''));
  expectContains(result.stderr, expectedText('osread-fatal-error-requires-handler.stderr', { source }));
});

/** A line reader over a child's stdout: readline() with a timeout stands
 * for select.select(..., 5) followed by proc.stdout.readline(). */
class LineReader {
  private buffer = Buffer.alloc(0);
  private done = false;
  private readonly reader;

  constructor(stream: ReadableStream<Uint8Array>) {
    this.reader = stream.getReader();
  }

  private async fill(deadline: number): Promise<boolean> {
    if (this.done) return false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), Math.max(0, deadline - Date.now()));
    });
    const chunk = await Promise.race([this.reader.read(), timeout]);
    clearTimeout(timer);
    if (chunk === null) throw new Error('timed out waiting for output');
    if (chunk.done) {
      this.done = true;
      return false;
    }
    this.buffer = Buffer.concat([this.buffer, Buffer.from(chunk.value)]);
    return true;
  }

  async readline(seconds: number): Promise<Buffer> {
    const deadline = Date.now() + seconds * 1000;
    for (;;) {
      const end = this.buffer.indexOf(10);
      if (end >= 0) {
        const line = this.buffer.subarray(0, end + 1);
        this.buffer = this.buffer.subarray(end + 1);
        return line;
      }
      if (!(await this.fill(deadline))) {
        const rest = this.buffer;
        this.buffer = Buffer.alloc(0);
        return rest;
      }
    }
  }

  async rest(seconds: number): Promise<Buffer> {
    const deadline = Date.now() + seconds * 1000;
    while (await this.fill(deadline));
    const rest = this.buffer;
    this.buffer = Buffer.alloc(0);
    return rest;
  }
}

test.concurrent('test_nobuf_uses_unbuffered_sequential_io', async () => {
  const c = nativeCompiler();
  const data = path.join(c.directory, 'data');
  writeFileSync(data, b('first\nold\n'));
  const source = io('nobuf-sequential-file.b');
  const binary = path.join(c.directory, 'nobuf');
  await runOrThrow([...CLI, '--exe', source, '-o', binary]);
  const proc = Bun.spawn([binary], { cwd: c.directory, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' });
  try {
    const stdout = new LineReader(proc.stdout);
    expectBytes(await stdout.readline(5), expectedBytes('nobuf-uses-unbuffered-sequential-io.stdout'));
    const fd = openSync(data, 'r+');
    try {
      writeSync(fd, b('new'), 0, 3, Buffer.byteLength('first\n'));
    } finally {
      closeSync(fd);
    }
    proc.stdin.write(b('continue\n'));
    await proc.stdin.flush();
    expectBytes(await stdout.readline(5), expectedBytes('nobuf-uses-unbuffered-sequential-io_2.stdout'));
    expectBytes(readFileSync(data), b('first\nnew\nvisible\n'));
    // proc.communicate(b'done\n', timeout=5)
    proc.stdin.write(b('done\n'));
    await proc.stdin.end();
    const [out, err] = await Promise.all([stdout.rest(5), new Response(proc.stderr).arrayBuffer()]);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const code = await Promise.race([
      proc.exited,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('TimeoutExpired')), 5000);
      }),
    ]);
    clearTimeout(timer);
    expectRun({ status: code, stdout: out, stderr: Buffer.from(err) } as Run, 0, b(''), b(''));
  } finally {
    if (proc.exitCode === null && proc.signalCode === null) proc.kill();
  }
});

test.concurrent('test_nobuf_failure_status_and_diagnostic', async () => {
  const c = nativeCompiler();
  writeFileSync(path.join(c.directory, 'data'), b('line\n'));
  const source = io('nobuf-errors.b');
  const result = await c.compileAndRun(source, { cwd: c.directory });
  expect(result.status).not.toBe(0);
  expectBytes(result.stdout, expectedBytes('nobuf-failure-status-and-diagnostic.stdout'));
  expectContains(result.stderr, expectedText('nobuf-failure-status-and-diagnostic.stderr', { source }));
});

test.concurrent('test_timeout_on_regular_sequential_file', async () => {
  const c = nativeCompiler();
  writeFileSync(path.join(c.directory, 'data'), b('line\nblock'));
  const result = await c.compileAndRun(io('timeout-sequential-file.b'), { cwd: c.directory });
  expect(result.status, result.stderrText).toBe(0);
  expectBytes(result.stdout, expectedBytes('timeout-on-regular-sequential-file.stdout'));
  expectBytes(result.stderr, b(''));
});

for (const [fixture_name, line] of [
  ['timeout_1.b', 1],
  ['timeout_3.b', 3],
] as const) {
  test.concurrent(`test_timeout_without_a_file[${fixture_name}-${line}]`, async () => {
    // TAFC PB201214 stops with NOT_FILE_VAR (tests/tafc/runtime-errors*.b).
    const c = nativeCompiler();
    writeFileSync(path.join(c.directory, 'data'), b('line\n'));
    const source = path.join(ROOT, 'tests/io/timeout-diagnostics', fixture_name);
    const result = await c.compileAndRun(source, { cwd: c.directory });
    expect(result.status).toBe(99);
    const tail = b(
      ' ** Error [ NOT_FILE_VAR ] **\nVariable is not an opened file descriptor , Line ' +
        String(line).padStart(5) +
        ' , Source ' +
        fixture_name +
        '\n',
    );
    expect(latin1(result.stdout).endsWith(latin1(tail)), result.stdoutText).toBe(true);
  });
}

for (const [fixture_name, line, message_fixture, id] of [
  ['timeout_2.b', 2, 'timeout-diagnostics.stderr', 'timeout-2'],
  ['timeout_4.b', 2, 'timeout-diagnostics_2.stderr', 'timeout-4'],
  ['timeout_5.b', 2, 'timeout-diagnostics_2.stderr', 'timeout-5'],
  ['timeout_6.b', 2, 'timeout-diagnostics_2.stderr', 'timeout-6'],
] as const) {
  test.concurrent(`test_timeout_diagnostics[${id}]`, async () => {
    const c = nativeCompiler();
    writeFileSync(path.join(c.directory, 'data'), b('line\n'));
    const fixtures = path.join(ROOT, 'tests/io/timeout-diagnostics');
    const message = expectedText(message_fixture);
    const source = path.join(fixtures, fixture_name);
    const result = await c.compileAndRun(source, { cwd: c.directory });
    expect(result.status).not.toBe(0);
    expectContains(result.stderr, expectedText('timeout-diagnostics_3.stderr', { source, line, message }));
  });
}

test.concurrent('test_flush_null_handle', async () => {
  const c = nativeCompiler();
  const source = io('flush-null-handle.b');
  const result = await c.compileAndRun(source);
  expect(result.status).not.toBe(0);
  expectContains(result.stderr, expectedText('flush-null-handle.stderr', { source }));
});

test.concurrent('test_fileinfo_memory_handle', async () => {
  const c = nativeCompiler();
  const run = await c.compileAndRun(io('fileinfo-memory-handle.b'), { options: ['--memory-file', 'customers'] });
  expect(run.status, run.stderrText).toBe(0);
  expectBytes(run.stdout, expectedBytes('fileinfo-memory-handle.stdout'));
  expectBytes(run.stderr, b(''));
});

test.concurrent('test_fileinfo_sequential_handle', async () => {
  const c = nativeCompiler();
  const run = await c.compileAndRun(io('fileinfo-sequential-handle.b'), { cwd: c.directory });
  expect(run.status, run.stderrText).toBe(0);
  const file = Buffer.from(path.join(realpathSync(c.directory), 'report'));
  expectBytes(
    run.stdout,
    Buffer.concat([
      expectedBytes('fileinfo-sequential-handle.stdout'),
      file,
      expectedBytes('fileinfo-sequential-handle_2.stdout'),
    ]),
  );
  expectBytes(run.stderr, b(''));
});

test.concurrent('test_fileinfo_of_a_variable_without_a_file', async () => {
  const c = nativeCompiler();
  const source = io('fileinfo-unsupported-key.b');
  const run = await c.compileAndRun(source);
  expect(run.status).not.toBe(0);
  expectContains(run.stderr, expectedText('fileinfo-unsupported-key.stderr', { source }));
});

test.concurrent('test_ioctl_filename_returns_text_and_writes_on_success', async () => {
  const c = nativeCompiler();
  const run = await c.compileAndRun(io('ioctl-memory-filename.b'), { options: ['--memory-file', 'customers'] });
  expectRun(run, 0, expectedBytes('ioctl-filename-returns-text-and-writes-on-success.stdout'), b(''));
});

test.concurrent('test_ioctl_filename_for_sequential_handle', async () => {
  const c = nativeCompiler();
  const source = io('ioctl-sequential-filename.b');
  touch(path.join(c.directory, 'report'));
  const run = await c.compileAndRun(source, { cwd: c.directory });
  expectRun(
    run,
    0,
    Buffer.concat([
      Buffer.from(path.join(realpathSync(c.directory), 'report')),
      expectedBytes('ioctl-filename-for-sequential-handle.stdout'),
    ]),
    b(''),
  );
});

test.concurrent('test_ioctl_unsupported_command', async () => {
  // A command jbcc has no backend for gives 0, with TAFC PB201214's tape
  // warning for a variable that holds no file (tests/tafc/os-files.b).
  const c = nativeCompiler();
  const run = await c.compileAndRun(io('ioctl-unsupported-command.b'));
  expect([run.status, latin1(run.stdout)]).toEqual([
    0,
    ' ** Warning [ TAPE_NOATT ] **\nNo tape drive assigned for channel 0\n0\n',
  ]);
});

test.concurrent('test_sequential_seek', async () => {
  const c = nativeCompiler();
  const file = path.join(c.directory, 'data');
  writeFileSync(file, b('abc\n12345\nlast\n'));
  const result = await c.compileAndRun(io('seek.b'), { cwd: c.directory });
  expect(result.status, result.stderrText).toBe(0);
  expectBytes(result.stdout, expectedBytes('sequential-seek.stdout'));
  expectBytes(readFileSync(file), b('aZ\n\n12345\nlast\nend\n\x00\x00gap\n'));
  expect(existsSync(path.join(c.directory, 'absent'))).toBe(false);
});

for (const [fixture_name, id] of [
  ['invalid_1.b', 'invalid-1'],
  ['invalid_2.b', 'invalid-2'],
  ['invalid_3.b', 'invalid-3'],
] as const) {
  test.concurrent(`test_seek_empty_operands[${id}]`, async () => {
    const c = nativeCompiler();
    touch(path.join(c.directory, 'data'));
    const source = path.join(ROOT, 'tests/io/seek-empty-operands', fixture_name);
    const result = await c.compileAndRun(source, { cwd: c.directory });
    expect(result.status).not.toBe(0);
    expectContains(result.stderr, expectedText('seek-empty-operands.stderr', { source }));
  });
}

test.concurrent('test_sequential_files', async () => {
  const c = nativeCompiler();
  const data = b('first\n\n' + 'x'.repeat(1100) + '\nlast');
  writeFileSync(path.join(c.directory, 'input'), data);
  const result = await c.compileAndRun(io('sequential.b'), { cwd: c.directory });
  expect(result.status, result.stderrText).toBe(0);
  expectBytes(result.stdout, expectedBytes('sequential-files.stdout'));
  expectBytes(readFileSync(path.join(c.directory, 'input')), data);
  expectBytes(readFileSync(path.join(c.directory, 'new')), b('one\nTWO\nlast\nend\n'));
});

test.concurrent('test_sequential_external_lock_and_fifo', async () => {
  const c = nativeCompiler();
  const source = io('openseq-external-lock-and-fifo.b');
  await mkfifo(path.join(c.directory, 'pipe'));
  const result = await withFlock(path.join(c.directory, 'input'), 'w', () =>
    c.compileAndRun(source, { cwd: c.directory }),
  );
  expect(result.status, result.stderrText).toBe(0);
  expectBytes(result.stdout, expectedBytes('sequential-external-lock-and-fifo.stdout'));
});

test.concurrent('test_opendev_regular_file_and_missing_file', async () => {
  const c = nativeCompiler();
  const data = path.join(c.directory, 'data');
  writeFileSync(data, b('first\nsecond\n'));
  const result = await c.compileAndRun(io('opendev-regular-file.b'), { cwd: c.directory });
  expectRun(result, 0, expectedBytes('opendev-regular-file-and-missing-file.stdout'), b(''));
  expectBytes(readFileSync(data), b('first\nchange\n'));
  expect(existsSync(path.join(c.directory, 'missing'))).toBe(false);
});

test.concurrent('test_opendev_lock_fallback_and_fifo', async () => {
  const c = nativeCompiler();
  const data = path.join(c.directory, 'data');
  touch(data);
  await mkfifo(path.join(c.directory, 'pipe'));
  let source = io('opendev-lock-and-fifo.b');
  const result = await withFlock(data, 'r', () => c.compileAndRun(source, { cwd: c.directory }));
  expectRun(result, 0, expectedBytes('opendev-lock-fallback-and-fifo.stdout'), b(''));

  source = io('opendev-missing-branch.b');
  const compiled = await jbcc([source, '-o', c.cFile]);
  expect(compiled.status).not.toBe(0);
  expect(compiled.stderrText).toContain(expectedText('opendev-lock-fallback-and-fifo.stderr', { source }));
});

test.concurrent('test_ttyget_failure_arms_and_diagnostic', async () => {
  const c = nativeCompiler();
  touch(path.join(c.directory, 'data'));
  let source = io('ttyget-errors.b');
  const result = await c.compileAndRun(source, { cwd: c.directory });
  expectRun(result, 0, expectedBytes('ttyget-failure-arms-and-diagnostic.stdout'), b(''));

  source = io('ttyget-missing-from.b');
  const compiled = await jbcc([source, '-o', c.cFile]);
  expect(compiled.status).not.toBe(0);
  expect(compiled.stderrText).toContain(expectedText('ttyget-failure-arms-and-diagnostic.stderr', { source }));
});

test.concurrent('test_ttyset_failure_arms_and_diagnostic', async () => {
  const c = nativeCompiler();
  touch(path.join(c.directory, 'data'));
  let source = io('ttyset-errors.b');
  const result = await c.compileAndRun(source, { cwd: c.directory });
  expectRun(result, 0, expectedBytes('ttyset-failure-arms-and-diagnostic.stdout'), b(''));

  source = io('ttyset-invalid-on.b');
  const compiled = await jbcc([source, '-o', c.cFile]);
  expect(compiled.status).not.toBe(0);
  expect(compiled.stderrText).toContain(expectedText('ttyset-failure-arms-and-diagnostic.stderr', { source }));
});

test.concurrent('test_sequential_routine_lifetime', async () => {
  const c = nativeCompiler();
  writeFileSync(path.join(c.directory, 'input'), b('hello\n'));
  const source = path.join(ROOT, 'tests/routines/sequential-lifetime/main.b');
  const sub = path.join(ROOT, 'tests/routines/sequential-lifetime/opener.b');
  const result = await c.compileAndRun([source, sub], { cwd: c.directory });
  expect(result.status, result.stderrText).toBe(0);
  expectBytes(result.stdout, expectedBytes('sequential-routine-lifetime.stdout'));
});

test.concurrent('test_saved_lists_across_executables', async () => {
  const c = nativeCompiler();
  const directory = path.join(c.directory, 'lists');
  mkdirSync(directory);
  const environment = env({ JBCC_LIST_DIR: directory });
  const written = await c.compileAndRun(io('write-lists.b'), { options: ['--memory-file', 'F'], env: environment });
  expectRun(written, 0, expectedBytes('saved-lists-across-executables.stdout'), b(''));
  expect(existsSync(path.join(c.directory, 'order'))).toBe(false);
  const read = await c.compileAndRun(io('read-lists.b'), { env: environment });
  expect([read.status, latin1(read.stderr)]).toEqual([0, '']);
  expectBytes(read.stdout, expectedBytes('saved-lists-across-executables_2.stdout'));

  const deleted = await c.compileAndRun(io('delete-lists.b'), { env: environment });
  expect([deleted.status, latin1(deleted.stderr)]).toEqual([0, '']);
  expectBytes(deleted.stdout, expectedBytes('saved-lists-across-executables_3.stdout'));
  const after = await c.compileAndRun(io('check-deleted-lists.b'), { env: environment });
  expectRun(after, 0, expectedBytes('saved-lists-across-executables_4.stdout'), b(''));
});

test.concurrent('test_selected_tracks_default_external_list_across_calls', async () => {
  const c = nativeCompiler();
  const main = path.join(ROOT, 'tests/routines/selected-list/main.b');
  const routine = path.join(ROOT, 'tests/routines/selected-list/replace-list.b');
  const run = await c.compileAndRun([main, routine], { env: env({ JBCC_LIST_DIR: c.directory }) });
  expect(run.status, run.stderrText).toBe(0);
  expectBytes(run.stdout, expectedBytes('selected-tracks-default-external-list-across-calls.stdout'));
  expectBytes(run.stderr, b(''));
});

test.concurrent('test_record_id_survives_loop_collection_and_return', async () => {
  const c = nativeCompiler();
  const main = path.join(ROOT, 'tests/routines/record-id/main.b');
  const routine = path.join(ROOT, 'tests/routines/record-id/select-id.b');
  const run = await c.compileAndRun([main, routine]);
  expect(run.status, run.stderrText).toBe(0);
  expectBytes(run.stdout, expectedBytes('record-id-survives-loop-collection-and-return.stdout'));
  expectBytes(run.stderr, b(''));
});

test.concurrent('test_filename_is_shared_and_independent_of_other_record_context', async () => {
  const c = nativeCompiler();
  const main = path.join(ROOT, 'tests/routines/record-filename/main.b');
  const routine = path.join(ROOT, 'tests/routines/record-filename/set-filename.b');
  const result = await c.compileAndRun([main, routine], { options: ['--memory-file', 'records'] });
  expectRun(result, 0, expectedBytes('filename-is-shared-and-independent-of-other-record-context.stdout'), b(''));
});

test.concurrent('test_record_context_survives_collection_and_changes_only_on_explicit_writes', async () => {
  const c = nativeCompiler();
  const main = path.join(ROOT, 'tests/routines/record-context/main.b');
  const routine = path.join(ROOT, 'tests/routines/record-context/seed.b');
  const run = await c.compileAndRun([main, routine], { options: ['--memory-file', 'records'] });
  expect(run.status, run.stderrText).toBe(0);
  expectBytes(
    run.stdout,
    expectedBytes('record-context-survives-collection-and-changes-only-on-explicit-writes.stdout'),
  );
  expectBytes(run.stderr, b(''));
});

test.concurrent('test_deletelist_requires_named_store', async () => {
  const c = nativeCompiler();
  const source = io('deletelist-missing-store.b');
  const result = await c.compileAndRun(source, { env: env({ JBCC_LIST_DIR: '' }) });
  expect(result.status).not.toBe(0);
  expectContains(result.stderr, expectedText('deletelist-requires-named-store.stderr', { source }));
});

test.concurrent('test_saved_list_write_failure', async () => {
  const c = nativeCompiler();
  const source = io('writelist-missing-directory.b');
  const result = await c.compileAndRun(source, { env: env({ JBCC_LIST_DIR: path.join(c.directory, 'missing') }) });
  expectRun(result, 0, expectedBytes('saved-list-write-failure.stdout'), b(''));
});

test.concurrent('test_print_units', async () => {
  const c = nativeCompiler();
  const result = await c.compileAndRun(io('print-units.b'), { env: env({ JBCC_PRINT_DIR: c.directory }) });
  expect(result.status, result.stderrText).toBe(0);
  expectBytes(result.stdout, expectedBytes('print-units.stdout'));
  const cmp = (x: string, y: string): number => (x < y ? -1 : x > y ? 1 : 0);
  const jobs = glob(c.directory, /^unit-.*-/)
    .map((p): [string, string] => [path.basename(p).split('-')[1]!, latin1(readFileSync(p))])
    .sort((x, y) => cmp(x[0], y[0]) || cmp(x[1], y[1]));
  expect(jobs).toEqual([
    ['0', 'Default    1\nfirst job\n\x0cDefault    2\n'],
    ['127', 'high\n'],
    ['2', 'Other    1\nA\tB\x0cOther    9\nseparate\nReset    1\n'],
    ['2', 'new job\n'],
  ]);
});

for (const [fixture_name, message_fixture, id] of [
  ['report_1.b', 'report-diagnostics.stderr', 'report-1'],
  ['report_2.b', 'report-diagnostics.stderr', 'report-2'],
  ['report_3.b', 'report-diagnostics_2.stderr', 'report-3'],
  ['report_4.b', 'report-diagnostics.stderr', 'report-4'],
  ['report_6.b', 'report-diagnostics_4.stderr', 'report-6'],
] as const) {
  test.concurrent(`test_report_diagnostics[${id}]`, async () => {
    const c = nativeCompiler();
    const message = expectedText(message_fixture);
    const source = path.join(ROOT, 'tests/io/report-diagnostics', fixture_name);
    const result = await c.compileAndRun(source, { env: env({ JBCC_PRINT_DIR: '' }) });
    expect(result.status).not.toBe(0);
    expectContains(result.stderr, expectedText('report-diagnostics_5.stderr', { source, message }));
  });
}

for (const [fixture_name, id] of [
  ['rewind_1.b', 'rewind-1'],
  ['rewind_2.b', 'rewind-2'],
  ['rewind_3.b', 'rewind-3'],
  ['rewind_4.b', 'rewind-4'],
] as const) {
  test.concurrent(`test_rewind_invalid_channel[${id}]`, async () => {
    const c = nativeCompiler();
    const source = path.join(ROOT, 'tests/io/rewind-invalid-channel', fixture_name);
    const result = await c.compileAndRun(source);
    expect(result.status).not.toBe(0);
    expectBytes(result.stdout, b(''));
    expectContains(result.stderr, expectedText('rewind-invalid-channel.stderr', { source }));
  });
}

for (const [fixture_name, id] of [
  ['readt_1.b', 'readt-1'],
  ['readt_2.b', 'readt-2'],
] as const) {
  test.concurrent(`test_readt_invalid_channel[${id}]`, async () => {
    const c = nativeCompiler();
    const source = path.join(ROOT, 'tests/io/readt-invalid-channel', fixture_name);
    const result = await c.compileAndRun(source);
    expect(result.status).not.toBe(0);
    expectBytes(result.stdout, b(''));
    expectContains(result.stderr, expectedText('readt-invalid-channel.stderr', { source }));
  });
}

for (const [fixture_name, diagnostic_fixture, id] of [
  ['writet_1.b', 'writet-diagnostics.stderr', 'writet-1'],
  ['writet_2.b', 'writet-diagnostics.stderr', 'writet-2'],
] as const) {
  test.concurrent(`test_writet_diagnostics[${id}]`, async () => {
    const c = nativeCompiler();
    const diagnostic = expectedText(diagnostic_fixture);
    const source = path.join(ROOT, 'tests/io/writet-diagnostics', fixture_name);
    const result = await c.compileAndRun(source);
    expect(result.status).not.toBe(0);
    expectBytes(result.stdout, b(''));
    expectContains(result.stderr, source + diagnostic);
  });
}

for (const [fixture_name, id] of [
  ['weof_1.b', 'weof-1'],
  ['weof_2.b', 'weof-2'],
  ['weof_3.b', 'weof-3'],
] as const) {
  test.concurrent(`test_weof_invalid_channel[${id}]`, async () => {
    const c = nativeCompiler();
    const source = path.join(ROOT, 'tests/io/weof-invalid-channel', fixture_name);
    const result = await c.compileAndRun(source);
    expect(result.status).not.toBe(0);
    expectBytes(result.stdout, b(''));
    expectContains(result.stderr, expectedText('weof-invalid-channel.stderr', { source }));
  });
}

test.concurrent('test_memory_files', async () => {
  const run = await nativeCompiler().compileAndRun(io('records.b'), { options: ['--memory-file', 'CUSTOMERS'] });
  expect(run.status, run.stderrText).toBe(0);
  expectBytes(run.stdout, expectedBytes('memory-files.stdout'));
});

test.concurrent('test_last_file_status', async () => {
  const c = nativeCompiler();
  writeFileSync(path.join(c.directory, 'input'), b('abc'));
  const result = await c.compileAndRun([io('last-file-status.b'), io('file-status-probe.b')], {
    options: ['--memory-file', 'F', '--memory-lock', 'F', 'busy'],
    cwd: c.directory,
  });
  expect(result.status, result.stderrText).toBe(0);
  expectBytes(result.stderr, b(''));
  expectBytes(result.stdout, expectedBytes('last-file-status.stdout'));
});

test.concurrent('test_status_wrong_argument_count', async () => {
  const c = nativeCompiler();
  const source = io('status-wrong-argument-count.b');
  const result = await jbcc([source, '-o', c.cFile]);
  expect(result.status).not.toBe(0);
  expect(result.stderrText).toContain(expectedText('status-wrong-argument-count.stderr', { source }));
});

test.concurrent('test_record_file_status', async () => {
  const result = await nativeCompiler().compileAndRun(io('file-status.b'), {
    options: ['--memory-file', 'data/customers'],
  });
  expect(result.status, result.stderrText).toBe(0);
  expectBytes(result.stdout, expectedBytes('record-file-status.stdout'));
});

test.concurrent('test_status_empty_descriptor', async () => {
  const source = io('status-empty-descriptor.b');
  const result = await nativeCompiler().compileAndRun(source);
  expect(result.status).not.toBe(0);
  expectContains(result.stderr, expectedText('status-empty-descriptor.stderr', { source }));
});

test.concurrent('test_sequential_file_status', async () => {
  const c = nativeCompiler();
  const file = path.join(c.directory, 'data');
  writeFileSync(file, b('one\ntwo\n'));
  chmodSync(file, 0o640);
  const result = await c.compileAndRun(io('sequential-file-status.b'), { cwd: c.directory });
  expect(result.status, result.stderrText).toBe(0);
  const st = statSync(file, { bigint: true });
  const identity = [st.nlink, st.uid, st.gid, st.ino, st.dev, st.rdev];
  const times: (number | bigint)[] = [];
  const epoch = Date.UTC(1967, 11, 31);
  for (const seconds of [st.mtimeNs / 10n ** 9n, st.ctimeNs / 10n ** 9n]) {
    // datetime.fromtimestamp: local time.
    const t = new Date(Number(seconds) * 1000);
    times.push(
      t.getHours() * 3600 + t.getMinutes() * 60 + t.getSeconds(),
      Math.round((Date.UTC(t.getFullYear(), t.getMonth(), t.getDate()) - epoch) / 86400000),
    );
  }
  expect(splitlines(result.stdout)).toEqual([
    latin1(expectedBytes('sequential-file-status.stdout')),
    identity.map(String).join(','),
    [...times, 0].map(String).join(','),
    latin1(Buffer.from(realpathSync(file))),
    latin1(expectedBytes('sequential-file-status_2.stdout')),
    latin1(expectedBytes('sequential-file-status_3.stdout')),
  ]);
});

test.concurrent('test_openpath', async () => {
  const result = await nativeCompiler().compileAndRun(io('openpath.b'), {
    options: ['--memory-file', 'data/customers', '--memory-file', '/records/customers'],
  });
  expect(result.status, result.stderrText).toBe(0);
  expectBytes(result.stdout, expectedBytes('openpath.stdout'));
});

test.concurrent('test_record_file_close', async () => {
  const result = await nativeCompiler().compileAndRun(io('close.b'), {
    options: ['--memory-file', 'F', '--memory-file', 'G', '--memory-lock', 'F', 'foreign'],
  });
  expect(result.status, result.stderrText).toBe(0);
  expectBytes(result.stdout, expectedBytes('record-file-close.stdout'));
});

test.concurrent('test_close_by_reference_retires_local_cleanup', async () => {
  const main = io('close-by-reference-retires-local-cleanup/main.b');
  const opener = io('close-by-reference-retires-local-cleanup/opener.b');
  const closer = io('close-by-reference-retires-local-cleanup/closer.b');
  const result = await nativeCompiler().compileAndRun([main, opener, closer], { options: ['--memory-file', 'F'] });
  expect(result.status, result.stderrText).toBe(0);
  expectBytes(result.stdout, expectedBytes('close-by-reference-retires-local-cleanup.stdout'));
});

test.concurrent('test_open_sections', async () => {
  const run = await nativeCompiler().compileAndRun(io('open-sections.b'), {
    options: [
      '--memory-file',
      'CUSTOMERS',
      '--memory-dict',
      'CUSTOMERS',
      '--memory-file',
      'DATA.ONLY',
      '--memory-dict',
      'DICT.ONLY',
    ],
  });
  expect(run.status, run.stderrText).toBe(0);
  expectBytes(run.stdout, expectedBytes('open-sections.stdout'));
  expectBytes(run.stderr, b(''));
});

test.concurrent('test_delete_records', async () => {
  const c = nativeCompiler();
  let run = await c.compileAndRun(io('delete.b'), {
    options: ['--memory-file', 'CUSTOMERS', '--memory-file', 'OTHER'],
  });
  expect(run.status, run.stderrText).toBe(0);
  expectBytes(run.stdout, expectedBytes('delete-records.stdout'));
  expectBytes(run.stderr, b(''));

  const source = io('delete-records.b');
  run = await c.compileAndRun(source);
  expect(run.status).not.toBe(0);
  expectContains(run.stderr, expectedText('delete-records.stderr', { source }));
});

test.concurrent('test_delete_locked_dispatch', async () => {
  const run = await nativeCompiler().compileAndRun(io('delete-locked.b'), {
    options: ['--memory-file', 'Records', '--memory-lock', 'Records', 'busy'],
  });
  expectRun(run, 0, expectedBytes('delete-locked-dispatch.stdout'), b(''));
});

test.concurrent('test_file_lock_and_unlock', async () => {
  const options = ['--memory-file', 'Free', '--memory-file', 'Busy', '--memory-lock', 'Busy', 'held'];
  const run = await nativeCompiler().compileAndRun(io('file-lock.b'), { options });
  expectRun(run, 0, expectedBytes('file-lock-and-unlock.stdout'), b(''));
});

test.concurrent('test_clearfile', async () => {
  const c = nativeCompiler();
  let run = await c.compileAndRun(io('clearfile.b'), {
    options: ['--memory-file', 'CUSTOMERS', '--memory-file', 'OTHER'],
  });
  expect(run.status, run.stderrText).toBe(0);
  expectBytes(run.stdout, expectedBytes('clearfile.stdout'));
  expectBytes(run.stderr, b(''));

  const source = io('clearfile/clearfile.b');
  run = await c.compileAndRun(source);
  expect(run.status).not.toBe(0);
  expectContains(run.stderr, expectedText('clearfile.stderr', { source }));
});

test.concurrent('test_clearfile_locked_dispatch_preserves_records', async () => {
  const result = await nativeCompiler().compileAndRun(io('clearfile-locked-dispatch-preserves-records.b'), {
    options: ['--memory-file', 'Busy', '--memory-file', 'Free', '--memory-lock', 'Busy', 'held'],
  });
  expectRun(result, 0, expectedBytes('clearfile-locked-dispatch-preserves-records.stdout'), b(''));
});

test.concurrent('test_read_setting_uses_record_status_and_branch_order', async () => {
  const source = io('read-setting-uses-record-status-and-branch-order.b');
  const result = await nativeCompiler().compileAndRun(source, { options: ['--memory-file', 'Sample'] });
  expectRun(result, 0, expectedBytes('read-setting-uses-record-status-and-branch-order.stdout'), b(''));
});

for (const [fixture_name, diagnostic_fixture, id] of [
  ['read-setting_1.b', 'read-setting-requires-destination-and-conditional-arm.stderr', 'read-setting-1'],
  ['read-setting_2.b', 'read-setting-requires-destination-and-conditional-arm_2.stderr', 'read-setting-2'],
] as const) {
  test.concurrent(`test_read_setting_requires_destination_and_conditional_arm[${id}]`, async () => {
    const c = nativeCompiler();
    const diagnostic = expectedText(diagnostic_fixture);
    const source = io(`read-setting-requires-destination-and-conditional-arm/${fixture_name}`);
    const result = await jbcc([source, '-o', c.cFile]);
    expect(result.status).not.toBe(0);
    expect(result.stderrText).toContain(`${source}${diagnostic}`);
  });
}

test.concurrent('test_readu', async () => {
  const run = await nativeCompiler().compileAndRun([io('readu.b'), io('reopen.b')], {
    options: ['--memory-file', 'F', '--memory-lock', 'F', 'busy'],
  });
  expect(run.status, run.stderrText).toBe(0);
  expectBytes(run.stdout, expectedBytes('readu.stdout'));
  expectBytes(run.stderr, b(''));
});

test.concurrent('test_readu_unhandled_fixture_conflict', async () => {
  const source = io('readu-unhandled-fixture-conflict.b');
  const run = await nativeCompiler().compileAndRun(source, {
    options: ['--memory-file', 'F', '--memory-lock', 'F', 'busy'],
  });
  expect(run.status).not.toBe(0);
  expectContains(run.stderr, expectedText('readu-unhandled-fixture-conflict.stderr', { source }));
});

test.concurrent('test_recordlocku_reserves_key_and_reports_contention', async () => {
  const source = io('recordlocku-reserves-key-and-reports-contention.b');
  const run = await nativeCompiler().compileAndRun(source, {
    options: ['--memory-file', 'F', '--memory-lock', 'F', 'busy'],
  });
  expect(run.status, run.stderrText).toBe(0);
  expectBytes(run.stdout, expectedBytes('recordlocku-reserves-key-and-reports-contention.stdout'));
  expectBytes(run.stderr, b(''));
});

test.concurrent('test_recordlocku_unhandled_contention_reports_call_site', async () => {
  const source = io('recordlocku-unhandled-contention-reports-call-site.b');
  const run = await nativeCompiler().compileAndRun(source, {
    options: ['--memory-file', 'F', '--memory-lock', 'F', 'busy'],
  });
  expect(run.status).not.toBe(0);
  expectContains(run.stderr, expectedText('recordlocku-unhandled-contention-reports-call-site.stderr', { source }));
});

test.concurrent('test_release_on_error_reports_invalid_files_and_preserves_foreign_locks', async () => {
  const source = io('release-on-error-reports-invalid-files-and-preserves-foreign-locks.b');
  const result = await nativeCompiler().compileAndRun(source, {
    options: ['--memory-file', 'F', '--memory-file', 'G', '--memory-lock', 'F', 'busy'],
  });
  expectRun(
    result,
    0,
    expectedBytes('release-on-error-reports-invalid-files-and-preserves-foreign-locks.stdout'),
    b(''),
  );
});

test.concurrent('test_assign_system_resets_blocked_record_lock_counter', async () => {
  const source = io('assign-system-resets-blocked-record-lock-counter.b');
  const run = await nativeCompiler().compileAndRun(source, {
    options: ['--memory-file', 'F', '--memory-lock', 'F', 'busy'],
  });
  expect(run.status, run.stderrText).toBe(0);
  expectBytes(run.stdout, expectedBytes('assign-system-resets-blocked-record-lock-counter.stdout'));
  expectBytes(run.stderr, b(''));
});

for (const [fixture_name, diagnostic_fixture, id] of [
  ['assign-system_1.b', 'assign-system-diagnostics.stderr', 'assign-system-1'],
] as const) {
  test.concurrent(`test_assign_system_diagnostics[${id}]`, async () => {
    const diagnostic = expectedText(diagnostic_fixture);
    const source = io(`assign-system-diagnostics/${fixture_name}`);
    const run = await nativeCompiler().compileAndRun(source);
    expect(run.status).not.toBe(0);
    expectContains(run.stderr, expectedText('assign-system-diagnostics_4.stderr', { source, diagnostic }));
  });
}

test.concurrent('test_readv', async () => {
  const c = nativeCompiler();
  let run = await c.compileAndRun(io('readv.b'), { options: ['--memory-file', 'CUSTOMERS'] });
  expect(run.status, run.stderrText).toBe(0);
  expectBytes(run.stdout, expectedBytes('readv.stdout'));
  expectBytes(run.stderr, b(''));

  const source = io('readv/readv.b');
  run = await c.compileAndRun(source);
  expect(run.status).not.toBe(0);
  expectContains(run.stderr, expectedText('readv.stderr', { source }));
});

test.concurrent('test_readvu', async () => {
  const run = await nativeCompiler().compileAndRun(io('readvu.b'), {
    options: ['--memory-file', 'F', '--memory-lock', 'F', 'busy'],
  });
  expect(run.status, run.stderrText).toBe(0);
  expectBytes(run.stdout, expectedBytes('readvu.stdout'));
  expectBytes(run.stderr, b(''));
});

for (const [fixture_name, diagnostic_fixture, id] of [
  ['readvu_1.b', 'readvu-diagnostics.stderr', 'readvu-1'],
  ['readvu_2.b', 'readvu-diagnostics_2.stderr', 'readvu-2'],
] as const) {
  test.concurrent(`test_readvu_diagnostics[${id}]`, async () => {
    const diagnostic = expectedText(diagnostic_fixture);
    const source = io(`readvu-diagnostics/${fixture_name}`);
    const run = await nativeCompiler().compileAndRun(source, {
      options: ['--memory-file', 'F', '--memory-lock', 'F', 'busy'],
    });
    expect(run.status).not.toBe(0);
    expectContains(run.stderr, expectedText('readvu-diagnostics_3.stderr', { source, diagnostic }));
  });
}

test.concurrent('test_write_setting_and_on_error', async () => {
  const result = await nativeCompiler().compileAndRun(io('write-error.b'), {
    options: ['--memory-file', 'F', '--memory-lock', 'F', 'busy'],
  });
  expect(result.status, result.stderrText).toBe(0);
  expectBytes(result.stderr, b(''));
  expectBytes(result.stdout, expectedBytes('write-setting-and-on-error.stdout'));
});

test.concurrent('test_write_on_error_diagnostics', async () => {
  const c = nativeCompiler();
  let source = io('write-on-error-diagnostics/write.b');
  const result = await jbcc([source, '-o', c.cFile]);
  expect(result.status).not.toBe(0);
  expect(result.stderrText).toContain(expectedText('write-on-error-diagnostics.stderr', { source }));
  source = io('write-on-error-diagnostics/write-variant-2.b');
  const run = await c.compileAndRun(source);
  expect(run.status).not.toBe(0);
  expectContains(run.stderr, expectedText('write-on-error-diagnostics_2.stderr', { source }));
});

test.concurrent('test_writeu', async () => {
  const result = await nativeCompiler().compileAndRun(io('writeu.b'), {
    options: ['--memory-file', 'F', '--memory-lock', 'F', 'busy'],
  });
  expect(result.status, result.stderrText).toBe(0);
  expectBytes(result.stderr, b(''));
  expectBytes(result.stdout, expectedBytes('writeu.stdout'));
});

test.concurrent('test_writeu_unhandled_failure', async () => {
  const source = io('writeu-unhandled-failure.b');
  const result = await nativeCompiler().compileAndRun(source);
  expect(result.status).not.toBe(0);
  expectContains(result.stderr, expectedText('writeu-unhandled-failure.stderr', { source }));
});

test.concurrent('test_writev_and_writevu', async () => {
  const result = await nativeCompiler().compileAndRun(io('writev.b'), {
    options: ['--memory-file', 'F', '--memory-lock', 'F', 'busy'],
  });
  expect(result.status, result.stderrText).toBe(0);
  expectBytes(result.stderr, b(''));
  expectBytes(result.stdout, expectedBytes('writev-and-writevu.stdout'));
});

for (const [fixture_name, op, id] of [
  ['writev_1.b', 'WRITEV', 'writev-1'],
  ['writev_2.b', 'WRITEVU', 'writev-2'],
  ['writev_3.b', 'WRITEV', 'writev-3'],
  ['writev_4.b', 'WRITEVU', 'writev-4'],
] as const) {
  test.concurrent(`test_writev_field_number_diagnostics[${id}]`, async () => {
    const source = io(`writev-field-number-diagnostics/${fixture_name}`);
    const result = await nativeCompiler().compileAndRun(source);
    expect(result.status).not.toBe(0);
    expectContains(result.stderr, expectedText('writev-field-number-diagnostics.stderr', { source, op }));
  });
}

test.concurrent('test_inmat_dimensions_and_latest_load', async () => {
  const result = await nativeCompiler().compileAndRun([io('inmat.b'), io('inmat-shape.b')], {
    options: ['--memory-file', 'F', '--memory-lock', 'F', 'busy'],
  });
  expect(result.status, result.stderrText).toBe(0);
  expectBytes(result.stderr, b(''));
  expectBytes(result.stdout, expectedBytes('inmat-dimensions-and-latest-load.stdout'));
});

test.concurrent('test_inmat_requires_a_matrix_argument', async () => {
  const source = io('inmat-requires-a-matrix-argument.b');
  const result = await jbcc([source, '-o', nativeCompiler().cFile]);
  expect(result.status).not.toBe(0);
  expect(result.stderrText).toContain(expectedText('inmat-requires-a-matrix-argument.stderr', { source }));
});

test.concurrent('test_matread', async () => {
  const c = nativeCompiler();
  let run = await c.compileAndRun(io('matread.b'), { options: ['--memory-file', 'CUSTOMERS'] });
  expect(run.status, run.stderrText).toBe(0);
  expectBytes(run.stdout, expectedBytes('matread.stdout'));
  expectBytes(run.stderr, b(''));

  let source = io('matread/matread.b');
  run = await jbcc([source, '-o', c.cFile]);
  expect(run.status).not.toBe(0);
  expect(run.stderrText).toContain(expectedText('matread.stderr', { source }));
  // MATREAD takes no lock, so its LOCKED clause never runs; with no default
  // file open it stops with NOT_FILE_VAR (TAFC PB201214,
  // tests/tafc/runtime-errors*.b).
  source = io('matread/matread-variant-2.b');
  run = await c.compileAndRun(source);
  expect(run.status).toBe(99);
  expect(latin1(run.stdout).startsWith(' ** Error [ NOT_FILE_VAR ] **'), run.stdoutText).toBe(true);
});

test.concurrent('test_matreadu', async () => {
  const run = await nativeCompiler().compileAndRun(io('matreadu.b'), {
    options: ['--memory-file', 'F', '--memory-lock', 'F', 'busy'],
  });
  expect(run.status, run.stderrText).toBe(0);
  expectBytes(run.stdout, expectedBytes('matreadu.stdout'));
  expectBytes(run.stderr, b(''));
});

test.concurrent('test_matwrite', async () => {
  const c = nativeCompiler();
  let run = await c.compileAndRun(io('matwrite.b'), {
    options: ['--memory-file', 'EXPLICIT', '--memory-file', 'DEFAULT'],
  });
  expect(run.status, run.stderrText).toBe(0);
  expectBytes(run.stdout, expectedBytes('matwrite.stdout'));
  expectBytes(run.stderr, b(''));
  const source = io('matwrite/matwrite.b');
  // An unassigned element is '' (tests/tafc/unassigned-matrix.b).
  run = await c.compileAndRun(source, { options: ['--memory-file', 'F'] });
  expect([run.status, latin1(run.stderr)]).toEqual([0, '']);
});

test.concurrent('test_formlist_takes_a_list_number_past_10', async () => {
  // TAFC PB201214 compiles it and warns AMEND_CONSTANT at runtime.
  const source = path.join(ROOT, 'tests/programs/formlist-invalid-number.b');
  const run = await nativeCompiler().compileAndRun(source);
  expect([run.status, latin1(run.stdout)]).toEqual([0, '']);
});

test.concurrent('test_file_select', async () => {
  const c = nativeCompiler();
  let run = await c.compileAndRun(io('select.b'), { options: ['--memory-file', 'F'] });
  expect(run.status, run.stderrText).toBe(0);
  expectBytes(run.stdout, expectedBytes('file-select.stdout'));
  expectBytes(run.stderr, b(''));
  // A list number past 10 compiles; TAFC PB201214 warns AMEND_CONSTANT.
  run = await c.compileAndRun(io('file-select.b'));
  expectBytes(run.stdout, b(''));
});

test.concurrent('test_sselect_file', async () => {
  const result = await nativeCompiler().compileAndRun(io('sselect.b'), { options: ['--memory-file', 'F'] });
  expect(result.status, result.stderrText).toBe(0);
  expectBytes(result.stderr, b(''));
  expectBytes(result.stdout, expectedBytes('sselect-file.stdout'));
});

test.concurrent('test_sselect_diagnostics', async () => {
  const c = nativeCompiler();
  let source = io('sselect-diagnostics/sselect.b');
  let run = await c.compileAndRun(source);
  expectBytes(run.stdout, b(''));
  source = io('sselect-diagnostics/sselect-variant-2.b');
  run = await c.compileAndRun(source);
  expect(run.status).not.toBe(0);
  expectContains(run.stderr, expectedText('sselect-diagnostics_2.stderr', { source }));
});

test.concurrent('test_clearselect', async () => {
  const c = nativeCompiler();
  let run = await c.compileAndRun(io('clearselect.b'), { options: ['--memory-file', 'F'] });
  expect(run.status, run.stderrText).toBe(0);
  expectBytes(run.stdout, expectedBytes('clearselect.stdout'));
  expectBytes(run.stderr, b(''));
  let source = io('clearselect/clearselect.b');
  run = await jbcc([source, '-o', c.cFile]);
  expect(run.status).not.toBe(0);
  expect(run.stderrText).toContain(expectedText('clearselect.stderr', { source }));
  source = io('clearselect/clearselect-variant-2.b');
  run = await c.compileAndRun(source);
  expect(run.status).not.toBe(0);
  expectContains(run.stderr, expectedText('clearselect_2.stderr', { source }));
});
