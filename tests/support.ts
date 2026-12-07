// Shared test support for the Bun suites: a port of tests/compiler_support.py,
// tests/conftest.py and tests/precompiled_runtime.py.
//
// Native tests translate a program with the jbcc CLI (bin/jbcc.ts), compile
// it with cc against the runtime object built once (tools/runtime_object.ts)
// and run it. Set JBCC_EMBEDDED_RUNTIME=1 to compile the whole runtime into
// every program instead, as `jbcc -o` and `--exe` do (pytest's
// --embedded-runtime).
//
// Everything that runs a process is async, so tests can run concurrently
// (bun test --concurrent, and --parallel across files).

import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { RuntimeObjects, include_flags, thin_program } from '../tools/runtime_object.ts';

export const ROOT = path.resolve(import.meta.dir, '..');
/** The jbcc command line, as an argv prefix. */
export const CLI: readonly string[] = [process.execPath, path.join(ROOT, 'bin/jbcc.ts')];
export const C_FLAGS: readonly string[] = ['-std=c99', '-Wall', '-Wextra', '-Werror', '-pedantic'];

// ----------------------------------------------------------- expected files

export function expected_bytes(name: string): Buffer {
  return readFileSync(path.join(ROOT, 'tests/expected', name));
}

/** Python's str.format with named fields: {name} is replaced, {{ and }}
 * stand for braces. */
export function pyFormat(text: string, fields: Record<string, unknown>): string {
  return text.replace(/\{\{|\}\}|\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (match, name: string | undefined) => {
    if (match === '{{') return '{';
    if (match === '}}') return '}';
    if (!(name! in fields)) throw new Error(`KeyError: '${name}'`);
    return String(fields[name!]);
  });
}

/** expected_text(name, **fields): the expected file as UTF-8 text, through
 * str.format when fields are given. */
export function expected_text(name: string, fields?: Record<string, unknown>): string {
  const text = expected_bytes(name).toString('utf8');
  return fields && Object.keys(fields).length ? pyFormat(text, fields) : text;
}

// ---------------------------------------------------------------- processes

export type Run = {
  returncode: number;
  stdout: Buffer;
  stderr: Buffer;
  /** stdout and stderr decoded as UTF-8 (text=True in Python). */
  stdoutText: string;
  stderrText: string;
};

export type RunOptions = {
  cwd?: string;
  /** The whole environment, as Python's env= replaces it. */
  env?: Record<string, string>;
  input?: string | Buffer | Uint8Array | null;
  /** Seconds; a timeout throws, as subprocess.run's does. */
  timeout?: number;
};

/** subprocess.run(command, capture_output=True, ...). */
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
  if (timedOut) throw new Error(`TimeoutExpired: ${command.join(' ')} after ${options.timeout} s`);
  // A process killed by signal N has returncode -N, as in Python.
  const returncode = child.signalCode ? -signalNumber(child.signalCode) : code;
  const out = Buffer.from(stdout);
  const err = Buffer.from(stderr);
  return { returncode, stdout: out, stderr: err, stdoutText: pyText(out), stderrText: pyText(err) };
}

/** Bytes decoded as Python's text=True does: UTF-8 with universal
 * newlines, so \r\n and \r read as \n. */
