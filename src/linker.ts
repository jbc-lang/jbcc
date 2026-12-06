// compiler.py lines 7418-7910: compiling units, linking them into one C
// program, and building an executable with the C compiler.

import { Diagnostic, host, packagePath, printStderr, readText, type Token } from './core.ts';
import { PyPath } from './path.ts';
import { PyError, casefold, repr, shlexJoin, shlexSplit, sorted, truthy } from './py.ts';
import { Compiler } from './compiler/index.ts';
import { Preprocessor } from './preprocessor.ts';
import { SOURCE_ENCODINGS } from './tables.ts';
import { c_string } from './text.ts';
import {
  type CallKinds,
  compatible_call_kinds,
  EMPTY_SCALAR_ARGUMENT,
  empty_argument_name,
  render_common_sizes,
  render_empty_arguments,
  render_exit_callbacks,
  render_indirect_calls,
  render_subroutine_exists,
  render_utf_targets,
  routine_signature,
  routine_symbol,
} from './render.ts';

/** compile_unit's keyword-only arguments. */
export interface CompileUnitOptions {
  source_encoding?: string;
  separate_external_arities?: boolean;
  defer_unassigned_reads?: boolean;
  source_filter?: any; // any: a callable the Preprocessor owns the type of
  include_resolver?: any; // any: a callable the Preprocessor owns the type of
  next_warning?: any; // any: a callable the Compiler owns the type of
  api_call?: any; // any: a callable the Compiler owns the type of
  package_directives?: any; // any: a list the Preprocessor fills
  component_members?: any; // any: R19 component settings the Compiler owns
  browser?: boolean;
  include_depth?: number | null;
  builtin_includes?: boolean;
  builtin_used?: Set<string> | null;
  stub_void_results?: boolean;
  relax_access?: boolean;
  emulation?: string;
  stub_c_functions?: boolean;
  tafj_literals?: boolean;
  tafj_syntax?: boolean;
  tafc_strict?: boolean;
}

/** SOURCE_ENCODINGS[source_encoding], raising KeyError like the dict. */
function source_encoding_of(source_encoding: string): string {
  const found = SOURCE_ENCODINGS.get(source_encoding);
  if (found === undefined) throw new PyError('KeyError', repr(source_encoding));
  return found;
}

export function compile_unit(
  path: PyPath,
  directories: readonly PyPath[],
  index = 0,
  {
    source_encoding = 'utf-8',
    separate_external_arities = false,
    defer_unassigned_reads = false,
    source_filter = null,
    include_resolver = null,
    next_warning = null,
    api_call = null,
    package_directives = null,
    component_members = null,
    browser = false,
    include_depth = null,
    builtin_includes = true,
    builtin_used = null,
    stub_void_results = false,
    relax_access = false,
    emulation = 'prime',
    stub_c_functions = false,
    tafj_literals = false,
    tafj_syntax = false,
    tafc_strict = false,
  }: CompileUnitOptions = {},
): Compiler {
  const encoding = source_encoding_of(source_encoding);
  const unit = new Compiler(path, index, encoding, {
    separate_external_arities: separate_external_arities,
    defer_unassigned_reads: defer_unassigned_reads,
    next_warning: next_warning,
    api_call: api_call,
    component_members: component_members,
    browser: browser,
    stub_void_results: stub_void_results,
    relax_access: relax_access,
    emulation: emulation,
    stub_c_functions: stub_c_functions,
    tafj_literals: tafj_literals,
    tafj_syntax: tafj_syntax,
    tafc_strict: tafc_strict,
  });
  const preprocessor = new Preprocessor(directories, encoding, {
    source_filter: source_filter,
    include_resolver: include_resolver,
    package_directives: package_directives,
    include_depth: include_depth,
    expansion_steps: browser ? 250_000 : null,
    builtin_includes: builtin_includes,
    builtin_used: builtin_used,
    tafj_syntax: tafj_syntax,
    tafc_strict: tafc_strict,
  });
  const tokens = [...preprocessor.read(path)];
  if (preprocessor.package) {
    unit.package = casefold(preprocessor.package.word);
  }
  unit.parse(tokens);
  unit.package_directives = [...preprocessor.package_directives];
  return unit;
}

