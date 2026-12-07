// Replay recorded jobs through the TypeScript compiler and compare what
// must stay fixed with the outputs the Python compiler gave.
//
//   bun tools/port/replay.ts [STORE ...] [--fast] [-j JOBS] [--kind KIND]
//                            [--show N] [--job NAME]
//
// With no STORE, every store under .cache/port is replayed. --fast replays
// the tests store and every job of the corpus stores whose name starts
// with 0 (a fixed sixteenth, chosen by the job's hash).
//
// The stores are the reference: recorded once from the Python compiler,
// they need no Python to replay. What is compared is what TS-ALIGNMENT.md
// keeps fixed: the C (a unit's rendering and the C fragments the tools
// link it with, a program's source), the compiler's diagnostics and
// warnings, and exit statuses. Compiler internals, the CLI's usage and
// help text, and the class names of errors that are not diagnostics are
// left out, so renaming and restructuring the compiler does not change a
// verdict.

import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { main as cliMain, CliExit, type CliSystem } from '../../src/cli.ts';
import type { Compiler } from '../../src/compiler/index.ts';
import {
  Diagnostic,
  SourceEncodingError,
  SourceLimitError,
  Token,
  encodeUtf8,
  setHost,
  type Host,
} from '../../src/core.ts';
import {
  compile_program,
  compile_unit,
  read_runtime,
  runtime_features,
  type CompileProgramOptions,
  type CompileUnitOptions,
  type MemoryLock,
} from '../../src/linker.ts';
import { PyOSError } from '../../src/py.ts';
import { PyPath } from '../../src/path.ts';
import {
  render_empty_arguments,
  render_exit_callbacks,
  render_indirect_calls,
  render_subroutine_exists,
  render_utf_targets,
  routine_signature,
} from '../../src/render.ts';

const ROOT = path.resolve(import.meta.dir, '../..');
const PACKAGE = path.join(ROOT, 'src/jbcc');
const STORES = path.join(ROOT, '.cache/port');
const RUNTIME_MARK = '\0jbcc-runtime\0';

/** Recorded JSON: its shape depends on the job's kind. */
type Json = any; // any: recorded JSON

// ------------------------------------------------------------------ store

type Job = {
  kind: 'main' | 'compile_program' | 'compile_unit';
  inputs: Json;
  cwd: string;
  files: Record<string, { blob: string } | { oserror: [number, string] }>;
  probes: Record<string, boolean>;
  filters: Record<string, { input: string; output: string }>;
  resolves: Record<string, string | null | { raise: { error: string; message: string } }>;
  next_warnings: string[];
  api_calls: unknown[];
  outputs: Json;
};

class Store {
  constructor(readonly root: string) {}
  blob(name: string): Uint8Array {
    return readFileSync(path.join(this.root, 'blobs', name));
  }
  text(name: string): string {
    return new TextDecoder('utf-8').decode(this.blob(name));
  }
  job(name: string): Job {
    return JSON.parse(readFileSync(path.join(this.root, 'jobs', `${name}.json`), 'utf8'));
  }
  names(): string[] {
    return readdirSync(path.join(this.root, 'jobs'))
      .filter((f) => f.endsWith('.json'))
      .map((f) => f.slice(0, -5))
      .sort();
  }
}

/** The hash a recorded rendering is kept under. */
function hashText(text: string): string {
  return createHash('sha256').update(encodeUtf8(text)).digest('hex');
}

// ------------------------------------------------------------------- host

/** The replay needed something the job did not record. */
class Miss extends Error {}

function fileKey(p: PyPath | string): string {
  const text = String(p);
  const absolute = path.resolve(text);
  if (absolute.startsWith(PACKAGE + path.sep)) return 'pkg:' + absolute.slice(PACKAGE.length + 1);
  return text;
}

/** Resolve the longest existing prefix of p on the real filesystem, then
 * append the rest, as the recording did (Python's non-strict resolve). */
