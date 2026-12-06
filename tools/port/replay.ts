// Replay recorded jobs through the TypeScript compiler and compare them
// with the Python outputs the recorder stored.
//
//   bun tools/port/replay.ts STORE [-j JOBS] [--kind KIND] [--show N] [--job NAME]
//
// This is the acceptance check of TS-REWRITE.md: every job of every store
// must come out "same". tools/port/replay.py is the Python twin; both
// apply the same comparison (comparable()).

import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';

import {
  Diagnostic,
  Token,
  encodeUtf8,
  setHost,
  type Host,
} from '../../src/core.ts';
import { PyOSError, PyError } from '../../src/py.ts';
import { PyPath } from '../../src/path.ts';

const ROOT = path.resolve(import.meta.dir, '../..');
const PACKAGE = path.join(ROOT, 'src/jbcc');
const RUNTIME_MARK = '\0jbcc-runtime\0';

// ------------------------------------------------------------------ store

type Job = {
  kind: 'main' | 'compile_program' | 'compile_unit';
  inputs: any; // any: recorded JSON, shape depends on kind
  cwd: string;
  files: Record<string, { blob: string } | { oserror: [number, string] }>;
  probes: Record<string, boolean>;
  filters: Record<string, { input: string; output: string }>;
  resolves: Record<string, string | null | { raise: { error: string; message: string } }>;
  next_warnings: string[];
  api_calls: unknown[];
  outputs: any; // any: recorded JSON
};

class Store {
  constructor(readonly root: string) {}
  blob(name: string): Uint8Array {
    return readFileSync(path.join(this.root, 'blobs', name));
  }
  text(name: string): string {
    // The recorder wrote str.encode('utf-8', 'surrogateescape').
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

/** The blob name Python's Store.put gives a text. */
function blobName(text: string): string {
  return createHash('sha256').update(encodeUtf8(text)).digest('hex');
}

// ------------------------------------------------------------------- host

class Miss extends Error {}

function fileKey(p: PyPath | string): string {
  const text = String(p);
  const absolute = path.resolve(text);
  if (absolute.startsWith(PACKAGE + path.sep)) return 'pkg:' + absolute.slice(PACKAGE.length + 1);
  return text;
}

/** Python's Path.resolve() (not strict) on the real filesystem: resolve
 * the longest existing prefix, then append the rest. */
export function pythonResolve(p: string, cwd: string): string {
  let absolute = path.isAbsolute(p) ? p : path.join(cwd, p);
  absolute = path.normalize(absolute);
  const parts = absolute.split('/').filter(Boolean);
  for (let i = parts.length; i >= 0; i--) {
    const prefix = '/' + parts.slice(0, i).join('/');
    if (existsSync(prefix)) {
      try {
        const real = realpathSync(prefix);
        const rest = parts.slice(i);
        return rest.length ? path.join(real, ...rest) : real;
      } catch {
        continue;
      }
    }
  }
  return absolute;
}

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
    return new PyPath(pythonResolve(String(p), this.job.cwd));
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

// ------------------------------------------------------- JSON like jobs.py

function token(t: Token | null | undefined): unknown {
  return t ? [t.word, t.kind, t.line, t.column, String(t.path)] : null;
}

/** jobs.plain(): tuples become lists, paths strings, tokens lists. */
function plain(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === 'boolean' || typeof value === 'number' || typeof value === 'string') return value;
  if (value instanceof String) return value.toString();
  if (value instanceof PyPath) return String(value);
  if (value instanceof Token) return { token: token(value) };
  if (value instanceof Map) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of value) out[String(k)] = plain(v);
    return out;
  }
  if (value instanceof Set) return [...value].map(plain).sort((a, b) => (reprKey(a) < reprKey(b) ? -1 : 1));
  if (Array.isArray(value)) return value.map(plain);
  return { repr: String(value), type: typeof value };
}

function reprKey(value: unknown): string {
  return JSON.stringify(value);
}

function error(e: unknown): { error: string; message: string } {
  if (e instanceof Error) {
    const name = e instanceof PyError ? e.pyType : e.name;
    return { error: name, message: e instanceof Diagnostic ? e.message : String(e.message) };
  }
  return { error: 'unknown', message: String(e) };
}

// ------------------------------------------------------------- the replay