// Headers that jbcc supplies when the include paths have none, so that the
// guide's examples translate; see src/jbcc/include/JBC.h.
// BUILTIN_INCLUDES depends on the Host's package directory, so it is a
// function rather than a constant computed at import time.
export function builtin_includes(): ReadonlyMap<string, PyPath> {
  return new Map([['JBC.h', packagePath('include').join('JBC.h')]]);
}

export function builtin_include_note(names: Iterable<string>): string {
  return sorted(names)
    .map(
      (name) =>
        `note: using jbcc's built-in ${name} (definitions used by the jBC guide's ` +
        'examples, not the jBASE header); pass --no-builtin-includes to turn it off\n',
    )
    .join('');
}

export const RUNTIME_INCLUDE = '#include "jbc.h"\n';

/** The runtime's interface (jbc.h), which a program includes when the
 * runtime is compiled apart from it. */
export function read_header(): string {
  return readText(packagePath('jbc.h'), 'utf-8');
}

/** The runtime as a standalone program holds it: jbc.h, then jbc.c
 * without its include of jbc.h. */
export function read_runtime(): string {
  const source = readText(packagePath('jbc.c'), 'utf-8');
  if (!source.includes(RUNTIME_INCLUDE)) {
    throw new Error('AssertionError: jbc.c must include jbc.h');
  }
  return read_header() + source.replace(RUNTIME_INCLUDE, '');
}

/** compile_program's keyword-only arguments. */
export interface CompileProgramOptions {
  source_encoding?: string;
  defer_unassigned_reads?: boolean;
  browser?: boolean;
  source_filter?: any; // any: see CompileUnitOptions
  include_resolver?: any; // any: see CompileUnitOptions
  include_depth?: number | null;
  builtin_includes?: boolean;
  emulation?: string;
  link_packages?: boolean;
  unit_options?: CompileUnitOptions | null;
  utf_aliases?: ReadonlyMap<string, string> | null;
  stub_missing?: boolean;
  utf_tables?: ReadonlyMap<string, string> | null;
  utf_routines?: ReadonlyMap<string, string> | null;
}

/** A --memory-lock pair: FILE and KEY. */
export type MemoryLock = readonly [string, string];

/** link_packages links units with T24 $PACKAGE directives by their
 * global routine names, as tools/run_tuts.py does; unit_options are
 * further compile_unit options, such as the R19 component settings;
 * utf_aliases are other names UTF.setTarget may give a routine, and
 * stub_missing stubs the routines no unit defines, and utf_tables and
 * utf_routines name component tables' files and component methods'
 * routines (link_units). */
export function compile_program(
  paths: readonly PyPath[],
  directories: readonly PyPath[],
  memory_files: readonly string[] = [],
  memory_dicts: readonly string[] = [],
  memory_locks: readonly MemoryLock[] = [],
  {
    source_encoding = 'utf-8',
    defer_unassigned_reads = false,
    browser = false,
    source_filter = null,
    include_resolver = null,
    include_depth = null,
    builtin_includes = true,
    emulation = 'prime',
    link_packages = false,
    unit_options = null,
    utf_aliases = null,
    stub_missing = false,
    utf_tables = null,
    utf_routines = null,
  }: CompileProgramOptions = {},
): [string, string[]] {
  for (const [name] of memory_locks) {
    if (!memory_files.includes(name)) {
      throw new Diagnostic(`--memory-lock requires --memory-file ${name}`);
    }
  }
  const units: Compiler[] = [];
  const routines = new Map<string, Compiler>();
  const programs: Compiler[] = [];
  const builtin_used = new Set<string>();
  // A T24 unit test (*.tut) was written for TAFJ, which may take a word
  // jbccom reserves as a name; so may the routines it is built with.
  unit_options = { ...(unit_options ?? {}) };
  if (paths.some((path) => String(path).endsWith('.tut'))) {
    if (!('tafj_syntax' in unit_options)) unit_options.tafj_syntax = true;
  }
  for (let i = 0; i < paths.length; i++) {
    const path = paths[i]!;
    const explicit: CompileUnitOptions = {
      source_encoding: source_encoding,
      defer_unassigned_reads: defer_unassigned_reads,
      browser: browser,
      source_filter: source_filter,
      include_resolver: include_resolver,
      include_depth: include_depth,
      builtin_includes: builtin_includes,
      builtin_used: builtin_used,
      emulation: emulation,
    };
    // compile_unit(..., **unit_options) refuses a keyword given twice.
    for (const key of Object.keys(unit_options)) {
      if (key in explicit) {
        throw new PyError('TypeError', `compile_unit() got multiple values for keyword argument '${key}'`);
      }
    }
    const unit = compile_unit(path, directories, i, { ...explicit, ...unit_options });
    if (browser && Boolean(i) !== Boolean(unit.routine)) {
      if (unit.routine) {
        unit.error('entry file must be a main program', unit.routine);
      }
      throw new Diagnostic(`${path}:1:1: linked unit must declare a routine`);
    }
    if (paths.length > 1 && truthy(unit.package_directives) && !link_packages) {
      unit.error('package-aware linkage is unsupported', unit.package_directives[0]);
    }
    units.push(unit);
    if (unit.routine) {
      const name = unit.routine.word;
      if (routines.has(name)) {
        unit.error('duplicate routine', unit.routine);
      }
      routines.set(name, unit);
    } else {
      programs.push(unit);
    }
  }
  return link_units(units, memory_files, memory_dicts, memory_locks, {
    utf_aliases: utf_aliases,
    builtin_used: builtin_used,
    stub_missing: stub_missing,
    utf_tables: utf_tables,
    utf_routines: utf_routines,
  });
}