export function resolveRecorded(p: string, cwd: string): string {
  const absolute = path.normalize(path.isAbsolute(p) ? p : path.join(cwd, p));
  const parts = absolute.split('/').filter(Boolean);
  for (let i = parts.length; i >= 0; i--) {
    const prefix = '/' + parts.slice(0, i).join('/');
    if (!existsSync(prefix)) continue;
    try {
      const real = realpathSync(prefix);
      const rest = parts.slice(i);
      return rest.length ? path.join(real, ...rest) : real;
    } catch {
      continue;
    }
  }
  return absolute;
}

/** The compiler's view of the filesystem: only what the job recorded. */
class ReplayHost implements Host {
  stderr = '';
  stdout = '';
  constructor(
    readonly store: Store,
    readonly job: Job,
  ) {}
  readBytes(p: PyPath): Uint8Array {
    const key = fileKey(p);
    if (key.startsWith('pkg:')) return readFileSync(path.join(PACKAGE, key.slice(4)));
    const entry = this.job.files[key];
    if (!entry) throw new Miss(`read ${key}`);
    if ('oserror' in entry) throw new PyOSError(entry.oserror[0], entry.oserror[1], String(p));
    return this.store.blob(entry.blob);
  }
  isFile(p: PyPath): boolean {
    const key = fileKey(p);
    if (key.startsWith('pkg:')) return existsSync(path.join(PACKAGE, key.slice(4)));
    if (!(key in this.job.probes)) throw new Miss(`probe ${key}`);
    return this.job.probes[key]!;
  }
  resolve(p: PyPath): PyPath {
    return new PyPath(resolveRecorded(String(p), this.job.cwd));
  }
  cwd(): string {
    return this.job.cwd;
  }
  packageDir(): PyPath {
    return new PyPath(PACKAGE);
  }
  writeStderr(text: string): void {
    this.stderr += text;
  }
  writeStdout(text: string): void {
    this.stdout += text;
  }
  env(_name: string): string | undefined {
    return undefined;
  }
}

// -------------------------------------------------- outputs as recorded

/** A token as the recorder wrote it: word, kind, line, column, path. */
function tokenRecord(t: Token | null | undefined): unknown {
  return t ? [t.word, t.kind, t.line, t.column, String(t.path)] : null;
}

/** A value as the recorder's plain() wrote it. */
function plain(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === 'boolean' || typeof value === 'number' || typeof value === 'string') return value;
  if (value instanceof String) return value.toString();
  if (value instanceof PyPath) return String(value);
  if (value instanceof Token) return { token: tokenRecord(value) };
  if (value instanceof Map) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of value) out[String(k)] = plain(v);
    return out;
  }
  if (value instanceof Set) {
    return [...value].map(plain).sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1));
  }
  if (Array.isArray(value)) return value.map(plain);
  return { repr: String(value), type: typeof value };
}

/** The diagnostic classes, whose name and message stay fixed. Any other
 * error is compared only as an error. */
function errorRecord(e: unknown): { error: string; message?: string } {
  if (e instanceof SourceLimitError) return { error: 'SourceLimitError', message: e.message };
  if (e instanceof Diagnostic) return { error: 'Diagnostic', message: e.message };
  if (e instanceof SourceEncodingError) return { error: 'SourceEncodingError', message: e.message };
  return { error: 'other' };
}

// ------------------------------------------------- recorded options

/** The recorded keyword arguments of compile_unit, by their Python names,
 * as the TypeScript options. Every recorded name must be handled here. */
