// A port of tests/test_terminal.py: terminal, input and clock behaviour.
//
// The Python tests drive pseudo-terminals with os.openpty and termios. Bun's
// own `terminal` spawn option puts every stdio stream of the child on a new
// pty and exposes neither c_cc nor the line speeds, so this file reaches
// libc through bun:ffi instead: openpty, tcgetattr/tcsetattr, cfget/cfset
// speed, ttyname, poll, read, pipe and ioctl(FIOCLEX). A window size is set
// through openpty's winsize argument (ioctl is variadic, which bun:ffi cannot
// call with a pointer on Apple arm64). The controlling-terminal launcher of
// test_break_key_controls_terminal_interrupts is a small Bun script doing
// ioctl(0, TIOCSCTTY) and execv, in place of the Python `-c` launcher.
import { expect, test } from 'bun:test';
import { dlopen, ptr, type Pointer } from 'bun:ffi';
import { closeSync, openSync, readFileSync, readdirSync, writeFileSync, writeSync } from 'node:fs';
import path from 'node:path';

import {
  CLI,
  C_FLAGS,
  ROOT,
  runOrThrow,
  nativeCompiler,
  expectedBytes,
  expectedText,
  run,
  type Run,
} from './support.ts';

// ------------------------------------------------------------------ libc

const DARWIN = process.platform === 'darwin';

const T = DARWIN
  ? {
      IGNBRK: 0x1,
      BRKINT: 0x2,
      OPOST: 0x1,
      CSIZE: 0x300,
      CS8: 0x300,
      CSTOPB: 0x400,
      PARENB: 0x1000,
      ISIG: 0x80,
      ICANON: 0x100,
      ECHO: 0x8,
      ECHONL: 0x10,
      PENDIN: 0x20000000,
      VINTR: 8,
      VERASE: 3,
      VMIN: 16,
      VTIME: 17,
      B9600: 9600,
      NCCS: 20,
      TIOCSCTTY: 0x20007461,
      FIOCLEX: 0x20006601,
    }
  : {
      IGNBRK: 0x1,
      BRKINT: 0x2,
      OPOST: 0x1,
      CSIZE: 0x30,
      CS8: 0x30,
      CSTOPB: 0x40,
      PARENB: 0x100,
      ISIG: 0x1,
      ICANON: 0x2,
      ECHO: 0x8,
      ECHONL: 0x40,
      PENDIN: 0x4000,
      VINTR: 0,
      VERASE: 2,
      VMIN: 6,
      VTIME: 5,
      B9600: 0o15,
      NCCS: 32,
      TIOCSCTTY: 0x540e,
      FIOCLEX: 0x5451,
    };
const TCSANOW = 0;
// struct termios: darwin has 8-byte tcflag_t and speed_t, linux 4-byte ones
// and a c_line byte before c_cc.
const FLAG_SIZE = DARWIN ? 8 : 4;
const CC_OFFSET = DARWIN ? 32 : 17;
const TERMIOS_SIZE = DARWIN ? 72 : 60;
const LIBC = DARWIN ? '/usr/lib/libSystem.B.dylib' : 'libc.so.6';
const SPEED = DARWIN ? 'u64' : 'u32';

const libc = dlopen(LIBC, {
  tcgetattr: { args: ['i32', 'ptr'], returns: 'i32' },
  tcsetattr: { args: ['i32', 'i32', 'ptr'], returns: 'i32' },
  cfgetispeed: { args: ['ptr'], returns: SPEED },
  cfgetospeed: { args: ['ptr'], returns: SPEED },
  cfsetispeed: { args: ['ptr', SPEED], returns: 'i32' },
  cfsetospeed: { args: ['ptr', SPEED], returns: 'i32' },
  ttyname: { args: ['i32'], returns: 'cstring' },
  poll: { args: ['ptr', DARWIN ? 'u32' : 'u64', 'i32'], returns: 'i32' },
  read: { args: ['i32', 'ptr', 'u64'], returns: 'i64' },
  pipe: { args: ['ptr'], returns: 'i32' },
  ioctl: { args: ['i32', 'u64', 'u64'], returns: 'i32' },
});

// glibc 2.42 and later take baud rates as speed_t (B9600 is 9600, as
// Python's termios.B9600 then says); earlier ones take the codes, and
// reject cfsetispeed(9600) with EINVAL.
if (!DARWIN) {
  const probe = Buffer.alloc(TERMIOS_SIZE);
  (T as { B9600: number }).B9600 = libc.symbols.cfsetispeed(ptr(probe), 9600 as never) === 0 ? 9600 : 0o15;
}

function openptyLib() {
  const spec = { openpty: { args: ['ptr', 'ptr', 'ptr', 'ptr', 'ptr'], returns: 'i32' } } as const;
  if (DARWIN) return dlopen(LIBC, spec);
  try {
    return dlopen('libc.so.6', spec);
  } catch {
    return dlopen('libutil.so.1', spec);
  }
}
const util = openptyLib();

type Pty = { master: number; slave: number };

/** os.openpty, with an optional window size (rows, cols). Both ends are
 * close-on-exec, as Python's are. */
function openpty(winsize?: [number, number]): Pty {
  const fds = new Int32Array(2);
  const size = winsize ? new Uint16Array([winsize[0], winsize[1], 0, 0]) : null;
  const status = util.symbols.openpty(ptr(fds), ptr(fds, 4), null, null, size ? ptr(size) : null);
  if (status !== 0) throw new Error('openpty failed');
  for (const fd of fds) libc.symbols.ioctl(fd, T.FIOCLEX, 0);
  return { master: fds[0]!, slave: fds[1]! };
}

function closePty(pty: Pty) {
  closeSync(pty.master);
  closeSync(pty.slave);
}

function ttyname(fd: number): string {
  const name = libc.symbols.ttyname(fd);
  if (!name) throw new Error('ttyname failed');
  return name.toString();
}

/** termios.tcgetattr's [iflag, oflag, cflag, lflag, ispeed, ospeed, cc]. */
type Mode = {
  iflag: number;
  oflag: number;
  cflag: number;
  lflag: number;
  ispeed: number;
  ospeed: number;
  cc: number[];
};

function rawAttr(fd: number): Buffer {
  const buffer = Buffer.alloc(TERMIOS_SIZE);
  if (libc.symbols.tcgetattr(fd, ptr(buffer)) !== 0) throw new Error('tcgetattr failed');
  return buffer;
}

function flag(buffer: Buffer, index: number): number {
  return DARWIN ? Number(buffer.readBigUInt64LE(index * 8)) : buffer.readUInt32LE(index * 4);
}

function tcgetattr(fd: number): Mode {
  const buffer = rawAttr(fd);
  return {
    iflag: flag(buffer, 0),
    oflag: flag(buffer, 1),
    cflag: flag(buffer, 2),
    lflag: flag(buffer, 3),
    ispeed: Number(libc.symbols.cfgetispeed(ptr(buffer))),
    ospeed: Number(libc.symbols.cfgetospeed(ptr(buffer))),
    cc: [...buffer.subarray(CC_OFFSET, CC_OFFSET + T.NCCS)],
  };
}

function tcsetattr(fd: number, mode: Mode) {
  const buffer = rawAttr(fd);
  [mode.iflag, mode.oflag, mode.cflag, mode.lflag].forEach((value, index) => {
    if (DARWIN) buffer.writeBigUInt64LE(BigInt(value >>> 0), index * FLAG_SIZE);
    else buffer.writeUInt32LE(value >>> 0, index * FLAG_SIZE);
  });
  Buffer.from(mode.cc).copy(buffer, CC_OFFSET);
  const speed = (value: number) => (DARWIN ? BigInt(value) : value) as never;
  libc.symbols.cfsetispeed(ptr(buffer), speed(mode.ispeed));
  libc.symbols.cfsetospeed(ptr(buffer), speed(mode.ospeed));
  if (libc.symbols.tcsetattr(fd, TCSANOW, ptr(buffer)) !== 0) throw new Error('tcsetattr failed');
}

/** The mode with BSD's pending-input flag cleared, as the Python tests
 * clear termios.PENDIN before comparing. */
function withoutPendin(mode: Mode): Mode {
  return { ...mode, lflag: mode.lflag & ~T.PENDIN };
}

