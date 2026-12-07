// What the Bun suites share: the expected files, running processes,
// temporary directories, and native programs.
//
// Native tests translate a program with the jbcc CLI (bin/jbcc.ts), compile
// it with cc against the runtime object built once (tools/runtime_object.ts)
// and run it. Set JBCC_EMBEDDED_RUNTIME=1 to compile the whole runtime into
// every program instead, as `jbcc -o` and `--exe` do.
//
// Everything that runs a process is async, so tests can run concurrently
// (bun test --concurrent, and --parallel across files).

import { expect } from 'bun:test';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { RuntimeObjects, includeFlags, thinProgram } from '../tools/runtime_object.ts';

export const ROOT = path.resolve(import.meta.dir, '..');
/** The jbcc command line, as an argv prefix. */
export const CLI: readonly string[] = [process.execPath, path.join(ROOT, 'bin/jbcc.ts')];
export const C_FLAGS: readonly string[] = ['-std=c99', '-Wall', '-Wextra', '-Werror', '-pedantic'];

// ----------------------------------------------------------- expected files

/** A file of tests/expected. */
export function expectedBytes(name: string): Buffer {
  return readFileSync(path.join(ROOT, 'tests/expected', name));
}

/** Fill a template's named fields: {name} is the field's value, {{ and }}
 * stand for braces. A field that is not given throws. */
export function fillTemplate(text: string, fields: Record<string, unknown>): string {
  return text.replace(/\{\{|\}\}|\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (match, name: string | undefined) => {
    if (match === '{{') return '{';
    if (match === '}}') return '}';
    if (!(name! in fields)) throw new Error(`template field '${name}' is not given`);
    return String(fields[name!]);
  });
}

/** A file of tests/expected as UTF-8 text, with its fields filled when
 * fields are given. */
export function expectedText(name: string, fields?: Record<string, unknown>): string {
  const text = expectedBytes(name).toString('utf8');
  return fields && Object.keys(fields).length ? fillTemplate(text, fields) : text;
}

// ---------------------------------------------------------------- processes

/** A finished process. */
export type Run = {
  /** The exit status, or minus the signal number that killed it. */
  status: number;
  stdout: Buffer;
  stderr: Buffer;
  /** stdout and stderr through decodeOutput. */
  stdoutText: string;
  stderrText: string;
};

export type RunOptions = {
  cwd?: string;
  /** The whole environment (process.env when not given; see withEnv). */
  env?: Record<string, string>;
  input?: string | Buffer | Uint8Array | null;
  /** Seconds; the process is killed and run throws when it takes longer. */
  timeout?: number;
};

/** Run a command to its end, capturing stdout and stderr. */
export async function run(command: readonly string[], options: RunOptions = {}): Promise<Run> {
  const child = Bun.spawn([...command], {
    cwd: options.cwd,
    env: options.env ?? (process.env as Record<string, string>),
    stdin: options.input === undefined || options.input === null ? 'ignore' : Buffer.from(options.input),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  if (options.timeout) {
    timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, options.timeout * 1000);
  }
  const [stdout, stderr] = await Promise.all([
    new Response(child.stdout).arrayBuffer(),
    new Response(child.stderr).arrayBuffer(),
  ]);
  const code = await child.exited;
  if (timer) clearTimeout(timer);
  if (timedOut) throw new Error(`${command.join(' ')} timed out after ${options.timeout} s`);
  const status = child.signalCode ? -signalNumber(child.signalCode) : code;
  const out = Buffer.from(stdout);
  const err = Buffer.from(stderr);
  return { status, stdout: out, stderr: err, stdoutText: decodeOutput(out), stderrText: decodeOutput(err) };
}

/** Output as text: UTF-8, with \r\n and \r read as \n. */
export function decodeOutput(bytes: Buffer): string {
  return bytes.toString('utf8').replace(/\r\n?/g, '\n');
}

const SIGNALS: Record<string, number> = {
  SIGHUP: 1,
  SIGINT: 2,
  SIGQUIT: 3,
  SIGILL: 4,
  SIGTRAP: 5,
  SIGABRT: 6,
  SIGBUS: 10,
  SIGFPE: 8,
  SIGKILL: 9,
  SIGSEGV: 11,
  SIGPIPE: 13,
  SIGALRM: 14,
  SIGTERM: 15,
};

function signalNumber(name: string): number {
  return SIGNALS[name] ?? 0;
}

/** run, throwing when the status is not 0. */
export async function runOrThrow(command: readonly string[], options: RunOptions = {}): Promise<Run> {
  const result = await run(command, options);
  if (result.status !== 0) {
    throw new Error(`${command.join(' ')} exited with ${result.status}\n${result.stderrText}`);
  }
  return result;
}

/** Run the jbcc CLI with these arguments. */
export function jbcc(args: readonly string[], options: RunOptions = {}): Promise<Run> {
  return run([...CLI, ...args], options);
}

/** process.env with these variables set and those in `drop` removed. */
export function withEnv(set: Record<string, string> = {}, drop: readonly string[] = []): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (value !== undefined) env[name] = value;
  }
  for (const name of drop) delete env[name];
  return Object.assign(env, set);
}