function unitOptions(recorded: Record<string, Json>, store: Store, job: Job, collected: Collected): CompileUnitOptions {
  const r = callbacks(recorded, store, job, collected);
  const options: CompileUnitOptions = {
    source_encoding: r.source_encoding,
    separate_external_arities: r.separate_external_arities,
    defer_unassigned_reads: r.defer_unassigned_reads,
    source_filter: r.source_filter,
    include_resolver: r.include_resolver,
    next_warning: r.next_warning,
    api_call: r.api_call,
    package_directives: r.package_directives,
    component_members: r.component_members && members(r.component_members),
    browser: r.browser,
    include_depth: r.include_depth,
    builtin_includes: r.builtin_includes,
    builtin_used: Array.isArray(r.builtin_used) ? new Set(r.builtin_used) : r.builtin_used,
    stub_void_results: r.stub_void_results,
    relax_access: r.relax_access,
    emulation: r.emulation,
    stub_c_functions: r.stub_c_functions,
    tafj_literals: r.tafj_literals,
    tafj_syntax: r.tafj_syntax,
    tafc_strict: r.tafc_strict,
  };
  return defined(options, recorded, 'compile_unit');
}

function programOptions(recorded: Record<string, Json>, store: Store, job: Job, collected: Collected): CompileProgramOptions {
  const r = callbacks(recorded, store, job, collected);
  const map = (value: Json) => (value && typeof value === 'object' ? new Map(Object.entries(value)) : value);
  const options: CompileProgramOptions = {
    source_encoding: r.source_encoding,
    defer_unassigned_reads: r.defer_unassigned_reads,
    browser: r.browser,
    source_filter: r.source_filter,
    include_resolver: r.include_resolver,
    include_depth: r.include_depth,
    builtin_includes: r.builtin_includes,
    emulation: r.emulation,
    link_packages: r.link_packages,
    unit_options: r.unit_options && unitOptions(r.unit_options, store, job, collected),
    utf_aliases: map(r.utf_aliases),
    stub_missing: r.stub_missing,
    utf_tables: map(r.utf_tables),
    utf_routines: map(r.utf_routines),
  };
  return defined(options, recorded, 'compile_program');
}

/** Keep the options the job recorded, so the compiler's defaults apply to
 * the rest; a recorded name no option takes is a gap in this file. */
function defined<T extends object>(options: T, recorded: Record<string, Json>, call: string): T {
  const known = Object.keys(options).length;
  const out = Object.fromEntries(
    Object.entries(options).filter(([, value]) => value !== undefined),
  ) as T;
  const used = Object.values(options).filter((value) => value !== undefined).length;
  if (used !== Object.keys(recorded).filter((k) => recorded[k] !== undefined).length) {
    throw new Error(`${call}: a recorded option has no TypeScript name (${known} known): ${Object.keys(recorded).join(', ')}`);
  }
  return out;
}

const MEMBER_MAPS = new WeakMap<object, Map<string, Json>>();

function members(recorded: Record<string, Json>): Map<string, Json> {
  let found = MEMBER_MAPS.get(recorded);
  if (!found) {
    found = new Map(Object.entries(recorded));
    MEMBER_MAPS.set(recorded, found);
  }
  return found;
}

type Collected = { next_warnings: string[]; api_calls: unknown[]; filter_input_differs: string[] };

/** A long argument the recorder kept as a blob, parsed once per worker:
 * R19's 30 MB component catalogue comes with every job. */
const UNPACKED = new Map<string, unknown>();

function unpack(store: Store, value: unknown): unknown {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const keys = Object.keys(value);
    if (keys.length === 1 && keys[0] === 'blob_json') {
      const name = (value as { blob_json: string }).blob_json;
      if (!UNPACKED.has(name)) UNPACKED.set(name, JSON.parse(store.text(name)));
      return UNPACKED.get(name);
    }
  }
  return value;
}

/** The recorded arguments, with each recorded callback answered from the
 * job. */