/** A pipe already holding these bytes, its write end closed. */
function preloadedPipe(data: string): number {
  const fds = new Int32Array(2);
  if (libc.symbols.pipe(ptr(fds)) !== 0) throw new Error('pipe failed');
  writeSync(fds[1]!, Buffer.from(data, 'latin1'));
  closeSync(fds[1]!);
  return fds[0]!;
}

// ----------------------------------------------------- reading descriptors

function readable(fd: number): boolean {
  const pollfd = new Int32Array([fd, 1]); // events = POLLIN, revents = 0
  const ready = libc.symbols.poll(ptr(pollfd), 1 as never, 0);
  return ready > 0;
}

function sleep(seconds: number) {
  return Bun.sleep(seconds * 1000);
}

/** select([fd], [], [], timeout): wait without blocking the event loop. */
async function select(fd: number, timeout: number): Promise<boolean> {
  const deadline = performance.now() + timeout * 1000;
  for (;;) {
    if (readable(fd)) return true;
    if (performance.now() >= deadline) return false;
    await sleep(0.005);
  }
}

/** os.read(fd, size). */
function osRead(fd: number, size: number): Buffer {
  const buffer = Buffer.alloc(size);
  const count = Number(libc.symbols.read(fd, ptr(buffer), size));
  if (count < 0) throw new Error(`read(${fd}) failed`);
  return buffer.subarray(0, count);
}

function latin1(data: Buffer | Uint8Array): string {
  return Buffer.from(data).toString('latin1');
}

/** Read the pty until it stays quiet for half a second. */
async function read_until_quiet(master: number, output: Buffer): Promise<Buffer> {
  while (await select(master, 0.5)) output = Buffer.concat([output, osRead(master, 1024)]);
  return output;
}

async function read_until(fd: number, marker: string): Promise<Buffer> {
  let data = Buffer.alloc(0);
  const end = Buffer.from(marker, 'latin1');
  while (!endsWith(data, end)) {
    expect(await select(fd, 5), latin1(data)).toBe(true);
    data = Buffer.concat([data, osRead(fd, 1024)]);
  }
  return data;
}

function endsWith(data: Buffer, end: Buffer): boolean {
  return data.length >= end.length && data.subarray(data.length - end.length).equals(end);
}

function writeMaster(master: number, data: string | Buffer) {
  writeSync(master, typeof data === 'string' ? Buffer.from(data, 'latin1') : data);
}

// --------------------------------------------------------------- processes

/** The bytes a child writes to a pipe, collected as they come, so a test can
 * wait for them as it would with select and os.read. */
class Pipe {
  data = Buffer.alloc(0);
  ended = false;
  readonly done: Promise<void>;

  constructor(stream: ReadableStream<Uint8Array>) {
    this.done = (async () => {
      for await (const chunk of stream) this.data = Buffer.concat([this.data, Buffer.from(chunk)]);
      this.ended = true;
    })();
  }

  /** Wait until the condition holds on the collected data, at most timeout
   * seconds; false on a timeout or end of file. */
  async until(condition: (data: Buffer) => boolean, timeout: number): Promise<boolean> {
    const deadline = performance.now() + timeout * 1000;
    while (!condition(this.data)) {
      if (this.ended || performance.now() >= deadline) return condition(this.data);
      await sleep(0.005);
    }
    return true;
  }

  take(count = this.data.length): Buffer {
    const taken = this.data.subarray(0, count);
    this.data = this.data.subarray(count);
    return taken;
  }

  /** proc.stdout.readline() after select said the pipe is readable. */
  async readline(): Promise<Buffer> {
    await this.until((data) => data.includes(10), 5);
    const end = this.data.indexOf(10);
    return this.take(end < 0 ? this.data.length : end + 1);
  }

  async rest(): Promise<Buffer> {
    await this.done;
    return this.take();
  }
}

type Stdio = number | 'pipe' | 'ignore' | Buffer;

/** subprocess.Popen. */
class Popen {
  readonly child: ReturnType<typeof Bun.spawn>;
  readonly stdout: Pipe | null;
  readonly stderr: Pipe | null;

  constructor(
    command: readonly string[],
    options: {
      stdin?: Stdio;
      stdout?: Stdio;
      stderr?: Stdio;
      env?: Record<string, string>;
      argv0?: string;
      detached?: boolean;
    } = {},
  ) {
    this.child = Bun.spawn([...command], {
      stdin: options.stdin ?? 'inherit',
      stdout: options.stdout ?? 'inherit',
      stderr: options.stderr ?? 'inherit',
      env: options.env ?? (process.env as Record<string, string>),
      argv0: options.argv0,
      detached: options.detached,
    } as Parameters<typeof Bun.spawn>[1]);
    this.stdout = options.stdout === 'pipe' ? new Pipe(this.child.stdout as ReadableStream<Uint8Array>) : null;
    this.stderr = options.stderr === 'pipe' ? new Pipe(this.child.stderr as ReadableStream<Uint8Array>) : null;
  }

  /** proc.poll() is None. */
  get running(): boolean {
    return this.child.exitCode === null && this.child.signalCode === null;
  }

  get returncode(): number | null {
    if (this.child.signalCode) return -SIGNALS[this.child.signalCode]!;
    return this.child.exitCode;
  }

  writeStdin(data: string) {
    const sink = this.child.stdin as import('bun').FileSink;
    sink.write(Buffer.from(data, 'latin1'));
    sink.flush();
  }

  closeStdin() {
    (this.child.stdin as import('bun').FileSink).end();
  }

  /** proc.wait(timeout): the return code; throws on a timeout. */
  async wait(timeout: number): Promise<number> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<'timeout'>((resolve) => (timer = setTimeout(() => resolve('timeout'), timeout * 1000)));
    const outcome = await Promise.race([this.child.exited, expired]);
    clearTimeout(timer);
    if (outcome === 'timeout') throw new Error(`TimeoutExpired after ${timeout} s`);
    return this.returncode!;
  }

  /** proc.communicate(input, timeout): [stdout, stderr]. */
  async communicate(timeout: number, input?: string): Promise<[Buffer, Buffer]> {
    if (input !== undefined) {
      this.writeStdin(input);
      this.closeStdin();
    }
    await this.wait(timeout);
    return [
      this.stdout ? await this.stdout.rest() : Buffer.alloc(0),
      this.stderr ? await this.stderr.rest() : Buffer.alloc(0),
    ];
  }

  terminate() {
    this.child.kill('SIGTERM');
  }

  kill() {
    if (this.running) this.child.kill('SIGKILL');
  }
}

const SIGNALS: Record<string, number> = { SIGINT: 2, SIGKILL: 9, SIGTERM: 15 };

/** subprocess.run with capture_output=True and stdin as a descriptor or
 * bytes, an argv[0] and an environment. */
async function runWith(
  command: readonly string[],
  options: { stdin?: Stdio; stdout?: Stdio; env?: Record<string, string>; argv0?: string; timeout?: number } = {},
): Promise<Run> {
  const stdout = options.stdout ?? 'pipe';
  const proc = new Popen(command, {
    stdin: options.stdin ?? 'ignore',
    stdout,
    stderr: 'pipe',
    env: options.env,
    argv0: options.argv0,
  });
  try {
    const [out, err] = await proc.communicate(options.timeout ?? 5);
    return {
      status: proc.returncode!,
      stdout: out,
      stderr: err,
      stdoutText: out.toString('utf8'),
      stderrText: err.toString('utf8'),
    };
  } finally {
    proc.kill();
  }
}

function env(extra: Record<string, string>): Record<string, string> {
  return { ...(process.env as Record<string, string>), ...extra };
}

function contains(haystack: Buffer, needle: string | Buffer) {
  const bytes = typeof needle === 'string' ? Buffer.from(needle) : needle;
  expect(haystack.includes(bytes), `${JSON.stringify(latin1(bytes))} not in ${JSON.stringify(latin1(haystack))}`).toBe(
    true,
  );
}

function triple(result: Run): [number, string, string] {
  return [result.status, latin1(result.stdout), latin1(result.stderr)];
}

function io(name: string): string {
  return path.join(ROOT, 'tests/io', name);
}