// ---------------------------------------------------------------- bytes

/** Bytes as a string of the same length, one character per byte, so that
 * expect shows a readable difference. */
export function latin1(data: Buffer | Uint8Array | string): string {
  return (typeof data === 'string' ? Buffer.from(data) : Buffer.from(data)).toString('latin1');
}

/** Expect bytes equal to expected (a string is taken as UTF-8). */
export function expectBytes(actual: Buffer, expected: Buffer | string, message?: string): void {
  expect(latin1(actual), message).toBe(latin1(expected));
}

/** Expect a run's status, stdout and stderr, comparing the output as bytes
 * (a string is taken as UTF-8). */
export function expectRun(
  result: Pick<Run, 'status' | 'stdout' | 'stderr'>,
  status: number,
  stdout: Buffer | string,
  stderr: Buffer | string,
): void {
  expect([result.status, latin1(result.stdout), latin1(result.stderr)]).toEqual([
    status,
    latin1(stdout),
    latin1(stderr),
  ]);
}

// ---------------------------------------------------- temporary directories

const temporaries: string[] = [];

/** Removes the directories temporaryDirectory made. tests/setup.ts runs it
 * after the last test of each process: bun test does not emit process
 * 'exit'. */
export function removeTemporaries(): void {
  for (const directory of temporaries.splice(0)) rmSync(directory, { recursive: true, force: true });
}

/** A fresh directory, removed after the last test. It is a real path
 * (/private/var/... on macOS, not the /var/... symlink), which paths the
 * CLI resolves are compared with. */
export function temporaryDirectory(prefix = 'jbcc-test-'): string {
  const directory = realpathSync(mkdtempSync(path.join(tmpdir(), prefix)));
  temporaries.push(directory);
  return directory;
}

// ---------------------------------------------------------- the runtime

const EMBEDDED = process.env.JBCC_EMBEDDED_RUNTIME === '1';
let runtime: PrecompiledRuntime | null | undefined;

/** The runtime object every native test links, built once per machine
 * and runtime version in a shared directory; null with the embedded
 * runtime. */
export function precompiledRuntime(): PrecompiledRuntime | null {
  if (runtime === undefined) {
    runtime = EMBEDDED ? null : new PrecompiledRuntime(path.join(tmpdir(), 'jbcc-bun-test-runtime'));
  }
  return runtime;
}

export class PrecompiledRuntime {
  readonly objects: RuntimeObjects;

  constructor(directory: string) {
    this.objects = new RuntimeObjects(directory, C_FLAGS);
  }

  /** The cc inputs for a standalone program: the thin program after the
   * runtime header, and the runtime object. */
  compilerInputs(standalone: string): string[] {
    const parts = this.objects.split(readFileSync(standalone));
    if (parts === null) return [standalone];
    const [directory, hooks] = this.objects.forFeatures(parts[0]);
    const thin = path.join(path.dirname(standalone), 'program.c');
    writeFileSync(thin, thinProgram(parts[1], hooks));
    return [...includeFlags(directory), thin, path.join(directory, 'jbcc-runtime.o')];
  }
}