function callbacks(recorded: Record<string, Json>, store: Store, job: Job, collected: Collected): Record<string, Json> {
  const r: Record<string, Json> = {};
  for (const [name, value] of Object.entries(recorded)) r[name] = unpack(store, value);
  if (r.source_filter === 'recorded') {
    r.source_filter = (p: PyPath, source: string) => {
      const entry = job.filters[fileKey(p)];
      if (!entry) throw new Miss(`filter ${p}`);
      if (store.text(entry.input) !== source) collected.filter_input_differs.push(fileKey(p));
      return store.text(entry.output);
    };
  }
  if (r.include_resolver === 'recorded') {
    r.include_resolver = (source: PyPath, name: string, _directories: unknown, opening: Token) => {
      const key = [fileKey(source), name, String(opening.line), String(opening.column)].join('\0');
      if (!(key in job.resolves)) throw new Miss(`resolve ${JSON.stringify(key)}`);
      const found = job.resolves[key];
      if (found && typeof found === 'object') {
        if (found.raise.error !== 'Diagnostic') throw new Miss(`resolver raised ${found.raise.error}`);
        throw new Diagnostic(found.raise.message);
      }
      return found === null || found === undefined ? null : new PyPath(found);
    };
  }
  if (r.next_warning === 'recorded') r.next_warning = (m: string) => collected.next_warnings.push(m);
  if (r.api_call === 'recorded') {
    r.api_call = (target: Token, arity: unknown, kind: unknown, form: unknown) =>
      collected.api_calls.push([tokenRecord(target), arity, kind, plain(form)]);
  }
  return r;
}

// ------------------------------------------------------------- the replay

let RUNTIME: string | undefined;

/** A program's C, the runtime replaced by a mark, as its hash. */
function programHash(source: string): string {
  RUNTIME ??= read_runtime();
  return hashText(source.replaceAll(RUNTIME, RUNTIME_MARK));
}

/** The signatures a unit's own calls imply, an omitted argument taken as
 * a scalar; jobs.own_signatures in Python. */
function ownSignatures(unit: Compiler): Map<string, boolean[]> {
  const signatures = new Map<string, boolean[]>();
  for (const [target, kinds] of unit.calls) {
    const symbol = unit.call_symbol(target.word, kinds);
    if (!signatures.has(symbol)) signatures.set(symbol, kinds.map((kind: boolean | null) => Boolean(kind)));
  }
  return signatures;
}

/** What a compiled unit gives the tools that link it: its C and the C
 * fragments that go with it, its warnings. */
function unitSummary(unit: Compiler): Json {
  const render = String(unit.render());
  return {
    render: hashText(render),
    render_again_same: String(unit.render()) === render,
    is_function: unit.is_function,
    signature: unit.routine ? unit.signature() : null,
    warnings: [...unit.warnings],
    calls: unit.calls.map(([target, kinds, is_function]) => {
      const symbol = unit.call_symbol(target.word, kinds);
      return { symbol, prototype: routine_signature(symbol, kinds, is_function), is_function };
    }),
    features: runtime_features([unit]),
    indirect_calls: render_indirect_calls([unit]),
    utf_targets: render_utf_targets([unit]),
    exit_callbacks: render_exit_callbacks([unit]),
    subroutine_exists: render_subroutine_exists([unit]),
    empty_arguments: render_empty_arguments([unit], ownSignatures(unit)),
  };
}

function replayUnit(store: Store, job: Job, collected: Collected): Json {
  const { path: p, directories, args, kwargs } = job.inputs;
  const options = unitOptions(kwargs, store, job, collected);
  let outputs: Json;
  try {
    const unit = compile_unit(new PyPath(p), directories.map((d: string) => new PyPath(d)), args[0] ?? 0, options);
    try {
      outputs = { unit: unitSummary(unit) };
    } catch (e) {
      if (e instanceof Miss) throw e;
      outputs = { summary_error: errorRecord(e) };
    }
  } catch (e) {
    if (e instanceof Miss) throw e;
    outputs = errorRecord(e);
  }
  outputs.builtin_used = plain(options.builtin_used);
  outputs.package_directives_out = plain(options.package_directives);
  return outputs;
}

