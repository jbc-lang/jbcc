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
// jbcc is bin/jbcc.ts, run with this Bun. Sources are bytes, which the
// patterns below see as latin-1 text (one character per byte). Paths
// given on the command line are normalized with joinPath (src/paths.ts),
// as they are printed in the reports.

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

import { type Command, type Option, parseCommandLine, usageError } from '../../src/command-line.ts';
import { Diagnostic, SourceEncodingError, Utf8DecodeError, setHost } from '../../src/core.ts';
import { OSError } from '../../src/errors.ts';
import { compileUnit } from '../../src/linker.ts';
import { nodeHost } from '../../src/node-host.ts';
import { joinPath, parentPath } from '../../src/paths.ts';
import { fail, runTool } from './tool.ts';

export const ROOT = realpathSync(nodePath.resolve(import.meta.dir, '../..'));
export const HERE = realpathSync(import.meta.dir);
export const JBCC = joinPath(ROOT, 'bin/jbcc.ts');
export const CACHE = joinPath(ROOT, '.cache', 'tafc');
export const INTERNALS = joinPath(parentPath(ROOT), 'jbc-internals');
export const TARBALL = joinPath(INTERNALS, 'TAFC_PB201214_LINUX_ELF_AS6_106034-unbound.tar.gz');
export const DOCKER_DIR = joinPath(INTERNALS, 'docker');
export const IMAGE = 'jbc-internals-tafc-runner:local';
export const BAKED_IMAGE = 'tafc-106034:latest';
export const BAKED_BUILD = joinPath(INTERNALS, 'docker-106034', 'build-tafc-106034.sh');
export const GUIDE = joinPath(parentPath(ROOT), 'jbc-language');
export const RUN_SECONDS = 10;
// A program name TAFC takes.
export const NAME_RE = /^[A-Za-z][A-Za-z0-9._-]*$/;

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
export const EMULATION_RE = /^\s*[*!]\s*tafc-emulation:\s*(\w+)/m;
// A probe can pass jbcc options, such as the in-memory files that TAFC
// creates with CREATE-FILE: "* jbcc-options: --memory-file VENDORS".
export const OPTIONS_RE = /^\s*[*!]\s*jbcc-options:(.*)$/m;
// A probe can give its standard input as hex: "* tafc-stdin-hex: 610A".
export const STDIN_RE = /^\*\s*tafc-stdin-hex:\s*([0-9A-Fa-f]*)\s*$/m;

/** The bytes a probe reads on standard input, or null for /dev/null. */
export function stdinOf(data: Bytes): Buffer | null {
  const match = STDIN_RE.exec(data);
  if (!match) return null;
  if (match[1]!.length % 2) throw new Error(`tafc-stdin-hex needs pairs of hex digits: ${match[1]}`);
  return Buffer.from(match[1]!, 'hex');
}

// A probe can carry other programs that it runs with EXECUTE: each line
// "* tafc-program: NAME" starts NAME.b, which is built first.
// Lines "* tafc-subroutine: NAME" start subroutines it CALLs, built with
// the main program, and lines "* tafc-include: NAME" start files it or
// they $INSERT.
export const PROGRAM_RE = /^\*\s*tafc-(program|subroutine|include):\s*([\w.]+)\s*$/m;
// A source that is a subroutine or a function, and its name: after
// blank and comment lines.
export const ROUTINE_RE =
  /^(?:[ \t]*(?:[*!][^\n]*|REM\b[^\n]*)?\r?\n)*[ \t]*(?:SUBROUTINE|SUB|FUNCTION)[ \t]+([\w.$%!-]+)/;
export const INSERT_RE = /^[ \t]*(?:\$INSERT|\$INCLUDE|INCLUDE)[ \t]+([^\r\n]+)/gim;

/** The name of the subroutine or function a source is, or null for a
 * program. */
export function routineName(data: Bytes): string | null {
  const match = ROUTINE_RE.exec(data);
  return match ? match[1]! : null;
}

function isFile(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
}

function isDirectory(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false;
}

function readBytes(path: string): Bytes {
  return bytesOf(readFileSync(path));
}

function writeBytes(path: string, data: Bytes | Uint8Array): void {
  writeFileSync(path, typeof data === 'string' ? bufferOf(data) : data);
}

function writeText(path: string, text: string): void {
  writeFileSync(path, text, 'utf8');
}

/** A file name without its last extension. */
export function stem(path: string): string {
  return nodePath.basename(path, nodePath.extname(path));
}

/** path with its last extension replaced by suffix. */
export function withSuffix(path: string, suffix: string): string {
  return joinPath(parentPath(path), stem(path) + suffix);
}

/** The real absolute path, as far as it exists. */
function resolve(path: string): string {
  const absolute = nodePath.resolve(path);
  try {
    return realpathSync(absolute);
  } catch {
    return absolute;
  }
}

/** The whitespace-separated words of text. */
export function words(text: string): string[] {
  return text.split(/\s+/).filter((word) => word);
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The entries of a directory whose names end in suffix, sorted. */
export function glob(directory: string, suffix: string): string[] {
  let names: string[];
  try {
    names = readdirSync(directory);
  } catch {
    return [];
  }
  return names
    .filter((name) => name.endsWith(suffix))
    .sort(compareStrings)
    .map((name) => joinPath(directory, name));
}

/** Paths sorted directory by directory, so that a/b comes before a.b/c. */
function comparePaths(a: string, b: string): number {
  const x = a.split('/');
  const y = b.split('/');
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const order = compareStrings(x[i]!, y[i]!);
    if (order) return order;
  }
  return x.length - y.length;
}