/** Check the linkage of compiled units, one main program and its
 * routines, and return the program's C source and libraries (link_parts
 * takes the same arguments). */
export function link_units(
  units: readonly Compiler[],
  memory_files: readonly string[] = [],
  memory_dicts: readonly string[] = [],
  memory_locks: readonly MemoryLock[] = [],
  options: LinkPartsOptions = {},
): [string, string[]] {
  const parts = link_parts(units, memory_files, memory_dicts, memory_locks, options);
  const source = [
    parts.features,
    parts.runtime,
    ...parts.prototypes,
    ...parts.rendered.map(([, text]) => text),
    ...parts.stubs,
  ].join('\n');
  return [source, parts.libraries];
}

/** A linked program in parts, so that a caller can compile each
 * routine apart from the program (unit_declarations) and reuse its
 * object; link_units joins them into one C source. */
export class LinkedParts {
  features!: string;
  runtime!: string;
  prototypes!: string[];
  rendered!: [Compiler, string][];
  stubs!: string[];
  libraries!: string[];
  signatures!: Map<string, readonly boolean[]>;
  is_function!: Map<string, boolean>;

  constructor(fields: {
    features: string;
    runtime: string;
    prototypes: string[];
    rendered: [Compiler, string][];
    stubs: string[];
    libraries: string[];
    signatures: Map<string, readonly boolean[]>;
    is_function: Map<string, boolean>;
  }) {
    Object.assign(this, fields);
  }
}

/** link_parts' keyword-only arguments. */
export interface LinkPartsOptions {
  utf_aliases?: ReadonlyMap<string, string> | null;
  builtin_used?: Iterable<string> & ({ readonly size: number } | { readonly length: number });
  stub_missing?: boolean;
  utf_tables?: ReadonlyMap<string, string> | null;
  utf_routines?: ReadonlyMap<string, string> | null;
}

/** A COMMON block's member shapes: a matrix's dimensions (null for one
 * not yet known), or an empty tuple for a scalar. */
type Shape = readonly (number | null)[];

/** link_units' checks and C, in parts (LinkedParts). utf_tables and
 * utf_routines are render_utf_targets' tables and routines. Each unit
 * needs a distinct index (compile_unit's index). With stub_missing, a
 * routine no unit defines gets a body that answers from the UTF stubs
 * of a unit test (TUT.md). */