function replayProgram(store: Store, job: Job, collected: Collected): Json {
  const { paths, directories, args, kwargs } = job.inputs;
  const options = programOptions(kwargs, store, job, collected);
  try {
    const [source, libraries] = compile_program(
      paths.map((p: string) => new PyPath(p)),
      directories.map((d: string) => new PyPath(d)),
      (args[0] ?? []) as string[],
      (args[1] ?? []) as string[],
      (args[2] ?? []) as MemoryLock[],
      options,
    );
    return { source: programHash(source), libraries: [...libraries] };
  } catch (e) {
    if (e instanceof Miss) throw e;
    return errorRecord(e);
  }
}

function replayMain(job: Job, replayHost: ReplayHost): Json {
  const outputs: Json = {};
  let program: unknown = null;
  // Nothing is built or run: the C main would build is the program.
  const system: CliSystem = {
    writeFileAtomic: () => {},
    makeTempDir: () => new PyPath('/replay-temp'),
    removeDir: () => {},
    writeFile: () => {},
    replace: () => {},
    run: () => 0,
    absolute: (p: PyPath) => (p.isAbsolute() ? p : new PyPath(job.cwd, p)),
    prog: job.inputs.prog ?? 'jbcc',
    onProgram: (result) => {
      program = 'error' in result ? errorRecord(result.error) : { source: programHash(result.source), libraries: [...result.libraries] };
    },
  };
  try {
    outputs.status = cliMain(job.inputs.argv, system);
  } catch (e) {
    if (e instanceof Miss) throw e;
    if (e instanceof CliExit) outputs.exit = e.exitCode;
    else throw e;
  }
  outputs.stdout = replayHost.stdout;
  outputs.program = program;
  return outputs;
}

// ------------------------------------------------------------ comparison

function argvOf(job: Job): string[] {
  const argv: string[] = job.inputs.argv ?? [];
  return argv.includes('--') ? argv.slice(0, argv.indexOf('--')) : argv;
}

function builds(job: Job): boolean {
  return argvOf(job).some((a) => a === '--run' || a === '--exe');
}

/** A command line the CLI's parser answers itself: help, version, or a
 * usage error. Only its exit status stays fixed. */
function parserJob(job: Job): boolean {
  const argv = argvOf(job);
  if (argv.some((a) => a === '-h' || a === '--help' || a === '--version')) return true;
  return String(job.outputs.stderr ?? '').startsWith('usage:');
}

/** A recorded token without its kind, which is the lexer's own label. */
function tokenView(t: unknown): unknown {
  return Array.isArray(t) ? [t[0], t[2], t[3], t[4]] : t;
}

function errorView(e: Json): Json {
  if (!e || typeof e !== 'object' || !('error' in e)) return e;
  const kept = ['Diagnostic', 'SourceLimitError', 'SourceEncodingError'];
  return kept.includes(e.error) ? { error: e.error, message: e.message } : { error: 'other' };
}

function unitView(u: Json): Json {
  return {
    render: u.render,
    render_again_same: u.render_again_same,
    is_function: u.is_function,
    signature: u.signature,
    warnings: u.warnings,
    calls: u.calls.map((c: Json) => ({ symbol: c.symbol, prototype: c.prototype, is_function: c.is_function })),
    features: u.features,
    indirect_calls: u.indirect_calls,
    utf_targets: u.utf_targets,
    exit_callbacks: u.exit_callbacks,
    subroutine_exists: u.subroutine_exists,
    empty_arguments: u.empty_arguments,
  };
}

function plainTokens(value: Json): Json {
  if (Array.isArray(value)) return value.map(plainTokens);
  if (value && typeof value === 'object') {
    if ('token' in value && Object.keys(value).length === 1) return { token: tokenView(value.token) };
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, plainTokens(v)]));
  }
  return value;
}

/** What stays fixed of a job's outputs; applied alike to the recorded and
 * the replayed ones. */