function programs(name: string): string {
  return path.join(ROOT, 'tests/programs', name);
}

/** Translate and link the whole standalone C with cc, as the Python tests
 * that call cc directly do. */
async function translateAndCc(
  sources: string[],
  c: string,
  binary: string,
  cflags: string[] = [],
  extra: string[] = [],
) {
  await runOrThrow([...CLI, ...sources, '-o', c]);
  await runOrThrow(['cc', ...C_FLAGS, ...cflags, c, ...extra, '-o', binary]);
}

function globBytes(directory: string, prefix: string): string[] {
  return readdirSync(directory)
    .filter((name) => name.startsWith(prefix))
    .map((name) => latin1(readFileSync(path.join(directory, name))));
}

const CC_FLAGS_ENV = () => env({ CC_FLAGS: '-Wall -Wextra -Werror -pedantic' });

// ------------------------------------------------------------------- tests

test.concurrent('test_heading_terminal_pause', async () => {
  const compiler_ = nativeCompiler();
  const source = io('heading-terminal-pause.b');
  const binary = path.join(compiler_.directory, 'report');
  await runOrThrow([...CLI, '--exe', source, '-o', binary]);
  const pty = openpty();
  const proc = new Popen([binary], { stdin: pty.slave, stdout: pty.slave });
  try {
    let output = await read_until_quiet(pty.master, Buffer.alloc(0));
    // The first page waits for a key before the second heading.
    expect(latin1(output).startsWith('\x1b[H\x1b[JFirst\r\n'), latin1(output)).toBe(true);
    expect(proc.running).toBe(true);
    writeMaster(pty.master, '\n');
    expect(await proc.wait(5)).toBe(0);
    while (!latin1(output).endsWith('done\r\n')) {
      expect(await select(pty.master, 5), latin1(output)).toBe(true);
      output = Buffer.concat([output, osRead(pty.master, 1024)]);
    }
    contains(output, expectedBytes('heading-terminal-pause.stdout'));
  } finally {
    proc.kill();
    closePty(pty);
  }
});

test.concurrent('test_lptrhigh_tracks_current_print_destination', async () => {
  const compiler_ = nativeCompiler();
  const source = io('lptrhigh-print-destination.b');
  const binary = path.join(compiler_.directory, 'height');
  await translateAndCc([source], compiler_.cFile, binary);
  const environment = env({ JBCC_PRINT_DIR: compiler_.directory });

  // The Python test sets the size with TIOCSWINSZ right after openpty.
  const pty = openpty([42, 80]);
  try {
    const mode = tcgetattr(pty.slave);
    mode.oflag &= ~T.OPOST;
    tcsetattr(pty.slave, mode);
    let result = await runWith([binary], { stdin: 'inherit' as never, stdout: pty.slave, env: environment });
    expect([result.status, latin1(result.stderr)]).toEqual([0, '']);
    const expected = expectedBytes('lptrhigh-tracks-current-print-destination.stdout');
    let output = Buffer.alloc(0);
    while (output.length < expected.length) {
      expect(await select(pty.master, 5), latin1(output)).toBe(true);
      output = Buffer.concat([output, osRead(pty.master, 1024)]);
    }
    expect(latin1(output)).toBe(latin1(expected));

    result = await runWith([binary], { stdin: 'inherit' as never, env: environment });
    expect(triple(result)).toEqual([
      0,
      latin1(expectedBytes('lptrhigh-tracks-current-print-destination_2.stdout')),
      '',
    ]);
    expect(globBytes(compiler_.directory, 'unit-7-')).toEqual(['24\n', '24\n']);
  } finally {
    closePty(pty);
  }
});

test.concurrent('test_footing_terminal_pause_and_no_pause', async () => {
  const compiler_ = nativeCompiler();
  const source = io('footing-terminal-pause.b');
  const binary = path.join(compiler_.directory, 'footing');
  await runOrThrow([...CLI, '--exe', source, '-o', binary]);
  const pty = openpty();
  const proc = new Popen([binary], { stdin: pty.slave, stdout: pty.slave });
  try {
    const first = await read_until_quiet(pty.master, Buffer.alloc(0));
    expect(latin1(first)).toBe(latin1(expectedBytes('footing-terminal-pause-and-no-pause.stdout')));
    expect(proc.running).toBe(true);
    writeMaster(pty.master, '\n');
    expect(await proc.wait(5)).toBe(0);
    const rest = await read_until_quiet(pty.master, Buffer.alloc(0));
    contains(rest, expectedBytes('footing-terminal-pause-and-no-pause_2.stdout'));
    expect(endsWith(rest, expectedBytes('footing-terminal-pause-and-no-pause_3.stdout')), latin1(rest)).toBe(true);
  } finally {
    proc.kill();
    closePty(pty);
  }
});

test.concurrent('test_data_queues_input_and_hands_it_to_commands', async () => {
  const compiler_ = nativeCompiler();
  const source = io('data-queued-input.b');
  const binary = path.join(compiler_.directory, 'data');
  await runOrThrow([...CLI, '--exe', source, '-o', binary]);
  const result = await run([binary], { input: 'fallback\n', timeout: 5 });
  expect(result.status, result.stderrText).toBe(0);
  expect(latin1(result.stdout)).toBe(latin1(expectedBytes('data-queues-input-and-hands-it-to-commands.stdout')));
  expect(latin1(result.stderr)).toBe('');
});

test.concurrent('test_ttyget_reads_pseudoterminal_settings', async () => {
  const compiler_ = nativeCompiler();
  let source = io('ttyget-settings.b');
  const pty = openpty();
  try {
    const environment = env({ JBCC_TEST_PTY: ttyname(pty.slave) });
    const mode = tcgetattr(pty.slave);
    mode.iflag = (mode.iflag & ~T.IGNBRK) | T.BRKINT;
    mode.cflag = (mode.cflag & ~(T.CSIZE | T.CSTOPB | T.PARENB)) | T.CS8;
    mode.lflag |= T.ISIG | T.ICANON | T.ECHO;
    mode.ispeed = mode.ospeed = T.B9600;
    tcsetattr(pty.slave, mode);
    const canonical = await compiler_.compileAndRun(source, { env: environment });
    expect(triple(canonical)).toEqual([0, latin1(expectedBytes('ttyget-reads-pseudoterminal-settings.stdout')), '']);

    mode.lflag &= ~(T.ICANON | T.ECHO);
    mode.cc[T.VMIN] = 3;
    mode.cc[T.VTIME] = 2;
    tcsetattr(pty.slave, mode);
    const noncanonical = await compiler_.compileAndRun(source, { env: environment });
    expect(triple(noncanonical)).toEqual([
      0,
      latin1(expectedBytes('ttyget-reads-pseudoterminal-settings_2.stdout')),
      '',
    ]);

    source = io('timeout-terminal-handle.b');
    const result = await compiler_.compileAndRun(source, { env: environment });
    expect(result.status).not.toBe(0);
    contains(result.stderr, expectedText('ttyget-reads-pseudoterminal-settings.stderr', { source }));
  } finally {
    closePty(pty);
  }
});

test.concurrent('test_ttyset_round_trip_and_validation', async () => {
  const compiler_ = nativeCompiler();
  const pty = openpty();
  try {
    const mode = tcgetattr(pty.slave);
    mode.cflag = (mode.cflag & ~(T.CSIZE | T.CSTOPB | T.PARENB)) | T.CS8;
    mode.lflag |= T.ICANON | T.ECHO;
    mode.ispeed = mode.ospeed = T.B9600;
    tcsetattr(pty.slave, mode);
    const original = tcgetattr(pty.slave);
    const environment = env({ JBCC_TEST_PTY: ttyname(pty.slave) });
    const source = io('ttyset-round-trip.b');
    const result = await compiler_.compileAndRun(source, { env: environment });
    expect(triple(result)).toEqual([0, latin1(expectedBytes('ttyset-round-trip-and-validation.stdout')), '']);
    const restored = tcgetattr(pty.slave);
    const local_mask = T.ICANON | T.ECHO | T.ISIG;
    expect([restored.iflag, restored.oflag, restored.cflag]).toEqual([original.iflag, original.oflag, original.cflag]);
    expect(restored.lflag & local_mask).toBe(original.lflag & local_mask);
    expect([restored.ispeed, restored.ospeed]).toEqual([original.ispeed, original.ospeed]);
  } finally {
    closePty(pty);
  }
});

