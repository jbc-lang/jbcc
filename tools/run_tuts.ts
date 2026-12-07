/**
 * Build and run T24 R19's unit tests (*.tut) with their targets (TUT.md).
 *
 * Each test is linked with the routine it names in UTF.setTarget, both read
 * in place from the corpus with the R19 scan's settings (R19-CORPUS.md), then
 * built with cc and run with a time limit. The JSON report gives each test
 * one state:
 *
 *   no target     no UTF.setTarget with a literal name, directly or through
 *                 a variable assigned once
 *   target missing  no catalogued routine has the target's name
 *   rejected      jbcc rejected the test or the target
 *   unlinked      the program calls a routine that isn't linked (TUT.md step 4)
 *   not built     cc rejected the generated C
 *   passed, failed, unsupported, not run
 *                 the UTF runtime's verdict (the last "UTF:" line on stderr)
 *   error         the program stopped without a verdict, such as at a runtime
 *                 error
 *   crashed, timeout
 *
 * The corpus is proprietary: the report holds paths, states and diagnostics,
 * and belongs outside the repository.
 *
 * A port of tools/run_tuts.py, function for function, with the same flags
 * and report. What differs, because Python's machinery has no Bun twin:
 *
 * - The translated units cache on disk (--unit-cache) holds each unit's
 *   state as JSON (encode_state, which keeps shared references as pickle
 *   does) compressed with zlib, as `<key>.json.z`, and the routine objects
 *   and the runtime objects live under .cache/ts/: the Python tool's
 *   caches (.cache/tut-units, tut-objects, tut-runtime) are never written.
 * - ProcessPoolExecutor is a pool of worker processes (this script again,
 *   with JBCC_RUN_TUTS_WORKER set to the setup file) that take batches
 *   from the main process over stdin, one JSON line each. The main process
 *   reads the catalog once and writes what the workers need, Python's
 *   initializer arguments, to that file (write_setup).
 * - inspect.getsource(translate) is translate.toString().
 */

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import nodePath from 'node:path';
import { deflateSync, inflateSync } from 'node:zlib';
import { Database } from 'bun:sqlite';

import { Diagnostic, NumericConstant, Token, setHost, host, type Host } from '../src/core.ts';
import { PyPath } from './py_path.ts';
import { Rational, casefold, repr, rsplit, sorted, sliceList, strip, upper } from './py_compat.ts';
import { Compiler, RuntimeFeatures } from '../src/compiler/index.ts';
import { compileUnit, linkParts, unitDeclarations, SEPARATE_HOOKS, type LinkedParts } from '../src/linker.ts';
import { compatibleCallKinds } from '../src/render.ts';
import { CommonBlock, ForAssignments, Matrix } from '../src/matrix.ts';
import { ConditionalDirective } from '../src/lexer.ts';
import { nodeHost } from '../src/node-host.ts';
import * as check_corpus from './check_corpus.ts';
import * as runtime_object from './runtime_object.ts';
import {
  read_component_members,
  read_component_methods,
  read_component_properties,
  read_component_tables,
  type OwnedMember,
} from './t24_components.ts';

const ROOT = nodePath.resolve(import.meta.dir, '..');
const PROG = nodePath.basename(import.meta.path);
const WORKER = 'JBCC_RUN_TUTS_WORKER';