function view(job: Job, outputs: Json, collected: { next_warnings: unknown; api_calls: unknown[] }): Json {
  if (job.kind === 'main') {
    if (parserJob(job)) return { status: outputs.status ?? null, exit: outputs.exit ?? null };
    const program = errorView(outputs.program ?? null);
    if (builds(job)) {
      const kept: Json = { program };
      const argv = argvOf(job);
      if (!(argv.includes('-v') || argv.includes('--verbose'))) kept.stderr = outputs.stderr ?? null;
      if (program === null || 'error' in program) {
        kept.status = outputs.status ?? null;
        kept.exit = outputs.exit ?? null;
      }
      return kept;
    }
    return {
      status: outputs.status ?? null,
      exit: outputs.exit ?? null,
      stdout: outputs.stdout ?? '',
      stderr: outputs.stderr ?? '',
      program,
    };
  }
  const out: Json = {
    stderr: outputs.stderr ?? '',
    next_warnings: collected.next_warnings,
    api_calls: collected.api_calls.map((call) => (Array.isArray(call) ? [tokenView(call[0]), ...call.slice(1)] : call)),
  };
  if (job.kind === 'compile_program') {
    if ('error' in outputs) out.error = errorView(outputs);
    else Object.assign(out, { source: outputs.source, libraries: outputs.libraries });
    return out;
  }
  if (outputs.unit) out.unit = unitView(outputs.unit);
  else if (outputs.summary_error) out.summary_error = errorView(outputs.summary_error);
  else out.error = errorView(outputs);
  out.builtin_used = outputs.builtin_used ?? null;
  out.package_directives_out = plainTokens(outputs.package_directives_out ?? null);
  return out;
}

function normalise(value: unknown): unknown {
  // A JSON round trip drops undefined fields, then keys are sorted.
  return sortKeys(JSON.parse(JSON.stringify(value ?? null)));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) out[key] = sortKeys((value as Record<string, unknown>)[key]);
    return out;
  }
  return value;
}

function firstDifference(recorded: Json, replayed: Json, prefix = ''): string {
  if (recorded && replayed && typeof recorded === 'object' && typeof replayed === 'object' && !Array.isArray(recorded)) {
    for (const key of [...new Set([...Object.keys(recorded), ...Object.keys(replayed)])].sort()) {
      if (JSON.stringify(recorded[key] ?? null) !== JSON.stringify(replayed[key] ?? null)) {
        return firstDifference(recorded[key], replayed[key], `${prefix}.${key}`);
      }
    }
  }
  return `${prefix}: recorded ${JSON.stringify(recorded)?.slice(0, 300)} replayed ${JSON.stringify(replayed)?.slice(0, 300)}`;
}

type Verdict = [name: string, verdict: 'same' | 'differs' | 'miss' | 'crash', detail: string];

export function runJob(store: Store, name: string): Verdict {
  const job = store.job(name);
  const replayHost = new ReplayHost(store, job);
  setHost(replayHost);
  const collected: Collected = { next_warnings: [], api_calls: [], filter_input_differs: [] };
  let outputs: Json;
  try {
    if (job.kind === 'main') outputs = replayMain(job, replayHost);
    else if (job.kind === 'compile_program') outputs = replayProgram(store, job, collected);
    else outputs = replayUnit(store, job, collected);
  } catch (e) {
    if (e instanceof Miss) return [name, 'miss', e.message];
    return [name, 'crash', e instanceof Error ? `${e.name}: ${e.message}\n${e.stack?.split('\n').slice(1, 4).join('\n')}` : String(e)];
  }
  outputs.stderr ??= replayHost.stderr;
  if (collected.filter_input_differs.length) return [name, 'differs', `filter input ${collected.filter_input_differs[0]}`];
  const recorded = normalise(view(job, job.outputs, { next_warnings: job.next_warnings, api_calls: job.api_calls }));
  const replayed = normalise(view(job, outputs, collected));
  if (JSON.stringify(recorded) !== JSON.stringify(replayed)) return [name, 'differs', firstDifference(recorded, replayed)];
  return [name, 'same', ''];
}

