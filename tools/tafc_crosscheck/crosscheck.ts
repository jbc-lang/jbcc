// A port of tools/tafc_crosscheck/crosscheck.py.
//
// Run jBC programs through jbcc and the TAFC reference runtime and compare.
//
// The reference runtime is TAFC PB201214 in the tafc-106034 Docker image,
// which ../jbc-internals/docker-106034 builds with TAFC baked in; --tarball
// uses the older runner from ../jbc-internals/docker, which unpacks the
// tarball on each run. See TAFC-CROSSCHECK.md for the setup and
// README.md ("Cross-check with TAFC") for the commands.
//
//   guide     every code block of the jBC guide, classified
//   probe     the given probe files or directories, side by side; --record
//             saves TAFC's stdout as NAME.tafc.stdout next to each probe
//   recorded  jbcc against the saved NAME.tafc.stdout files (no Docker)
//   compile   each unit test source compiled alone by TAFC (jcompile -c) and
//             jbcc, comparing only whether it compiles (UT-TAFC-COMPILE-CHECK.md)
//
// jbcc is the TypeScript compiler (bin/jbcc.ts, run with this Bun), where
// the Python tool runs ./jbcc with its Python. Sources are bytes, which the
// byte patterns below see as latin-1 text (one character per byte).
// Paths that reach the output are PyPaths, which print as pathlib does.

import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import nodePath from 'node:path';
import { isMainThread, parentPort, Worker } from 'node:worker_threads';

import { Diagnostic, SourceEncodingError, PyUnicodeDecodeError, setHost } from '../../src/core.ts';
import { compileUnit } from '../../src/linker.ts';
import { nodeHost } from '../../src/node-host.ts';
import { PyPath } from '../py_path.ts';
import { PyOSError, rstrip, split, strip } from '../py_compat.ts';
import { ArgumentParser, INT, PATH, run_main, sys_exit } from './argparse.ts';

export const ROOT = new PyPath(realpathSync(nodePath.resolve(import.meta.dir, '../..')));
export const HERE = new PyPath(realpathSync(import.meta.dir));
export const JBCC = ROOT.join('bin/jbcc.ts');
export const CACHE = ROOT.join('.cache', 'tafc');
export const INTERNALS = ROOT.parent.join('jbc-internals');
export const TARBALL = INTERNALS.join('TAFC_PB201214_LINUX_ELF_AS6_106034-unbound.tar.gz');
export const DOCKER_DIR = INTERNALS.join('docker');
export const IMAGE = 'jbc-internals-tafc-runner:local';
export const BAKED_IMAGE = 'tafc-106034:latest';
export const BAKED_BUILD = INTERNALS.join('docker-106034', 'build-tafc-106034.sh');
export const GUIDE = ROOT.parent.join('jbc-language');
export const RUN_SECONDS = 10;
// r'^[A-Za-z][A-Za-z0-9._-]*$' (a name has no newline)
export const NAME_RE = /^[A-Za-z][A-Za-z0-9._-]*$/;

// Python's multi-line ^ and $ without the m flag, which in JavaScript
// also breaks lines at \r.
const BOL = '(?:^|(?<=\\n))';
const EOL = '(?=\\n|$)';
// Python's \s for bytes, and for str (str.isspace()).
const BYTES_SPACE = '[ \\t\\n\\r\\f\\v]';
const STR_SPACE = '[\\t-\\r\\x1c-\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]';

/** A source's bytes as latin-1 text, for the byte patterns. */
export type Bytes = string;

export function bytesOf(buffer: Uint8Array): Bytes {
  return Buffer.from(buffer).toString('latin1');
}

export function bufferOf(data: Bytes): Buffer {
  return Buffer.from(data, 'latin1');
}

// A probe selects its emulation with a comment line near the top, for
// example "* tafc-emulation: jbase". The default is prime, as in T24.
// rb'^\s*[*!]\s*tafc-emulation:\s*(\w+)', re.M
export const EMULATION_RE = new RegExp(
  `${BOL}${BYTES_SPACE}*[*!]${BYTES_SPACE}*tafc-emulation:${BYTES_SPACE}*([A-Za-z0-9_]+)`,
);
// A probe can pass jbcc options, such as the in-memory files that TAFC
// creates with CREATE-FILE: "* jbcc-options: --memory-file VENDORS".
// rb'^\s*[*!]\s*jbcc-options:(.*)$', re.M
export const OPTIONS_RE = new RegExp(`${BOL}${BYTES_SPACE}*[*!]${BYTES_SPACE}*jbcc-options:([^\\n]*)${EOL}`);
// A probe can give its standard input as hex: "* tafc-stdin-hex: 610A".
// rb'^\*\s*tafc-stdin-hex:\s*([0-9A-Fa-f]*)\s*$', re.M
export const STDIN_RE = new RegExp(
  `${BOL}\\*${BYTES_SPACE}*tafc-stdin-hex:${BYTES_SPACE}*([0-9A-Fa-f]*)${BYTES_SPACE}*${EOL}`,
);

/** The bytes a probe reads on standard input, or null for /dev/null. */
export function stdin_of(data: Bytes): Buffer | null {
  const match = STDIN_RE.exec(data);
  return match ? fromhex(match[1]!) : null;
}

/** bytes.fromhex(text): pairs of hex digits, spaces between pairs. */
function fromhex(text: string): Buffer {
  const digits = text.replace(/ /g, '');
  if (digits.length % 2) throw new Error(`ValueError: non-hexadecimal number found in fromhex() arg`);
  return Buffer.from(digits, 'hex');
}

// A probe can carry other programs that it runs with EXECUTE: each line
// "* tafc-program: NAME" starts NAME.b, which is built first.
// Lines "* tafc-subroutine: NAME" start subroutines it CALLs, built with
// the main program, and lines "* tafc-include: NAME" start files it or
// they $INSERT.
// rb'^\*\s*tafc-(program|subroutine|include):\s*([\w.]+)\s*$', re.M
const PROGRAM_SOURCE = `${BOL}\\*${BYTES_SPACE}*tafc-(program|subroutine|include):${BYTES_SPACE}*([A-Za-z0-9_.]+)${BYTES_SPACE}*${EOL}`;
export const PROGRAM_RE = new RegExp(PROGRAM_SOURCE);
// A source that is a subroutine or a function, and its name.
// rb'\A(?:[ \t]*(?:[*!][^\n]*|REM\b[^\n]*)?\r?\n)*'
// rb'[ \t]*(?:SUBROUTINE|SUB|FUNCTION)[ \t]+([\w.$%!-]+)'
export const ROUTINE_RE =
  /^(?:[ \t]*(?:[*!][^\n]*|REM\b[^\n]*)?\r?\n)*[ \t]*(?:SUBROUTINE|SUB|FUNCTION)[ \t]+([A-Za-z0-9_.$%!-]+)/;