export function link_parts(
  units: readonly Compiler[],
  memory_files: readonly string[] = [],
  memory_dicts: readonly string[] = [],
  memory_locks: readonly MemoryLock[] = [],
  {
    utf_aliases = null,
    builtin_used = [],
    stub_missing = false,
    utf_tables = null,
    utf_routines = null,
  }: LinkPartsOptions = {},
): LinkedParts {
  const routines = new Map<string, Compiler>();
  const programs: Compiler[] = [];
  for (const unit of units) {
    if (unit.routine) {
      routines.set(unit.routine.word, unit);
    } else {
      programs.push(unit);
    }
  }
  const stubs = new Map<string, [boolean[], boolean]>();
  if (stub_missing) {
    for (const unit of units) {
      for (const [target, kinds, is_function] of unit.calls as [Token, CallKinds, boolean][]) {
        if (!routines.has(target.word)) {
          if (!stubs.has(target.word)) {
            stubs.set(target.word, [kinds.map((kind) => Boolean(kind)), is_function]);
          }
        }
      }
    }
  }
  if (programs.length !== 1) {
    throw new Diagnostic('expected one main program among the input files');
  }
  programs[0]!.needs_arguments = units.some((unit) => unit.needs_arguments);
  programs[0]!.uses_session = units.some((unit) => unit.uses_session);
  programs[0]!.uses_startup_clock = units.some((unit) => unit.uses_startup_clock);
  const layouts = new Map<string, Shape[]>();
  for (const unit of units) {
    for (const [name, block] of unit.commons as Map<string, { shapes: Shape[]; token: Token }>) {
      let known = layouts.get(name);
      if (known === undefined) {
        known = [...block.shapes];
        layouts.set(name, known);
      }
      // A COMMON matrix keeps the dimensions it is first given, as in
      // TAFC (tests/tafc/common-dims.b), and units that declare fewer
      // or more members share the ones they have by position
      // (tests/tafc/common-members.b); the ranks agree.
      let agree = true;
      for (let k = 0; k < Math.min(known.length, block.shapes.length); k++) {
        if (known[k]!.length !== block.shapes[k]!.length) {
          agree = false;
          break;
        }
      }
      if (!agree) {
        unit.error(`incompatible COMMON layout for /${name}/`, block.token);
      }
      for (let i = 0; i < block.shapes.length; i++) {
        const shape = block.shapes[i]!;
        if (i < known.length) {
          const merged: (number | null)[] = [];
          const current = known[i]!;
          for (let k = 0; k < Math.min(current.length, shape.length); k++) {
            const x = current[k]!;
            const y = shape[k]!;
            merged.push(x !== null && x !== undefined ? x : y);
          }
          known[i] = merged;
        } else {
          known.push(shape);
        }
      }
    }
    for (const [target, kinds, is_function] of unit.calls as [Token, CallKinds, boolean][]) {
      const stub = stubs.get(target.word);
      if (stub !== undefined) {
        const [formals, stub_is_function] = stub;
        if (stub_is_function !== is_function) {
          unit.error(`calls to '${target.word}' disagree on a result`, target);
        }
        if (!compatible_call_kinds(kinds, formals)) {
          unit.error(`calls to '${target.word}' disagree on their arguments`, target);
        }
        continue;
      }
      if (!routines.has(target.word) || routines.get(target.word)!.is_function !== is_function) {
        const kind = is_function ? 'function' : 'subroutine';
        unit.error(`unknown ${kind} '${target.word}'`, target);
      }
      if (kinds.length !== routines.get(target.word)!.formals.size) {
        unit.error(`wrong argument count for '${target.word}'`, target);
      }
      if (!compatible_call_kinds(kinds, [...routines.get(target.word)!.formals.values()] as boolean[])) {
        unit.error(`scalar/MAT argument mismatch for '${target.word}'`, target);
      }
    }
  }
  const runtime = read_runtime();
  const prototypes = [...routines.values()].map((u) => u.signature() + ';');
  prototypes.push(
    ...[...stubs].map(
      ([name, [kinds, is_function]]) => routine_signature(routine_symbol(name), kinds, is_function) + ';',
    ),
  );
  prototypes.push(render_indirect_calls(units));
  prototypes.push(render_utf_targets(units, utf_aliases, utf_tables, utf_routines));
  prototypes.push(render_exit_callbacks(units));
  prototypes.push(render_common_sizes(layouts));
  prototypes.push(render_subroutine_exists(units));
  const signatures = new Map<string, readonly boolean[]>();
  for (const [name, u] of routines) {
    signatures.set(routine_symbol(name), [...u.formals.values()] as boolean[]);
  }
  for (const [name, [kinds]] of stubs) {
    signatures.set(routine_symbol(name), kinds);
  }
  prototypes.push(render_empty_arguments(units, signatures));
  let features = runtime_features(units);
  if (layouts.size) {
    // Only a linked program defines jbc_common_size (render_common_sizes);
    // a unit rendered alone, as the corpus checker does, sizes each
    // block from its own declaration.
    features = [features, '#define JBC_COMMON_SIZES 1'].filter((x) => truthy(x)).join('\n');
  }
  for (const unit of units) {
    for (const warning of unit.warnings) {
      printStderr(String(warning));
    }
  }
  if (truthy(builtin_used)) {
    printStderr(builtin_include_note(builtin_used), '');
  }
  const libraries = units.some((unit) => unit.uses_math) ? ['-lm'] : [];
  return new LinkedParts({
    features: features,
    runtime: runtime,
    prototypes: prototypes,
    rendered: units.map((u): [Compiler, string] => [u, u.render(memory_files, memory_dicts, memory_locks)]),
    stubs: [...stubs].map(([name, [kinds, f]]) => render_utf_stub(name, kinds, f)),
    libraries: libraries,
    signatures: signatures,
    is_function: new Map<string, boolean>([
      ...[...routines].map(([n, u]): [string, boolean] => [routine_symbol(n), u.is_function]),
      ...[...stubs].map(([n, [, f]]): [string, boolean] => [routine_symbol(n), f]),
    ]),
  });
}