// python: TARGET_LITERAL = re.compile(rb"""UTF\.setTarget\(\s*(["'])([^"'\r\n]+)\1\s*\)""")
// Sources are bytes, held here as latin-1 strings (one character a byte);
// \s of a bytes pattern is [ \t\n\r\f\v].
const TARGET_LITERAL = /UTF\.setTarget\([ \t\n\r\f\v]*(["'])([^"'\r\n]+)\1[ \t\n\r\f\v]*\)/;
// python: TARGET_VARIABLE = re.compile(rb"UTF\.setTarget\(\s*([A-Za-z][\w.$]*)\s*\)")
const TARGET_VARIABLE = /UTF\.setTarget\([ \t\n\r\f\v]*([A-Za-z][A-Za-z0-9_.$]*)[ \t\n\r\f\v]*\)/;
// python: UNLINKED = re.compile(r"unknown (?:subroutine|function) '([^']+)'")
const UNLINKED = /unknown (?:subroutine|function) '([^']+)'/;
// python: VERDICT = re.compile(r"^UTF: (passed|failed|unsupported|not run)\b ?(.*)$")
// Matched against one line of splitlines(), which holds no line break;
// \b after a word is "not before a Unicode word character".
const VERDICT = /^UTF: (passed|failed|unsupported|not run)(?![\p{L}\p{N}_]) ?(.*)$/u;
const STATES = [
  'no target',
  'target missing',
  'rejected',
  'unlinked',
  'not built',
  'passed',
  'failed',
  'unsupported',
  'not run',
  'error',
  'crashed',
  'timeout',
] as const;

type Result = [string, string, string | null, string];

/** bytes as a latin-1 string: one character a byte, as bytes patterns see it. */
function latin1(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1');
}

/** re.escape for a bytes pattern's literal. */
function escape(text: string): string {
  return text.replace(/[^A-Za-z0-9_]/g, (c) => (c === '\0' ? '\\0' : '\\' + c));
}

/** The routine a test names in UTF.setTarget: a literal, or a variable
 * assigned a literal exactly once. */
export function test_target(source: string): string | null {
  const literal = TARGET_LITERAL.exec(source);
  if (literal) {
    return strip(literal[2]!);
  }
  const variable = TARGET_VARIABLE.exec(source);
  if (!variable) {
    return null;
  }
  const name = escape(variable[1]!);
  // python: rb"^[ \t]*" + name + rb"""[ \t]*=[ \t]*(["'])([^"'\r\n]+)\1[ \t\r]*(?:;|$)""", re.M
  // ^ and $ of re.M are only at a \n (JavaScript's also take \r).
  const assignment = new RegExp(
    String.raw`(?<![^\n])[ \t]*` + name + String.raw`[ \t]*=[ \t]*(["'])([^"'\r\n]+)\1[ \t\r]*(?:;|(?=\n)|(?![\s\S]))`,
    'g',
  );
  const values = new Set<string>();
  for (const match of source.matchAll(assignment)) {
    values.add(match[2]!);
  }
  return values.size === 1 ? strip([...values][0]!) : null;
}

/** (target name -> corpus path, target alias -> routine name,
 * component method as calls name it -> routine name). A target is a
 * routine, or an R19 component method such as AA.Account.AccountMaintain,
 * which the component's definition maps to the routine that implements
 * it (AA.ACCOUNT.MAINTAIN); a stub may name either. */
export function read_targets(
  catalogue: string,
  extract: string,
  extract_root: string,
): [Map<string, string>, Map<string, string>, Map<string, string>] {
  const db = new Database(catalogue, { readonly: true });
  let rows: [string, string][];
  let methods: [string, string, string][];
  try {
    rows = db
      .query(
        "SELECT routine_name, rel FROM file_path WHERE extract = ? AND kind = 'jbc_source'" +
          ' AND routine_name IS NOT NULL ORDER BY rel',
      )
      .values(extract) as [string, string][];
    methods = db
      .query(
        'SELECT f.component_name, m.name, m.jbc FROM method m JOIN file_path f ON f.id = m.file_id' +
          ' WHERE f.extract = ? AND m.jbc IS NOT NULL ORDER BY f.rel',
      )
      .values(extract) as [string, string, string][];
  } finally {
    db.close();
  }
  const targets = new Map<string, string>();
  for (const [name, rel] of rows) {
    if (!targets.has(name)) targets.set(name, rel);
  }
  // The catalog leaves out `module method`; the definitions have them.
  const known = new Set(methods.map(([component, method]) => `${component}\0${method}`));
  for (const [qualified, routine] of read_component_methods(catalogue, extract_root)) {
    const [component, method] = rsplit(qualified, '.', 1) as [string, string];
    if (!known.has(`${component}\0${method}`)) {
      methods.push([component, method, routine]);
    }
  }
  const routines = new Map<string, string>();
  for (const [component, method, routine] of methods) {
    routines.set(casefold(`${component}.${method}`), routine);
  }
  const aliases = new Map<string, string>();
  for (const [component, method, routine] of methods) {
    const alias = `${component}.${method}`;
    if (targets.has(routine) && !targets.has(alias)) {
      if (!aliases.has(alias)) aliases.set(alias, routine);
      if (!targets.has(alias)) targets.set(alias, targets.get(routine)!);
    }
  }
  return [targets, aliases, routines];
}

/** A property accessor's binding: (operation, insert, variable, rank). */
type Binding = readonly [string, string, string, number];

// Set in each worker by initialize_worker.
let properties = new Map<string, Binding>();
let tables = new Map<string, string>();
let methods = new Map<string, string>();
let targets_by_name = new Map<string, string>();
const unit_cache = new Map<string, Compiler | Diagnostic>();
const CACHE_SIZE = 3000;
let synthesized: string | null = null;
let disk_cache: [string, string] | null = null; // (directory, version) of the translated units on disk
let insert_files = new Map<string, string>(); // FILE.CONTROL by filecontrol, from the I_F inserts
let runtime_objects: runtime_object.RuntimeObjects | null = null;
let unit_objects: string | null = null; // the directory of the routines' objects (routine_objects)
// The include index, until translate first needs it (lazy_shared).
let include_index_loader: (() => check_corpus.IncludeIndex) | null = null;
const C_FLAGS = ['-std=c99', '-w'];
// A test's body is one C function, with a slot for each temporary, and
// each GOSUB enters it again: large tests need more than the default 8 MB
// stack. macOS sets the main thread's stack when linking, Linux by rlimit.
const STACK = process.platform === 'darwin' ? ['-Wl,-stack_size,0x20000000'] : [];

/** The command that runs program with a 512 MB stack where the limit
 * allows it (Python's preexec_fn setrlimit; failures are ignored). */
function larger_stack(program: string): string[] {
  return ['/bin/sh', '-c', 'ulimit -s 524288 2>/dev/null; exec "$0"', program];
}

export function initialize_worker(
  include_index: check_corpus.IncludeIndex | (() => check_corpus.IncludeIndex),
  members: Parameters<typeof check_corpus.initialize_worker>[1],
  accessors: Map<string, Binding>,
  table_files: Map<string, string>,
  method_routines: Map<string, string>,
  routine_paths: Map<string, string>,
  unit_cache_setting: [string, string] | null,
  runtime_directory: string | null,
  files_by_name: Map<string, string>,
  objects_directory: string | null = null,
): void {
  unit_objects = objects_directory;
  insert_files = files_by_name;
  if (typeof include_index === 'function') {
    include_index_loader = include_index;
    check_corpus.initialize_worker(null, members);
  } else {
    check_corpus.initialize_worker(include_index, members);
  }
  [properties, tables, methods] = [accessors, table_files, method_routines];
  targets_by_name = routine_paths;
  disk_cache = unit_cache_setting;
  if (runtime_directory) {
    runtime_objects = new runtime_object.RuntimeObjects(runtime_directory, C_FLAGS);
  }
  if (disk_cache) {
    // Shared by the workers and kept between runs, so that a
    // synthesized unit keeps its path, its index and its cached C.
    synthesized = nodePath.join(disk_cache[0], 'synthesized');
    mkdirSync(synthesized, { recursive: true });
  } else {
    synthesized = mkdtempSync(nodePath.join(os.tmpdir(), 'tut-units-'));
  }
}

/** Every .ts file under directory, sorted. */
function typescript_files(directory: string): string[] {
  return readdirSync(directory)
    .filter((name) => name.endsWith('.ts'))
    .sort()
    .map((name) => nodePath.join(directory, name));
}

// What a translated unit depends on besides its own source: jbcc and these
// tools. The cache key adds the settings and the source's bytes.
const CACHE_SOURCES = [
  ...typescript_files(nodePath.join(ROOT, 'src')),
  ...typescript_files(nodePath.join(ROOT, 'src/compiler')),
  nodePath.join(import.meta.dir, 'check_corpus.ts'),
  nodePath.join(import.meta.dir, 't24_components.ts'),
  nodePath.join(import.meta.dir, 'py_path.ts'),
];

/** The key of the run's translated units: jbcc's compiler, the corpus
 * tools translation uses, and this file's translate and unit_index, so
 * that other edits to this file keep the cache. (Here also encode_state
 * and decode_state, the cache's format.) */
export function cache_version(settings: unknown): string {
  const digest = new Blake2b(16).update(Buffer.from(JSON.stringify(settings)));
  for (const path of CACHE_SOURCES) {
    digest.update(readFileSync(path));
  }
  for (const fn of [translate, unit_index, encode_state, decode_state]) {
    digest.update(Buffer.from(fn.toString()));
  }
  return digest.hexdigest();
}

/** A unit's index from its path, so that a cached unit's C names stay
 * distinct from every other unit's it links with (compile_unit). */
export function unit_index(path: string): number {
  const digest = new Blake2b(6).update(Buffer.from(path, 'utf8')).digest();
  let value = 0;
  for (const byte of digest) value = value * 256 + byte;
  return value;
}

function disk_entry(path: string): string {
  const [directory, version] = disk_cache!;
  const digest = new Blake2b(20).update(Buffer.from(version + path + '\0', 'utf8'));
  digest.update(readFileSync(path));
  const key = digest.hexdigest();
  return nodePath.join(directory, key.slice(0, 2), `${key}.json.z`);
}

/** The unit, or the Diagnostic, cached at entry; null when there is none. */
function load_unit(entry: string): Compiler | Diagnostic | null {
  let kind: string;
  let state: unknown;
  try {
    [kind, state] = decode_state(JSON.parse(inflateSync(readFileSync(entry)).toString('utf8'))) as [string, unknown];
  } catch {
    return null;
  }
  if (kind === 'diagnostic') {
    return new Diagnostic(state as string);
  }
  const unit = Object.create(Compiler.prototype) as Compiler;
  Object.assign(unit, state as object);
  unit.componentMembers = check_corpus.worker_component_members as Compiler['componentMembers'];
  unit.nextWarning = (_message: string) => {};
  return unit;
}

function store_unit(entry: string, kind: string, state: unknown): void {
  mkdirSync(nodePath.dirname(entry), { recursive: true });
  const temporary = `${entry}.${process.pid}.tmp`;
  writeFileSync(temporary, deflateSync(Buffer.from(JSON.stringify(encode_state([kind, state])), 'utf8'), { level: 1 }));
  renameSync(temporary, entry);
}

/** A compiled unit, from the worker's cache or the cache on disk when
 * one has it. A Diagnostic is cached as well, and raised again. */
function compile_cached(path: string, root: string, directories: string[], { cache = true } = {}): Compiler {
  let unit: Compiler | Diagnostic | null;
  if (cache && unit_cache.has(path)) {
    unit = unit_cache.get(path)!;
    unit_cache.delete(path);
    unit_cache.set(path, unit);
  } else {
    const entry = disk_cache ? disk_entry(path) : null;
    unit = entry ? load_unit(entry) : null;
    if (unit === null) {
      if (include_index_loader) {
        check_corpus.initialize_worker(include_index_loader(), check_corpus.worker_component_members);
        include_index_loader = null;
      }
      unit = translate(path, root, directories);
      if (entry) {
        if (unit instanceof Diagnostic) {
          store_unit(entry, 'diagnostic', unit.message);
        } else {
          // The members and the warning callback are the worker's, not the unit's.
          const { componentMembers, nextWarning, ...state } = unit;
          void componentMembers;
          void nextWarning;
          store_unit(entry, 'unit', state);
        }
      }
    }
    if (cache) {
      unit_cache.set(path, unit);
      if (unit_cache.size > CACHE_SIZE) {
        unit_cache.delete(unit_cache.keys().next().value!);
      }
    }
  }
  if (unit instanceof Diagnostic) {
    throw unit;
  }
  return unit;
}

/** The unit for path, or the Diagnostic that rejects it. */
function translate(path: string, root: string, directories: string[]): Compiler | Diagnostic {
  const resolver = check_corpus.worker_include_index;
  const lookups: check_corpus.Lookup[] = [];
  try {
    return compileUnit(path, directories, unit_index(path), {
      sourceEncoding: 'bytes',
      deferUnassignedReads: true,
      sourceFilter: (source_path: string, source: string) =>
        check_corpus.fix_t24_source(new PyPath(source_path), source, { root: new PyPath(root), fixes: [] }),
      includeResolver: resolver
        ? (source: string, name: string, directories: readonly string[], opening: Token) => {
            const found = resolver.resolve(
              new PyPath(source),
              name,
              directories.map((d) => new PyPath(d)),
              opening,
              lookups,
            );
            return found === null ? null : String(found);
          }
        : null,
      builtinIncludes: false,
      componentMembers: check_corpus.worker_component_members,
      stubVoidResults: true,
      relaxAccess: true,
      nextWarning: (_message: string) => {},
      stubCFunctions: true,
      tafjLiterals: true,
      tafjSyntax: true,
    });
  } catch (error) {
    if (error instanceof Diagnostic) return error;
    throw error;
  }
}

/** jBC for a component property accessor, such as
 * EB.SystemTables.setRNew(field, value) over R.NEW in I_COMMON. */
export function accessor_source(name: string, binding: Binding): string {
  const [operation, insert, variable, rank] = binding;
  const indices = Array.from({ length: rank }, (_, i) => `I${i + 1}`);
  const element = rank ? `${variable}(${indices.join(', ')})` : variable;
  let header: string;
  let body: string;
  if (operation === 'get') {
    [header, body] = [`FUNCTION ${name}(${indices.join(', ')})`, `RETURN ${element}`];
  } else if (operation === 'set') {
    header = `SUBROUTINE ${name}(${[...indices, 'VALUE'].join(', ')})`;
    body = `${element} = VALUE`;
  } else if (operation === 'clear') {
    header = `SUBROUTINE ${name}()`;
    body = rank ? `MAT ${variable} = ''` : `${variable} = ''`;
  } else if (operation === 'getDynArrayFrom') {
    header = `FUNCTION ${name}()`;
    body = `MATBUILD RESULT FROM ${variable}\nRETURN RESULT`;
  } else {
    header = `SUBROUTINE ${name}(VALUE)`;
    body = `MATPARSE ${variable} FROM VALUE`;
  }
  const tail = header.startsWith('FUNCTION') ? '' : '\nRETURN';
  // I_COMMON and I_EQUATE first, as T24 routines include them: other
  // inserts size their COMMON matrices with I_COMMON's EQU C$SYSDIM.
  const inserts = [...new Set(['I_COMMON', 'I_EQUATE', insert])].map((name) => `$INSERT ${name}\n`).join('');
  return `${header}\n${inserts}${body}${tail}\nEND\n`;
}

function synthesized_path(name: string, source: string): string {
  const path = nodePath.join(synthesized!, Buffer.from(name, 'utf8').toString('hex') + '.b');
  // The directory outlives runs: a source the tools now generate
  // differently replaces the old one.
  let current: string | null;
  try {
    current = new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(path));
  } catch {
    current = null;
  }
  if (current !== source) {
    const temporary = `${path}.${process.pid}.tmp`;
    writeFileSync(temporary, source, 'utf8');
    renameSync(temporary, path);
  }
  return path;
}