// --------------------------------------------------------------------- CLI

const USAGE = `usage: bun tools/port/replay.ts [STORE ...] [--fast] [-j JOBS] [--kind KIND] [--show N] [--job NAME]`;

function selected(store: Store, fast: boolean, kind: string | undefined, job: string | undefined): string[] {
  if (job) return [job];
  let names = store.names();
  if (fast && path.basename(store.root) !== 'tests') names = names.filter((n) => n.startsWith('0'));
  if (kind) names = names.filter((n) => store.job(n).kind === kind);
  return names;
}

async function replayStore(root: string, names: string[], jobs: number, show: number): Promise<Record<string, number>> {
  const store = new Store(root);
  const counts: Record<string, number> = { same: 0, differs: 0, miss: 0, crash: 0 };
  let shown = 0;
  const report = ([name, verdict, detail]: Verdict) => {
    counts[verdict] = (counts[verdict] ?? 0) + 1;
    if (verdict !== 'same' && shown < show) {
      shown++;
      console.log(`${verdict}: ${path.basename(root)}/${name}: ${detail}`);
    }
  };
  if (names.length <= 50 || jobs <= 1) {
    for (const name of names) report(runJob(store, name));
    return counts;
  }
  // Workers each replay every n-th name, one JSON line per job.
  const workers = Array.from({ length: jobs }, (_, i) =>
    Bun.spawn([process.execPath, import.meta.path, '--worker', `${i}/${jobs}`], {
      stdin: new TextEncoder().encode(JSON.stringify({ root, names })),
      stdout: 'pipe',
      stderr: 'inherit',
    }),
  );
  await Promise.all(
    workers.map(async (worker) => {
      const text = await new Response(worker.stdout).text();
      for (const line of text.split('\n')) if (line) report(JSON.parse(line));
      if ((await worker.exited) !== 0) counts.crash = (counts.crash ?? 0) + 1;
    }),
  );
  return counts;
}

async function worker(shard: string): Promise<number> {
  const { root, names } = JSON.parse(await Bun.stdin.text()) as { root: string; names: string[] };
  const [i, n] = shard.split('/').map(Number) as [number, number];
  const store = new Store(root);
  const writer = Bun.stdout.writer();
  for (let k = i; k < names.length; k += n) {
    writer.write(JSON.stringify(runJob(store, names[k]!)) + '\n');
    await writer.flush();
  }
  return 0;
}

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      fast: { type: 'boolean', default: false },
      jobs: { type: 'string', short: 'j' },
      kind: { type: 'string' },
      show: { type: 'string', default: '10' },
      job: { type: 'string' },
      worker: { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (values.help) {
    console.log(USAGE);
    return 0;
  }
  if (values.worker) return worker(values.worker);
  const jobs = Number(values.jobs ?? (navigator.hardwareConcurrency || 8));
  const roots = positionals.length
    ? positionals
    : readdirSync(STORES)
        .filter((name) => existsSync(path.join(STORES, name, 'jobs')))
        .sort((a, b) => (a === 'tests' ? -1 : b === 'tests' ? 1 : a < b ? -1 : 1))
        .map((name) => path.join(STORES, name));
  let failed = false;
  for (const root of roots) {
    const started = performance.now();
    const names = selected(new Store(root), values.fast!, values.kind, values.job);
    const counts = await replayStore(root, names, jobs, Number(values.show));
    const seconds = ((performance.now() - started) / 1000).toFixed(1);
    console.log(JSON.stringify({ store: path.basename(root), jobs: names.length, ...counts, seconds: Number(seconds) }));
    if (counts.same !== names.length) failed = true;
  }
  return failed ? 1 : 0;
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