test.concurrent('test_cleardata_discards_the_queue_and_preserves_standard_input', async () => {
  const compiler_ = nativeCompiler();
  const source = io('cleardata-queued-input.b');
  const binary = path.join(compiler_.directory, 'cleardata');
  await runOrThrow([...CLI, '--tafj-syntax', source, '-o', compiler_.cFile]);
  await runOrThrow(['cc', ...C_FLAGS, compiler_.cFile, '-o', binary]);
  const result = await run([binary], { input: 'pipe\n', timeout: 5 });
  expect(triple(result)).toEqual([
    0,
    latin1(expectedBytes('cleardata-discards-the-queue-and-preserves-standard-input.stdout')),
    '',
  ]);
});

/** The calendar fields of an instant (whole seconds) at a fixed UTC offset. */
function at(seconds: number, offset: number) {
  const local = new Date((seconds + offset * 3600) * 1000);
  return { year: local.getUTCFullYear(), month: local.getUTCMonth(), day: local.getUTCDate() };
}

test.concurrent('test_date_and_time_in_local_timezone', async () => {
  const compiler_ = nativeCompiler();
  const source = programs('date-and-time.b');
  const binary = path.join(compiler_.directory, 'date');
  await runOrThrow([...CLI, '--exe', source, '-o', binary]);
  const epoch = Date.UTC(1967, 11, 31);
  // These fixed offsets span 24 hours, so a UTC-only implementation fails.
  for (const [zone, offset] of [
    ['UTC+10', -10],
    ['UTC-14', 14],
  ] as const) {
    const before = Math.floor(Date.now() / 1000);
    const result = await runOrThrow([binary], { env: env({ TZ: zone }) });
    const after = Math.floor(Date.now() / 1000);
    const lines = result.stdoutText.split(/\r\n|\r|\n/);
    if (lines.at(-1) === '') lines.pop();
    expect(lines.length, zone).toBe(3);
    const [count, formatted, clock] = lines as [string, string, string];
    const dates = [before, after].map((d) => at(d, offset));
    expect(
      dates.map((d) => (Date.UTC(d.year, d.month, d.day) - epoch) / 86400000),
      zone,
    ).toContain(Number.parseInt(count, 10));
    const pad = (n: number, width = 2) => String(n).padStart(width, '0');
    expect(
      dates.map((d) => `${pad(d.month + 1)}-${pad(d.day)}-${pad(d.year, 4)}`),
      zone,
    ).toContain(formatted);
    const match = /^(\d{1,2}):(\d{1,2}):(\d{1,2})$/.exec(clock);
    expect(match, `${zone}: ${clock}`).not.toBeNull();
    const [hours, minutes, secs] = match!.slice(1).map(Number) as [number, number, number];
    expect(hours < 24 && minutes < 60 && secs < 60, clock).toBe(true);
    const fits = dates.some((d) => {
      const instant = Date.UTC(d.year, d.month, d.day, hours, minutes, secs) / 1000 - offset * 3600;
      return before <= instant && instant <= after;
    });
    expect(fits, `${zone}: ${clock}`).toBe(true);
    expect(result.stderrText).toBe('');
  }
});

const TEST_CLOCK = `#include <time.h>
time_t test_clock(time_t *out)
{
    static time_t next = 1704070799;
    time_t now = next++;
    if (out) *out = now;
    return now;
}
`;

test.concurrent('test_timedate_at_local_midnight', async () => {
  const compiler_ = nativeCompiler();
  const source = programs('timedate-midnight.b');
  await runOrThrow([...CLI, source, '-o', compiler_.cFile]);

  // Advance one second per read, starting at 2024-01-01 00:59:59 UTC.
  const clock = path.join(compiler_.directory, 'clock.c');
  writeFileSync(clock, TEST_CLOCK);
  const binary = path.join(compiler_.directory, 'timedate');
  await runOrThrow(['cc', ...C_FLAGS, '-Dtime=test_clock', compiler_.cFile, clock, '-o', binary]);
  const result = await runOrThrow([binary], { env: env({ TZ: 'UTC+1' }) });
  expect(result.stdoutText).toBe(expectedText('timedate-at-local-midnight.stdout'));
  expect(result.stderrText).toBe('');
});

test.concurrent('test_timestamp_returns_utc_seconds_at_current_precision', async () => {
  const compiler_ = nativeCompiler();
  const source = programs('timestamp-clock.b');
  const clock = io('timestamp-clock.c');
  const binary = path.join(compiler_.directory, 'timestamp');
  await runOrThrow([...CLI, source, '-o', compiler_.cFile]);
  await runOrThrow(['cc', ...C_FLAGS, '-Dclock_gettime=test_clock_gettime', compiler_.cFile, clock, '-o', binary]);
  const result = await runOrThrow([binary], { env: env({ TZ: 'UTC+10' }) });
  expect(result.stdoutText).toBe(expectedText('timestamp-returns-utc-seconds-at-current-precision.stdout'));
  expect(result.stderrText).toBe('');
});

test.concurrent('test_startup_clock_is_shared_across_midnight', async () => {
  const compiler_ = nativeCompiler();
  const sources = path.join(ROOT, 'tests/routines/startup-clock');
  const main = path.join(sources, 'main.b');
  // Start one second before midnight in UTC+1.
  const clock = path.join(compiler_.directory, 'clock.c');
  writeFileSync(clock, TEST_CLOCK);
  const binary = path.join(compiler_.directory, 'startup-clock');
  for (const [name, expected] of [
    ['date-and-time.b', expectedText('startup-clock-is-shared-across-midnight_2.stdout')],
    ['time-only.b', expectedText('startup-clock-is-shared-across-midnight_3.stdout')],
    ['date-only.b', expectedText('startup-clock-is-shared-across-midnight_4.stdout')],
  ] as const) {
    const routine = path.join(sources, name);
    await translateAndCc([main, routine], compiler_.cFile, binary, ['-Dtime=test_clock'], [clock]);
    const result = await runOrThrow([binary], { env: env({ TZ: 'UTC+1' }) });
    expect(result.stdoutText, name).toBe(expectedText('startup-clock-is-shared-across-midnight.stdout') + expected);
    expect(result.stderrText, name).toBe('');
  }
});

for (const [id, fixture_name] of [['cursor-1', 'cursor_1.b']] as const) {
  test.concurrent(`test_cursor_coordinate_diagnostics[${id}]`, async () => {
    // A text coordinate is 0 with a warning, as in TAFC PB201214.
    const source = io(path.join('cursor-coordinate-diagnostics', fixture_name));
    const result = await nativeCompiler().compileAndRun(source);
    expect(result.status, result.stderrText).toBe(0);
    contains(result.stderr, 'warning: Non-numeric value -- ZERO USED');
  });
}

for (const [id, fixture_name, output] of [
  ['cursor-2', 'cursor_2.b', '\x1b[H\x1b[J\n'],
  ['cursor-3', 'cursor_3.b', '\r\n'],
] as const) {
  test.concurrent(`test_negative_cursor_coordinate_is_the_one_argument_code[${id}]`, async () => {
    // TAFC: @(-1,0) is @(-1) and @(0,-1) is @(0) (tests/tafc/cursor-negative.b).
    const source = io(path.join('cursor-coordinate-diagnostics', fixture_name));
    const result = await nativeCompiler().compileAndRun(source);
    expect([result.status, latin1(result.stdout)]).toEqual([0, output]);
  });
}

test.concurrent('test_input_from_pipe', async () => {
  const compiler_ = nativeCompiler();
  const binary = path.join(compiler_.directory, 'input');
  await runOrThrow([...CLI, '--exe', io('input.b'), '-o', binary]);
  const first = '  ' + 'x'.repeat(512) + '  ';
  let result = await run([binary], { input: Buffer.from(first + '\n\nlast', 'latin1'), timeout: 5 });
  // INPUT at the end of the input stops with status 6, as TAFC PB201214
  // does (tests/tafc/runtime-errors*.b).
  expect(result.status, result.stderrText).toBe(6);
  expect(latin1(result.stdout)).toBe(latin1(expectedBytes('input-from-pipe.stdout')));
  result = await run([binary], { input: Buffer.from('a\0b\n', 'latin1'), timeout: 5 });
  // Byte 0 is kept, as in TAFC (tests/tafc/nul-input.b).
  expect([result.status, latin1(result.stdout.subarray(0, 5))], result.stderrText).toEqual([6, '"a\x00b"']);
});