// addStubCommonChange(STUB, "Name", value) names an EB.SystemTables property.
// python: rb"""UTF\.addStubCommonChange\(\s*[^,()]+,\s*(["'])([\w.]+)\1"""
const COMMON_CHANGE = /UTF\.addStubCommonChange\([ \t\n\r\f\v]*[^,()]+,[ \t\n\r\f\v]*(["'])([A-Za-z0-9_.]+)\1/g;
// python: rb"""UTF\.addStubProperty(Change|Condition)\(\s*[^,()]+,\s*(["'])([\w.]+)\2\s*,\s*(["'])(\w+)\4"""
const PROPERTY_CHANGE =
  /UTF\.addStubProperty(Change|Condition)\([ \t\n\r\f\v]*[^,()]+,[ \t\n\r\f\v]*(["'])([A-Za-z0-9_.]+)\2[ \t\n\r\f\v]*,[ \t\n\r\f\v]*(["'])([A-Za-z0-9_]+)\4/g;

// Component table operations the UTF runtime answers from the records.
const TABLE_OPERATIONS = new Set(['read', 'cacheread', 'readnau', 'readhis', 'readu', 'write', 'delete']);

// Routines the UTF runtime answers from the test's records (utf_data_access).
const DATA_ROUTINES = new Set(['F.READ', 'F.READU', 'CACHE.READ', 'F.WRITE', 'F.DELETE', 'OPF', 'F.RELEASE']);
// python: rb"""UTF\.add(?:EasyQA)?Stub\(\s*(["'])([^"']+)\1""", re.I
const STUB_NAME = /UTF\.add(?:EasyQA)?Stub\([ \t\n\r\f\v]*(["'])([^"']+)\1/gi;
// python: rb"UTF\.add(?:EasyQA)?Stub\(", re.I
const ANY_STUB = /UTF\.add(?:EasyQA)?Stub\(/gi;

/** int(os.environ.get(name, default)) */
function env_int(name: string, fallback: string): number {
  const text = (process.env[name] ?? fallback).trim();
  if (!/^[-+]?[0-9]+(_[0-9]+)*$/.test(text)) throw new Error(`invalid literal for int() with base 10: '${text}'`);
  return Number(text.replaceAll('_', ''));
}

const REAL_DEPTH = env_int('JBCC_TUT_REAL_DEPTH', '3');
const REAL_LIMIT = env_int('JBCC_TUT_REAL_LIMIT', '300');

/** The routines the target, or the test itself, calls that the test
 * does not stub (as the test's CHARX(30)), linked
 * as themselves. UTF runs a routine the test does not stub, unless the
 * test calls ignoreMissingStubs (inferred: tests that stub only some of
 * their target's calls pass in R19). Only routines called by their own
 * name, and only one level: their calls go to the stubs. */
function real_routines(
  test: string,
  callers: Compiler[],
  root: string,
  directories: string[],
  exclude: Set<string>,
): Compiler[] {
  const source = latin1(readFileSync(test));
  if (/UTF\.ignoreMissingStubs/i.test(source)) {
    return [];
  }
  const named = [...source.matchAll(STUB_NAME)];
  if (named.length !== [...source.matchAll(ANY_STUB)].length) {
    return []; // a stub named by a variable: its routine is unknown
  }
  const stubbed = new Set(named.map((match) => casefold(match[2]!)));
  // A stub named as a component method also stands for its routine.
  for (const name of [...stubbed]) {
    if (methods.has(name)) stubbed.add(casefold(methods.get(name)!));
  }
  let units: Compiler[] = [];
  for (let i = 0; i < REAL_DEPTH; i++) {
    const added = real_callees(callers, stubbed, root, directories, exclude);
    units = [...units, ...added];
    callers = added;
    if (!added.length || units.length > REAL_LIMIT) {
      break;
    }
  }
  // Past the depth or the limit, a routine that calls nothing, such as
  // AA.Framework.OptionSelected's OPTION.SELECTED, still runs itself.
  units = [...units, ...real_callees(callers, stubbed, root, directories, exclude, true)];
  return units;
}

function real_callees(
  callers: Compiler[],
  stubbed: Set<string>,
  root: string,
  directories: string[],
  exclude: Set<string>,
  leaves = false,
): Compiler[] {
  const units: Compiler[] = [];
  for (const caller of callers) {
    for (const [call, kinds, is_function] of caller.calls) {
      const name = call.word;
      // A component method runs the routine its definition names.
      const routine = targets_by_name.has(name) ? name : (methods.get(casefold(name)) ?? '');
      if (
        exclude.has(name) ||
        stubbed.has(casefold(name)) ||
        stubbed.has(casefold(routine)) ||
        DATA_ROUTINES.has(upper(routine)) ||
        // TF.List's routines are placeholders: the runtime implements it.
        upper(routine).startsWith('TF.LIST.') ||
        exclude.has(routine) ||
        !targets_by_name.has(routine)
      ) {
        continue;
      }
      let unit: Compiler;
      try {
        unit = compile_cached(String(new PyPath(root, targets_by_name.get(routine)!)), root, directories);
      } catch {
        continue;
      }
      const formals = unit.routine !== null ? [...unit.formals.values()] : [];
      if (
        unit.routine === null ||
        unit.routine.word !== routine ||
        unit.isFunction !== is_function ||
        !compatibleCallKinds(kinds, formals) ||
        // TF.LIST.INSERT.ELEMENT only calls TF.List.insert, the method
        // that names it: the runtime implements such a method itself.
        (routine !== name && unit.calls.some(([c]) => c.word === name)) ||
        (leaves && unit.calls.length)
      ) {
        continue;
      }
      let wrapper: Compiler | null = null;
      if (routine !== name) {
        const source = method_wrapper(name, routine, formals, is_function);
        try {
          wrapper = compile_cached(synthesized_path(name, source), root, directories);
        } catch {
          continue; // stays a stub
        }
      }
      exclude.add(name);
      exclude.add(routine);
      units.push(unit);
      if (wrapper) {
        units.push(wrapper);
      }
    }
  }
  return units;
}

/** jBC for a component method that runs its routine, as
 * AA.Framework.GetSystemDate runs AA.GET.SYSTEM.DATE. */
export function method_wrapper(
  name: string,
  routine: string,
  formals: readonly boolean[],
  is_function: boolean,
): string {
  const parameters = formals.map((matrix, i) => (matrix ? 'MAT ' : '') + `P${i + 1}`).join(', ');
  if (is_function) {
    return (
      `FUNCTION ${name}(${parameters})\nDEFFUN ${routine}(${parameters})\n` + `RETURN ${routine}(${parameters})\nEND\n`
    );
  }
  return `SUBROUTINE ${name}(${parameters})\nCALL ${routine}(${parameters})\nRETURN\nEND\n`;
}

/** The test, its target and the component property accessors they
 * use, as synthesized units, and how many routines the test does not
 * stub run as themselves; every other routine they call is a stub that
 * the UTF runtime answers (TUT.md). */
function link_units(
  test: string,
  target: string,
  root: string,
  directories: string[],
  real = true,
): [Compiler[], number] {
  const units = [compile_cached(test, root, directories, { cache: false }), compile_cached(target, root, directories)];
  let real_count = 0;
  if (real && units[1]!.routine !== null) {
    const added = real_routines(test, units.slice(0, 2), root, directories, new Set([units[1]!.routine.word]));
    units.push(...added);
    real_count = added.length;
  }
  const accessors = new Set<string>();
  for (const unit of units) for (const [call] of unit.calls) accessors.add(call.word);
  const source = latin1(readFileSync(test));
  // A change or condition on a matrix-backed property, such as RNew, sets
  // or reads it whole (setDynArrayToRNew, getDynArrayFromRNew).
  for (const match of source.matchAll(PROPERTY_CHANGE)) {
    const [component, name] = [match[3]!, match[5]!];
    const operations = match[1] === 'Change' ? ['set', 'setDynArrayTo'] : ['get', 'getDynArrayFrom'];
    for (const operation of operations) accessors.add(casefold(`${component}.${operation}${name}`));
  }
  for (const match of source.matchAll(COMMON_CHANGE)) {
    const name = match[2]!.replaceAll('.', '');
    for (const operation of ['set', 'setDynArrayTo']) accessors.add(casefold(`EB.SystemTables.${operation}${name}`));
  }
  for (const name of sorted(accessors)) {
    if (properties.has(name)) {
      const path = synthesized_path(name, accessor_source(name, properties.get(name)!));
      units.push(compile_cached(path, root, directories));
    }
  }
  return [units, real_count];
}

/** str.splitlines() */
function splitlines(text: string): string[] {
  const lines = text.split(/\r\n|[\n\r\x0b\x0c\x1c\x1d\x1e\x85\u2028\u2029]/);
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

function first_line(text: string): string {
  return splitlines(text).find((line) => strip(line) !== '') ?? '';
}

function last_line(text: string): string {
  return (
    splitlines(text)
      .reverse()
      .find((line) => strip(line) !== '') ?? ''
  );
}

/** [source, libraries, links real routines, parts]: source gives the
 * whole C text, which holds the runtime, only when it is needed. */
type Built = [() => string, string[], boolean, LinkedParts];

// A program of this many units or more leaves enough garbage, loading
// the units and rendering them, that build collects it before the next
// step instead of letting the worker grow by hundreds of MB: some tests
// link several hundred units. A collection takes tens of milliseconds.
const COLLECT_UNITS = 50;

/** The C program and libraries for a test with its target. */
function build(
  path: string,
  target_path: string,
  root: string,
  directories: string[],
  aliases: Map<string, string>,
  real: boolean,
): Built {
  const [units, real_count] = link_units(path, target_path, root, directories, real);
  const collect = units.length >= COLLECT_UNITS;
  if (collect) Bun.gc(true);
  const called = new Set<string>();
  for (const unit of units) for (const [call] of unit.calls) called.add(call.word);
  const used = new Set([...called].map((name) => rsplit(name, '.', 1)[0]!));
  // A component's table<Name> read names the table by its member.
  for (const name of called) {
    if (!name.includes('.')) continue;
    const [component, member] = rsplit(name, '.', 1) as [string, string];
    if (member.startsWith('table') && member.length > 5) used.add(`${component}.${member.slice(5)}`);
  }
  const bound = new Map<string, string>();
  for (const table of used) if (tables.has(table)) bound.set(table, tables.get(table)!);
  // A table the definitions don't declare, as EB.SystemTables's
  // FileControl, is the T24 file whose I_F insert its name spells:
  // FILE.CONTROL (I_F.FILE.CONTROL).
  for (const name of called) {
    const parts = casefold(name).split('.');
    if (parts.length >= 4 && TABLE_OPERATIONS.has(parts[parts.length - 1]!)) {
      const table = parts.slice(0, -1).join('.');
      if (!tables.has(table) && insert_files.has(parts[parts.length - 2]!)) {
        if (!bound.has(table)) bound.set(table, insert_files.get(parts[parts.length - 2]!)!);
      }
    }
  }
  const utf_routines = new Map<string, string>();
  for (const name of called) if (methods.has(name)) utf_routines.set(name, methods.get(name)!);
  const parts = linkParts(units, [], [], [], {
    utfAliases: aliases,
    stubMissing: true,
    utfTables: bound,
    utfRoutines: utf_routines,
  });
  if (collect) Bun.gc(true);
  const source = () =>
    [
      parts.features,
      parts.runtime,
      ...parts.prototypes,
      ...parts.rendered.map(([, text]) => text),
      ...parts.stubs,
    ].join('\n');
  return [source, parts.libraries, real_count > 0, parts];
}

/** The C after the runtime in the whole text: [...prototypes,
 * ...rendered, ...stubs] joined by newlines (link_parts always gives
 * prototypes). */
function program_text(parts: LinkedParts): string {
  return [...parts.prototypes, ...parts.rendered.map(([, text]) => text), ...parts.stubs].join('\n');
}

/** The cc inputs for a generated program written in work: only the
 * program's own part, with the runtime precompiled once, when it can be.
 * Given the program's parts, its routines are objects compiled once and
 * kept in unit_objects (routine_objects). */
function program_inputs(source: () => string, work: string, linked: LinkedParts): string[] {
  // runtime_objects.split(Buffer.from(source(), 'utf8')), from the parts.
  const parts = runtime_objects
    ? runtime_objects.split_joined(
        linked.features,
        linked.runtime,
        () => program_text(linked),
        (text) => Buffer.from(text, 'utf8'),
      )
    : null;
  const built = parts ? runtime_objects!.for_features(parts[0]) : null;
  const c_file = nodePath.join(work, 'test.c');
  if (built === null) {
    writeFileSync(c_file, Buffer.from(source(), 'utf8'));
    return [c_file];
  }
  const [directory, runtime_hooks] = built;
  const objects = unit_objects ? routine_objects(linked, directory) : null;
  if (objects === null) {
    writeFileSync(c_file, runtime_object.thin_program(parts![1](), runtime_hooks));
    return [...runtime_object.include_flags(directory), c_file, nodePath.join(directory, runtime_object.OBJECT)];
  }
  const separate = new Set(objects.map(([unit]) => unit));
  const program = [
    ...linked.prototypes,
    ...linked.rendered.filter(([unit]) => !separate.has(unit)).map(([, text]) => text),
    ...linked.stubs,
  ].join('\n');
  const hooks = new Set([...runtime_hooks, ...SEPARATE_HOOKS]);
  writeFileSync(c_file, runtime_object.thin_program(Buffer.from(program, 'utf8'), hooks));
  return [
    ...runtime_object.include_flags(directory),
    c_file,
    ...objects.map(([, o]) => o),
    nodePath.join(directory, runtime_object.OBJECT),
  ];
}

/** [(unit, object)] for each routine of a linked program, compiled
 * apart from the program with the runtime's header in directory, or
 * None when one can't be. An object is kept by its C source's digest,
 * so that every program with the same routine, as the tests of one
 * module link, reuses it within a run and across runs. The routines a
 * program lacks compile in one cc run, with the header precompiled. */
function routine_objects(linked: LinkedParts, directory: string): [Compiler, string][] | null {
  const header = readFileSync(nodePath.join(directory, runtime_object.HEADER));
  const objects: [Compiler, string][] = [];
  const missing = new Map<string, [Buffer, string]>();
  for (const [unit, text] of linked.rendered) {
    if (!unit.routine) {
      continue;
    }
    const declarations = unitDeclarations(unit, linked);
    if (declarations === null) {
      return null;
    }
    // The digest of header, NUL, source and the flags, where source is
    // declarations, a newline and text in UTF-8, fed in parts: a routine's
    // object usually exists, and then its source is never built.
    const digest = new Blake2b(20).update(header).update(Buffer.from('\0'));
    const hex = digest
      .update_text(declarations + '\n')
      .update_text(text)
      .update(Buffer.from(repr(C_FLAGS)))
      .hexdigest();
    const target = nodePath.join(unit_objects!, hex.slice(0, 2), `${hex}.o`);
    if (!existsSync(target)) {
      missing.set(hex, [Buffer.from(declarations + '\n' + text, 'utf8'), target]);
    }
    objects.push([unit, target]);
  }
  if (missing.size) {
    // The header, precompiled when runtime_object could (its PCH).
    const pch = nodePath.join(directory, runtime_object.PCH);
    const prefix = [
      '-I',
      runtime_object.SOURCE_DIRECTORY,
      ...(runtime_object.usable_pch(directory)
        ? ['-include-pch', pch]
        : ['-include', nodePath.join(directory, runtime_object.HEADER)]),
    ];
    mkdirSync(unit_objects!, { recursive: true });
    const work = mkdtempSync(nodePath.join(unit_objects!, 'build-'));
    try {
      for (const [digest, [source]] of missing) {
        writeFileSync(nodePath.join(work, `${digest}.c`), source);
      }
      const compiled = Bun.spawnSync(
        ['cc', ...C_FLAGS, ...prefix, '-c', ...[...missing.keys()].map((digest) => `${digest}.c`)],
        { cwd: work, stdout: 'pipe', stderr: 'pipe' },
      );
      if (compiled.exitCode !== 0) {
        return null;
      }
      for (const [digest, [, target]] of missing) {
        mkdirSync(nodePath.dirname(target), { recursive: true });
        renameSync(nodePath.join(work, `${digest}.o`), target);
      }
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }
  return objects;
}

type Completed = { returncode: number; stderr: string };

/** subprocess.run(command, capture_output=True, text=True) */
function run_text(command: string[]): Completed {
  const ran = Bun.spawnSync(command, { stdout: 'pipe', stderr: 'pipe' });
  const stderr = new TextDecoder('utf-8').decode(ran.stderr).replace(/\r\n?/g, '\n');
  return { returncode: returncode(ran), stderr };
}

/** A finished process's returncode: negative for a signal, as Python's. */
function returncode(ran: { exitCode: number | null; signalCode?: string | null }): number {
  if (ran.exitCode !== null) return ran.exitCode;
  const signal = ran.signalCode ? os.constants.signals[ran.signalCode as keyof typeof os.constants.signals] : undefined;
  return signal !== undefined ? -signal : -1;
}

/** cc's run building the program, with the runtime and routines
 * precompiled when they can be; a program that fails that way is built
 * whole, so that the precompiled parts never decide a test's result. */
function build_program(built: Built, work: string, program: string): Completed {
  const [source, libraries, , linked] = built;
  const inputs = program_inputs(source, work, linked);
  let made = run_text(['cc', ...C_FLAGS, ...inputs, ...libraries, ...STACK, '-o', program]);
  if (made.returncode && inputs.length > 1) {
    const whole = nodePath.join(work, 'whole.c');
    writeFileSync(whole, source(), 'utf8');
    made = run_text(['cc', ...C_FLAGS, whole, ...libraries, ...STACK, '-o', program]);
  }
  return made;
}

/** Run fn with the compiler's stderr discarded (redirect_stderr). */
function quietly<T>(fn: () => T): T {
  const saved = host();
  const quiet: Host = Object.assign(Object.create(saved) as Host, { writeStderr(_text: string) {} });
  setHost(quiet);
  try {
    return fn();
  } finally {
    setHost(saved);
  }
}

/** Path(relative).with_suffix(".log").name */
function log_name(relative: string): string {
  return new PyPath(relative).stem + '.log';
}

type RunOptions = {
  root: string;
  directories: string[];
  targets: Map<string, string>;
  aliases: Map<string, string>;
  timeout: number;
  keep: string | null;
};

/** (relative path, state, target, detail) for one test. */
function run_test(relative: string, { root, directories, targets, aliases, timeout, keep }: RunOptions): Result {
  const path = String(new PyPath(root, relative));
  const target = test_target(latin1(readFileSync(path)));
  if (target === null) {
    return [relative, 'no target', null, ''];
  }
  let target_path = targets.get(target);
  if (target_path === undefined) {
    // A component method the exported definitions leave out: the test
    // is named after its routine, as AA.ACCOUNT.VALIDATE.BUNDLE.HIERARCHY_1
    // tests AA.Account.ValidateBundleHierarchy.
    const routine = new PyPath(path).stem.replace(/_\p{Nd}+$/u, '');
    if (target.split('.').length - 1 < 2 || upper(target) === target || !targets.has(routine)) {
      return [relative, 'target missing', target, ''];
    }
    target_path = targets.get(routine)!;
    aliases = new Map([...aliases, [target, routine]]);
  }
  target_path = String(new PyPath(root, target_path));
  const prefix = root + nodePath.sep;

  let built: Built;
  try {
    // jbcc's warnings about the corpus sources are not the test's result.
    built = quietly(() => {
      let attempt: Built | null;
      try {
        attempt = build(path, target_path, root, directories, aliases, true);
      } catch (error) {
        if (!(error instanceof Diagnostic)) throw error;
        // A routine the test does not stub may not link with the
        // others (its COMMON layout, a name clash): stub it instead.
        attempt = null;
      }
      if (attempt === null) {
        attempt = build(path, target_path, root, directories, aliases, false);
      }
      return attempt;
    });
  } catch (error) {
    if (!(error instanceof Diagnostic)) throw error;
    const detail = first_line(error.message.replaceAll(prefix, ''));
    if (UNLINKED.test(detail) || detail.includes('disagree') || detail.includes('argument')) {
      return [relative, 'unlinked', target, detail];
    }
    return [relative, 'rejected', target, detail];
  }
  let ran: { returncode: number; stdout: Buffer; stderr: Buffer };
  const work = mkdtempSync(nodePath.join(os.tmpdir(), 'tut-'));
  try {
    const program = nodePath.join(work, 'test');
    let made = build_program(built, work, program);
    if (made.returncode && built[2]) {
      // The routines the test does not stub may not build with the
      // others: stub them instead.
      try {
        built = quietly(() => build(path, target_path, root, directories, aliases, false));
      } catch (error) {
        if (!(error instanceof Diagnostic)) throw error;
        return [relative, 'rejected', target, first_line(error.message.replaceAll(prefix, ''))];
      }
      made = build_program(built, work, program);
    }
    if (made.returncode) {
      return [relative, 'not built', target, first_line(made.stderr)];
    }
    const completed = Bun.spawnSync(STACK.length ? [program] : larger_stack(program), {
      cwd: work,
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
      timeout: timeout * 1000,
      killSignal: 'SIGKILL',
      // Printer output (PRINTER ON, PRINT) goes to the work directory.
      env: { ...process.env, JBCC_PRINT_DIR: work },
    });
    const stdout = Buffer.from(completed.stdout ?? new Uint8Array());
    const stderr = Buffer.from(completed.stderr ?? new Uint8Array());
    if (completed.exitedDueToTimeout) {
      const output = Buffer.concat([stdout, stderr]);
      if (keep) {
        writeFileSync(nodePath.join(keep, log_name(relative)), output);
      }
      return [relative, 'timeout', target, last_line(stderr.toString('latin1')).slice(0, 200)];
    }
    ran = { returncode: returncode(completed), stdout, stderr };
    if (keep) {
      writeFileSync(nodePath.join(keep, log_name(relative)), Buffer.concat([ran.stdout, ran.stderr]));
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  const stderr = ran.stderr.toString('latin1').replaceAll(prefix, '');
  if (ran.returncode < 0) {
    const name =
      Object.entries(os.constants.signals).find(([, n]) => n === -ran.returncode)?.[0] ?? String(ran.returncode);
    return [relative, 'crashed', target, name];
  }
  let verdict: RegExpExecArray | null = null;
  for (const line of splitlines(stderr).reverse()) {
    if (line.startsWith('UTF: ')) {
      verdict = VERDICT.exec(line);
      break;
    }
  }
  if (verdict) {
    return [relative, verdict[1]!, target, verdict[2]!];
  }
  return [relative, 'error', target, last_line(stderr)];
}

/** The tests in batches of one module directory (AA/AA_Framework), so
 * that a worker's tests share the routines they link, largest first to
 * balance the workers. */
export function batches(tests: readonly string[], size = 48): string[][] {
  const modules = new Map<string, string[]>();
  for (const relative of tests) {
    const key = new PyPath(relative).parts.slice(0, 2).join('\0');
    if (!modules.has(key)) modules.set(key, []);
    modules.get(key)!.push(relative);
  }
  const chunks: string[][] = [];
  for (const group of modules.values()) {
    for (let start = 0; start < group.length; start += size) {
      chunks.push(group.slice(start, start + size));
    }
  }
  return sorted(chunks, (chunk) => chunk.length, true);
}

function run_batch(run: (relative: string) => Result, batch: string[]): Result[] {
  return batch.map((relative) => run(relative));
}

// ------------------------------------------------------------- arguments

const USAGE = `usage: ${PROG} [-h] --t24-catalog T24_CATALOG [-I INCLUDES]
${' '.repeat(PROG.length + 8)}[--t24-domain-inserts T24_DOMAIN_INSERTS] [--list LIST]
${' '.repeat(PROG.length + 8)}[--limit LIMIT] [--timeout TIMEOUT] [--keep-logs KEEP_LOGS]
${' '.repeat(PROG.length + 8)}[-j J] -o OUTPUT [--unit-cache UNIT_CACHE]
${' '.repeat(PROG.length + 8)}[--no-unit-cache] [--no-runtime-object] [--no-unit-objects]
${' '.repeat(PROG.length + 8)}corpus [tests ...]
`;

const HELP = `${USAGE}
Build and run T24 R19's unit tests with their targets.

positional arguments:
  corpus                the R19 extract, such as ../t24-extract/201809-R19
  tests                 tests to run, relative to the corpus (default: all)

options:
  -h, --help            show this help message and exit
  --t24-catalog T24_CATALOG
                        the extract's catalog.sqlite
  -I INCLUDES           include directory
  --t24-domain-inserts T24_DOMAIN_INSERTS
                        generated domain inserts, as for the R19 scan
  --list LIST           a file of tests to run, one per line
  --limit LIMIT         run only the first N selected tests
  --timeout TIMEOUT     seconds per test run (default 10)
  --keep-logs KEEP_LOGS
                        write each run's output to this directory
  -j J                  parallel workers
  -o, --output OUTPUT   the JSON report
  --unit-cache UNIT_CACHE
                        where translated units are kept between tests and runs
                        (default .cache/ts/tut-units)
  --no-unit-cache       translate every unit afresh
  --no-runtime-object   compile the runtime into every test program
  --no-unit-objects     compile every routine into each test program
`;

/** The Python tool's caches are .cache/tut-*; this one's are .cache/ts/tut-*. */
const CACHE = nodePath.join(ROOT, '.cache/ts');

type Options = {
  corpus: string;
  tests: string[];
  t24_catalog: string;
  includes: string[];
  t24_domain_inserts: string | null;
  list: string | null;
  limit: number | null;
  timeout: number;
  timeout_float: boolean;
  keep_logs: string | null;
  j: number;
  output: string;
  unit_cache: string;
  no_unit_cache: boolean;
  no_runtime_object: boolean;
  no_unit_objects: boolean;
};

class UsageError {
  constructor(readonly message: string) {}
}

function parse_int(option: string, text: string): number {
  const trimmed = text.trim();
  if (!/^[-+]?[0-9]+(_[0-9]+)*$/.test(trimmed))
    throw new UsageError(`argument ${option}: invalid int value: '${text}'`);
  return Number(trimmed.replaceAll('_', ''));
}

function parse_float(option: string, text: string): number {
  const trimmed = text.trim().replaceAll('_', '');
  const special = /^([-+]?)(inf|infinity|nan)$/i.exec(trimmed);
  if (special) return special[2]!.toLowerCase() === 'nan' ? NaN : special[1] === '-' ? -Infinity : Infinity;
  if (!/^[-+]?([0-9]+\.?[0-9]*|\.[0-9]+)([eE][-+]?[0-9]+)?$/.test(trimmed)) {
    throw new UsageError(`argument ${option}: invalid float value: '${text}'`);
  }
  return Number(trimmed);
}

/** argparse over the flags of run_tuts.py, with its messages. */
function parse_args(argv: string[]): Options {
  const options: Options = {
    corpus: '',
    tests: [],
    t24_catalog: '',
    includes: [],
    t24_domain_inserts: null,
    list: null,
    limit: null,
    timeout: 10,
    timeout_float: false,
    keep_logs: null,
    j: os.availableParallelism(),
    output: '',
    unit_cache: nodePath.join(CACHE, 'tut-units'),
    no_unit_cache: false,
    no_runtime_object: false,
    no_unit_objects: false,
  };
  const valued: Record<string, string> = {
    '--t24-catalog': '--t24-catalog',
    '-I': '-I',
    '--t24-domain-inserts': '--t24-domain-inserts',
    '--list': '--list',
    '--limit': '--limit',
    '--timeout': '--timeout',
    '--keep-logs': '--keep-logs',
    '-j': '-j',
    '-o': '-o/--output',
    '--output': '-o/--output',
    '--unit-cache': '--unit-cache',
  };
  const flags = ['--no-unit-cache', '--no-runtime-object', '--no-unit-objects', '-h', '--help'];
  const long = [...Object.keys(valued), ...flags].filter((o) => o.startsWith('--'));
  const seen = new Set<string>();
  const extras: string[] = [];
  let positional: string[] = [];
  let corpus_done = false;
  let tests_done = false;
  const flush = () => {
    if (!positional.length) return;
    if (!corpus_done) {
      options.corpus = positional.shift()!;
      corpus_done = true;
    }
    if (!tests_done && positional.length) {
      options.tests = positional;
      tests_done = true;
      positional = [];
    }
    extras.push(...positional);
    positional = [];
  };
  const set = (option: string, value: string) => {
    seen.add(valued[option]!);
    switch (option) {
      case '--t24-catalog':
        options.t24_catalog = value;
        break;
      case '-I':
        options.includes.push(value);
        break;
      case '--t24-domain-inserts':
        options.t24_domain_inserts = value;
        break;
      case '--list':
        options.list = value;
        break;
      case '--limit':
        options.limit = parse_int(option, value);
        break;
      case '--timeout':
        options.timeout = parse_float(option, value);
        options.timeout_float = true;
        break;
      case '--keep-logs':
        options.keep_logs = value;
        break;
      case '-j':
        options.j = parse_int(option, value);
        break;
      case '-o':
      case '--output':
        options.output = value;
        break;
      case '--unit-cache':
        options.unit_cache = value;
        break;
    }
  };
  const is_option = (a: string) => a.startsWith('-') && a !== '-' && !/^-\d+$|^-\d*\.\d+$/.test(a);
  let only_positional = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (only_positional || !is_option(a)) {
      positional.push(a);
      continue;
    }
    if (a === '--') {
      only_positional = true;
      continue;
    }
    flush();
    let name = a;
    let attached: string | null = null;
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq >= 0) [name, attached] = [a.slice(0, eq), a.slice(eq + 1)];
      if (!(name in valued) && !flags.includes(name)) {
        const matches = long.filter((o) => o.startsWith(name));
        if (matches.length > 1) {
          throw new UsageError(`ambiguous option: ${name} could match ${matches.join(', ')}`);
        }
        if (matches.length === 0) {
          extras.push(a);
          continue;
        }
        name = matches[0]!;
      }
    } else if (a.length > 2) {
      [name, attached] = [a.slice(0, 2), a.slice(2)];
      if (!(name in valued)) {
        extras.push(a);
        continue;
      }
    } else if (!(name in valued) && !flags.includes(name)) {
      extras.push(a);
      continue;
    }
    if (name === '-h' || name === '--help') {
      process.stdout.write(HELP);
      process.exit(0);
    }
    if (flags.includes(name)) {
      if (attached !== null) throw new UsageError(`argument ${name}: ignored explicit argument '${attached}'`);
      if (name === '--no-unit-cache') options.no_unit_cache = true;
      if (name === '--no-runtime-object') options.no_runtime_object = true;
      if (name === '--no-unit-objects') options.no_unit_objects = true;
      continue;
    }
    let value = attached;
    if (value === null) {
      const next = argv[i + 1];
      if (next === undefined || (is_option(next) && !only_positional)) {
        throw new UsageError(`argument ${valued[name]}: expected one argument`);
      }
      value = next;
      i++;
    }
    set(name, value);
  }
  flush();
  const required = [
    ...(corpus_done ? [] : ['corpus']),
    ...(seen.has('--t24-catalog') ? [] : ['--t24-catalog']),
    ...(seen.has('-o/--output') ? [] : ['-o/--output']),
  ];
  if (required.length) throw new UsageError(`the following arguments are required: ${required.join(', ')}`);
  if (extras.length) throw new UsageError(`unrecognized arguments: ${extras.join(' ')}`);
  return options;
}

function usage_error(message: string): never {
  process.stderr.write(`${USAGE}${PROG}: error: ${message}\n`);
  process.exit(2);
}

/** Path.resolve() */
function resolve(path: string): string {
  return nodeHost.resolve(path);
}

/** Every file under directory whose name matches I_F.*, as rglob finds them. */
function rglob_insert_files(directory: string): string[] {
  const found: string[] = [];
  const walk = (dir: string) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = nodePath.join(dir, entry.name);
      if (entry.name.startsWith('I_F.')) found.push(full);
      if (entry.isDirectory()) walk(full);
    }
  };
  walk(directory);
  return found;
}

/** Everything main reads from the catalog and the corpus, which each
 * worker reads again rather than receiving it pickled. */
function read_setup(options: Options, root: string, with_kinds: boolean) {
  try {
    const catalogue = new PyPath(options.t24_catalog);
    const kinds = with_kinds ? check_corpus.read_file_kinds(catalogue, nodePath.basename(root)) : null;
    const include_index = new check_corpus.IncludeIndex(
      catalogue,
      new PyPath(root),
      options.t24_domain_inserts !== null ? new PyPath(options.t24_domain_inserts) : null,
    );
    const members = read_component_members(options.t24_catalog, root);
    check_corpus.stub_component_members(members);
    const [targets, aliases, method_routines] = read_targets(options.t24_catalog, nodePath.basename(root), root);
    const accessors = read_component_properties(options.t24_catalog, root);
    const table_files = read_component_tables(options.t24_catalog, root);
    return { kinds, include_index, members, targets, aliases, method_routines, accessors, table_files };
  } catch (error) {
    if (error instanceof Error && !(error instanceof TypeError) && !(error instanceof ReferenceError)) {
      usage_error(error.message);
    }
    throw error;
  }
}

function unit_cache_setting_of(options: Options, root: string): [string, string] | null {
  if (options.no_unit_cache) return null;
  const settings = [
    root,
    options.includes.map(resolve),
    options.t24_domain_inserts ? resolve(options.t24_domain_inserts) : null,
    resolve(options.t24_catalog),
    String(statSync(options.t24_catalog, { bigint: true }).mtimeNs),
  ];
  return [resolve(options.unit_cache), cache_version(settings)];
}

function files_by_name_of(root: string): Map<string, string> {
  // T24 files by their names without dots, from the I_F.<file> inserts.
  const files_by_name = new Map<string, string>();
  for (const path of rglob_insert_files(root)) {
    let file = false;
    try {
      file = statSync(path).isFile();
    } catch {
      file = false;
    }
    if (file) {
      const name = nodePath.basename(path).slice(4);
      files_by_name.set(casefold(name.replaceAll('.', '')), name);
    }
  }
  return files_by_name;
}

function directories_of(options: Options): [string | null, string | null] {
  let runtime_directory: string | null = null;
  let objects_directory: string | null = null;
  if (!options.no_runtime_object) {
    runtime_directory = nodePath.join(CACHE, 'tut-runtime');
    if (!options.no_unit_objects) {
      objects_directory = nodePath.join(CACHE, 'tut-objects');
    }
  }
  return [runtime_directory, objects_directory];
}

function run_options(
  options: Options,
  root: string,
  targets: Map<string, string>,
  aliases: Map<string, string>,
): RunOptions {
  return {
    root,
    directories: [root, ...options.includes],
    targets,
    aliases,
    timeout: options.timeout,
    keep: options.keep_logs ? resolve(options.keep_logs) : null,
  };
}

/** What the workers share: read_setup's maps (not the file kinds) and
 * files_by_name_of, as JSON. */
type SetupState = {
  shared: string; // the file of the include index and component members (check_corpus.SharedState)
  targets: [string, string][];
  aliases: [string, string][];
  method_routines: [string, string][];
  accessors: [string, Binding][];
  table_files: [string, string][];
  files_by_name: [string, string][];
};

/** Write the workers' setup to files in directory (check_corpus.write_shared),
 * and return the path of the first. */
function write_setup(
  directory: string,
  setup: ReturnType<typeof read_setup>,
  files_by_name: Map<string, string>,
): string {
  const state: SetupState = {
    shared: check_corpus.write_shared(
      directory,
      'shared.json',
      check_corpus.shared_state(setup.include_index, setup.members),
    ),
    targets: [...setup.targets],
    aliases: [...setup.aliases],
    method_routines: [...setup.method_routines],
    accessors: [...setup.accessors],
    table_files: [...setup.table_files],
    files_by_name: [...files_by_name],
  };
  return check_corpus.write_shared(directory, 'setup.json', state);
}

/** The include index and component members of the main process's file,
 * read when first needed: translating a unit, or looking in the members.
 * A worker whose units all come from the disk cache never reads them. */
function lazy_shared(path: string): [() => check_corpus.IncludeIndex, Map<string, OwnedMember>] {
  let index: check_corpus.IncludeIndex | null = null;
  const members = new check_corpus.LazyMap<string, OwnedMember>((target) => {
    const state = check_corpus.read_shared<check_corpus.SharedState>(path);
    index = check_corpus.IncludeIndex.from_state(state.include_index!);
    check_corpus.members_from_state(state.component_members!, target);
  });
  return [() => (members.size, index!), members];
}

/** A worker of the pool: initialize_worker with the main process's
 * setup, then run each batch that arrives on stdin (one JSON line) and
 * answer with its results. */
async function worker(argv: string[], setup_path: string): Promise<void> {
  setHost(nodeHost);
  const options = parse_args(argv);
  const root = resolve(options.corpus);
  const state = check_corpus.read_shared<SetupState>(setup_path);
  const setup = {
    targets: new Map(state.targets),
    aliases: new Map(state.aliases),
  };
  const [runtime_directory, objects_directory] = directories_of(options);
  const [include_index, members] = lazy_shared(state.shared);
  initialize_worker(
    include_index,
    members,
    new Map(state.accessors),
    new Map(state.table_files),
    new Map(state.method_routines),
    setup.targets,
    unit_cache_setting_of(options, root),
    runtime_directory,
    new Map(state.files_by_name),
    objects_directory,
  );
  const run = (relative: string) => run_test(relative, run_options(options, root, setup.targets, setup.aliases));
  for await (const line of lines(Bun.stdin.stream())) {
    if (!line) continue;
    const results = run_batch(run, JSON.parse(line) as string[]);
    process.stdout.write(JSON.stringify(results) + '\n');
  }
}

/** A stream's lines. */
async function* lines(stream: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of stream) {
    buffer += decoder.decode(chunk, { stream: true });
    let newline: number;
    while ((newline = buffer.indexOf('\n')) >= 0) {
      yield buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
    }
  }
  buffer += decoder.decode();
  if (buffer) yield buffer;
}

/** pool.map(run_batch, batches) over worker processes: each takes the
 * next batch when it has answered the last. */
async function pool_map(argv: string[], workers: number, work: string[][], setup_path: string): Promise<Result[][]> {
  if (!(workers > 0)) throw new Error('max_workers must be greater than 0');
  const results: Result[][] = new Array(work.length);
  let next = 0;
  const count = Math.min(workers, work.length);
  await Promise.all(
    Array.from({ length: count }, async () => {
      const child = Bun.spawn([process.execPath, import.meta.path, ...argv], {
        stdin: 'pipe',
        stdout: 'pipe',
        stderr: 'inherit',
        env: { ...process.env, [WORKER]: setup_path },
      });
      const replies = lines(child.stdout)[Symbol.asyncIterator]();
      while (next < work.length) {
        const index = next++;
        child.stdin.write(JSON.stringify(work[index]) + '\n');
        child.stdin.flush();
        const reply = await replies.next();
        if (reply.done) {
          throw new Error(`a worker process exited (status ${await child.exited}) while running a batch`);
        }
        results[index] = JSON.parse(reply.value) as Result[];
      }
      child.stdin.end();
      const status = await child.exited;
      if (status !== 0) throw new Error(`a worker process exited with status ${status}`);
    }),
  );
  return results;
}

async function main(argv: string[]): Promise<void> {
  setHost(nodeHost);
  let options: Options;
  try {
    options = parse_args(argv);
  } catch (error) {
    if (error instanceof UsageError) usage_error(error.message);
    throw error;
  }

  const root = resolve(options.corpus);
  let setup: ReturnType<typeof read_setup> | null = read_setup(options, root, true);
  let tests = [...options.tests];
  if (options.list) {
    tests = [
      ...tests,
      ...splitlines(readFileSync(options.list, 'utf8'))
        .filter((line) => strip(line) !== '')
        .map((line) => strip(line)),
    ];
  }
  if (!tests.length) {
    tests = sorted([...setup.kinds!].filter(([, kind]) => kind === 'jbc_test').map(([rel]) => rel));
  }
  if (options.limit !== null) {
    tests = sliceList(tests, null, options.limit);
  }
  if (options.keep_logs) {
    mkdirSync(options.keep_logs, { recursive: true });
  }
  // The unit cache's key, which the workers compute again.
  unit_cache_setting_of(options, root);

  const started = performance.now();
  const counts = new Map<string, number>();
  let results = new Map<string, Map<string, string>>();
  const directory = check_corpus.shared_directory();
  let batch_results: Result[][];
  try {
    const setup_path = write_setup(directory, setup, files_by_name_of(root));
    // The workers read it from those files: this process needs it no more.
    setup = null;
    Bun.gc(true);
    batch_results = await pool_map(argv, options.j, batches(tests), setup_path);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
  for (const batch of batch_results) {
    for (const [relative, state, target, detail] of batch) {
      counts.set(state, (counts.get(state) ?? 0) + 1);
      const entry = new Map([['state', state]]);
      if (target) {
        entry.set('target', target);
      }
      if (detail) {
        entry.set('detail', detail);
      }
      results.set(relative, entry);
    }
  }
  results = new Map(tests.map((relative) => [relative, results.get(relative)!]));
  const count = (state: string) => counts.get(state) ?? 0;
  const report = new Map<string, unknown>([
    ['counts', new Map(STATES.filter((state) => count(state)).map((state) => [state, count(state)]))],
    ['seconds', new PyFloat(Math.round((performance.now() - started) / 100) / 10)],
    [
      'settings',
      new Map<string, unknown>([
        ['corpus', root],
        ['catalog', resolve(options.t24_catalog)],
        ['includes', options.includes.map(resolve)],
        ['timeout', options.timeout_float ? new PyFloat(options.timeout) : options.timeout],
      ]),
    ],
    ['tests', results],
  ]);
  writeFileSync(options.output, json_dumps(report, 1) + '\n', 'utf8');
  const summary = STATES.filter((state) => count(state))
    .map((state) => `${count(state)} ${state}`)
    .join(', ');
  process.stderr.write(`${tests.length} tests: ${summary}; wrote ${options.output}\n`);
}

// ------------------------------------------- json.dumps(report, indent=1)

/** A float, which json.dumps writes as Python's repr (10.0, not 10). */
class PyFloat {
  constructor(readonly value: number) {}
}

function float_repr(x: number): string {
  if (Number.isNaN(x)) return 'NaN';
  if (!Number.isFinite(x)) return x > 0 ? 'Infinity' : '-Infinity';
  if (Object.is(x, -0)) return '-0.0';
  const exponent = x === 0 ? 0 : Math.floor(Math.log10(Math.abs(x)));
  if (exponent < -4 || exponent >= 16) {
    const [mantissa, power] = x.toExponential().split('e') as [string, string];
    const sign = power.startsWith('-') ? '-' : '+';
    const digits = power.replace(/^[-+]/, '').padStart(2, '0');
    return `${mantissa}e${sign}${digits}`;
  }
  const text = String(x);
  return /[.e]/.test(text) ? text : `${text}.0`;
}

/** A JSON string as json.dumps writes it (ensure_ascii). */
function json_string(text: string): string {
  let out = '"';
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    const code = text.charCodeAt(i);
    if (c === '"') out += '\\"';
    else if (c === '\\') out += '\\\\';
    else if (c === '\n') out += '\\n';
    else if (c === '\r') out += '\\r';
    else if (c === '\t') out += '\\t';
    else if (c === '\b') out += '\\b';
    else if (c === '\f') out += '\\f';
    else if (code < 0x20 || code > 0x7e) out += '\\u' + code.toString(16).padStart(4, '0');
    else out += c;
  }
  return out + '"';
}

function json_dumps(value: unknown, indent: number, level = 0): string {
  const inner = '\n' + ' '.repeat(indent * (level + 1));
  const outer = '\n' + ' '.repeat(indent * level);
  if (value === null || value === undefined) return 'null';
  if (value === true) return 'true';
  if (value === false) return 'false';
  if (value instanceof PyFloat) return float_repr(value.value);
  if (typeof value === 'number') return Number.isInteger(value) ? String(value) : float_repr(value);
  if (typeof value === 'string') return json_string(value);
  if (Array.isArray(value)) {
    if (!value.length) return '[]';
    return '[' + value.map((item) => inner + json_dumps(item, indent, level + 1)).join(',') + outer + ']';
  }
  if (value instanceof Map) {
    if (!value.size) return '{}';
    const items = [...value].map(([k, v]) => inner + json_string(String(k)) + ': ' + json_dumps(v, indent, level + 1));
    return '{' + items.join(',') + outer + '}';
  }
  throw new Error(`json_dumps: ${typeof value}`);
}

// ------------------------------------------------- the unit cache's format

// What pickle does for the cache: a unit's state as JSON, keeping the
// classes of the objects in it and the objects it refers to more than
// once (or in a cycle) as one object. An array referred to once is a JSON
// array; every other object is {"t": type, "v": value}, with "i" when it
// is referred to again, as {"r": i}.

const CLASSES = new Map<Function, string>([
  [Object, 'O'],
  [Token, 'Token'],
  [Rational, 'Rational'],
  [CommonBlock, 'CommonBlock'],
  [Matrix, 'Matrix'],
  [ForAssignments, 'ForAssignments'],
  [ConditionalDirective, 'ConditionalDirective'],
  [RuntimeFeatures, 'RuntimeFeatures'],
]);
const CLASS_NAMES = new Map([...CLASSES].map(([cls, name]) => [name, cls]));

function encode_state(value: unknown): unknown {
  const visits = new Map<object, number>();
  const count = (item: unknown) => {
    if (item === null || typeof item !== 'object') return;
    const seen = visits.get(item) ?? 0;
    visits.set(item, seen + 1);
    if (seen) return;
    if (item instanceof Map) {
      for (const [k, v] of item) {
        count(k);
        count(v);
      }
    } else if (item instanceof Set || Array.isArray(item)) {
      for (const v of item) count(v);
    } else if (item instanceof NumericConstant) {
      count(item.value);
    } else {
      for (const v of Object.values(item)) count(v);
    }
  };
  count(value);
  const ids = new Map<object, number>();
  const encode = (item: unknown): unknown => {
    if (item === undefined) return { t: 'u' };
    if (item === null || typeof item === 'boolean' || typeof item === 'string') return item;
    if (typeof item === 'number')
      return Number.isFinite(item) && !Object.is(item, -0) ? item : { t: 'f', v: String(item) };
    if (typeof item === 'bigint') return { t: 'b', v: item.toString() };
    if (typeof item !== 'object') throw new Error(`unit state holds a ${typeof item}`);
    const id = ids.get(item);
    if (id !== undefined) return { r: id };
    const shared = (visits.get(item) ?? 0) > 1;
    const out: Record<string, unknown> = {};
    if (shared) {
      out.i = ids.size;
      ids.set(item, ids.size);
    }
    if (Array.isArray(item)) {
      const items = item.map(encode);
      if (!shared) return items;
      out.t = 'A';
      out.v = items;
    } else if (item instanceof Map) {
      out.t = 'M';
      out.v = [...item].map(([k, v]) => [encode(k), encode(v)]);
    } else if (item instanceof Set) {
      out.t = 'S';
      out.v = [...item].map(encode);
    } else if (item instanceof NumericConstant) {
      out.t = 'N';
      out.s = item.toString();
      out.v = encode(item.value);
    } else {
      const name = CLASSES.get(Object.getPrototypeOf(item)?.constructor);
      if (name === undefined) throw new Error(`unit state holds a ${Object.getPrototypeOf(item)?.constructor?.name}`);
      out.t = name;
      const fields: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(item)) fields[k] = encode(v);
      out.v = fields;
    }
    return out;
  };
  return encode(value);
}

function decode_state(data: unknown): unknown {
  const objects = new Map<number, unknown>();
  const decode = (item: unknown): unknown => {
    if (item === null || typeof item !== 'object') return item;
    if (Array.isArray(item)) return item.map(decode);
    const tagged = item as { t?: string; v?: unknown; i?: number; r?: number; s?: string };
    if (tagged.r !== undefined) {
      if (!objects.has(tagged.r)) throw new Error('a reference before its object');
      return objects.get(tagged.r);
    }
    const keep = <T>(value: T): T => {
      if (tagged.i !== undefined) objects.set(tagged.i, value);
      return value;
    };
    switch (tagged.t) {
      case 'u':
        return undefined;
      case 'f':
        return Number(tagged.v);
      case 'b':
        return BigInt(tagged.v as string);
      case 'A': {
        const out = keep([] as unknown[]);
        for (const v of tagged.v as unknown[]) out.push(decode(v));
        return out;
      }
      case 'M': {
        const out = keep(new Map());
        for (const [k, v] of tagged.v as [unknown, unknown][]) out.set(decode(k), decode(v));
        return out;
      }
      case 'S': {
        const out = keep(new Set());
        for (const v of tagged.v as unknown[]) out.add(decode(v));
        return out;
      }
      case 'N':
        return keep(new NumericConstant(tagged.s!, decode(tagged.v) as Rational));
      default: {
        const cls = CLASS_NAMES.get(tagged.t!);
        if (cls === undefined) throw new Error(`unknown type ${tagged.t}`);
        const out = keep(Object.create(cls.prototype) as Record<string, unknown>);
        for (const [k, v] of Object.entries(tagged.v as Record<string, unknown>)) out[k] = decode(v);
        return out;
      }
    }
  };
  return decode(data);
}

// ------------------------------------------------------------- BLAKE2b

// hashlib.blake2b(data, digest_size=n), RFC 7693: node:crypto only offers
// the 64-byte form, and the digest size changes every byte of the digest.
// unit_index must give Python's numbers, which reach the generated C.

const BLAKE2B_IV32 = new Uint32Array([
  0xf3bcc908, 0x6a09e667, 0x84caa73b, 0xbb67ae85, 0xfe94f82b, 0x3c6ef372, 0x5f1d36f1, 0xa54ff53a, 0xade682d1,
  0x510e527f, 0x2b3e6c1f, 0x9b05688c, 0xfb41bd6b, 0x1f83d9ab, 0x137e2179, 0x5be0cd19,
]);

const SIGMA = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
  [14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3],
  [11, 8, 12, 0, 5, 2, 15, 13, 10, 14, 3, 6, 7, 1, 9, 4],
  [7, 9, 3, 1, 13, 12, 11, 14, 2, 6, 5, 10, 4, 0, 15, 8],
  [9, 0, 5, 7, 2, 4, 10, 15, 14, 1, 11, 12, 6, 8, 3, 13],
  [2, 12, 6, 10, 0, 11, 8, 3, 4, 13, 7, 5, 15, 14, 1, 9],
  [12, 5, 1, 15, 14, 13, 4, 10, 0, 7, 6, 3, 9, 2, 8, 11],
  [13, 11, 7, 14, 12, 1, 3, 9, 5, 0, 15, 4, 8, 6, 2, 10],
  [6, 15, 14, 9, 11, 3, 0, 8, 12, 2, 13, 7, 1, 4, 10, 5],
  [10, 2, 8, 4, 7, 6, 1, 5, 15, 11, 9, 14, 3, 12, 13, 0],
].flat();

const TEXT_ENCODER = new TextEncoder();
const TEXT_PIECE = new Uint8Array(3 * 16384); // Blake2b.update_text's buffer

export class Blake2b {
  private readonly h = new Uint32Array(16);
  private readonly v = new Uint32Array(32);
  private readonly m = new Uint32Array(32);
  private readonly block = new Uint8Array(128);
  private filled = 0;
  private total = 0; // bytes compressed so far (below 2^53)

  constructor(readonly digest_size: number) {
    this.h.set(BLAKE2B_IV32);
    this.h[0] = this.h[0]! ^ 0x01010000 ^ digest_size;
  }

  update(data: Uint8Array): this {
    for (let i = 0; i < data.length; i++) {
      if (this.filled === 128) {
        this.total += 128;
        this.compress(false);
        this.filled = 0;
      }
      this.block[this.filled++] = data[i]!;
    }
    return this;
  }

  /** update(Buffer.from(text, 'utf8')), without that buffer: text is
   * encoded a piece at a time, never splitting a surrogate pair, as
   * TextEncoder and Buffer.from encode alike. */
  update_text(text: string): this {
    const piece = 16384;
    for (let start = 0; start < text.length;) {
      let end = Math.min(start + piece, text.length);
      const last = text.charCodeAt(end - 1);
      if (end < text.length && last >= 0xd800 && last <= 0xdbff) end--;
      const { written } = TEXT_ENCODER.encodeInto(text.slice(start, end), TEXT_PIECE);
      this.update(TEXT_PIECE.subarray(0, written));
      start = end;
    }
    return this;
  }

  digest(): Uint8Array {
    this.total += this.filled;
    this.block.fill(0, this.filled);
    this.compress(true);
    const out = new Uint8Array(this.digest_size);
    for (let i = 0; i < this.digest_size; i++) out[i] = this.h[i >> 2]! >>> (8 * (i & 3));
    return out;
  }

  hexdigest(): string {
    return Buffer.from(this.digest()).toString('hex');
  }

  private add(a: number, b: number): void {
    const v = this.v;
    const lo = v[a]! + v[b]!;
    v[a + 1] = v[a + 1]! + v[b + 1]! + (lo >= 0x100000000 ? 1 : 0);
    v[a] = lo;
  }

  private add_word(a: number, lo: number, hi: number): void {
    const v = this.v;
    const sum = v[a]! + lo;
    v[a + 1] = v[a + 1]! + hi + (sum >= 0x100000000 ? 1 : 0);
    v[a] = sum;
  }

  private g(a: number, b: number, c: number, d: number, ix: number, iy: number): void {
    const v = this.v;
    const m = this.m;
    this.add(a, b);
    this.add_word(a, m[ix]!, m[ix + 1]!);
    let x0 = v[d]! ^ v[a]!;
    let x1 = v[d + 1]! ^ v[a + 1]!;
    v[d] = x1;
    v[d + 1] = x0;
    this.add(c, d);
    x0 = v[b]! ^ v[c]!;
    x1 = v[b + 1]! ^ v[c + 1]!;
    v[b] = (x0 >>> 24) ^ (x1 << 8);
    v[b + 1] = (x1 >>> 24) ^ (x0 << 8);
    this.add(a, b);
    this.add_word(a, m[iy]!, m[iy + 1]!);
    x0 = v[d]! ^ v[a]!;
    x1 = v[d + 1]! ^ v[a + 1]!;
    v[d] = (x0 >>> 16) ^ (x1 << 16);
    v[d + 1] = (x1 >>> 16) ^ (x0 << 16);
    this.add(c, d);
    x0 = v[b]! ^ v[c]!;
    x1 = v[b + 1]! ^ v[c + 1]!;
    v[b] = (x1 >>> 31) ^ (x0 << 1);
    v[b + 1] = (x0 >>> 31) ^ (x1 << 1);
  }

  private compress(last: boolean): void {
    const { v, m, h, block } = this;
    for (let i = 0; i < 16; i++) {
      v[i] = h[i]!;
      v[i + 16] = BLAKE2B_IV32[i]!;
    }
    v[24] = v[24]! ^ (this.total >>> 0);
    v[25] = v[25]! ^ Math.floor(this.total / 0x100000000);
    if (last) {
      v[28] = ~v[28]!;
      v[29] = ~v[29]!;
    }
    for (let i = 0; i < 32; i++) {
      m[i] = block[4 * i]! | (block[4 * i + 1]! << 8) | (block[4 * i + 2]! << 16) | (block[4 * i + 3]! << 24);
    }
    for (let r = 0; r < 12; r++) {
      const s = (r % 10) * 16;
      const at = (k: number) => SIGMA[s + k]! * 2;
      this.g(0, 8, 16, 24, at(0), at(1));
      this.g(2, 10, 18, 26, at(2), at(3));
      this.g(4, 12, 20, 28, at(4), at(5));
      this.g(6, 14, 22, 30, at(6), at(7));
      this.g(0, 10, 20, 30, at(8), at(9));
      this.g(2, 12, 22, 24, at(10), at(11));
      this.g(4, 14, 16, 26, at(12), at(13));
      this.g(6, 8, 18, 28, at(14), at(15));
    }
    for (let i = 0; i < 16; i++) h[i] = h[i]! ^ v[i]! ^ v[i + 16]!;
  }
}

if (import.meta.main) {
  if (process.env[WORKER]) await worker(process.argv.slice(2), process.env[WORKER]);
  else await main(process.argv.slice(2));
}