/** The entries under a directory, recursively, whose names end in
 * suffix, sorted. */
function globTree(directory: string, suffix: string): string[] {
  const found: string[] = [];
  const walk = (current: string) => {
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const child = joinPath(current, entry.name);
      if (entry.name.endsWith(suffix)) found.push(child);
      if (entry.isDirectory()) walk(child);
    }
  };
  walk(directory);
  return found.sort(comparePaths);
}

/** The files next to a source that its $INSERT and INCLUDE lines
 * name. A line may name a directory too, or end in a comment. */
export function namedIncludes(path: string, data: Bytes): string[] {
  const found: string[] = [];
  const directory = parentPath(path);
  for (const match of data.matchAll(INSERT_RE)) {
    for (const word of words(match[1]!)) {
      const include = joinPath(directory, word.replace(/^["']+|["']+$/g, ''));
      if (parentPath(include) === directory && isFile(include)) found.push(include);
    }
  }
  return found;
}

/** text with every character but letters, digits and _ escaped, for a
 * regular expression. */
function escape(text: string): string {
  return text.replace(/[^A-Za-z0-9_]/g, (c) => `\\${c}`);
}

/** A probe's text with the files of a multi-file test added as parts:
 * the subroutines and functions next to it that it names, and those they
 * name, each after a "* tafc-subroutine: NAME" line, and the include files
 * next to it that any of them names, after "* tafc-include: NAME". So
 * tests/routines/indirect-call/main.b runs with done.b. A probe that
 * carries parts already stays as it is. */
export function assemble(path: string): Bytes {
  let data = readBytes(path);
  if (PROGRAM_RE.test(data)) return data;
  const routines = new Map<string, [string, Bytes]>();
  for (const sibling of glob(parentPath(path), '.b')) {
    if (sibling !== path) {
      const source = readBytes(sibling);
      const name = routineName(source);
      if (name && NAME_PART_RE.test(name)) {
        if (!routines.has(name)) routines.set(name, [sibling, source]);
      }
    }
  }
  const chosen = new Map<string, Bytes>();
  const includes = new Map<string, Bytes>();
  const pending: [string, Bytes][] = [[path, data]];
  while (pending.length) {
    const [origin, text] = pending.pop()!;
    for (const include of namedIncludes(origin, text)) {
      const name = nodePath.basename(include);
      if (!includes.has(name) && NAME_PART_RE.test(name)) {
        includes.set(name, readBytes(include));
        pending.push([include, includes.get(name)!]);
      }
    }
    for (const [name, [sibling, source]] of routines) {
      // The name as a whole word of a routine name.
      if (!chosen.has(name) && new RegExp(`(?<![\\w.$%])${escape(name)}(?![\\w.$%])`).test(text)) {
        chosen.set(name, source);
        pending.push([sibling, source]);
      }
    }
  }
  for (const [kind, files] of [
    ['subroutine', chosen],
    ['include', includes],
  ] as const) {
    for (const name of [...files.keys()].sort(compareStrings)) {
      if (!data.endsWith('\n')) data += '\n';
      data += `* tafc-${kind}: ${name}\n`;
      data += files.get(name)!;
    }
  }
  return data;
}

// A part's name, which becomes a file name.
export const NAME_PART_RE = /^[\w.]+$/;

/** The main program and a list of [kind, name, source] parts. */
export function splitParts(data: Bytes): [Bytes, [string, string, Bytes][]] {
  // The text between the part lines, and each line's kind and name.
  const parts = data.split(PROGRAM_RE);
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
export function splitPrograms(data: Bytes): [Bytes, [string, Bytes][]] {
  const [main, parts] = splitParts(data);
  return [main, parts.filter(([kind]) => kind === 'program').map(([, name, source]) => [name, source])];
}

/** The [name, text] include files a probe carries. */
export function includesOf(data: Bytes): [string, Bytes][] {
  return splitParts(data)[1]
    .filter(([kind]) => kind === 'include')
    .map(([, name, source]) => [name, source]);
}

/** The [name, source] subroutines a probe carries. */
export function subroutinesOf(data: Bytes): [string, Bytes][] {
  return splitParts(data)[1]
    .filter(([kind]) => kind === 'subroutine')
    .map(([, name, source]) => [name, source]);
}

// ------------------------------------------------------------- processes

export type Completed = { returncode: number; stdout: Buffer; stderr: Buffer };

/** A process killed at its time limit, with what it wrote. */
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

/** Run command and capture its output: stdin from input, else /dev/null
 * (or inherited with inheritStdin); a timeout kills the process and throws
 * TimeoutExpired; capture false lets the output through. A process killed
 * by a signal has the negated signal number as its status. */
export async function run(
  command: readonly string[],
  options: {
    cwd?: string;
    env?: Record<string, string>;
    input?: Uint8Array | null;
    timeout?: number;
    capture?: boolean;
    inheritStdin?: boolean;
  } = {},
): Promise<Completed> {
  const capture = options.capture ?? true;
  const child = Bun.spawn([...command], {
    cwd: options.cwd,
    env: options.env ?? (process.env as Record<string, string>),
    stdin: options.input != null ? Buffer.from(options.input) : options.inheritStdin ? 'inherit' : 'ignore',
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

/** run, failing unless the command succeeds. */
async function runChecked(command: readonly string[], options: Parameters<typeof run>[1] = {}): Promise<Completed> {
  const done = await run(command, options);
  if (done.returncode) throw new Error(`Command '${command.join(' ')}' exited with status ${done.returncode}`);
  return done;
}

/** one(item) for every item, at most jobs at a time; the results in
 * item order. */
export async function poolMap<T, R>(jobs: number, items: readonly T[], one: (item: T) => Promise<R>): Promise<R[]> {
  if (!(jobs > 0)) throw new Error('the number of jobs must be positive');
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

/** A status as the reports show it: 'none' where there is none. */
function shownStatus(status: number | null): string {
  return status === null ? 'none' : String(status);
}

/** Build each companion program next to the main one with jbcc. */
export async function buildCompanions(
  data: Bytes,
  work: string,
  emulation: string,
  extra: string[],
): Promise<[Buffer, number]> {
  let log = Buffer.alloc(0);
  for (const [name, source] of splitPrograms(data)[1]) {
    writeBytes(joinPath(work, name + '.b'), source);
    const built = await run(
      [process.execPath, JBCC, '--emulation', emulation, ...extra, '--exe', name + '.b', '-o', name],
      { cwd: work, timeout: 300 },
    );
    log = Buffer.concat([log, built.stdout, built.stderr]);
    if (built.returncode) return [log, built.returncode];
  }
  return [log, 0];
}

// Output of these depends on the clock, the process, random numbers or the
// directory, so a difference does not show a semantic mismatch.
export const VOLATILE_RE =
  /\b(TIME|DATE|TIMEDATE|TIMESTAMP|MAKETIMESTAMP|LOCALDATE|LOCALTIME|RND|UNIQUEKEY|GETCWD|SYSTEM\s*\(\s*(12|1000|1001|1007|1019|1031|1034))\b|@(PID|PATH|TIME|DATE|DAY|MONTH|YEAR|USERNO|TTY|UID)\b/i;

// TAFC prints its runtime warnings on stdout, each followed by a location
// line; jbcc prints its warnings on stderr. The comparison drops TAFC's.
export const TAFC_WARNING_RE = new RegExp(
  String.raw`^(Non-numeric value -- ZERO USED ,|Invalid or uninitialised variable -- NULL USED ,` +
    String.raw`|Divide by zero !!|Unknown conversion code\.|Error in Range Test\.|Missing Parameter 2\.)\n` +
    String.raw`(Var(iable)? .*\n|Line +\d+ , Source .*\n)?` +
    String.raw`|^ \*\* Error \[ 202 \] \*\* *\nRecord .* is not on file\n`,
  'gm',
);

/** text without blank lines at its start and end. */
function trimBlankLines(text: string): string {
  return text.replace(/^\n+|\n+$/g, '');
}

export function withoutTafcWarnings(text: string): string {
  // A blank line under a warning that led the output is a blank edge,
  // which normalize() drops from jbcc's output too.
  return trimBlankLines((text + '\n').replace(TAFC_WARNING_RE, ''));
}

export function read(path: string): Buffer | null {
  return existsSync(path) ? readFileSync(path) : null;
}

const UTF8 = new TextDecoder('utf-8', { ignoreBOM: true });

/** Text for comparison: no CR, no trailing spaces, no blank edges. */
export function normalize(data: Uint8Array | null): string {
  const text = UTF8.decode(data ?? new Uint8Array()).replaceAll('\r', '');
  return trimBlankLines(
    text
      .split('\n')
      .map((line) => line.trimEnd())
      .join('\n'),
  );
}

/** The lines of text, without the empty one after a final newline. */
export function textLines(text: string): string[] {
  const list = text.split(/\r?\n/);
  if (list.at(-1) === '') list.pop();
  return list;
}

export async function ensureBakedImage(): Promise<void> {
  const found = await run(['docker', 'image', 'inspect', BAKED_IMAGE]);
  if (found.returncode) {
    printStderr(`Building ${BAKED_IMAGE} with ${BAKED_BUILD}`);
    await runChecked([BAKED_BUILD], { capture: false, inheritStdin: true });
  }
}

export async function ensureImage(dockerDirectory: string): Promise<void> {
  const found = await run(['docker', 'image', 'inspect', IMAGE]);
  if (found.returncode) {
    printStderr(`Building ${IMAGE} from ${dockerDirectory}`);
    await runChecked(['docker', 'build', '--platform', 'linux/amd64', '--tag', IMAGE, dockerDirectory], {
      capture: false,
      inheritStdin: true,
    });
  }
}

/** The options execute() reads, from the command line or fuzz. */
export type Options = { jobs: number; tafcJobs: number; tarball: string | null };

/** Compile and run every probes/*.b with TAFC into output/. */
export async function runTafc(probes: string, output: string, args: Options, emulation: string): Promise<void> {
  mkdirSync(output, { recursive: true });
  const mounts: [source: string, target: string, readonly: boolean][] = [
    [joinPath(HERE, 'container.sh'), '/harness/container.sh', true],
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
    `JOBS=${args.tafcJobs}`,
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
    fail('TAFC container failed:\n' + done.stdout.toString('utf8') + done.stderr.toString('utf8'));
  }
}

export function emulationOf(data: Bytes): string {
  const match = EMULATION_RE.exec(data);
  return match ? match[1]! : 'prime';
}

/** body run with a new temporary directory, removed after it. */
async function withTemporaryDirectory<R>(prefix: string, body: (work: string) => Promise<R>): Promise<R> {
  const work = mkdtempSync(nodePath.join(os.tmpdir(), prefix));
  try {
    return await body(work);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

export async function runJbccOne(source: string, output: string, emulation: string): Promise<void> {
  const name = stem(source);
  const fileName = nodePath.basename(source);
  await withTemporaryDirectory('tmp', async (work) => {
    const data = readBytes(source);
    writeBytes(joinPath(work, fileName), splitPrograms(data)[0]);
    const program = joinPath(work, name);
    const options = OPTIONS_RE.exec(data);
    const extra = options ? words(Buffer.from(options[1]!, 'latin1').toString('utf8')) : [];
    const [log, status] = await buildCompanions(data, work, emulation, extra);
    const subroutines: string[] = [];
    for (const [subroutine, text] of subroutinesOf(data)) {
      writeBytes(joinPath(work, subroutine + '.b'), text);
      subroutines.push(subroutine + '.b');
    }
    for (const [include, text] of includesOf(data)) writeBytes(joinPath(work, include), text);
    if (status) {
      writeBytes(joinPath(output, name + '.clog'), log);
      writeText(joinPath(output, name + '.crc'), `${status}\n`);
      return;
    }
    const built = await run(
      [process.execPath, JBCC, '--emulation', emulation, ...extra, '--exe', fileName, ...subroutines, '-o', name],
      { cwd: work, timeout: 300 },
    );
    writeBytes(joinPath(output, name + '.clog'), Buffer.concat([built.stdout, built.stderr]));
    writeText(joinPath(output, name + '.crc'), `${built.returncode}\n`);
    if (built.returncode || !existsSync(program)) return;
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
      mkdirSync(joinPath(work, 'lists'), { recursive: true });
      env.JBCC_LIST_DIR = joinPath(work, 'lists');
      const given = stdinOf(data);
      const ran = await run([program], { cwd: work, input: given, timeout: RUN_SECONDS, env });
      [out, err, code] = [ran.stdout, ran.stderr, ran.returncode];
    } catch (expired) {
      if (!(expired instanceof TimeoutExpired)) throw expired;
      [out, err, code] = [expired.stdout, expired.stderr, 124];
    }
    writeBytes(joinPath(output, name + '.out'), out);
    writeBytes(joinPath(output, name + '.err'), err);
    writeText(joinPath(output, name + '.rc'), `${code}\n`);
  });
}

/** Build and run every probes/*.b with jbcc; without an emulation, each
 * probe's own tafc-emulation comment decides. */
export async function runJbcc(
  probes: string,
  output: string,
  jobs: number,
  emulation: string | null = null,
): Promise<void> {
  mkdirSync(output, { recursive: true });
  const sources = glob(probes, '.b');

  const one = async (source: string) => {
    const chosen = emulation || emulationOf(readBytes(source));
    await runJbccOne(source, output, chosen);
  };

  await poolMap(jobs, sources, one);
}

/** One runtime's results for a program; the keys are the report's. */
export type Side = {
  compile_status: number | null;
  compile_log: string;
  status: number | null;
  stdout: string;
  stderr: string;
};

export function side(directory: string, name: string): Side {
  const number = (ext: string): number | null => {
    const data = read(joinPath(directory, name + ext));
    return data && data.length ? Number.parseInt(data.toString('latin1').trim(), 10) : null;
  };

  return {
    compile_status: number('.crc'),
    compile_log: normalize(read(joinPath(directory, name + '.clog'))),
    status: number('.rc'),
    stdout: normalize(read(joinPath(directory, name + '.out'))),
    stderr: normalize(read(joinPath(directory, name + '.err'))),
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

// A diagnostic's location: file:line:column.
const LOCATION_RE = /^\S+?:\d+:\d+: /;

/** The first line of a diagnostic that says something, without its
 * location. */
export function firstLine(text: string): string {
  const lines = textLines(text).filter((line) => line.trim() && !line.includes('built-in JBC.h'));
  return lines.length ? lines[0]!.replace(LOCATION_RE, '') : '';
}

export type Source = [string, Bytes, string | null];
export type Groups = Map<string, [string, string, Bytes][]>;

/** Copy [label, text, name] sources to work/<emulation>/probes/ and
 * return {emulation: [[program name, label, text]]}. A source keeps its
 * own program name when it is a usable, unique file name, because TAFC's
 * runtime warnings and SYSTEM(40) show it; otherwise it becomes P0001,
 * P0002 and so on. */
export function prepare(sources: readonly Source[], work: string): Groups {
  const groups: Groups = new Map();
  const used = new Set<string>();
  rmSync(work, { recursive: true, force: true });
  sources.forEach(([label, data, wanted], index) => {
    const number = index + 1;
    const emulation = emulationOf(data);
    let name = `P${String(number).padStart(4, '0')}`;
    if (wanted && NAME_RE.test(wanted) && !used.has(wanted.toLowerCase())) name = wanted;
    used.add(name.toLowerCase());
    const directory = joinPath(work, emulation, 'probes');
    mkdirSync(directory, { recursive: true });
    writeBytes(joinPath(directory, name + '.b'), data);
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

export async function execute(groups: Groups, work: string, args: Options): Promise<Result[]> {
  const results: Result[] = [];
  for (const [emulation, entries] of [...groups].sort(([a], [b]) => compareStrings(a, b))) {
    const base = joinPath(work, emulation);
    await runTafc(joinPath(base, 'probes'), joinPath(base, 'tafc'), args, emulation);
    await runJbcc(joinPath(base, 'probes'), joinPath(base, 'jbcc'), args.jobs, emulation);
    for (const [name, label, data] of entries) {
      const tafc = side(joinPath(base, 'tafc'), name);
      tafc.stdout = withoutTafcWarnings(tafc.stdout);
      const jbcc = side(joinPath(base, 'jbcc'), name);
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

/** How many times each item occurs, in first-seen order. */
function counter(items: Iterable<string>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const item of items) counts.set(item, (counts.get(item) ?? 0) + 1);
  return counts;
}

/** The first n characters of text, counting code points. */
function headChars(text: string, n: number): string {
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
        const key = firstLine(row.jbcc[field]) || `status ${shownStatus(row.jbcc.status)}`;
        if (!grouped.has(key)) grouped.set(key, []);
        grouped.get(key)!.push(row.source);
      }
    }
    if (grouped.size) {
      lines = [...lines, '', `## ${category}, by jbcc diagnostic`];
      for (const [key, sources] of [...grouped].sort((a, b) => b[1].length - a[1].length)) {
        lines.push(
          `${String(sources.length).padStart(3)}  ${headChars(key, 100)}  [${sources.slice(0, 4).join(', ')}]`,
        );
      }
    }
  }
  lines = [...lines, '', '## differ'];
  for (const row of results) {
    if (row.category !== 'differ') continue;
    lines.push(`### ${row.source}${row.volatile ? ' (volatile)' : ''}`);
    lines.push(`--- tafc, status ${shownStatus(row.tafc.status)}`);
    lines.push(...textLines(row.tafc.stdout).slice(0, 20));
    lines.push(`--- jbcc, status ${shownStatus(row.jbcc.status)}`);
    lines.push(...textLines(row.jbcc.stdout).slice(0, 20));
    if (row.jbcc.stderr) lines.push('    jbcc stderr: ' + firstLine(row.jbcc.stderr));
  }
  return lines.join('\n') + '\n';
}

/** A report as JSON, one space per level of indentation. */
export function reportJson(value: unknown): string {
  return JSON.stringify(value, null, 1);
}

export function writeReport(results: readonly Result[], out: string): string {
  mkdirSync(out, { recursive: true });
  writeText(joinPath(out, 'report.json'), reportJson(results));
  const text = summary(results);
  writeText(joinPath(out, 'report.txt'), text);
  return text;
}

/** [label, code] for each unique guide code block with statements,
 * read the way the guide's check_examples.py reads them. The guide is a
 * Python project: python3 loads its check_examples.py and builds it. */
export async function guideSources(guide: string, site: string): Promise<Source[]> {
  if (!isFile(joinPath(guide, 'check_examples.py'))) fail(`Cannot load ${guide}/check_examples.py`);
  await runChecked(['python3', joinPath(guide, 'build.py'), '--out', site]);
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
  const done = await runChecked(['python3', '-c', script, joinPath(guide, 'check_examples.py'), site]);
  const blocks = JSON.parse(done.stdout.toString('utf8')) as [string, string, boolean, unknown][];
  const chapters = new Map<string, string[]>();
  const fnv1a = new Map<string, unknown>();
  for (const [chapter, code, hasStatements, hash] of blocks) {
    if (hasStatements) {
      if (!chapters.has(code)) chapters.set(code, []);
      chapters.get(code)!.push(chapter);
      fnv1a.set(code, hash);
    }
  }
  return [...chapters]
    .sort((a, b) => compareStrings(a[1][0]!, b[1][0]!))
    .map(([code, names]) => [`${names[0]}#${fnv1a.get(code)}`, bytesOf(Buffer.from(code, 'utf8')), null]);
}

/** The probes the paths name: files, and the programs in directories. */
export function probeFiles(paths: readonly string[]): string[] {
  const files: string[] = [];
  for (const path of paths.map((p) => joinPath(p))) {
    if (isDirectory(path)) {
      // A subroutine or function is part of the programs that name it.
      files.push(...glob(path, '.b').filter((source) => routineName(readBytes(source)) === null));
    } else {
      files.push(path);
    }
  }
  if (!files.length) fail('No .b files in ' + paths.join(' '));
  return files;
}

export function show(results: readonly Result[]): void {
  for (const row of results) {
    print(`################ ${row.source}  [${row.category}, ${row.emulation}]`);
    for (const name of ['tafc', 'jbcc'] as const) {
      const result = row[name];
      if (result.compile_status !== 0) {
        print(`--- ${name}: compile status ${shownStatus(result.compile_status)}`);
        print(textLines(result.compile_log).slice(0, 6).join('\n'));
        continue;
      }
      print(`--- ${name}: status ${shownStatus(result.status)}`);
      if (result.stdout) print(result.stdout);
      if (result.stderr) print('  [stderr] ' + textLines(result.stderr).slice(0, 6).join('\n  '));
    }
  }
}

/** Whether path is base or under it, both normalized. */
function isUnder(path: string, base: string): boolean {
  return path === base || path.startsWith(base.endsWith('/') ? base : base + '/');
}

/** A path under ROOT relative to it. */
function relativeToRoot(path: string): string {
  return path === ROOT ? '.' : path.slice(ROOT.length + 1);
}

export async function commandGuide(args: GuideArguments): Promise<void> {
  const site = joinPath(CACHE, 'guide-site');
  const sources = await guideSources(joinPath(args.guide), site);
  const work = joinPath(CACHE, 'guide');
  const groups = prepare(sources, work);
  const results = await execute(groups, work, args);
  print(writeReport(results, work).split('\n## ')[0]);
  print(`Report: ${relativeToRoot(work)}/report.txt and report.json`);
}

export async function commandProbe(args: ProbeArguments): Promise<void> {
  const files = probeFiles(args.paths);
  const work = joinPath(CACHE, 'probe');
  const sources: Source[] = files.map((path) => [path, assemble(path), stem(path)]);
  const results = await execute(prepare(sources, work), work, args);
  writeReport(results, work);
  show(results);
  if (args.record || args.recordSame) {
    let recorded = 0;
    for (const row of results) {
      const name = row.program;
      const path = row.source;
      if (!args.record && row.category !== 'same') continue;
      const raw = read(joinPath(work, row.emulation, 'tafc', name + '.out'));
      if (raw === null) {
        print(`Not recorded (TAFC did not run it): ${path}`);
        continue;
      }
      writeBytes(withSuffix(path, '.tafc.stdout'), raw);
      recorded += 1;
    }
    print(`Recorded TAFC stdout next to ${recorded} probes`);
  }
}

export async function commandRecorded(args: RecordedArguments): Promise<number> {
  const files = probeFiles(args.paths).filter((path) => existsSync(withSuffix(path, '.tafc.stdout')));
  return withTemporaryDirectory('tmp', async (work) => {
    const probes = joinPath(work, 'probes');
    mkdirSync(probes);
    const names = new Map<string, string>();
    files.forEach((path, index) => {
      let name = stem(path);
      if (!NAME_RE.test(name) || existsSync(joinPath(probes, name + '.b')))
        name = `P${String(index + 1).padStart(4, '0')}`;
      writeBytes(joinPath(probes, name + '.b'), assemble(path));
      names.set(name, path);
    });
    await runJbcc(probes, joinPath(work, 'jbcc'), args.jobs);
    let failed = 0;
    for (const [name, path] of [...names].sort(([a], [b]) => compareStrings(a, b))) {
      const expected = withoutTafcWarnings(normalize(read(withSuffix(path, '.tafc.stdout'))));
      const jbcc = side(joinPath(work, 'jbcc'), name);
      if (jbcc.compile_status === 0 && jbcc.stdout === expected) {
        print(`same    ${path}`);
        continue;
      }
      failed += 1;
      const reason = jbcc.compile_status ? firstLine(jbcc.compile_log) : firstLine(jbcc.stderr) || 'different output';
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
export function compileFiles(paths: readonly string[]): string[] {
  const excluded = COMPILE_EXCLUDED.map((part) => joinPath(ROOT, part));
  const found: string[] = [];
  for (const path of paths.map((p) => joinPath(p))) {
    if (isFile(path)) {
      found.push(path);
      continue;
    }
    for (const source of globTree(path, '.b')) {
      const resolved = resolve(source);
      if (!excluded.some((directory) => isUnder(resolved, directory))) found.push(source);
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
export function jbccCompileOne(path: string): [number, string] {
  setHost(nodeHost);
  try {
    compileUnit(path, [parentPath(path)], 0, {
      separateExternalArities: true,
      deferUnassignedReads: true,
      tafcStrict: true,
    });
  } catch (error) {
    // A diagnostic, a source that does not decode, a file that cannot be
    // read, or a stack overflow on deeply nested source.
    if (
      error instanceof Diagnostic ||
      error instanceof SourceEncodingError ||
      error instanceof Utf8DecodeError ||
      error instanceof OSError ||
      error instanceof RangeError
    ) {
      // The message's first line, or the error's name when it has none.
      const text = error instanceof Diagnostic || error instanceof SourceEncodingError ? String(error) : error.message;
      const name = error instanceof RangeError ? 'RecursionError' : error.name;
      return [1, firstLine(text) || name];
    }
    throw error;
  }
  return [0, ''];
}

/** jcompile -c every file in the TAFC container; {path: [status, log]}. */
export async function tafcCompile(
  files: readonly string[],
  work: string,
  args: { tafcJobs: number },
): Promise<Map<string, [number | null, string]>> {
  const probes = joinPath(work, 'probes');
  const output = joinPath(work, 'tafc');
  // A container left by an interrupted run would keep writing here.
  await run(['docker', 'rm', '-f', COMPILE_CONTAINER]);
  if (existsSync(work)) rmSync(work, { recursive: true });
  const names = new Map<string, string>();
  const used = new Set<string>();
  files.forEach((path, index) => {
    let name = stem(path);
    if (!NAME_RE.test(name) || used.has(name.toLowerCase())) name = `P${String(index + 1).padStart(4, '0')}`;
    used.add(name.toLowerCase());
    const directory = joinPath(probes, name);
    mkdirSync(directory, { recursive: true });
    const data = readBytes(path);
    writeBytes(joinPath(directory, name + '.b'), data);
    // The include files the source names, from its own directory.
    for (const include of namedIncludes(path, data)) {
      copyFileSync(include, joinPath(directory, nodePath.basename(include)));
    }
    names.set(name, path);
  });
  mkdirSync(output, { recursive: true });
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
    `JOBS=${args.tafcJobs}`,
  ];
  for (const [source, target, readonly] of [
    [joinPath(HERE, 'container-compile.sh'), '/harness/container-compile.sh', true],
    [probes, '/probes', true],
    [output, '/output', false],
  ] as const) {
    const spec = `type=bind,"source=${resolve(source).replaceAll('"', '""')}",target=${target}`;
    command.push('--mount', spec + (readonly ? ',readonly' : ''));
  }
  command.push(BAKED_IMAGE, '/harness/container-compile.sh');
  const done = await run(command);
  if (done.returncode) {
    fail('TAFC container failed:\n' + done.stdout.toString('utf8') + done.stderr.toString('utf8'));
  }
  const results = new Map<string, [number | null, string]>();
  for (const [name, path] of names) {
    const status = read(joinPath(output, name + '.crc'));
    const log = normalize(read(joinPath(output, name + '.clog')));
    results.set(path, [status && status.length ? Number.parseInt(status.toString('latin1').trim(), 10) : null, log]);
  }
  return results;
}

/** TAFC's first compile error in one line. jbccom prints a location such
 * as '"done.b", 1 (offset 12)  near ")":' and the message either on the
 * next line (after '[error 1 (15)]') or tab-indented after the source line
 * and its caret; jpp prints '[jpp error 1] line 16:' and the message; a
 * C compiler error has 'error:' in it. */
export function tafcCompileError(log: string): string {
  const lines = textLines(log);
  for (let number = 0; number < lines.length; number++) {
    const line = lines[number]!;
    const rest = lines.slice(number + 1).map((text) => text.trim());
    const found = /^(\[error[^\]]*\] )?"[^"]*", (\d+.*?)\s*:$/.exec(line);
    if (found) {
      let message: string;
      if (found[1] !== undefined) {
        message = rest.length ? rest[0]! : '';
      } else {
        message = (lines.slice(number + 1).find((text) => text.startsWith('\t')) ?? '').trim();
      }
      const location = found[2]!.replace(/\s+/g, ' ');
      return `line ${location}: ${message}`.replace(/^[: ]+|[: ]+$/g, '');
    }
    if (line.startsWith('[jpp error')) {
      const message = rest.length ? rest[0]! : '';
      const index = line.indexOf('] ');
      return `jpp: ${index >= 0 ? line.slice(index + 2) : line} ${message}`.trim();
    }
    const error = /\berror: (.*)$/.exec(line);
    if (error) return 'C compiler: ' + error[1];
  }
  return firstLine(log);
}

/** jbccCompileOne for every file, in chunks of 8 over jobs worker
 * threads: compileUnit keeps module state, so each worker has its own
 * modules. */
async function compileInWorkers(files: readonly string[], jobs: number): Promise<[number, string][]> {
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

/** A row of the compile report; the keys are the report's. */
type CompileRow = {
  source: string;
  category: string;
  tafc_status: number | null;
  tafc_error: string;
  tafc_log: string;
  jbcc_status: number;
  jbcc_error: string;
};

export async function commandCompile(args: CompileArguments): Promise<number> {
  const files = compileFiles(args.paths.length ? args.paths : ['tests']);
  const work = joinPath(CACHE, 'compile');
  const tafc = await tafcCompile(files, work, args);
  const verdicts = await compileInWorkers(files, args.jobs);
  const rows: CompileRow[] = [];
  files.forEach((path, i) => {
    const [tafcStatus, tafcLog] = tafc.get(path)!;
    const [jbccStatus, jbccMessage] = verdicts[i]!;
    let category: string;
    if (tafcStatus === null || tafcStatus >= 124) {
      // No status file, or jcompile ran into the time limit.
      category = 'tafc-no-result';
    } else if (Boolean(tafcStatus) === Boolean(jbccStatus)) {
      category = tafcStatus ? 'both-reject' : 'both-accept';
    } else {
      category = tafcStatus ? 'only-tafc-rejects' : 'only-jbcc-rejects';
    }
    rows.push({
      source: path.startsWith('/') && isUnder(path, ROOT) ? relativeToRoot(path) : path,
      category,
      tafc_status: tafcStatus,
      tafc_error: tafcStatus && tafcStatus < 124 ? tafcCompileError(tafcLog) : '',
      tafc_log: tafcLog,
      jbcc_status: jbccStatus,
      jbcc_error: jbccMessage,
    });
  });
  writeText(joinPath(work, 'report.json'), reportJson(rows));
  const lines: string[] = [];
  for (const category of ['only-tafc-rejects', 'only-jbcc-rejects', 'tafc-no-result']) {
    const chosen = rows.filter((row) => row.category === category);
    if (!chosen.length) continue;
    lines.push(`== ${category}: ${chosen.length}`);
    for (const row of chosen) {
      lines.push(`  ${row.source}`);
      if (row.tafc_error) lines.push(`    tafc ${row.tafc_error}`);
      else if (category === 'tafc-no-result') lines.push(`    tafc status ${shownStatus(row.tafc_status)}`);
      if (row.jbcc_error) lines.push(`    jbcc ${row.jbcc_error}`);
    }
    lines.push('');
  }
  const counts = counter(rows.map((row) => row.category));
  const count = (category: string) => counts.get(category) ?? 0;
  lines.push(
    'Totals: ' +
      ['both-accept', 'both-reject', 'only-tafc-rejects', 'only-jbcc-rejects', 'tafc-no-result']
        .filter((category) => count(category))
        .map((category) => `${category} ${count(category)}`)
        .join(', '),
  );
  const text = lines.join('\n') + '\n';
  writeText(joinPath(work, 'report.txt'), text);
  process.stdout.write(text);
  print(`Report: ${joinPath(work, 'report.txt')}`);
  const disagree = count('only-tafc-rejects') + count('only-jbcc-rejects');
  return disagree && args.strict ? 1 : 0;
}

// ------------------------------------------------------------ the CLI

// The options before the command, which every command takes.
const GLOBAL_OPTIONS = {
  tarball: {
    type: 'string',
    value: 'TARBALL',
    help:
      'Use the older runner image, which unpacks TARBALL on each run, instead of tafc-106034. ' +
      `Without a value (--tarball before the command): ${nodePath.basename(TARBALL)} in ../jbc-internals.`,
  },
  'docker-dir': {
    type: 'string',
    value: 'DIR',
    default: DOCKER_DIR,
    help: 'Where the older runner image is built from (default ../jbc-internals/docker).',
  },
  jobs: { type: 'integer', default: os.cpus().length || 4, help: 'Parallel jbcc builds (default: the CPUs).' },
  'tafc-jobs': {
    type: 'integer',
    default: 2,
    help: 'Parallel TAFC programs (default 2); more than 2 can fail on TAFC licensing or shared memory.',
  },
} as const satisfies Record<string, Option>;

const COMMANDS = {
  guide: {
    summary: 'run every guide code block',
    options: {
      guide: {
        type: 'string',
        value: 'DIR',
        default: GUIDE,
        help: 'The jbc-language checkout (default ../jbc-language).',
      },
    },
    positionals: { name: '', min: 0, max: 0 },
  },
  probe: {
    summary: 'run probes side by side',
    options: {
      record: { type: 'boolean', help: "Save TAFC's stdout as NAME.tafc.stdout next to each probe." },
      'record-same': { type: 'boolean', help: 'Save it only where jbcc prints the same.' },
    },
    positionals: { name: 'PATH ...', min: 1, max: Infinity, help: 'Probe files, or directories of probes.' },
  },
  recorded: {
    summary: 'compare jbcc with recorded TAFC output (no Docker)',
    options: { strict: { type: 'boolean', help: 'Exit with status 1 on any difference.' } },
    positionals: { name: 'PATH ...', min: 1, max: Infinity, help: 'Probe files, or directories of probes.' },
  },
  compile: {
    summary: 'compile each file alone with TAFC (jcompile -c) and jbcc, compare accept or reject; nothing runs',
    options: { strict: { type: 'boolean', help: 'Exit with status 1 when TAFC and jbcc disagree.' } },
    positionals: {
      name: 'PATH ...',
      min: 0,
      max: Infinity,
      help: `Files or directories (default tests, without ${COMPILE_EXCLUDED.join(', ')}).`,
    },
  },
} as const;

type CommandName = keyof typeof COMMANDS;

const COMMAND_LIST = Object.entries(COMMANDS)
  .map(([name, { summary }]) => `  ${name.padEnd(10)}${summary}`)
  .join('\n');

const NAME = 'crosscheck.ts';
const DESCRIPTION = 'Compare jbcc with the TAFC reference runtime.';

/** The command line without a command: its help, or what is missing. */
const TOP_COMMAND: Command = {
  name: NAME,
  usage: '[OPTION ...] COMMAND [ARGUMENT ...]',
  description: DESCRIPTION,
  options: GLOBAL_OPTIONS,
  positionals: { name: 'COMMAND', min: 1, max: Infinity },
  epilog: `commands:\n${COMMAND_LIST}\n\nRun '${NAME} COMMAND --help' for a command's options.`,
};

function commandLine<K extends CommandName>(name: K) {
  const command = COMMANDS[name];
  return {
    name: `${NAME} ${name}`,
    usage: `[OPTION ...] ${command.positionals.name}`.trim(),
    description: `${DESCRIPTION} ${name}: ${command.summary}.`,
    options: { ...GLOBAL_OPTIONS, ...command.options },
    positionals: command.positionals,
  } satisfies Command;
}

type GlobalArguments = { tarball: string | null; dockerDir: string; jobs: number; tafcJobs: number };
type GuideArguments = GlobalArguments & { guide: string };
type ProbeArguments = GlobalArguments & { paths: string[]; record: boolean; recordSame: boolean };
type RecordedArguments = GlobalArguments & { paths: string[]; strict: boolean };
type CompileArguments = GlobalArguments & { paths: string[]; strict: boolean };

/** The command named in argv: the first argument that is a command's name
 * and not an option's value. */
function findCommand(argv: readonly string[]): [CommandName, number] | null {
  const valued = new Set(['--tarball', '--docker-dir', '--jobs', '--tafc-jobs', '--guide']);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--') return null;
    if (arg in COMMANDS) return [arg as CommandName, i];
    // --tarball without a value is followed by the command or an option.
    if (
      valued.has(arg) &&
      !(arg === '--tarball' && (argv[i + 1] ?? '-').match(/^-|^(guide|probe|recorded|compile)$/))
    ) {
      i++;
    }
  }
  return null;
}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<number | void> {
  const found = findCommand(argv);
  if (found === null) {
    parseCommandLine(TOP_COMMAND, argv);
    usageError(TOP_COMMAND, 'missing COMMAND');
  }
  const [name, at] = found;
  // A bare --tarball means the default tarball.
  const rest = [...argv.slice(0, at), ...argv.slice(at + 1)].map((arg, i, all) =>
    arg === '--tarball' && (i + 1 === all.length || all[i + 1]!.startsWith('-') || i + 1 === at)
      ? `--tarball=${TARBALL}`
      : arg,
  );
  const { values, positionals } = parseCommandLine(commandLine(name), rest);
  const common: GlobalArguments = {
    tarball: values.tarball === undefined ? null : joinPath(values.tarball),
    dockerDir: values['docker-dir'],
    jobs: values.jobs,
    tafcJobs: values['tafc-jobs'],
  };
  if (name !== 'recorded') {
    if (common.tarball === null) await ensureBakedImage();
    else if (!isFile(common.tarball)) fail(`TAFC tarball not found: ${common.tarball}`);
    else await ensureImage(joinPath(common.dockerDir));
  }
  const flag = (key: string) => (values as Record<string, unknown>)[key] === true;
  switch (name) {
    case 'guide':
      return commandGuide({ ...common, guide: (values as { guide: string }).guide });
    case 'probe':
      return commandProbe({ ...common, paths: positionals, record: flag('record'), recordSame: flag('record-same') });
    case 'recorded':
      return commandRecorded({ ...common, paths: positionals, strict: flag('strict') });
    case 'compile':
      return commandCompile({ ...common, paths: positionals, strict: flag('strict') });
  }
}

if (!isMainThread) {
  // A compileInWorkers worker: each message is a chunk of files.
  parentPort!.on('message', (chunk: string[]) => {
    parentPort!.postMessage(chunk.map((path) => jbccCompileOne(path)));
  });
} else if (import.meta.main) {
  await runTool(main);
}