type Api = {
  compile_unit: Function; // any-free: called with recorded arguments
  compile_program: Function;
  read_runtime: () => string;
  runtime_features: Function;
  routine_signature: Function;
  render_indirect_calls: Function;
  render_utf_targets: Function;
  render_exit_callbacks: Function;
  render_subroutine_exists: Function;
  render_empty_arguments: Function;
  main: Function;
};

async function loadApi(): Promise<Api> {
  const linker = await import('../../src/linker.ts');
  const render = await import('../../src/render.ts');
  const cli = await import('../../src/cli.ts');
  return { ...linker, ...render, main: cli.main } as unknown as Api;
}

let RUNTIME: string | undefined;

function putProgram(api: Api, source: string): string {
  RUNTIME ??= api.read_runtime();
  return blobName(source.replaceAll(RUNTIME, RUNTIME_MARK));
}

type Collected = { next_warnings: string[]; api_calls: unknown[]; filter_input_differs: string[] };

/** jobs.unpack(): a long argument the recorder kept as a blob. Parsed
 * once per worker: R19's 30 MB component catalogue comes with every job. */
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

function callbacks(store: Store, job: Job, described: Record<string, any>, collected: Collected) { // any: recorded
  const kwargs: Record<string, any> = {}; // any: recorded
  for (const [name, value] of Object.entries(described)) kwargs[name] = unpack(store, value);
  if (kwargs.source_filter === 'recorded') {
    kwargs.source_filter = (p: PyPath, source: string) => {
      const entry = job.filters[fileKey(p)];
      if (!entry) throw new Miss(`filter ${p}`);
      if (store.text(entry.input) !== source) collected.filter_input_differs.push(fileKey(p));
      return store.text(entry.output);
    };
  }
  if (kwargs.include_resolver === 'recorded') {
    kwargs.include_resolver = (source: PyPath, name: string, _directories: unknown, opening: Token) => {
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
  if (kwargs.next_warning === 'recorded') kwargs.next_warning = (m: string) => collected.next_warnings.push(m);
  if (kwargs.api_call === 'recorded') {
    kwargs.api_call = (target: Token, arity: unknown, kind: unknown, form: unknown) =>
      collected.api_calls.push([token(target), arity, kind, plain(form)]);
  }
  return kwargs;
}

function unitSummary(api: Api, unit: any): unknown { // any: Compiler instance
  const render: string = String(unit.render());
  const calls = unit.calls.map(([target, kinds, is_function]: [Token, unknown, boolean]) => {
    const symbol = unit.call_symbol(target.word, kinds);
    return {
      target: token(target),
      kinds: plain(kinds),
      is_function,
      symbol,
      prototype: api.routine_signature(symbol, kinds, is_function),
    };
  });
  return {
    render: blobName(render),
    render_again_same: String(unit.render()) === render,
    routine: token(unit.routine),
    is_function: plain(unit.is_function),
    signature: unit.routine ? unit.signature() : null,
    package: plain(unit.package),
    package_directives: [...unit.package_directives].map(token),
    warnings: [...unit.warnings],
    calls,
    features: api.runtime_features([unit]),
    indirect_calls: api.render_indirect_calls([unit]),
    utf_targets: api.render_utf_targets([unit]),
    exit_callbacks: api.render_exit_callbacks([unit]),
    subroutine_exists: api.render_subroutine_exists([unit]),
    empty_arguments: api.render_empty_arguments([unit], new Map()),
  };
}

const MEMBER_MAPS = new WeakMap<object, Map<string, unknown>>();

/** Recorded keyword arguments as the TypeScript options object. */
function options(store: Store, job: Job, described: Record<string, any>, collected: Collected) { // any: recorded
  const kwargs = callbacks(store, job, described, collected);
  if (Array.isArray(kwargs.builtin_used)) kwargs.builtin_used = new Set(kwargs.builtin_used);
  if (kwargs.component_members && typeof kwargs.component_members === 'object') {
    let members = MEMBER_MAPS.get(kwargs.component_members);
    if (!members) {
      members = new Map(Object.entries(kwargs.component_members));
      MEMBER_MAPS.set(kwargs.component_members, members);
    }
    kwargs.component_members = members;
  }
  for (const name of ['unit_options', 'utf_aliases', 'utf_tables', 'utf_routines']) {
    if (kwargs[name] && typeof kwargs[name] === 'object' && !Array.isArray(kwargs[name])) {
      kwargs[name] = new Map(Object.entries(kwargs[name]));
    }
  }
  return kwargs;
}

function replayUnit(api: Api, store: Store, job: Job, collected: Collected): any { // any: outputs JSON
  const { path: p, directories, args, kwargs: described } = job.inputs;
  const kwargs = options(store, job, described, collected);
  let outputs: any; // any: outputs JSON
  try {
    // Positional defaults (index=0) so the options object lands last.
    const positional = [args[0] ?? 0];
    const unit = api.compile_unit(new PyPath(p), directories.map((d: string) => new PyPath(d)), ...positional, kwargs);
    try {
      outputs = { unit: unitSummary(api, unit) };
    } catch (e) {
      if (e instanceof Miss) throw e;
      outputs = { summary_error: error(e) };
    }
  } catch (e) {
    if (e instanceof Miss) throw e;
    outputs = error(e);
  }
  outputs.builtin_used = plain(kwargs.builtin_used);
  outputs.package_directives_out = plain(kwargs.package_directives);
  return outputs;
}

function replayProgram(api: Api, store: Store, job: Job, collected: Collected): any { // any: outputs JSON
  const { paths, directories, args, kwargs: described } = job.inputs;
  const kwargs = options(store, job, described, collected);
  try {
    // Positional defaults (memory_files, memory_dicts, memory_locks).
    const positional = [args[0] ?? [], args[1] ?? [], args[2] ?? []];
    const [source, libraries] = api.compile_program(
      paths.map((p: string) => new PyPath(p)),
      directories.map((d: string) => new PyPath(d)),
      ...positional,
      kwargs,
    );
    return { source: putProgram(api, source), libraries: [...libraries] };
  } catch (e) {
    if (e instanceof Miss) throw e;
    return error(e);
  }
}

function replayMain(api: Api, job: Job, replayHost: ReplayHost): any { // any: outputs JSON
  const outputs: any = {}; // any: outputs JSON
  let program: unknown = null;
  // The CLI's system calls: nothing is built or run; what main writes to
  // -o, and the C it would build, is captured as the program.
  const system = {
    writeFileAtomic: (_p: PyPath, _text: string) => {},
    makeTempDir: () => new PyPath('/replay-temp'),
    removeDir: () => {},
    writeFile: () => {},
    replace: () => {},
    run: () => 0,
    absolute: (p: PyPath) => (p.isAbsolute() ? p : new PyPath(job.cwd, p)),
    prog: job.inputs.prog ?? 'jbcc',
    onProgram: (result: { source: string; libraries: string[] } | { error: unknown }) => {
      program =
        'error' in result
          ? error(result.error)
          : { source: putProgram(api, result.source), libraries: [...result.libraries] };
    },
  };
  try {
    outputs.status = api.main(job.inputs.argv, system);
  } catch (e) {
    if (e instanceof Miss) throw e;
    if (e && typeof e === 'object' && 'exitCode' in e) outputs.exit = (e as { exitCode: number }).exitCode;
    else throw e;
  }
  outputs.stdout = replayHost.stdout;
  outputs.program = program;
  return outputs;
}

function builds(job: Job): boolean {
  const argv: string[] = job.inputs.argv ?? [];
  const split = argv.includes('--') ? argv.indexOf('--') : argv.length;
  return argv.slice(0, split).some((a) => a === '--run' || a === '--exe');
}

/** replay.py's comparable(), the same rules. */
function comparable(job: Job, outputs: any, collected: { next_warnings: unknown; api_calls: unknown }): any { // any: JSON
  let out = { ...outputs };
  if (job.kind === 'main' && builds(job)) {
    const argv: string[] = job.inputs.argv;
    const kept: any = { program: out.program ?? null }; // any: JSON
    if (!(argv.includes('-v') || argv.includes('--verbose'))) kept.stderr = out.stderr ?? null;
    const program = out.program;
    if (program === null || program === undefined || 'error' in program) {
      kept.status = out.status ?? null;
      kept.exit = out.exit ?? null;
    }
    out = kept;
  }
  if (job.kind === 'compile_unit' || job.kind === 'compile_program') {
    out.next_warnings = collected.next_warnings;
    out.api_calls = collected.api_calls;
  }
  return out;
}

function normalise(value: unknown): unknown {
  // JSON round trip: undefined fields vanish, as absent keys do in Python;
  // then keys are sorted, so comparison ignores insertion order.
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

function firstDifference(recorded: any, replayed: any, prefix = ''): string { // any: JSON
  if (recorded && replayed && typeof recorded === 'object' && typeof replayed === 'object' && !Array.isArray(recorded)) {
    for (const key of [...new Set([...Object.keys(recorded), ...Object.keys(replayed)])].sort()) {
      if (JSON.stringify(recorded[key] ?? null) !== JSON.stringify(replayed[key] ?? null)) {
        return firstDifference(recorded[key], replayed[key], `${prefix}.${key}`);
      }
    }
  }
  return `${prefix}: recorded ${JSON.stringify(recorded)?.slice(0, 300)} replayed ${JSON.stringify(replayed)?.slice(0, 300)}`;
}

export async function runJob(store: Store, name: string): Promise<[string, string, string]> {
  const api = await apiPromise;
  const job = store.job(name);
  const replayHost = new ReplayHost(store, job);
  setHost(replayHost);
  const collected: Collected = { next_warnings: [], api_calls: [], filter_input_differs: [] };
  let outputs: any; // any: JSON
  try {
    if (job.kind === 'main') outputs = replayMain(api, job, replayHost);
    else if (job.kind === 'compile_program') outputs = replayProgram(api, store, job, collected);
    else outputs = replayUnit(api, store, job, collected);
  } catch (e) {
    if (e instanceof Miss) return [name, 'miss', e.message];
    return [name, 'crash', e instanceof Error ? `${e.name}: ${e.message}\n${e.stack?.split('\n').slice(1, 4).join('\n')}` : String(e)];
  }
  outputs.stderr ??= replayHost.stderr;
  const recorded = normalise(comparable(job, job.outputs, { next_warnings: job.next_warnings, api_calls: job.api_calls }));
  const replayed = normalise(comparable(job, outputs, collected));
  if (collected.filter_input_differs.length) return [name, 'differs', `filter input ${collected.filter_input_differs[0]}`];
  if (JSON.stringify(recorded) !== JSON.stringify(replayed)) {
    return [name, 'differs', firstDifference(recorded, replayed)];
  }
  return [name, 'same', ''];
}

const apiPromise = loadApi();

// --------------------------------------------------------------------- CLI

async function main(argv: string[]): Promise<number> {
  const args = { store: '', jobs: navigator.hardwareConcurrency || 8, kind: '', show: 10, job: '', shard: '' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '-j') args.jobs = Number(argv[++i]);
    else if (a === '--kind') args.kind = argv[++i]!;
    else if (a === '--show') args.show = Number(argv[++i]);
    else if (a === '--job') args.job = argv[++i]!;
    else if (a === '--shard') args.shard = argv[++i]!;
    else args.store = a;
  }
  const store = new Store(args.store);
  let names = args.job ? [args.job] : store.names();
  if (args.kind) names = names.filter((n) => store.job(n).kind === args.kind);
  if (args.shard) {
    // A worker: replay every n-th job and print one JSON line per job.
    const [i, n] = args.shard.split('/').map(Number) as [number, number];
    for (let k = i; k < names.length; k += n) {
      process.stdout.write(JSON.stringify(await runJob(store, names[k]!)) + '\n');
    }
    return 0;
  }
  const counts: Record<string, number> = { same: 0, differs: 0, miss: 0, crash: 0 };
  let shown = 0;
  const report = ([name, verdict, detail]: [string, string, string]) => {
    counts[verdict] = (counts[verdict] ?? 0) + 1;
    if (verdict !== 'same' && shown < args.show) {
      shown++;
      console.log(`${verdict}: ${name}: ${detail}`);
    }
  };
  if (names.length <= 50 || args.jobs <= 1) {
    for (const name of names) report(await runJob(store, name));
  } else {
    const workers = Array.from({ length: args.jobs }, (_, i) =>
      Bun.spawn([process.execPath, import.meta.path, args.store, '--shard', `${i}/${args.jobs}`, ...(args.kind ? ['--kind', args.kind] : [])], {
        stdout: 'pipe',
        stderr: 'inherit',
      }),
    );
    await Promise.all(
      workers.map(async (worker) => {
        const text = await new Response(worker.stdout).text();
        for (const line of text.split('\n')) if (line) report(JSON.parse(line));
      }),
    );
  }
  console.log(JSON.stringify({ jobs: names.length, ...counts }));
  return counts.same === names.length ? 0 : 1;
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