test.concurrent('test_positioned_input_from_pipe_writes_no_cursor', async () => {
  // Without a terminal INPUT writes neither the prompt nor the cursor
  // move (TAFC PB201214, tests/tafc/runtime-errors-input.b).
  const compiler_ = nativeCompiler();
  const source = io('input-positioned.b');
  const binary = path.join(compiler_.directory, 'input');
  await runOrThrow([...CLI, '--exe', source, '-o', binary]);
  const result = await run([binary], { input: 'first\nsecond\n', timeout: 5 });
  expect(triple(result)).toEqual([0, '[first]\n[second]\n', '']);
});

test.concurrent('test_length_limited_input_from_pipe', async () => {
  const compiler_ = nativeCompiler();
  const binary = path.join(compiler_.directory, 'input');
  await runOrThrow([...CLI, '--exe', io('input-limit.b'), '-o', binary]);
  const result = await run([binary], { input: 'abcde\nx\nend', timeout: 5 });
  expect(result.status, result.stderrText).toBe(0);
  expect(latin1(result.stdout)).toBe(latin1(expectedBytes('length-limited-input-from-pipe.stdout')));
});

test.concurrent('test_inputclear_discards_only_terminal_typeahead', async () => {
  const compiler_ = nativeCompiler();
  const binary = path.join(compiler_.directory, 'input');
  const ptys: Pty[] = [];
  try {
    for (const fixture_name of ['input_1.b', 'input_2.b']) {
      const source = io(path.join('inputclear-discards-only-terminal-typeahead', fixture_name));
      await runOrThrow([...CLI, '--exe', source, '-o', binary]);
      const result = await run([binary], { input: 'pipe\n', timeout: 5 });
      expect(result.status, result.stderrText).toBe(0);
      expect(latin1(result.stdout), fixture_name).toBe(
        latin1(expectedBytes('inputclear-discards-only-terminal-typeahead.stdout')),
      );
      expect(latin1(result.stderr)).toBe('');

      const pty = openpty();
      ptys.push(pty);
      const mode = tcgetattr(pty.slave);
      mode.lflag &= ~(T.ECHO | T.ECHONL);
      tcsetattr(pty.slave, mode);
      writeMaster(pty.master, 'stale\npartial');
      expect(await select(pty.slave, 5)).toBe(true);
      const proc = new Popen([binary], { stdin: pty.slave, stdout: pty.slave, stderr: pty.slave });
      try {
        expect(latin1(await read_until(pty.master, '>')), fixture_name).toBe(
          latin1(expectedBytes('inputclear-discards-only-terminal-typeahead_2.stdout')),
        );
        writeMaster(pty.master, 'fresh\n');
        expect(latin1(await read_until(pty.master, '\r\n')), fixture_name).toBe(
          latin1(expectedBytes('inputclear-discards-only-terminal-typeahead_3.stdout')),
        );
        expect(await proc.wait(5)).toBe(0);
      } finally {
        proc.kill();
      }
    }
  } finally {
    ptys.forEach(closePty);
  }
});

test.concurrent('test_input_underscore_discards_excess_in_queue_and_pipe', async () => {
  const compiler_ = nativeCompiler();
  const source = io('input-underscore-discards-excess-in-queue-and-pipe.b');
  const binary = path.join(compiler_.directory, 'input');
  await runOrThrow([...CLI, '--exe', source, '-o', binary]);
  const result = await run([binary], { input: 'first\nsecond\nlast', timeout: 5 });
  expect(result.status, result.stderrText).toBe(0);
  expect(latin1(result.stdout)).toBe(
    latin1(expectedBytes('input-underscore-discards-excess-in-queue-and-pipe.stdout')),
  );
  expect(latin1(result.stderr)).toBe('');
});

test.concurrent('test_input_underscore_rings_bell_and_waits_for_enter', async () => {
  const compiler_ = nativeCompiler();
  const source = io('input-underscore-rings-bell-and-waits-for-enter.b');
  const binary = path.join(compiler_.directory, 'input');
  await runOrThrow([...CLI, '--exe', source, '-o', binary]);
  const pty = openpty();
  const proc = new Popen([binary], { stdin: pty.slave, stdout: pty.slave, stderr: pty.slave });
  try {
    expect(latin1(await read_until(pty.master, '>'))).toBe(
      latin1(expectedBytes('input-underscore-rings-bell-and-waits-for-enter.stdout')),
    );
    writeMaster(pty.master, 'ab');
    expect(latin1(await read_until(pty.master, '\x07'))).toBe(
      latin1(expectedBytes('input-underscore-rings-bell-and-waits-for-enter_2.stdout')),
    );
    writeMaster(pty.master, '\n');
    expect(latin1(await read_until(pty.master, '\r\n'))).toBe(
      latin1(expectedBytes('input-underscore-rings-bell-and-waits-for-enter_3.stdout')),
    );
    expect(await proc.wait(5)).toBe(0);
  } finally {
    proc.kill();
    closePty(pty);
  }
});

test.concurrent('test_sleep_duration_and_default', async () => {
  const compiler_ = nativeCompiler();
  const source = programs('sleep.b');
  const binary = path.join(compiler_.directory, 'pause');
  await runOrThrow([...CLI, '--exe', source, '-o', binary], { env: CC_FLAGS_ENV() });
  for (const [args, minimum] of [
    [[], 1.0],
    [['.15'], 0.15],
    [['0'], 0],
  ] as const) {
    const start = performance.now();
    const result = await runWith([binary, ...args], { argv0: 'pause' });
    expect(result.status, result.stderrText).toBe(0);
    expect((performance.now() - start) / 1000, `args ${args}`).toBeGreaterThanOrEqual(minimum);
    expect(latin1(result.stdout)).toBe(latin1(expectedBytes('sleep-duration-and-default.stdout')));
  }
  for (const [value, message] of [
    ['-0.1', expectedText('sleep-duration-and-default_2.stderr')],
    ['later', expectedText('sleep-duration-and-default_2.stderr')],
    ['08:30', expectedText('sleep-duration-and-default_3.stderr')],
  ] as const) {
    const result = await runWith([binary, value], { argv0: 'pause' });
    expect(result.status, value).not.toBe(0);
    contains(result.stderr, expectedText('sleep-duration-and-default.stderr', { source }));
    contains(result.stderr, message);
  }
});

test.concurrent('test_msleep_milliseconds_and_default', async () => {
  const compiler_ = nativeCompiler();
  const source = programs('msleep.b');
  const binary = path.join(compiler_.directory, 'mpause');
  await runOrThrow([...CLI, '--exe', source, '-o', binary], { env: CC_FLAGS_ENV() });
  for (const [args, minimum] of [
    [[], 0.001],
    [['150'], 0.15],
    [['0'], 0],
  ] as const) {
    const start = performance.now();
    const result = await runWith([binary, ...args], { argv0: 'mpause' });
    expect(result.status, result.stderrText).toBe(0);
    expect((performance.now() - start) / 1000, `args ${args}`).toBeGreaterThanOrEqual(minimum);
    expect(latin1(result.stdout)).toBe(latin1(expectedBytes('sleep-duration-and-default.stdout')));
  }
  for (const value of ['-1', 'later']) {
    const result = await runWith([binary, value], { argv0: 'mpause' });
    expect(result.status, value).not.toBe(0);
    contains(result.stderr, expectedText('msleep-milliseconds-and-default.stderr', { source }));
    contains(result.stderr, expectedText('msleep-milliseconds-and-default_2.stderr'));
  }
});

test.concurrent('test_keyin_shares_queued_and_piped_input', async () => {
  const compiler_ = nativeCompiler();
  const binary = path.join(compiler_.directory, 'keyin');
  const source = io('keyin-shares-queued-and-piped-input.b');
  await runOrThrow([...CLI, '--exe', source, '-o', binary]);
  const result = await run([binary], { input: 'xyz\n', timeout: 5 });
  expect(triple(result)).toEqual([0, latin1(expectedBytes('keyin-shares-queued-and-piped-input.stdout')), '']);
});

