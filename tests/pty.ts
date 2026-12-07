// Pseudo-terminals and child processes for the terminal tests, through
// libc. Bun's own `terminal` spawn option puts every stdio stream of the
// child on a new pty and exposes neither c_cc nor the line speeds, so this
// module reaches libc through bun:ffi instead: openpty, tcgetattr/tcsetattr,
// cfget/cfset speed, ttyname, poll, read, pipe and ioctl(FIOCLEX). A window
// size is set through openpty's winsize argument (ioctl is variadic, which
// bun:ffi cannot call with a pointer on Apple arm64).
import { expect } from 'bun:test';
import { dlopen, ptr } from 'bun:ffi';
import { closeSync, writeSync } from 'node:fs';

import { latin1, type Run } from './support.ts';

// ------------------------------------------------------------------ libc

const DARWIN = process.platform === 'darwin';

export const TERMIOS = DARWIN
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
export const LIBC = DARWIN ? '/usr/lib/libSystem.B.dylib' : 'libc.so.6';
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

// glibc 2.42 and later take baud rates as speed_t (B9600 is 9600); earlier
// ones take the codes, and reject cfsetispeed(9600) with EINVAL.
if (!DARWIN) {
  const probe = Buffer.alloc(TERMIOS_SIZE);
  (TERMIOS as { B9600: number }).B9600 = libc.symbols.cfsetispeed(ptr(probe), 9600 as never) === 0 ? 9600 : 0o15;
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

export type Pty = { master: number; slave: number };

/** A new pseudo-terminal, with an optional window size (rows, cols). Both
 * ends are close-on-exec, so only the stdio a child is given reaches it. */
export function openpty(winsize?: [number, number]): Pty {
  const fds = new Int32Array(2);
  const size = winsize ? new Uint16Array([winsize[0], winsize[1], 0, 0]) : null;
  const status = util.symbols.openpty(ptr(fds), ptr(fds, 4), null, null, size ? ptr(size) : null);
  if (status !== 0) throw new Error('openpty failed');
  for (const fd of fds) libc.symbols.ioctl(fd, TERMIOS.FIOCLEX, 0);
  return { master: fds[0]!, slave: fds[1]! };
}

export function closePty(pty: Pty) {
  closeSync(pty.master);
  closeSync(pty.slave);
}

export function ttyname(fd: number): string {
  const name = libc.symbols.ttyname(fd);
  if (!name) throw new Error('ttyname failed');
  return name.toString();
}

/** A terminal's mode: [iflag, oflag, cflag, lflag, ispeed, ospeed, cc]. */
export type Mode = {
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

export function tcgetattr(fd: number): Mode {
  const buffer = rawAttr(fd);
  return {
    iflag: flag(buffer, 0),
    oflag: flag(buffer, 1),
    cflag: flag(buffer, 2),
    lflag: flag(buffer, 3),
    ispeed: Number(libc.symbols.cfgetispeed(ptr(buffer))),
    ospeed: Number(libc.symbols.cfgetospeed(ptr(buffer))),
    cc: [...buffer.subarray(CC_OFFSET, CC_OFFSET + TERMIOS.NCCS)],
  };
}

export function tcsetattr(fd: number, mode: Mode) {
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

/** The mode with BSD's pending-input flag (PENDIN) cleared, which the
 * kernel may set at any time, for comparing modes. */
export function withoutPendin(mode: Mode): Mode {
  return { ...mode, lflag: mode.lflag & ~TERMIOS.PENDIN };
}

/** A pipe already holding these bytes, its write end closed. */
export function preloadedPipe(data: string): number {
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

export function sleep(seconds: number) {
  return Bun.sleep(seconds * 1000);
}

/** Wait until fd is readable, at most timeout seconds, without blocking
 * the event loop; false on a timeout. */
export async function select(fd: number, timeout: number): Promise<boolean> {
  const deadline = performance.now() + timeout * 1000;
  for (;;) {
    if (readable(fd)) return true;
    if (performance.now() >= deadline) return false;
    await sleep(0.005);
  }
}

/** Read at most size bytes from fd. */
export function osRead(fd: number, size: number): Buffer {
  const buffer = Buffer.alloc(size);
  const count = Number(libc.symbols.read(fd, ptr(buffer), size));
  if (count < 0) throw new Error(`read(${fd}) failed`);
  return buffer.subarray(0, count);
}

/** Read the pty until it stays quiet for half a second. */
export async function readUntilQuiet(master: number, output: Buffer): Promise<Buffer> {
  while (await select(master, 0.5)) output = Buffer.concat([output, osRead(master, 1024)]);
  return output;
}

export async function readUntil(fd: number, marker: string): Promise<Buffer> {
  let data = Buffer.alloc(0);
  const end = Buffer.from(marker, 'latin1');
  while (!endsWith(data, end)) {
    expect(await select(fd, 5), latin1(data)).toBe(true);
    data = Buffer.concat([data, osRead(fd, 1024)]);
  }
  return data;
}

export function endsWith(data: Buffer, end: Buffer): boolean {
  return data.length >= end.length && data.subarray(data.length - end.length).equals(end);
}

export function writeMaster(master: number, data: string | Buffer) {
  writeSync(master, typeof data === 'string' ? Buffer.from(data, 'latin1') : data);
}

// --------------------------------------------------------------- processes

/** The bytes a child writes to a pipe, collected as they come, so a test can
 * wait for them without blocking the event loop. */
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

  /** The next line, waiting at most 5 s for it. */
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

/** A child process whose stdio a test drives while it runs. */
export class Child {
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

  /** The process has not ended yet. */
  get running(): boolean {
    return this.child.exitCode === null && this.child.signalCode === null;
  }

  get status(): number | null {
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

  /** Wait for the process to end, at most timeout seconds: its status;
   * throws on a timeout. */
  async wait(timeout: number): Promise<number> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<'timeout'>((resolve) => (timer = setTimeout(() => resolve('timeout'), timeout * 1000)));
    const outcome = await Promise.race([this.child.exited, expired]);
    clearTimeout(timer);
    if (outcome === 'timeout') throw new Error(`timed out after ${timeout} s`);
    return this.status!;
  }

  /** Wait for the process to end, at most timeout seconds: all of
   * [stdout, stderr]. */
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

export const SIGNALS: Record<string, number> = { SIGINT: 2, SIGKILL: 9, SIGTERM: 15 };

/** Run a command to its end, with stdin as a descriptor or bytes, an
 * argv[0] and an environment. */
export async function runWith(
  command: readonly string[],
  options: { stdin?: Stdio; stdout?: Stdio; env?: Record<string, string>; argv0?: string; timeout?: number } = {},
): Promise<Run> {
  const stdout = options.stdout ?? 'pipe';
  const proc = new Child(command, {
    stdin: options.stdin ?? 'ignore',
    stdout,
    stderr: 'pipe',
    env: options.env,
    argv0: options.argv0,
  });
  try {
    const [out, err] = await proc.communicate(options.timeout ?? 5);
    return {
      status: proc.status!,
      stdout: out,
      stderr: err,
      stdoutText: out.toString('utf8'),
      stderrText: err.toString('utf8'),
    };
  } finally {
    proc.kill();
  }
}