// --------------------------------------------------------- native programs

/** The jbcc options a test program asks for in a comment line, as the TAFC
 * probes do: "* jbcc-options: --tafj-syntax". */
export function headerOptions(sources: readonly string[]): string[] {
  const options: string[] = [];
  for (const source of sources) {
    let head: Buffer;
    try {
      head = readFileSync(source);
    } catch {
      continue;
    }
    const match = /^[ \t\n\r\f\v]*[*!][ \t\n\r\f\v]*jbcc-options:([^\n]*)$/m.exec(head.toString('latin1'));
    if (match)
      options.push(
        ...match[1]!
          .trim()
          .split(/[ \t\n\r\f\v]+/)
          .filter(Boolean),
      );
  }
  return options;
}

/** Builds and runs native programs in its own directory. */
export class NativeCompiler {
  readonly cFile: string;

  constructor(
    readonly directory: string,
    readonly runtime: PrecompiledRuntime | null,
  ) {
    this.cFile = path.join(directory, 'generated.c');
  }

  /** Translate sources with jbcc, compile the C with cc and run the
   * program. A translation or C compilation that fails throws. */
  async compileAndRun(
    sources: string | readonly string[],
    {
      options = [],
      env,
      cwd,
      stdin = null,
      args = [],
    }: {
      options?: readonly string[];
      env?: Record<string, string>;
      cwd?: string;
      stdin?: string | Buffer | null;
      args?: readonly string[];
    } = {},
  ): Promise<Run> {
    const list = typeof sources === 'string' ? [sources] : [...sources];
    await runOrThrow([...CLI, ...headerOptions(list), ...options, ...list, '-o', this.cFile]);
    const binary = path.join(this.directory, 'program');
    const inputs = this.runtime ? this.runtime.compilerInputs(this.cFile) : [this.cFile];
    await runOrThrow(['cc', ...C_FLAGS, ...inputs, '-lm', '-o', binary]);
    return run([binary, ...args], { input: stdin, timeout: 5, env, cwd });
  }
}

/** A NativeCompiler in a fresh directory. */
export function nativeCompiler(): NativeCompiler {
  return new NativeCompiler(temporaryDirectory(), precompiledRuntime());
}

// ------------------------------------------------- unassigned reads

/** The warning a runtime unassigned read gives, from the text of the
 * fatal error it replaced: jbcc warns, uses '' and continues, as TAFC
 * PB201214 does (TAFC-CROSSCHECK.md section 3). */
export function unassignedWarning(expected: string): string {
  return expected.replace(/: unassigned variable ('[^']*')$/gm, ': warning: unassigned variable $1 -- NULL USED');
}

/** The program warned about an unassigned read and went on. */
export function expectUnassignedWarning(result: Run, expected: string): void {
  if (result.status !== 0) throw new Error(`expected status 0, got ${result.status}\n${result.stderrText}`);
  if (!result.stderrText.includes(unassignedWarning(expected))) {
    throw new Error(`stderr lacks ${JSON.stringify(unassignedWarning(expected))}:\n${result.stderrText}`);
  }
}

/** Compare [status, stdout, stderr] with expected, except that an
 * expected fatal unassigned read is now a warning after which the program
 * goes on (see unassignedWarning). */
export function expectRunMatches(result: Run, expected: [number, Buffer | string, Buffer | string]): void {
  const [code, stdout, stderr] = expected;
  const text = typeof stderr === 'string' ? stderr : stderr.toString('utf8');
  if (code === 1 && /: unassigned variable '[^']*'$/m.test(text)) {
    expectUnassignedWarning(result, text);
    return;
  }
  const same =
    result.status === code && result.stdout.equals(Buffer.from(stdout)) && result.stderr.equals(Buffer.from(stderr));
  if (!same) {
    throw new Error(
      `run differs:\n  status ${result.status} vs ${code}\n  stdout ${JSON.stringify(result.stdoutText)}\n` +
        `  expected ${JSON.stringify(Buffer.from(stdout).toString('utf8'))}\n  stderr ${JSON.stringify(result.stderrText)}\n` +
        `  expected ${JSON.stringify(text)}`,
    );
  }
}