test.concurrent('test_keyin_reads_unedited_terminal_byte_and_restores_mode', async () => {
  const compiler_ = nativeCompiler();
  const binary = path.join(compiler_.directory, 'keyin');
  const source = io('keyin-reads-unedited-terminal-byte-and-restores-mode.b');
  await runOrThrow([...CLI, '--exe', source, '-o', binary], { env: CC_FLAGS_ENV() });
  const pty = openpty();
  try {
    const original = tcgetattr(pty.slave);
    original.lflag |= T.ICANON | T.ECHO | T.ISIG;
    original.cc[T.VERASE] = 0x7f;
    tcsetattr(pty.slave, original);

    for (const value of ['\x7f', '\x00', null]) {
      const proc = new Popen([binary], { stdin: pty.slave, stdout: 'pipe', stderr: 'pipe' });
      try {
        expect(await proc.stdout!.until((data) => data.length > 0, 5), `value ${JSON.stringify(value)}`).toBe(true);
        expect(latin1(await proc.stdout!.readline())).toBe(
          latin1(expectedBytes('keyin-reads-unedited-terminal-byte-and-restores-mode.stdout')),
        );
        const deadline = performance.now() + 5000;
        let mode: Mode;
        while ((mode = tcgetattr(pty.slave)).lflag & T.ICANON) {
          expect(performance.now() < deadline, 'KEYIN did not enter noncanonical mode').toBe(true);
          await sleep(0.01);
        }
        expect(mode.lflag & T.ECHO).toBe(0);
        expect(mode.lflag & T.ISIG).not.toBe(0);
        if (value === null) proc.terminate();
        else writeMaster(pty.master, value);
        const [stdout, stderr] = await proc.communicate(5);
        const expected: [number, string, string] =
          value === '\x7f'
            ? [0, '127\n', '']
            : value === '\x00'
              ? // Byte 0 is a key, as in TAFC (tests/tafc/nul-input.b).
                [0, '0\n', '']
              : [-SIGNALS.SIGTERM!, '', ''];
        expect([proc.returncode, latin1(stdout), latin1(stderr)]).toEqual(expected);
        expect(withoutPendin(tcgetattr(pty.slave))).toEqual(original);
      } finally {
        proc.kill();
      }
    }
  } finally {
    closePty(pty);
  }
});

for (const [id, case_number, fn] of [
  ['keyin', 1, 'KEYIN'],
  ['in', 2, 'IN'],
] as const) {
  test.concurrent(`test_keyin_function_diagnostics[${id}]`, async () => {
    const compiler_ = nativeCompiler();
    const source = io(path.join('keyin-function-diagnostics', `keyin_${case_number}.b`));
    const result = await run([...CLI, source, '-o', compiler_.cFile]);
    expect(result.status).not.toBe(0);
    contains(result.stderr, expectedText('keyin-function-diagnostics.stderr', { source, function: fn }));
  });
}

test.concurrent('test_timed_input_restarts_after_each_byte', async () => {
  const compiler_ = nativeCompiler();
  const binary = path.join(compiler_.directory, 'input');
  await runOrThrow([...CLI, '--exe', io('input-timeout.b'), '-o', binary]);
  for (const data of ['x\n', 'x']) {
    const result = await run([binary], { input: data, timeout: 5 });
    expect(result.status, result.stderrText).toBe(0);
    expect(latin1(result.stdout)).toBe(latin1(expectedBytes('timed-input-restarts-after-each-byte.stdout')));
  }
  const proc = new Popen([binary], { stdin: 'pipe', stdout: 'pipe' });
  try {
    // No prompt on a pipe (TAFC, tests/tafc/input-prompt.b).
    for (const byte of ['a', 'b', 'c']) {
      proc.writeStdin(byte);
      if (byte !== 'c') await sleep(0.6);
    }
    expect(await proc.wait(5)).toBe(0);
    expect(latin1(await proc.stdout!.rest())).toBe(
      latin1(expectedBytes('timed-input-restarts-after-each-byte_3.stdout')),
    );
  } finally {
    proc.kill();
  }
});

test.concurrent('test_timed_input_diagnostics', async () => {
  const compiler_ = nativeCompiler();
  let source = io('timed-input-diagnostics/input.b');
  let result = await run([...CLI, source, '-o', compiler_.cFile]);
  expect(result.status).not.toBe(0);
  contains(result.stderr, expectedText('timed-input-diagnostics.stderr', { source }));
  source = io('timed-input-diagnostics/input-variant-2.b');
  result = await compiler_.compileAndRun(source);
  expect(result.status).not.toBe(0);
  contains(result.stderr, expectedText('timed-input-diagnostics_2.stderr', { source }));
});

test.concurrent('test_input_negative_one_polls_without_consuming_bytes', async () => {
  const compiler_ = nativeCompiler();
  const binary = path.join(compiler_.directory, 'input-poll');
  const source = io('input-negative-one-polls-without-consuming-bytes.b');
  await runOrThrow([...CLI, '--exe', source, '-o', binary], { env: CC_FLAGS_ENV() });
  const reader = preloadedPipe('z');
  let result: Run;
  try {
    result = await runWith([binary], { stdin: reader });
  } finally {
    closeSync(reader);
  }
  expect(triple(result)).toEqual([
    0,
    latin1(expectedBytes('input-negative-one-polls-without-consuming-bytes.stdout')),
    '',
  ]);
});