// rb'^[ \t]*(?:\$INSERT|\$INCLUDE|INCLUDE)[ \t]+([^\r\n]+)', re.I | re.M
export const INSERT_RE = new RegExp(`${BOL}[ \\t]*(?:\\$INSERT|\\$INCLUDE|INCLUDE)[ \\t]+([^\\r\\n]+)`, 'gi');

/** The name of the subroutine or function a source is, or null for a
 * program. */
export function routine_name(data: Bytes): string | null {
  const match = ROUTINE_RE.exec(data);
  return match ? match[1]! : null;
}

/** path.is_file() */
function is_file(path: PyPath | string): boolean {
  try {
    return statSync(String(path)).isFile();
  } catch {
    return false;
  }
}

/** path.is_dir() */
function is_dir(path: PyPath | string): boolean {
  try {
    return statSync(String(path)).isDirectory();
  } catch {
    return false;
  }
}

/** path.exists() */
function exists(path: PyPath | string): boolean {
  return existsSync(String(path));
}

function read_bytes(path: PyPath | string): Bytes {
  return bytesOf(readFileSync(String(path)));
}

function write_bytes(path: PyPath | string, data: Bytes | Uint8Array): void {
  writeFileSync(String(path), typeof data === 'string' ? bufferOf(data) : data);
}

function write_text(path: PyPath | string, text: string): void {
  writeFileSync(String(path), text, 'utf8');
}

/** path.with_suffix(suffix) */
export function with_suffix(path: PyPath, suffix: string): PyPath {
  return path.withName(path.stem + suffix);
}

/** path.resolve(): the real path, as far as it exists. */
function resolve(path: PyPath | string): string {
  const absolute = nodePath.resolve(String(path));
  try {
    return realpathSync(absolute);
  } catch {
    return absolute;
  }
}

/** sorted(directory.glob(pattern)) for '*' + suffix: the entries in the
 * directory whose names end in suffix, in pathlib's order. */
export function glob(directory: PyPath, suffix: string): PyPath[] {
  let names: string[];
  try {
    names = readdirSync(String(directory));
  } catch {
    return [];
  }
  return names
    .filter((name) => name.endsWith(suffix))
    .sort(compare_strings)
    .map((name) => directory.join(name));
}

function compare_strings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Paths in pathlib's order: part by part. */
function compare_paths(a: PyPath, b: PyPath): number {
  const x = [a.root, ...a.parts];
  const y = [b.root, ...b.parts];
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const order = compare_strings(x[i]!, y[i]!);
    if (order) return order;
  }
  return x.length - y.length;
}

/** sorted(directory.rglob('*' + suffix)) */
function rglob(directory: PyPath, suffix: string): PyPath[] {
  const found: PyPath[] = [];
  const walk = (current: PyPath) => {
    let entries;
    try {
      entries = readdirSync(String(current), { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const child = current.join(entry.name);
      if (entry.name.endsWith(suffix)) found.push(child);
      if (entry.isDirectory()) walk(child);
    }
  };
  walk(directory);
  return found.sort(compare_paths);
}

/** The files next to a source that its $INSERT and INCLUDE lines
 * name. A line may name a directory too, or end in a comment. */
export function named_includes(path: PyPath, data: Bytes): PyPath[] {
  const found: PyPath[] = [];
  for (const match of data.matchAll(INSERT_RE)) {
    for (const word of split(match[1]!)) {
      const include = path.parent.join(strip(word, '"\''));
      if (include.parent.equals(path.parent) && is_file(include)) found.push(include);
    }
  }
  return found;
}

/** re.escape(text) for the characters a routine name can hold. */
function escape(text: string): string {
  return text.replace(/[^A-Za-z0-9_]/g, (c) => `\\${c}`);
}

/** A probe's text with the files of a multi-file test added as parts:
 * the subroutines and functions next to it that it names, and those they
 * name, each after a "* tafc-subroutine: NAME" line, and the include files
 * next to it that any of them names, after "* tafc-include: NAME". So
 * tests/routines/indirect-call/main.b runs with done.b. A probe that
 * carries parts already stays as it is. */
export function assemble(path: PyPath): Bytes {
  let data = read_bytes(path);
  if (PROGRAM_RE.test(data)) return data;
  const routines = new Map<string, [PyPath, Bytes]>();
  for (const sibling of glob(path.parent, '.b')) {
    if (!sibling.equals(path)) {
      const source = read_bytes(sibling);
      const name = routine_name(source);
      if (name && NAME_PART_RE.test(name)) {
        if (!routines.has(name)) routines.set(name, [sibling, source]);
      }
    }
  }
  const chosen = new Map<string, Bytes>();
  const includes = new Map<string, Bytes>();
  const pending: [PyPath, Bytes][] = [[path, data]];
  while (pending.length) {
    const [origin, text] = pending.pop()!;
    for (const include of named_includes(origin, text)) {
      if (!includes.has(include.name) && NAME_PART_RE.test(include.name)) {
        includes.set(include.name, read_bytes(include));
        pending.push([include, includes.get(include.name)!]);
      }
    }
    for (const [name, [sibling, source]] of routines) {
      // rb'(?<![\w.$%%])%s(?![\w.$%%])' % re.escape(name.encode())
      if (!chosen.has(name) && new RegExp(`(?<![A-Za-z0-9_.$%])${escape(name)}(?![A-Za-z0-9_.$%])`).test(text)) {
        chosen.set(name, source);
        pending.push([sibling, source]);
      }
    }
  }
  for (const [kind, files] of [
    ['subroutine', chosen],
    ['include', includes],
  ] as const) {
    for (const name of [...files.keys()].sort(compare_strings)) {
      if (!data.endsWith('\n')) data += '\n';
      data += `* tafc-${kind}: ${name}\n`;
      data += files.get(name)!;
    }
  }
  return data;
}

// r'^[\w.]+$', re.A (a name has no newline)
export const NAME_PART_RE = /^[A-Za-z0-9_.]+$/;

/** The main program and a list of [kind, name, source] parts. */
export function split_parts(data: Bytes): [Bytes, [string, string, Bytes][]] {
  // PROGRAM_RE.split(data): the text between matches and both groups.
  const parts = data.split(new RegExp(PROGRAM_SOURCE));
  const result: [string, string, Bytes][] = [];
  for (let i = 1; i < parts.length; i += 3) {
    result.push([
      Buffer.from(parts[i]!, 'latin1').toString('utf8'),
      Buffer.from(parts[i + 1]!, 'latin1').toString('utf8'),
      parts[i + 2]!.replace(/^\n+/, ''),
    ]);
  }
  return [parts[0]!, result];
}

/** The main program and a list of [name, source] companions. */
export function split_programs(data: Bytes): [Bytes, [string, Bytes][]] {
  const [main, parts] = split_parts(data);
  return [main, parts.filter(([kind]) => kind === 'program').map(([, name, source]) => [name, source])];
}

/** The [name, text] include files a probe carries. */
export function includes_of(data: Bytes): [string, Bytes][] {
  return split_parts(data)[1]
    .filter(([kind]) => kind === 'include')
    .map(([, name, source]) => [name, source]);
}

/** The [name, source] subroutines a probe carries. */
export function subroutines_of(data: Bytes): [string, Bytes][] {
  return split_parts(data)[1]
    .filter(([kind]) => kind === 'subroutine')
    .map(([, name, source]) => [name, source]);
}

// ------------------------------------------------------------- processes

export type Completed = { returncode: number; stdout: Buffer; stderr: Buffer };

/** subprocess.TimeoutExpired, with what the process wrote. */
export class TimeoutExpired extends Error {
  constructor(
    readonly command: readonly string[],
    readonly timeout: number,
    readonly stdout: Buffer,
    readonly stderr: Buffer,
  ) {
    super(`Command '${command.join(' ')}' timed out after ${timeout} seconds`);
  }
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

/** subprocess.run(command, capture_output=True, ...): stdin from input,
 * else /dev/null (or inherited with inherit_stdin); a timeout kills the
 * process and throws TimeoutExpired; capture=false lets the output through. */
export async function run(
  command: readonly string[],
  options: {
    cwd?: string;
    env?: Record<string, string>;
    input?: Uint8Array | null;
    timeout?: number;
    capture?: boolean;
    inherit_stdin?: boolean;
  } = {},
): Promise<Completed> {
  const capture = options.capture ?? true;
  const child = Bun.spawn([...command], {
    cwd: options.cwd,
    env: options.env ?? (process.env as Record<string, string>),
    stdin: options.input != null ? Buffer.from(options.input) : options.inherit_stdin ? 'inherit' : 'ignore',
    stdout: capture ? 'pipe' : 'inherit',
    stderr: capture ? 'pipe' : 'inherit',
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  if (options.timeout) {
    timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, options.timeout * 1000);
  }
  const [stdout, stderr] = capture
    ? await Promise.all([
        new Response(child.stdout as ReadableStream).arrayBuffer(),
        new Response(child.stderr as ReadableStream).arrayBuffer(),
      ])
    : [new ArrayBuffer(0), new ArrayBuffer(0)];
  const code = await child.exited;
  if (timer) clearTimeout(timer);
  if (timedOut) throw new TimeoutExpired(command, options.timeout!, Buffer.from(stdout), Buffer.from(stderr));
  const returncode = child.signalCode ? -(SIGNALS[child.signalCode] ?? 0) : code;
  return { returncode, stdout: Buffer.from(stdout), stderr: Buffer.from(stderr) };
}

/** subprocess.run(..., check=True) */
async function check_call(command: readonly string[], options: Parameters<typeof run>[1] = {}): Promise<Completed> {
  const done = await run(command, options);
  if (done.returncode) {
    throw new Error(
      `CalledProcessError: Command '${command.join(' ')}' returned non-zero exit status ${done.returncode}.`,
    );
  }
  return done;
}

/** ThreadPoolExecutor(jobs).map(one, items), waited for. */
export async function pool_map<T, R>(jobs: number, items: readonly T[], one: (item: T) => Promise<R>): Promise<R[]> {
  if (!(jobs > 0)) throw new Error('ValueError: max_workers must be greater than 0');
  const results: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await one(items[index]!);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(jobs, items.length)) }, worker));
  return results;
}