// What a routine compiled apart from its program declares of the program's
// own definitions (render_indirect_calls, render_subroutine_exists), which
// the program then defines without static (SEPARATE_HOOKS).
export const INDIRECT_CALL_DECLARATIONS =
  'typedef union { jbc_variable *scalar; jbc_matrix matrix; } jbc_argument;\n' +
  'int jbc_match_call_kinds(const char *actual, const char *expected);\n' +
  'void jbc_call_indirect(const char *name, const char *kinds, const jbc_argument *args,\n' +
  '                       const char *file, int line, int column);';
export const SUBROUTINE_EXISTS_DECLARATION =
  'const char *jbc_subroutine_exists(const char *name, jbc_variable *info);';
export const SEPARATE_HOOKS = ['jbc_call_indirect', 'jbc_subroutine_exists'] as const;

/** What a routine's C needs before it when compiled apart from the
 * rest of its program, after the runtime's header: the routines it calls
 * and its empty arguments. None when it can't be compiled apart. */
export function unit_declarations(unit: Compiler, parts: LinkedParts): string | null {
  if (!unit.routine) {
    return null;
  }
  let lines: string[] = [];
  if (unit.has_indirect_call) {
    lines.push(INDIRECT_CALL_DECLARATIONS);
  }
  if (unit.uses_subroutine_exists) {
    lines.push(SUBROUTINE_EXISTS_DECLARATION);
  }
  const empty = new Map<string, string>();
  const declared = new Set<string>();
  for (const [target, kinds] of unit.calls as [Token, CallKinds, boolean][]) {
    const symbol = unit.call_symbol(target.word, kinds);
    if (!parts.signatures.has(symbol)) {
      return null;
    }
    const formals = parts.signatures.get(symbol)!;
    if (!declared.has(symbol)) {
      declared.add(symbol);
      lines.push(routine_signature(symbol, formals, parts.is_function.get(symbol)!) + ';');
    }
    for (let i = 0; i < kinds.length; i++) {
      const kind = kinds[i];
      if (kind === null || kind === undefined) {
        empty.set(empty_argument_name(symbol, i), formals[i] ? '((jbc_matrix){0})' : EMPTY_SCALAR_ARGUMENT);
      }
    }
  }
  lines = [...lines, ...[...empty].map(([name, value]) => `#define ${name} ${value}`)];
  return lines.join('\n');
}

/** The body of a routine a unit test's program calls but doesn't
 * define: the UTF runtime answers from the test's stubs. */
export function render_utf_stub(name: string, kinds: readonly boolean[], is_function: boolean): string {
  const args = kinds.map((matrix, i) => (matrix ? `{NULL, arg${i}, 0}` : `{arg${i}, {0}, 0}`)).join(', ');
  const vector = kinds.length ? 'args' : 'NULL';
  let lines = [routine_signature(routine_symbol(name), kinds, is_function), '{'];
  if (kinds.length) {
    lines.push(`    jbc_utf_argument args[] = {${args}};`);
  }
  const call = `jbc_utf_stub(${c_string(name)}, ${kinds.length}, ${vector})`;
  lines.push(is_function ? `    *result = ${call};` : `    (void)${call};`);
  lines = [...lines, '}', ''];
  return lines.join('\n');
}