test.concurrent('test_input_negative_one_polls_an_empty_open_pipe', async () => {
  const compiler_ = nativeCompiler();
  const binary = path.join(compiler_.directory, 'input-poll');
  const source = io('input-negative-one-polls-an-empty-open-pipe.b');
  await runOrThrow([...CLI, '--exe', source, '-o', binary]);
  const proc = new Popen([binary], { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' });
  try {
    expect(await proc.wait(5)).toBe(0);
    expect([latin1(await proc.stdout!.rest()), latin1(await proc.stderr!.rest())]).toEqual([
      latin1(expectedBytes('input-negative-one-polls-an-empty-open-pipe.stdout')),
      '',
    ]);
  } finally {
    proc.kill();
  }
});

test.concurrent('test_input_negative_one_detects_terminal_typeahead', async () => {
  const compiler_ = nativeCompiler();
  const binary = path.join(compiler_.directory, 'input-poll');
  const source = io('input-negative-one-detects-terminal-typeahead.b');
  await runOrThrow([...CLI, '--exe', source, '-o', binary]);
  const pty = openpty();
  try {
    const original = tcgetattr(pty.slave);
    original.lflag |= T.ICANON;
    tcsetattr(pty.slave, original);
    const proc = new Popen([binary], { stdin: pty.slave, stdout: 'pipe', stderr: 'pipe' });
    try {
      expect(await proc.stdout!.until((data) => data.length > 0, 5)).toBe(true);
      expect(latin1(await proc.stdout!.readline())).toBe(
        latin1(expectedBytes('input-negative-one-detects-terminal-typeahead.stdout')),
      );
      writeMaster(pty.master, 'q');
      const [stdout, stderr] = await proc.communicate(5);
      expect([proc.returncode, latin1(stdout), latin1(stderr)]).toEqual([
        0,
        latin1(expectedBytes('input-negative-one-detects-terminal-typeahead_2.stdout')),
        '',
      ]);
      expect(withoutPendin(tcgetattr(pty.slave))).toEqual(original);
    } finally {
      proc.kill();
    }
  } finally {
    closePty(pty);
  }
});

test.concurrent('test_input_text_length_continues', async () => {
  // TAFC PB201214 carries on after INPUT X, 'x'.
  const source = io('input-length-diagnostics/input_2.b');
  const result = await nativeCompiler().compileAndRun(source);
  expect(result.status, result.stderrText).toBe(0);
  contains(result.stderr, 'warning: Non-numeric value -- ZERO USED');
});

for (const [id, fixture_name, message_fixture] of [
  ['input-1', 'input_1.b', 'input-length-diagnostics.stderr'],
] as const) {
  test.concurrent(`test_input_length_diagnostics[${id}]`, async () => {
    const message = expectedText(message_fixture);
    const source = io(path.join('input-length-diagnostics', fixture_name));
    const result = await nativeCompiler().compileAndRun(source);
    expect(result.status).not.toBe(0);
    contains(result.stderr, expectedText('input-length-diagnostics_3.stderr', { source, message }));
  });
}

test.concurrent('test_hush_nonnumeric_operand', async () => {
  const source = io('hush-nonnumeric-operand.b');
  const result = await nativeCompiler().compileAndRun(source);
  expect(result.status).not.toBe(0);
  contains(result.stderr, expectedText('hush-nonnumeric-operand.stderr', { source }));
});

/** A Bun script that makes its standard input the controlling terminal and
 * execs its arguments, as the Python test's `python -c` launcher does. */
function controllingTerminalLauncher(directory: string): string {
  const launcher = path.join(directory, 'launch.ts');
  writeFileSync(
    launcher,
    `import { dlopen, ptr } from 'bun:ffi';
const libc = dlopen(${JSON.stringify(LIBC)}, {
  ioctl: { args: ['i32', 'u64', 'u64'], returns: 'i32' },
  execv: { args: ['ptr', 'ptr'], returns: 'i32' },
});
if (libc.symbols.ioctl(0, ${T.TIOCSCTTY}, 0) !== 0) throw new Error('TIOCSCTTY failed');
const args = process.argv.slice(2).map((arg) => Buffer.from(arg + '\\0'));
const argv = new BigUint64Array(args.length + 1);
args.forEach((arg, index) => (argv[index] = BigInt(ptr(arg))));
libc.symbols.execv(ptr(args[0]), ptr(argv));
throw new Error('execv failed');
`,
  );
  return launcher;
}

test.concurrent('test_break_key_controls_terminal_interrupts', async () => {
  const compiler_ = nativeCompiler();
  const source = io('break-key-controls-terminal-interrupts.b');
  const binary = path.join(compiler_.directory, 'break-key');
  await runOrThrow([...CLI, '--exe', source, '-o', binary], { env: CC_FLAGS_ENV() });
  const pty = openpty();
  try {
    const mode = tcgetattr(pty.slave);
    mode.lflag |= T.ICANON | T.ISIG;
    mode.cc[T.VINTR] = 0x03;
    tcsetattr(pty.slave, mode);

    // Attach the slave as the child's controlling terminal so VINTR sends SIGINT.
    const launch = controllingTerminalLauncher(compiler_.directory);
    const proc = new Popen([process.execPath, launch, binary], {
      stdin: pty.slave,
      stdout: 'pipe',
      stderr: 'pipe',
      detached: true,
    });
    const expect_output = async (expected: Buffer) => {
      const ok = await proc.stdout!.until((data) => data.length >= expected.length, 5);
      expect(ok, latin1(proc.stdout!.data)).toBe(true);
      expect(latin1(proc.stdout!.take(expected.length))).toBe(latin1(expected));
    };
    try {
      await expect_output(expectedBytes('break-key-controls-terminal-interrupts.stdout'));
      writeMaster(pty.master, '\x03ok\n');
      await expect_output(expectedBytes('break-key-controls-terminal-interrupts_2.stdout'));
      writeMaster(pty.master, '\x03');
      expect(await proc.wait(5)).toBe(-SIGNALS.SIGINT!);
      expect(latin1(await proc.stderr!.rest())).toBe('');
    } finally {
      proc.kill();
    }
  } finally {
    closePty(pty);
  }
});

test.concurrent('test_echo_controls_terminal_input_and_system24', async () => {
  const compiler_ = nativeCompiler();
  const source = io('echo-controls-terminal-input-and-system24.b');
  const binary = path.join(compiler_.directory, 'echo');
  await runOrThrow([...CLI, '--exe', source, '-o', binary]);
  const pty = openpty();
  const original = tcgetattr(pty.slave);
  const proc = new Popen([binary], { stdin: pty.slave, stdout: pty.slave, stderr: pty.slave });
  try {
    expect(latin1(await read_until(pty.master, '>'))).toBe(
      latin1(expectedBytes('echo-controls-terminal-input-and-system24.stdout')),
    );
    writeMaster(pty.master, 'secret\n');
    expect(latin1(await read_until(pty.master, '>'))).toBe(
      latin1(expectedBytes('echo-controls-terminal-input-and-system24_2.stdout')),
    );
    writeMaster(pty.master, 'visible\n');
    expect(latin1(await read_until(pty.master, '1\r\n0\r\n'))).toBe(
      latin1(expectedBytes('echo-controls-terminal-input-and-system24_3.stdout')),
    );
    expect(await proc.wait(5)).toBe(0);
    expect(withoutPendin(tcgetattr(pty.slave))).toEqual(original);
  } finally {
    proc.kill();
    closePty(pty);
  }
});

test.concurrent('test_hush_terminal_input_and_printer', async () => {
  const compiler_ = nativeCompiler();
  const source = io('hush-terminal-input-and-printer.b');
  const binary = path.join(compiler_.directory, 'hush');
  await runOrThrow([...CLI, '--exe', source, '-o', binary]);
  const pty = openpty();
  const environment = env({ JBCC_PRINT_DIR: compiler_.directory });
  const proc = new Popen([binary], { stdin: pty.slave, stdout: pty.slave, stderr: pty.slave, env: environment });
  try {
    const deadline = performance.now() + 5000;
    while (tcgetattr(pty.slave).lflag & T.ECHO) {
      expect(performance.now() < deadline, 'INPUT did not disable echo').toBe(true);
      await sleep(0.01);
    }
    writeMaster(pty.master, 'secret\n');
    let output = Buffer.alloc(0);
    while (!latin1(output).endsWith('?')) {
      expect(await select(pty.master, 5), latin1(output)).toBe(true);
      output = Buffer.concat([output, osRead(pty.master, 1024)]);
    }
    expect(latin1(output)).toBe(latin1(expectedBytes('hush-terminal-input-and-printer.stdout')));
    expect(tcgetattr(pty.slave).lflag & T.ECHO).not.toBe(0);
    writeMaster(pty.master, 'ok\n');
    expect(await proc.wait(5)).toBe(0);
  } finally {
    proc.kill();
    closePty(pty);
  }
  expect(globBytes(compiler_.directory, 'unit-1-')).toEqual(['job\n']);
});

test.concurrent('test_input_terminal_echo', async () => {
  const compiler_ = nativeCompiler();
  const source = io('input-terminal-echo.b');
  const binary = path.join(compiler_.directory, 'input');
  await runOrThrow([...CLI, '--exe', source, '-o', binary]);
  const pty = openpty();
  try {
    const original = tcgetattr(pty.slave);
    const check_mode_restored = () => {
      // BSD may set the line discipline's pending-input flag on restore.
      expect(withoutPendin(tcgetattr(pty.slave))).toEqual(original);
    };
    const until = (marker: string) => read_until(pty.master, marker);

    let proc = new Popen([binary], { stdin: pty.slave, stdout: pty.slave, stderr: pty.slave });
    try {
      expect(latin1(await until('?'))).toBe(latin1(expectedBytes('input-terminal-echo.stdout')));
      writeMaster(pty.master, 'ax');
      expect(latin1(await until('x'))).toBe(latin1(expectedBytes('input-terminal-echo_2.stdout')));
      writeMaster(pty.master, Buffer.concat([Buffer.from([original.cc[T.VERASE]!]), Buffer.from('b\n')]));
      expect(latin1(await until('?'))).toBe(latin1(expectedBytes('input-terminal-echo_3.stdout')));
      writeMaster(pty.master, 'c\n');
      expect(latin1(await until('?'))).toBe(latin1(expectedBytes('input-terminal-echo_4.stdout')));
      writeMaster(pty.master, 'xy');
      expect(latin1(await until('?'))).toBe(latin1(expectedBytes('input-terminal-echo_5.stdout')));
      writeMaster(pty.master, 'z');
      expect(latin1(await until('?'))).toBe(latin1(expectedBytes('input-terminal-echo_6.stdout')));
      writeMaster(pty.master, 'ab');
      expect(await proc.wait(5)).toBe(0);
      expect(latin1(await until('""\r\n'))).toBe(latin1(expectedBytes('input-terminal-echo_7.stdout')));
      check_mode_restored();
    } finally {
      proc.kill();
    }

    proc = new Popen([binary], { stdin: pty.slave, stdout: pty.slave, stderr: pty.slave });
    try {
      expect(latin1(await until('?'))).toBe(latin1(expectedBytes('input-terminal-echo.stdout')));
      proc.terminate();
      await proc.wait(5);
      check_mode_restored();
    } finally {
      proc.kill();
    }
  } finally {
    closePty(pty);
  }
});

test.concurrent('test_banner', async () => {
  const compiler_ = nativeCompiler();
  const source = programs('banner.b');
  const binary = path.join(compiler_.directory, 'banner');
  await runOrThrow([...CLI, '--exe', source, '-o', binary]);
  const blank = expectedBytes('banner.stdout');
  const proc = new Popen([binary], { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' });
  let frames: Buffer;
  try {
    // As select() in the Python loop: 5 s for each chunk, not for both frames.
    while (proc.stdout!.data.length < 2 * blank.length) {
      const had = proc.stdout!.data.length;
      const ok = await proc.stdout!.until((data) => data.length > had, 5);
      expect(ok, proc.stdout!.ended ? 'banner exited before second frame' : 'frame timeout').toBe(true);
    }
    frames = proc.stdout!.take();
    const [, err] = await proc.communicate(5, 'q');
    expect(proc.returncode, latin1(err)).toBe(0);
  } finally {
    proc.kill();
  }
  expect(latin1(frames.subarray(0, blank.length))).toBe(latin1(blank));
  // The first frame, as TAFC PB201214 draws it: its positions come from
  // divisions, which round (tests/tafc/banner-frame.b).
  const tafc = readFileSync(path.join(ROOT, 'tests/tafc/banner-frame.tafc.stdout'));
  expect(latin1(frames.subarray(0, 2 * blank.length))).toBe(latin1(tafc.subarray(0, 2 * blank.length)));
});

function count(data: Buffer, byte: number): number {
  let total = 0;
  for (const b of data) if (b === byte) total++;
  return total;
}

/** bytes.splitlines(). */
function splitlines(data: Buffer): Buffer[] {
  const text = latin1(data);
  const lines = text.split(/\r\n|\r|\n/);
  if (lines.at(-1) === '') lines.pop();
  return lines.map((line) => Buffer.from(line, 'latin1'));
}

test.concurrent('test_snake', async () => {
  const compiler_ = nativeCompiler();
  const source = programs('snake.b');
  const binary = path.join(compiler_.directory, 'snake');
  await runOrThrow([...CLI, '--exe', source, '-o', binary]);
  const pty = openpty();
  const [height, width] = [20, 40];
  let opening: Buffer;
  try {
    const original = tcgetattr(pty.slave);
    original.lflag |= T.ICANON | T.ECHO;
    tcsetattr(pty.slave, original);
    const proc = new Popen([binary], { stdin: pty.slave, stdout: 'pipe', stderr: 'pipe' });
    try {
      const drawn = await proc.stdout!.until((data) => count(data, 10) >= height + 3, 10);
      expect(drawn, proc.stdout!.ended ? 'snake exited before drawing the board' : 'board timeout').toBe(true);
      opening = proc.stdout!.take();
      writeMaster(pty.master, 's');
      const turned = await proc.stdout!.until((data) => data.includes('v'), 5);
      expect(
        turned,
        proc.stdout!.ended ? 'snake exited before turning' : 'snake did not turn after a single s keystroke',
      ).toBe(true);
      writeMaster(pty.master, 'q');
      const [, err] = await proc.communicate(5);
      expect([proc.returncode, latin1(err)]).toEqual([1, '']);
      expect(withoutPendin(tcgetattr(pty.slave))).toEqual(original);
    } finally {
      proc.kill();
    }
  } finally {
    closePty(pty);
  }
  const [instructions, ...board] = splitlines(opening)
    .slice(0, height + 3)
    .map(latin1) as [string, ...string[]];
  expect(instructions).toBe('\x1b[H\x1b[JWASD: w up, a left, s down, d right | q quit');
  expect(board[0]).toBe('#'.repeat(width + 2));
  expect(board.at(-1)).toBe('#'.repeat(width + 2));
  expect(board.every((row) => row.length === width + 2)).toBe(true);
  expect(board[1]).toContain('@>');
});

test.concurrent('test_life', async () => {
  const compiler_ = nativeCompiler();
  const source = programs('life.b');
  const binary = path.join(compiler_.directory, 'life');
  await runOrThrow([...CLI, '--exe', source, '-o', binary]);

  // The glider moves and the blinker turns vertical after one generation.
  const generations = [
    [
      [3, 2],
      [4, 3],
      [2, 4],
      [3, 4],
      [4, 4],
      [19, 15],
      [20, 15],
      [21, 15],
    ],
    [
      [2, 3],
      [4, 3],
      [3, 4],
      [4, 4],
      [3, 5],
      [20, 14],
      [20, 15],
      [20, 16],
    ],
  ].map((cells) => new Set(cells.map(([x, y]) => `${x},${y}`)));
  let expected = '\x1b[H\x1b[J';
  for (const live of generations) {
    const rows: string[] = [];
    for (let y = 1; y <= 30; y++) {
      let row = '';
      for (let x = 1; x <= 40; x++) row += live.has(`${x},${y}`) ? 'O' : '.';
      rows.push(row);
    }
    expected += '\x1b[H' + rows.join('\n');
  }

  const proc = new Popen([binary], { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' });
  let frames: Buffer;
  try {
    const ok = await proc.stdout!.until((data) => data.length >= expected.length, 5);
    expect(ok, proc.stdout!.ended ? 'Life exited before drawing two frames' : 'Life frame timeout').toBe(true);
    frames = proc.stdout!.take();
    const [, stderr] = await proc.communicate(5, 'q');
    expect([proc.returncode, latin1(stderr)]).toEqual([0, '']);
  } finally {
    proc.kill();
  }
  expect(latin1(frames.subarray(0, expected.length))).toBe(expected);
});

test.concurrent('test_system14_input_queue', async () => {
  const compiler_ = nativeCompiler();
  const source = io('system14-input-queue.b');
  const binary = path.join(compiler_.directory, 'pending');
  await translateAndCc([source], compiler_.cFile, binary);
  const empty = openSync('/dev/null', 'r');
  try {
    const result = await runWith([binary], { stdin: empty });
    expect(triple(result)).toEqual([0, latin1(expectedBytes('system14-input-queue.stdout')), '']);
  } finally {
    closeSync(empty);
  }
  // Preload the pipe before starting the program. Polling leaves its bytes queued.
  const reader = preloadedPipe('abc');
  try {
    const result = await runWith([binary], { stdin: reader });
    expect(triple(result)).toEqual([0, latin1(expectedBytes('system14-input-queue_2.stdout')), '']);
  } finally {
    closeSync(reader);
  }
});

test.concurrent('test_tty_name_with_terminal_and_redirected_input', async () => {
  const compiler_ = nativeCompiler();
  const source = programs('tty-name-with-terminal-and-redirected-input.b');
  const binary = path.join(compiler_.directory, 'tty');
  await translateAndCc([source], compiler_.cFile, binary);

  const pty = openpty();
  try {
    const terminal = ttyname(pty.slave);
    const devnull = openSync('/dev/null', 'r');
    for (const [stdin, expected] of [
      [pty.slave, terminal],
      [devnull, latin1(expectedBytes('tty-name-with-terminal-and-redirected-input_2.stdout'))],
    ] as const) {
      const result = await runWith([binary], { stdin });
      expect(result.status, result.stderrText).toBe(0);
      expect(latin1(result.stdout), `stdin ${stdin}`).toBe(
        latin1(expectedBytes('tty-name-with-terminal-and-redirected-input.stdout')) +
          expected +
          latin1(expectedBytes('tty-name-with-terminal-and-redirected-input_3.stdout')) +
          expected.slice(0, 1) +
          '\n',
      );
      expect(latin1(result.stderr)).toBe('');
    }
    closeSync(devnull);
  } finally {
    closePty(pty);
  }
});