function print(text: string = ''): void {
  process.stdout.write(`${text}\n`);
}

function printStderr(text: string): void {
  process.stderr.write(`${text}\n`);
}

/** '%s' % value: None for null. */
function str(value: unknown): string {
  return value === null || value === undefined ? 'None' : String(value);
}

/** Build each companion program next to the main one with jbcc. */
export async function build_companions(
  data: Bytes,
  work: PyPath,
  emulation: string,
  extra: string[],
): Promise<[Buffer, number]> {
  let log = Buffer.alloc(0);
  for (const [name, source] of split_programs(data)[1]) {
    write_bytes(work.join(name + '.b'), source);
    const built = await run(
      [process.execPath, String(JBCC), '--emulation', emulation, ...extra, '--exe', name + '.b', '-o', name],
      { cwd: String(work), timeout: 300 },
    );
    log = Buffer.concat([log, built.stdout, built.stderr]);
    if (built.returncode) return [log, built.returncode];
  }
  return [log, 0];
}

// Output of these depends on the clock, the process, random numbers or the
// directory, so a difference does not show a semantic mismatch.
// r'\b(TIME|DATE|TIMEDATE|TIMESTAMP|MAKETIMESTAMP|LOCALDATE|LOCALTIME|RND'
// r'|UNIQUEKEY|GETCWD|SYSTEM\s*\(\s*(12|1000|1001|1007|1019|1031|1034))\b'
// r'|@(PID|PATH|TIME|DATE|DAY|MONTH|YEAR|USERNO|TTY|UID)\b', re.I
// (str patterns: \b and \s are Unicode, and re.I folds as the u flag does)
const WORD = '[\\p{L}\\p{N}_]';
const B = `(?:(?<=${WORD})(?!${WORD})|(?<!${WORD})(?=${WORD}))`;
export const VOLATILE_RE = new RegExp(
  `${B}(TIME|DATE|TIMEDATE|TIMESTAMP|MAKETIMESTAMP|LOCALDATE|LOCALTIME|RND` +
    `|UNIQUEKEY|GETCWD|SYSTEM${STR_SPACE}*\\(${STR_SPACE}*(12|1000|1001|1007|1019|1031|1034))${B}` +
    `|@(PID|PATH|TIME|DATE|DAY|MONTH|YEAR|USERNO|TTY|UID)${B}`,
  'iu',
);

// TAFC prints its runtime warnings on stdout, each followed by a location
// line; jbcc prints its warnings on stderr. The comparison drops TAFC's.
// r'^(Non-numeric value -- ZERO USED ,|Invalid or uninitialised variable'
// r' -- NULL USED ,|Divide by zero !!|Unknown conversion code\.'
// r'|Error in Range Test\.|Missing Parameter 2\.)\n'
// r'(Var(iable)? .*\n|Line +\d+ , Source .*\n)?'
// r'|^ \*\* Error \[ 202 \] \*\* *\nRecord .* is not on file\n', re.M
export const TAFC_WARNING_RE = new RegExp(
  `${BOL}(Non-numeric value -- ZERO USED ,|Invalid or uninitialised variable` +
    ` -- NULL USED ,|Divide by zero !!|Unknown conversion code\\.` +
    `|Error in Range Test\\.|Missing Parameter 2\\.)\\n` +
    `(Var(iable)? [^\\n]*\\n|Line +\\p{Nd}+ , Source [^\\n]*\\n)?` +
    `|${BOL} \\*\\* Error \\[ 202 \\] \\*\\* *\\nRecord [^\\n]* is not on file\\n`,
  'gu',
);