export function pyText(bytes: Buffer): string {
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

/** subprocess.run(command, check=True): throws when the status is not 0. */
export async function check(command: readonly string[], options: RunOptions = {}): Promise<Run> {
  const result = await run(command, options);
  if (result.returncode !== 0) {
    throw new Error(`CalledProcessError: ${command.join(' ')} exited with ${result.returncode}\n${result.stderrText}`);
  }
  return result;
}

/** Run the jbcc CLI with these arguments. */
export function jbcc(args: readonly string[], options: RunOptions = {}): Promise<Run> {
  return run([...CLI, ...args], options);
}

// ------------------------------------------------------------- temp dirs

const temporaries: string[] = [];

/** Removes the directories tmp_path made. tests/setup.ts runs it after the
 * last test of each process: bun test does not emit process 'exit'. */
export function removeTemporaries(): void {
  for (const directory of temporaries.splice(0)) rmSync(directory, { recursive: true, force: true });
}

/** pytest's tmp_path: a fresh directory, removed after the last test.
 * Like pytest's, it is a real path (/private/var/... on macOS, not the
 * /var/... symlink), which paths the CLI resolves are compared with. */
export function tmp_path(prefix = 'jbcc-test-'): string {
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
export function precompiled_runtime(): PrecompiledRuntime | null {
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
  compiler_inputs(standalone: string): string[] {
    const parts = this.objects.split(readFileSync(standalone));
    if (parts === null) return [standalone];
    const [directory, hooks] = this.objects.for_features(parts[0]);
    const thin = path.join(path.dirname(standalone), 'program.c');
    writeFileSync(thin, thin_program(parts[1], hooks));
    return [...include_flags(directory), thin, path.join(directory, 'jbcc-runtime.o')];
  }
}

// --------------------------------------------------------- NativeCompiler

/** header_options: jbcc options a test program asks for in a comment
 * line, as the TAFC probes do: "* jbcc-options: --tafj-syntax". */
export function header_options(sources: readonly string[]): string[] {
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

export class NativeCompiler {
  readonly c: string;

  constructor(
    readonly work: string,
    readonly runtime: PrecompiledRuntime | null,
  ) {
    this.c = path.join(work, 'generated.c');
  }

  /** Translate sources with jbcc, compile with cc and run the program:
   * run_native(*sources, options=(), env=None, cwd=None, stdin=None,
   * args=()). Translation or C compilation failures throw. */
  async run_native(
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
    await check([...CLI, ...header_options(list), ...options, ...list, '-o', this.c]);
    const binary = path.join(this.work, 'program');
    const inputs = this.runtime ? this.runtime.compiler_inputs(this.c) : [this.c];
    await check(['cc', ...C_FLAGS, ...inputs, '-lm', '-o', binary]);
    return run([binary, ...args], { input: stdin, timeout: 5, env, cwd });
  }
}

/** The `compiler` fixture: a NativeCompiler in a fresh directory. */
export function compiler(): NativeCompiler {
  return new NativeCompiler(tmp_path(), precompiled_runtime());
}

// ------------------------------------------------- unassigned reads

/** The warning a runtime unassigned read gives, from the text of the
 * fatal error it replaced: jbcc warns, uses '' and continues, as TAFC
 * PB201214 does (TAFC-CROSSCHECK.md section 3). */
export function unassigned_warning(expected: string): string {
  return expected.replace(/: unassigned variable ('[^']*')$/gm, ': warning: unassigned variable $1 -- NULL USED');
}

/** The program warned about an unassigned read and went on. */
export function assert_unassigned_warning(result: Run, expected: string): void {
  if (result.returncode !== 0) throw new Error(`expected status 0, got ${result.returncode}\n${result.stderrText}`);
  if (!result.stderrText.includes(unassigned_warning(expected))) {
    throw new Error(`stderr lacks ${JSON.stringify(unassigned_warning(expected))}:\n${result.stderrText}`);
  }
}

/** Compare [returncode, stdout, stderr] with expected, except that an
 * expected fatal unassigned read is now a warning after which the program
 * goes on (see unassigned_warning). */
export function assert_run_matches(result: Run, expected: [number, Buffer | string, Buffer | string]): void {
  const [code, stdout, stderr] = expected;
  const text = typeof stderr === 'string' ? stderr : stderr.toString('utf8');
  if (code === 1 && /: unassigned variable '[^']*'$/m.test(text)) {
    assert_unassigned_warning(result, text);
    return;
  }
  const same =
    result.returncode === code &&
    result.stdout.equals(Buffer.from(stdout)) &&
    result.stderr.equals(Buffer.from(stderr));
  if (!same) {
    throw new Error(
      `run differs:\n  status ${result.returncode} vs ${code}\n  stdout ${JSON.stringify(result.stdoutText)}\n` +
        `  expected ${JSON.stringify(Buffer.from(stdout).toString('utf8'))}\n  stderr ${JSON.stringify(result.stderrText)}\n` +
        `  expected ${JSON.stringify(text)}`,
    );
  }
}