export function runtime_features(units: readonly Compiler[]): string {
  const flags: string[] = [];
  if (units.some((unit) => unit.uses_callonexit)) flags.push('#define JBC_CALLONEXIT 1');
  if (units.some((unit) => unit.uses_math)) flags.push('#define JBC_MATH 1');
  if (units.some((unit) => unit.uses_execute)) flags.push('#define JBC_EXECUTE 1');
  if (units.some((unit) => unit.uses_putenv)) flags.push('#define JBC_PUTENV 1');
  if (units.some((unit) => unit.uses_regexp)) flags.push('#define JBC_REGEXP 1');
  if (units.some((unit) => unit.uses_xml)) flags.push('#define JBC_XML 1');
  if (units.some((unit) => unit.uses_cache)) flags.push('#define JBC_CACHE 1');
  if (units.some((unit) => unit.uses_host_info)) flags.push('#define JBC_HOST_INFO 1');
  if (units.some((unit) => unit.uses_chdir)) flags.push('#define JBC_CHDIR 1');
  if (units.some((unit) => unit.uses_hush)) flags.push('#define JBC_HUSH 1');
  if (units.some((unit) => unit.uses_timestamp)) flags.push('#define JBC_TIMESTAMP 1');
  if (units.some((unit) => unit.uses_sleep)) flags.push('#define JBC_SLEEP 1');
  if (units.some((unit) => unit.uses_sequential)) flags.push('#define JBC_SEQUENTIAL 1');
  if (units.some((unit) => unit.uses_saved_lists)) flags.push('#define JBC_SAVED_LISTS 1');
  if (units.some((unit) => unit.uses_hashed_files)) flags.push('#define JBC_HASHED_FILES 1');
  if (units.some((unit) => unit.uses_report)) flags.push('#define JBC_REPORT 1');
  if (units.some((unit) => unit.terminal)) flags.push('#define JBC_TERMINAL 1');
  if (units.some((unit) => unit.uses_session)) flags.push('#define JBC_SESSION 1');
  if (units.some((unit) => unit.uses_userstats)) flags.push('#define JBC_USERSTATS 1');
  if (units.some((unit) => unit.uses_utf)) flags.push('#define JBC_UTF 1');
  return flags.join('\n');
}

/** What building an executable needs from the operating system:
 * subprocess.run, tempfile.TemporaryDirectory, Path.write_text and
 * os.replace. The CLI's CliSystem extends it. */
export interface DriverSystem {
  /** subprocess.run(command).returncode: the exit status, or -N for a
   * process killed by signal N. Throws PyOSError when the program cannot
   * be started. */
  run(command: readonly string[]): number;
  /** tempfile.mkdtemp(prefix=prefix, dir=dir) */
  makeTempDir(options: { dir?: PyPath | null; prefix?: string }): PyPath;
  /** shutil.rmtree(path), as TemporaryDirectory's cleanup does. */
  removeDir(path: PyPath): void;
  /** Path.write_text(text, encoding='utf-8') */
  writeFile(path: PyPath, text: string): void;
  /** os.replace(source, destination) */
  replace(source: PyPath, destination: PyPath): void;
}

export function run_driver_command(
  command: readonly string[],
  { verbose }: { verbose: boolean },
  system: DriverSystem,
): { returncode: number } {
  if (verbose) {
    printStderr(shlexJoin(command));
  }
  return { returncode: system.run(command) };
}

export function build_executable(
  source: string,
  output: PyPath,
  libraries: readonly string[],
  { verbose }: { verbose: boolean },
  system: DriverSystem,
): void {
  let compiler: string[];
  let flags: string[];
  try {
    compiler = shlexSplit(host().env('CC') || 'cc');
    flags = shlexSplit(host().env('CC_FLAGS') ?? '');
  } catch (error) {
    if (error instanceof PyError && error.pyType === 'ValueError') {
      throw new Diagnostic(`invalid CC or CC_FLAGS: ${error.message}`);
    }
    throw error;
  }
  if (!compiler.length) {
    throw new Diagnostic('CC must name a C compiler');
  }
  // Linking beside the destination keeps the final rename atomic.
  const directory = system.makeTempDir({ dir: output.parent });
  try {
    const c_file = new PyPath(directory).join('program.c');
    const binary = new PyPath(directory).join('program');
    system.writeFile(c_file, source);
    const command = [...compiler, '-std=c99', String(c_file), ...libraries, ...flags, '-o', String(binary)];
    const completed = run_driver_command(command, { verbose: verbose }, system);
    if (completed.returncode) {
      throw new Diagnostic(`C compiler exited with status ${completed.returncode}`);
    }
    system.replace(binary, output);
  } finally {
    system.removeDir(directory);
  }
}