export function without_tafc_warnings(text: string): string {
  // A blank line under a warning that led the output is a blank edge,
  // which normalize() drops from jbcc's output too.
  return strip((text + '\n').replace(TAFC_WARNING_RE, ''), '\n');
}

export function read(path: PyPath | string): Buffer | null {
  return exists(path) ? readFileSync(String(path)) : null;
}

const UTF8 = new TextDecoder('utf-8', { ignoreBOM: true });

/** Text for comparison: no CR, no trailing spaces, no blank edges. */
export function normalize(data: Uint8Array | null): string {
  const text = UTF8.decode(data ?? new Uint8Array()).replaceAll('\r', '');
  return strip(
    text
      .split('\n')
      .map((line) => rstrip(line))
      .join('\n'),
    '\n',
  );
}

/** str.splitlines() */
export function splitlines(text: string): string[] {
  const lines = text.split(/\r\n|[\n\r\v\f\x1c\x1d\x1e\x85\u2028\u2029]/);
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

export async function ensure_baked_image(): Promise<void> {
  const found = await run(['docker', 'image', 'inspect', BAKED_IMAGE]);
  if (found.returncode) {
    printStderr(`Building ${BAKED_IMAGE} with ${BAKED_BUILD}`);
    await check_call([String(BAKED_BUILD)], { capture: false, inherit_stdin: true });
  }
}

export async function ensure_image(docker_dir: string): Promise<void> {
  const found = await run(['docker', 'image', 'inspect', IMAGE]);
  if (found.returncode) {
    printStderr(`Building ${IMAGE} from ${docker_dir}`);
    await check_call(['docker', 'build', '--platform', 'linux/amd64', '--tag', IMAGE, docker_dir], {
      capture: false,
      inherit_stdin: true,
    });
  }
}

/** The options execute() reads: argparse's namespace, or fuzz's. */
export type Options = { jobs: number; tafc_jobs: number; tarball: string | null };

/** Compile and run every probes/*.b with TAFC into output/. */
export async function run_tafc(probes: PyPath, output: PyPath, args: Options, emulation: string): Promise<void> {
  mkdirSync(String(output), { recursive: true });
  const mounts: [PyPath | string, string, boolean][] = [
    [HERE.join('container.sh'), '/harness/container.sh', true],
    [probes, '/probes', true],
    [output, '/output', false],
  ];
  const command = [
    'docker',
    'run',
    '--rm',
    '--pull=never',
    '--network',
    'none',
    '--platform',
    'linux/amd64',
    '--entrypoint',
    'bash',
    '-e',
    `JOBS=${args.tafc_jobs}`,
    '-e',
    'EMU=' + emulation,
    '-e',
    `RUN_SECONDS=${RUN_SECONDS}`,
  ];
  if (args.tarball) mounts.push([args.tarball, '/input/tafc.tar.gz', true]);
  for (const [source, target, readonly] of mounts) {
    const spec = `type=bind,"source=${resolve(source).replaceAll('"', '""')}",target=${target}`;
    command.push('--mount', spec + (readonly ? ',readonly' : ''));
  }
  command.push(args.tarball ? IMAGE : BAKED_IMAGE, '/harness/container.sh');
  const done = await run(command);
  if (done.returncode) {
    sys_exit('TAFC container failed:\n' + done.stdout.toString('utf8') + done.stderr.toString('utf8'));
  }
}

export function emulation_of(data: Bytes): string {
  const match = EMULATION_RE.exec(data);
  return match ? match[1]! : 'prime';
}

/** tempfile.TemporaryDirectory(prefix) as a callback. */
async function with_temporary_directory<R>(prefix: string, body: (work: PyPath) => Promise<R>): Promise<R> {
  const work = mkdtempSync(nodePath.join(os.tmpdir(), prefix));
  try {
    return await body(new PyPath(work));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

export async function run_jbcc_one(source: PyPath, output: PyPath, emulation: string): Promise<void> {
  const name = source.stem;
  await with_temporary_directory('tmp', async (work) => {
    const data = read_bytes(source);
    write_bytes(work.join(source.name), split_programs(data)[0]);
    const program = work.join(name);
    const options = OPTIONS_RE.exec(data);
    const extra = options ? split(Buffer.from(options[1]!, 'latin1').toString('utf8')) : [];
    const [log, status] = await build_companions(data, work, emulation, extra);
    const subroutines: string[] = [];
    for (const [sub_name, sub_source] of subroutines_of(data)) {
      write_bytes(work.join(sub_name + '.b'), sub_source);
      subroutines.push(sub_name + '.b');
    }
    for (const [include_name, include_source] of includes_of(data)) {
      write_bytes(work.join(include_name), include_source);
    }
    if (status) {
      write_bytes(output.join(name + '.clog'), log);
      write_text(output.join(name + '.crc'), `${status}\n`);
      return;
    }
    const built = await run(
      [
        process.execPath,
        String(JBCC),
        '--emulation',
        emulation,
        ...extra,
        '--exe',
        source.name,
        ...subroutines,
        '-o',
        name,
      ],
      { cwd: String(work), timeout: 300 },
    );
    write_bytes(output.join(name + '.clog'), Buffer.concat([built.stdout, built.stderr]));
    write_text(output.join(name + '.crc'), `${built.returncode}\n`);
    if (built.returncode || !exists(program)) return;
    let out: Buffer;
    let err: Buffer;
    let code: number;
    try {
      // The terminal TAFC's container has, for SYSTEM(2, 3, 7) and @().
      const env: Record<string, string> = {};
      for (const [k, v] of Object.entries(process.env)) {
        if (k !== 'COLUMNS' && k !== 'LINES' && v !== undefined) env[k] = v;
      }
      env.TERM = 'vt100';
      // Named saved lists, as TAFC keeps them in &SAVEDLISTS&.
      mkdirSync(String(work.join('lists')), { recursive: true });
      env.JBCC_LIST_DIR = String(work.join('lists'));
      const given = stdin_of(data);
      const ran = await run([String(program)], { cwd: String(work), input: given, timeout: RUN_SECONDS, env });
      [out, err, code] = [ran.stdout, ran.stderr, ran.returncode];
    } catch (expired) {
      if (!(expired instanceof TimeoutExpired)) throw expired;
      [out, err, code] = [expired.stdout, expired.stderr, 124];
    }
    write_bytes(output.join(name + '.out'), out);
    write_bytes(output.join(name + '.err'), err);
    write_text(output.join(name + '.rc'), `${code}\n`);
  });
}

/** Build and run every probes/*.b with jbcc; without an emulation, each
 * probe's own tafc-emulation comment decides. */
export async function run_jbcc(
  probes: PyPath,
  output: PyPath,
  jobs: number,
  emulation: string | null = null,
): Promise<void> {
  mkdirSync(String(output), { recursive: true });
  const sources = glob(probes, '.b');

  const one = async (source: PyPath) => {
    const chosen = emulation || emulation_of(read_bytes(source));
    await run_jbcc_one(source, output, chosen);
  };

  await pool_map(jobs, sources, one);
}

export type Side = {
  compile_status: number | null;
  compile_log: string;
  status: number | null;
  stdout: string;
  stderr: string;
};

export function side(directory: PyPath, name: string): Side {
  const number = (ext: string): number | null => {
    const data = read(directory.join(name + ext));
    return data && data.length ? Number.parseInt(data.toString('latin1').trim(), 10) : null;
  };

  return {
    compile_status: number('.crc'),
    compile_log: normalize(read(directory.join(name + '.clog'))),
    status: number('.rc'),
    stdout: normalize(read(directory.join(name + '.out'))),
    stderr: normalize(read(directory.join(name + '.err'))),
  };
}

export function classify(tafc: Side, jbcc: Side): string {
  if (tafc.compile_status !== 0) return 'tafc-rejects';
  if (tafc.status === null) return 'tafc-no-program';
  if (jbcc.compile_status !== 0) return 'jbcc-rejects';
  if (jbcc.stdout === tafc.stdout) return 'same';
  if (jbcc.status !== 0 && tafc.status === 0) return 'jbcc-fails';
  return 'differ';
}

// r'^\S+?:\d+:\d+: ' (str: Unicode \S and \d)
const LOCATION_RE = new RegExp(`^[^${STR_SPACE.slice(1, -1)}]+?:\\p{Nd}+:\\p{Nd}+: `, 'u');

export function first_line(text: string): string {
  const lines = splitlines(text).filter((line) => strip(line) && !line.includes('built-in JBC.h'));
  return lines.length ? lines[0]!.replace(LOCATION_RE, '') : '';
}

export type Source = [string, Bytes, string | null];
export type Groups = Map<string, [string, string, Bytes][]>;

/** Copy [label, text, name] sources to work/<emulation>/probes/ and
 * return {emulation: [[program name, label, text]]}. A source keeps its
 * own program name when it is a usable, unique file name, because TAFC's
 * runtime warnings and SYSTEM(40) show it; otherwise it becomes P0001,
 * P0002 and so on. */
export function prepare(sources: readonly Source[], work: PyPath): Groups {
  const groups: Groups = new Map();
  const used = new Set<string>();
  rmSync(String(work), { recursive: true, force: true });
  sources.forEach(([label, data, wanted], index) => {
    const number = index + 1;
    const emulation = emulation_of(data);
    let name = `P${String(number).padStart(4, '0')}`;
    if (wanted && NAME_RE.test(wanted) && !used.has(wanted.toLowerCase())) name = wanted;
    used.add(name.toLowerCase());
    const directory = work.join(emulation, 'probes');
    mkdirSync(String(directory), { recursive: true });
    write_bytes(directory.join(name + '.b'), data);
    if (!groups.has(emulation)) groups.set(emulation, []);
    groups.get(emulation)!.push([name, label, data]);
  });
  return groups;
}

export type Result = {
  program: string;
  source: string;
  emulation: string;
  category: string;
  volatile: boolean;
  code: string;
  tafc: Side;
  jbcc: Side;
};

export async function execute(groups: Groups, work: PyPath, args: Options): Promise<Result[]> {
  const results: Result[] = [];
  for (const [emulation, entries] of [...groups].sort(([a], [b]) => compare_strings(a, b))) {
    const base = work.join(emulation);
    await run_tafc(base.join('probes'), base.join('tafc'), args, emulation);
    await run_jbcc(base.join('probes'), base.join('jbcc'), args.jobs, emulation);
    for (const [name, label, data] of entries) {
      const tafc = side(base.join('tafc'), name);
      tafc.stdout = without_tafc_warnings(tafc.stdout);
      const jbcc = side(base.join('jbcc'), name);
      const source = UTF8.decode(bufferOf(data));
      results.push({
        program: name,
        source: label,
        emulation,
        category: classify(tafc, jbcc),
        volatile: VOLATILE_RE.test(source),
        code: source,
        tafc,
        jbcc,
      });
    }
  }
  return results;
}

/** Counter(items) */
function counter(items: Iterable<string>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const item of items) counts.set(item, (counts.get(item) ?? 0) + 1);
  return counts;
}

/** text[:n] by code point */
function head_chars(text: string, n: number): string {
  return [...text].slice(0, n).join('');
}

export function summary(results: readonly Result[]): string {
  let lines: string[] = [];
  const counts = counter(results.map((row) => row.category));
  const count = (category: string) => counts.get(category) ?? 0;
  const volatile = results.filter((row) => row.category === 'differ' && row.volatile).length;
  lines.push(
    'Totals: ' +
      ['same', 'differ', 'jbcc-rejects', 'jbcc-fails', 'tafc-rejects', 'tafc-no-program']
        .filter((category) => count(category))
        .map((category) => `${category} ${count(category)}`)
        .join(', '),
  );
  lines.push(`Differences that may come from the clock, process or random numbers: ${volatile} of ${count('differ')}`);
  for (const [category, field] of [
    ['jbcc-rejects', 'compile_log'],
    ['jbcc-fails', 'stderr'],
  ] as const) {
    const grouped = new Map<string, string[]>();
    for (const row of results) {
      if (row.category === category) {
        const key = first_line(row.jbcc[field]) || `status ${str(row.jbcc.status)}`;
        if (!grouped.has(key)) grouped.set(key, []);
        grouped.get(key)!.push(row.source);
      }
    }
    if (grouped.size) {
      lines = [...lines, '', `## ${category}, by jbcc diagnostic`];
      for (const [key, sources] of [...grouped].sort((a, b) => b[1].length - a[1].length)) {
        lines.push(
          `${String(sources.length).padStart(3)}  ${head_chars(key, 100)}  [${sources.slice(0, 4).join(', ')}]`,
        );
      }
    }
  }
  lines = [...lines, '', '## differ'];
  for (const row of results) {
    if (row.category !== 'differ') continue;
    lines.push(`### ${row.source}${row.volatile ? ' (volatile)' : ''}`);
    lines.push(`--- tafc, status ${str(row.tafc.status)}`);
    lines.push(...splitlines(row.tafc.stdout).slice(0, 20));
    lines.push(`--- jbcc, status ${str(row.jbcc.status)}`);
    lines.push(...splitlines(row.jbcc.stdout).slice(0, 20));
    if (row.jbcc.stderr) lines.push('    jbcc stderr: ' + first_line(row.jbcc.stderr));
  }
  return lines.join('\n') + '\n';
}

/** json.dumps(value, indent=1): ensure_ascii, Python's separators. */
export function json_dumps(value: unknown): string {
  return JSON.stringify(value, null, 1).replace(
    /[\u007f-\uffff]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}

export function write_report(results: readonly Result[], out: PyPath): string {
  mkdirSync(String(out), { recursive: true });
  write_text(out.join('report.json'), json_dumps(results));
  const text = summary(results);
  write_text(out.join('report.txt'), text);
  return text;
}

/** [label, code] for each unique guide code block with statements,
 * read the way the guide's check_examples.py reads them. The guide is a
 * Python project: python3 loads its check_examples.py and builds it. */
export async function guide_sources(guide: PyPath, site: PyPath): Promise<Source[]> {
  if (!is_file(guide.join('check_examples.py'))) sys_exit(`Cannot load ${guide}/check_examples.py`);
  await check_call(['python3', String(guide.join('build.py')), '--out', String(site)]);
  // examples.blocks(site), with has_statements and fnv1a of each code.
  const script = [
    'import importlib.util, json, sys',
    "spec = importlib.util.spec_from_file_location('check_examples', sys.argv[1])",
    'examples = importlib.util.module_from_spec(spec)',
    'spec.loader.exec_module(examples)',
    'from pathlib import Path',
    'print(json.dumps([[chapter, code, bool(examples.has_statements(code)), examples.fnv1a(code)]',
    '                  for chapter, code in examples.blocks(Path(sys.argv[2]))]))',
  ].join('\n');
  const done = await check_call(['python3', '-c', script, String(guide.join('check_examples.py')), String(site)]);
  const blocks = JSON.parse(done.stdout.toString('utf8')) as [string, string, boolean, unknown][];
  const chapters = new Map<string, string[]>();
  const fnv1a = new Map<string, unknown>();
  for (const [chapter, code, has_statements, hash] of blocks) {
    if (has_statements) {
      if (!chapters.has(code)) chapters.set(code, []);
      chapters.get(code)!.push(chapter);
      fnv1a.set(code, hash);
    }
  }
  return [...chapters]
    .sort((a, b) => compare_strings(a[1][0]!, b[1][0]!))
    .map(([code, names]) => [`${names[0]}#${fnv1a.get(code)}`, bufferOf_utf8(code), null]);
}

function bufferOf_utf8(text: string): Bytes {
  return Buffer.from(text, 'utf8').toString('latin1');
}

export function probe_files(paths: readonly string[]): PyPath[] {
  const files: PyPath[] = [];
  for (const path of paths.map((p) => new PyPath(p))) {
    if (is_dir(path)) {
      // A subroutine or function is part of the programs that name it.
      files.push(...glob(path, '.b').filter((source) => routine_name(read_bytes(source)) === null));
    } else {
      files.push(path);
    }
  }
  if (!files.length) sys_exit('No .b files in ' + paths.join(' '));
  return files;
}

export function show(results: readonly Result[]): void {
  for (const row of results) {
    print(`################ ${row.source}  [${row.category}, ${row.emulation}]`);
    for (const name of ['tafc', 'jbcc'] as const) {
      const result = row[name];
      if (result.compile_status !== 0) {
        print(`--- ${name}: compile status ${str(result.compile_status)}`);
        print(splitlines(result.compile_log).slice(0, 6).join('\n'));
        continue;
      }
      print(`--- ${name}: status ${str(result.status)}`);
      if (result.stdout) print(result.stdout);
      if (result.stderr) print('  [stderr] ' + splitlines(result.stderr).slice(0, 6).join('\n  '));
    }
  }
}

/** path.relative_to(ROOT) */
function relative_to_root(path: PyPath): string {
  return new PyPath(...path.parts.slice(ROOT.parts.length)).toString();
}

/** path.is_relative_to(base), purely */
function is_relative_to(path: PyPath, base: PyPath): boolean {
  return path.root === base.root && base.parts.every((part, i) => path.parts[i] === part);
}

export async function command_guide(args: Record<string, any>): Promise<void> {
  const site = CACHE.join('guide-site');
  const sources = await guide_sources(new PyPath(args.guide), site);
  const work = CACHE.join('guide');
  const groups = prepare(sources, work);
  const results = await execute(groups, work, args as Options);
  print(write_report(results, work).split('\n## ')[0]);
  print(`Report: ${relative_to_root(work)}/report.txt and report.json`);
}

export async function command_probe(args: Record<string, any>): Promise<void> {
  const files = probe_files(args.paths);
  const work = CACHE.join('probe');
  const sources: Source[] = files.map((path) => [String(path), assemble(path), path.stem]);
  const results = await execute(prepare(sources, work), work, args as Options);
  write_report(results, work);
  show(results);
  if (args.record || args.record_same) {
    let recorded = 0;
    for (const row of results) {
      const name = row.program;
      const path = new PyPath(row.source);
      if (!args.record && row.category !== 'same') continue;
      const raw = read(work.join(row.emulation, 'tafc', name + '.out'));
      if (raw === null) {
        print(`Not recorded (TAFC did not run it): ${path}`);
        continue;
      }
      write_bytes(with_suffix(path, '.tafc.stdout'), raw);
      recorded += 1;
    }
    print(`Recorded TAFC stdout next to ${recorded} probes`);
  }
}

export async function command_recorded(args: Record<string, any>): Promise<number> {
  const files = probe_files(args.paths).filter((path) => exists(with_suffix(path, '.tafc.stdout')));
  return with_temporary_directory('tmp', async (work) => {
    const probes = work.join('probes');
    mkdirSync(String(probes));
    const names = new Map<string, PyPath>();
    files.forEach((path, index) => {
      let name = path.stem;
      if (!NAME_RE.test(name) || exists(probes.join(name + '.b'))) name = `P${String(index + 1).padStart(4, '0')}`;
      write_bytes(probes.join(name + '.b'), assemble(path));
      names.set(name, path);
    });
    await run_jbcc(probes, work.join('jbcc'), args.jobs);
    let failed = 0;
    for (const [name, path] of [...names].sort(([a], [b]) => compare_strings(a, b))) {
      const expected = without_tafc_warnings(normalize(read(with_suffix(path, '.tafc.stdout'))));
      const jbcc = side(work.join('jbcc'), name);
      if (jbcc.compile_status === 0 && jbcc.stdout === expected) {
        print(`same    ${path}`);
        continue;
      }
      failed += 1;
      const reason = jbcc.compile_status ? first_line(jbcc.compile_log) : first_line(jbcc.stderr) || 'different output';
      print(`differ  ${path}: ${reason}`);
    }
    print(`${files.length - failed} of ${files.length} probes match the recorded TAFC output`);
    return failed && args.strict ? 1 : 0;
  });
}

// Directories `compile` leaves out when given a directory: the T24 corpus
// tests, the TAFC probes (run and recorded already) and TAFJ's unit tests,
// which TAFC does not have (UT-TAFC-COMPILE-CHECK.md).
export const COMPILE_EXCLUDED = ['tests/corpus', 'tests/tafc', 'tests/programs/testcase'];
export const COMPILE_CONTAINER = 'jbcc-tafc-compile';

/** The .b files under the given files or directories, recursively,
 * without the directories in COMPILE_EXCLUDED. */
export function compile_files(paths: readonly string[]): PyPath[] {
  const excluded = COMPILE_EXCLUDED.map((part) => ROOT.join(part));
  const found: PyPath[] = [];
  for (const path of paths.map((p) => new PyPath(p))) {
    if (is_file(path)) {
      found.push(path);
      continue;
    }
    for (const source of rglob(path, '.b')) {
      const resolved = new PyPath(resolve(source));
      if (!excluded.some((e) => is_relative_to(resolved, e))) found.push(source);
    }
  }
  return found;
}

/** jbcc's verdict on one file compiled alone, as TAFC's jcompile -c
 * compiles it: [status, first diagnostic]. A CALL to a routine that is not
 * there is no error here, as in TAFC, where CALL resolves at run time.
 * The options are the jbcc command's defaults, so an unassigned read is a
 * warning, as in TAFC, and a test's `jbcc-options: --tafj-syntax` is left
 * out: TAFC has no such mode, and jbcc without it should reject the same
 * source. */
export function jbcc_compile_one(path: string): [number, string] {
  setHost(nodeHost);
  const file = new PyPath(path);
  try {
    compileUnit(String(file), [String(file.parent)], 0, {
      separateExternalArities: true,
      deferUnassignedReads: true,
      tafcStrict: true,
    });
  } catch (error) {
    // Diagnostic, UnicodeError, OSError, RecursionError
    if (
      error instanceof Diagnostic ||
      error instanceof SourceEncodingError ||
      error instanceof PyUnicodeDecodeError ||
      error instanceof PyOSError ||
      error instanceof RangeError
    ) {
      // str(error), and type(error).__name__ when it has no first line
      const text = error instanceof Diagnostic || error instanceof SourceEncodingError ? String(error) : error.message;
      const name = error instanceof RangeError ? 'RecursionError' : error.name;
      return [1, first_line(text) || name];
    }
    throw error;
  }
  return [0, ''];
}

/** jcompile -c every file in the TAFC container; {path: [status, log]}. */
export async function tafc_compile(
  files: readonly PyPath[],
  work: PyPath,
  args: Record<string, any>,
): Promise<Map<string, [number | null, string]>> {
  const probes = work.join('probes');
  const output = work.join('tafc');
  // A container left by an interrupted run would keep writing here.
  await run(['docker', 'rm', '-f', COMPILE_CONTAINER]);
  if (exists(work)) rmSync(String(work), { recursive: true });
  const names = new Map<string, PyPath>();
  const used = new Set<string>();
  files.forEach((path, index) => {
    let name = path.stem;
    if (!NAME_RE.test(name) || used.has(name.toLowerCase())) name = `P${String(index + 1).padStart(4, '0')}`;
    used.add(name.toLowerCase());
    const directory = probes.join(name);
    mkdirSync(String(directory), { recursive: true });
    const data = read_bytes(path);
    write_bytes(directory.join(name + '.b'), data);
    // The include files the source names, from its own directory.
    for (const include of named_includes(path, data)) {
      copyFileSync(String(include), String(directory.join(include.name)));
    }
    names.set(name, path);
  });
  mkdirSync(String(output), { recursive: true });
  const command = [
    'docker',
    'run',
    '--rm',
    '--pull=never',
    '--network',
    'none',
    '--name',
    COMPILE_CONTAINER,
    '--platform',
    'linux/amd64',
    '--entrypoint',
    'bash',
    '-e',
    `JOBS=${args.tafc_jobs}`,
  ];
  for (const [source, target, readonly] of [
    [HERE.join('container-compile.sh'), '/harness/container-compile.sh', true],
    [probes, '/probes', true],
    [output, '/output', false],
  ] as const) {
    const spec = `type=bind,"source=${resolve(source).replaceAll('"', '""')}",target=${target}`;
    command.push('--mount', spec + (readonly ? ',readonly' : ''));
  }
  command.push(BAKED_IMAGE, '/harness/container-compile.sh');
  const done = await run(command);
  if (done.returncode) {
    sys_exit('TAFC container failed:\n' + done.stdout.toString('utf8') + done.stderr.toString('utf8'));
  }
  const results = new Map<string, [number | null, string]>();
  for (const [name, path] of names) {
    const status = read(output.join(name + '.crc'));
    const log = normalize(read(output.join(name + '.clog')));
    results.set(String(path), [
      status && status.length ? Number.parseInt(status.toString('latin1').trim(), 10) : null,
      log,
    ]);
  }
  return results;
}

/** TAFC's first compile error in one line. jbccom prints a location such
 * as '"done.b", 1 (offset 12)  near ")":' and the message either on the
 * next line (after '[error 1 (15)]') or tab-indented after the source line
 * and its caret; jpp prints '[jpp error 1] line 16:' and the message; a
 * C compiler error has 'error:' in it. */
export function tafc_compile_error(log: string): string {
  const lines = splitlines(log);
  for (let number = 0; number < lines.length; number++) {
    const line = lines[number]!;
    const rest = lines.slice(number + 1).map((text) => strip(text));
    // r'^(\[error[^\]]*\] )?"[^"]*", (\d+.*?)\s*:$' (a line has no newline)
    const found = new RegExp(`^(\\[error[^\\]]*\\] )?"[^"]*", (\\p{Nd}+[^\\n]*?)${STR_SPACE}*:$`, 'u').exec(line);
    if (found) {
      let message: string;
      if (found[1] !== undefined) {
        message = rest.length ? rest[0]! : '';
      } else {
        message = strip(lines.slice(number + 1).find((text) => text.startsWith('\t')) ?? '');
      }
      const location = found[2]!.replace(new RegExp(`${STR_SPACE}+`, 'gu'), ' ');
      return strip(`line ${location}: ${message}`, ': ');
    }
    if (line.startsWith('[jpp error')) {
      const message = rest.length ? rest[0]! : '';
      const index = line.indexOf('] ');
      return strip(`jpp: ${index >= 0 ? line.slice(index + 2) : line} ${message}`);
    }
    // r'\berror: (.*)$'
    const error = new RegExp(`(?<![\\p{L}\\p{N}_])error: ([^\\n]*)$`, 'u').exec(line);
    if (error) return 'C compiler: ' + error[1];
  }
  return first_line(log);
}

/** ProcessPoolExecutor(jobs).map(jbcc_compile_one, files, chunksize=8):
 * compile_unit keeps module state, so each worker is a thread with its
 * own modules. */
async function compile_in_workers(files: readonly string[], jobs: number): Promise<[number, string][]> {
  const chunks: [number, string[]][] = [];
  for (let i = 0; i < files.length; i += 8) chunks.push([i, files.slice(i, i + 8)]);
  const results: [number, string][] = new Array(files.length);
  const workers = Array.from(
    { length: Math.max(1, Math.min(jobs, chunks.length)) },
    () => new Worker(import.meta.path),
  );
  try {
    let next = 0;
    await Promise.all(
      workers.map(async (worker) => {
        while (next < chunks.length) {
          const [start, chunk] = chunks[next++]!;
          const verdicts = await new Promise<[number, string][]>((resolve, reject) => {
            const onMessage = (message: [number, string][]) => {
              worker.off('error', onError);
              resolve(message);
            };
            const onError = (error: Error) => {
              worker.off('message', onMessage);
              reject(error);
            };
            worker.once('message', onMessage);
            worker.once('error', onError);
            worker.postMessage(chunk);
          });
          verdicts.forEach((verdict, i) => (results[start + i] = verdict));
        }
      }),
    );
  } finally {
    await Promise.all(workers.map((worker) => worker.terminate()));
  }
  return results;
}

export async function command_compile(args: Record<string, any>): Promise<number> {
  const files = compile_files(args.paths.length ? args.paths : ['tests']);
  const work = CACHE.join('compile');
  const tafc = await tafc_compile(files, work, args);
  const verdicts = await compile_in_workers(
    files.map((path) => String(path)),
    args.jobs,
  );
  const jbcc = new Map<string, [number, string]>();
  files.forEach((path, i) => jbcc.set(String(path), verdicts[i]!));
  const rows: Record<string, unknown>[] = [];
  for (const path of files) {
    const [tafc_status, tafc_log] = tafc.get(String(path))!;
    const [jbcc_status, jbcc_message] = jbcc.get(String(path))!;
    let category: string;
    if (tafc_status === null || tafc_status >= 124) {
      // No status file, or jcompile ran into the time limit.
      category = 'tafc-no-result';
    } else if (Boolean(tafc_status) === Boolean(jbcc_status)) {
      category = tafc_status ? 'both-reject' : 'both-accept';
    } else {
      category = tafc_status ? 'only-tafc-rejects' : 'only-jbcc-rejects';
    }
    rows.push({
      source: path.isAbsolute() && is_relative_to(path, ROOT) ? relative_to_root(path) : String(path),
      category,
      tafc_status,
      tafc_error: tafc_status && tafc_status < 124 ? tafc_compile_error(tafc_log) : '',
      tafc_log,
      jbcc_status,
      jbcc_error: jbcc_message,
    });
  }
  write_text(work.join('report.json'), json_dumps(rows));
  const lines: string[] = [];
  for (const category of ['only-tafc-rejects', 'only-jbcc-rejects', 'tafc-no-result']) {
    const chosen = rows.filter((row) => row.category === category);
    if (!chosen.length) continue;
    lines.push(`== ${category}: ${chosen.length}`);
    for (const row of chosen) {
      lines.push(`  ${row.source}`);
      if (row.tafc_error) lines.push(`    tafc ${row.tafc_error}`);
      else if (category === 'tafc-no-result') lines.push(`    tafc status ${str(row.tafc_status)}`);
      if (row.jbcc_error) lines.push(`    jbcc ${row.jbcc_error}`);
    }
    lines.push('');
  }
  const counts = counter(rows.map((row) => row.category as string));
  const count = (category: string) => counts.get(category) ?? 0;
  lines.push(
    'Totals: ' +
      ['both-accept', 'both-reject', 'only-tafc-rejects', 'only-jbcc-rejects', 'tafc-no-result']
        .filter((category) => count(category))
        .map((category) => `${category} ${count(category)}`)
        .join(', '),
  );
  const text = lines.join('\n') + '\n';
  write_text(work.join('report.txt'), text);
  process.stdout.write(text);
  print(`Report: ${work.join('report.txt')}`);
  const disagree = count('only-tafc-rejects') + count('only-jbcc-rejects');
  return disagree && args.strict ? 1 : 0;
}

export async function main(): Promise<number | void> {
  const parser = new ArgumentParser(undefined, 'Compare jbcc with the TAFC reference runtime.');
  parser.add_argument('--tarball', {
    type: PATH,
    nargs: '?',
    const: String(TARBALL),
    help: `use the older runner image, which unpacks this tarball (default ${TARBALL.name}) on each run, instead of tafc-106034`,
  });
  parser.add_argument('--docker-dir', { type: PATH, default: String(DOCKER_DIR) });
  parser.add_argument('--jobs', { type: INT, default: os.cpus().length || 4, help: 'parallel jbcc builds' });
  parser.add_argument('--tafc-jobs', {
    type: INT,
    default: 2,
    help: 'parallel TAFC programs; more than 2 can fail on TAFC licensing or shared memory',
  });
  const commands = parser.add_subparsers('command');
  const guide = commands.add_parser('guide', 'run every guide code block');
  guide.add_argument('--guide', {
    type: PATH,
    default: String(GUIDE),
    help: 'jbc-language checkout (default ../jbc-language)',
  });
  const probe = commands.add_parser('probe', 'run probes side by side');
  probe.add_argument('paths', { nargs: '+' });
  probe.add_argument('--record', { action: 'store_true', help: 'save TAFC stdout as NAME.tafc.stdout' });
  probe.add_argument('--record-same', { action: 'store_true', help: 'save it only where jbcc prints the same' });
  const recorded = commands.add_parser('recorded', 'compare jbcc with recorded TAFC output');
  recorded.add_argument('paths', { nargs: '+' });
  recorded.add_argument('--strict', { action: 'store_true', help: 'exit with status 1 on any difference' });
  const compile_ = commands.add_parser(
    'compile',
    'compile each file alone with TAFC (jcompile -c) and jbcc, compare accept or reject; nothing runs',
  );
  compile_.add_argument('paths', {
    nargs: '*',
    help: `files or directories (default tests, without ${COMPILE_EXCLUDED.join(', ')})`,
  });
  compile_.add_argument('--strict', { action: 'store_true', help: 'exit with status 1 when TAFC and jbcc disagree' });
  const args = parser.parse_args();

  if (args.command !== 'recorded') {
    if (args.tarball === null) await ensure_baked_image();
    else if (!is_file(args.tarball)) sys_exit(`TAFC tarball not found: ${new PyPath(args.tarball)}`);
    else await ensure_image(String(new PyPath(args.docker_dir)));
  }
  const handler = {
    guide: command_guide,
    probe: command_probe,
    recorded: command_recorded,
    compile: command_compile,
  }[args.command as 'guide' | 'probe' | 'recorded' | 'compile'];
  return handler(args);
}

if (!isMainThread) {
  // A compile_in_workers worker: each message is a chunk of files.
  parentPort!.on('message', (chunk: string[]) => {
    parentPort!.postMessage(chunk.map((path) => jbcc_compile_one(path)));
  });
} else if (import.meta.main) {
  await run_main(main);
}
