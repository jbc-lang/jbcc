// compiler.py lines 7418-7910: compiling units, linking them into one C
// program, and building an executable with the C compiler.

import { Diagnostic, host, packagePath, printStderr, readText, type Token } from './core.ts';
import { PyPath } from './path.ts';
import { PyError, repr, shlexJoin, shlexSplit } from './py.ts';
import { compareCodePoints } from './jbc-text.ts';
import { Compiler } from './compiler/index.ts';
import { Preprocessor } from './preprocessor.ts';
import { SOURCE_ENCODINGS } from './tables.ts';
import { cString } from './text.ts';
import {
  type CallKinds,
  compatibleCallKinds,
  EMPTY_SCALAR_ARGUMENT,
  emptyArgumentName,
  renderCommonSizes,
  renderEmptyArguments,
  renderExitCallbacks,
  renderIndirectCalls,
  renderSubroutineExists,
  renderUtfTargets,
  routineSignature,
  routineSymbol,
} from './render.ts';

/** compile_unit's keyword-only arguments. */
export interface CompileUnitOptions {
  sourceEncoding?: string;
  separateExternalArities?: boolean;
  deferUnassignedReads?: boolean;
  sourceFilter?: any; // any: a callable the Preprocessor owns the type of
  includeResolver?: any; // any: a callable the Preprocessor owns the type of
  nextWarning?: any; // any: a callable the Compiler owns the type of
  apiCall?: any; // any: a callable the Compiler owns the type of
  packageDirectives?: any; // any: a list the Preprocessor fills
  componentMembers?: any; // any: R19 component settings the Compiler owns
  browser?: boolean;
  includeDepth?: number | null;
  builtinIncludes?: boolean;
  builtinUsed?: Set<string> | null;
  stubVoidResults?: boolean;
  relaxAccess?: boolean;
  emulation?: string;
  stubCFunctions?: boolean;
  tafjLiterals?: boolean;
  tafjSyntax?: boolean;
  tafcStrict?: boolean;
}

/** SOURCE_ENCODINGS[source_encoding], raising KeyError like the dict. */
function sourceEncodingOf(sourceEncoding: string): string {
  const found = SOURCE_ENCODINGS.get(sourceEncoding);
  if (found === undefined) throw new PyError('KeyError', repr(sourceEncoding));
  return found;
}

export function compileUnit(
  path: PyPath,
  directories: readonly PyPath[],
  index = 0,
  {
    sourceEncoding = 'utf-8',
    separateExternalArities = false,
    deferUnassignedReads = false,
    sourceFilter = null,
    includeResolver = null,
    nextWarning = null,
    apiCall = null,
    packageDirectives = null,
    componentMembers = null,
    browser = false,
    includeDepth = null,
    builtinIncludes = true,
    builtinUsed = null,
    stubVoidResults = false,
    relaxAccess = false,
    emulation = 'prime',
    stubCFunctions = false,
    tafjLiterals = false,
    tafjSyntax = false,
    tafcStrict = false,
  }: CompileUnitOptions = {},
): Compiler {
  const encoding = sourceEncodingOf(sourceEncoding);
  const unit = new Compiler(path, index, encoding, {
    separateExternalArities: separateExternalArities,
    deferUnassignedReads: deferUnassignedReads,
    nextWarning: nextWarning,
    apiCall: apiCall,
    componentMembers: componentMembers,
    browser: browser,
    stubVoidResults: stubVoidResults,
    relaxAccess: relaxAccess,
    emulation: emulation,
    stubCFunctions: stubCFunctions,
    tafjLiterals: tafjLiterals,
    tafjSyntax: tafjSyntax,
    tafcStrict: tafcStrict,
  });
  const preprocessor = new Preprocessor(directories, encoding, {
    sourceFilter: sourceFilter,
    includeResolver: includeResolver,
    packageDirectives: packageDirectives,
    includeDepth: includeDepth,
    expansionSteps: browser ? 250_000 : null,
    builtinIncludes: builtinIncludes,
    builtinUsed: builtinUsed,
    tafjSyntax: tafjSyntax,
    tafcStrict: tafcStrict,
  });
  const tokens = [...preprocessor.read(path)];
  if (preprocessor.package) {
    unit.package = preprocessor.package.word.toLowerCase();
  }
  unit.parse(tokens);
  unit.packageDirectives = [...preprocessor.packageDirectives];
  return unit;
}

// Headers that jbcc supplies when the include paths have none, so that the
// guide's examples translate; see src/jbcc/include/JBC.h.
// BUILTIN_INCLUDES depends on the Host's package directory, so it is a
// function rather than a constant computed at import time.
export function builtinIncludes(): ReadonlyMap<string, PyPath> {
  return new Map([['JBC.h', packagePath('include').join('JBC.h')]]);
}

export function builtinIncludeNote(names: Iterable<string>): string {
  return [...names]
    .sort(compareCodePoints)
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
export function readHeader(): string {
  return readText(packagePath('jbc.h'), 'utf-8');
}

/** The runtime as a standalone program holds it: jbc.h, then jbc.c
 * without its include of jbc.h. */
export function readRuntime(): string {
  const source = readText(packagePath('jbc.c'), 'utf-8');
  if (!source.includes(RUNTIME_INCLUDE)) {
    throw new Error('AssertionError: jbc.c must include jbc.h');
  }
  return readHeader() + source.replace(RUNTIME_INCLUDE, '');
}

/** compile_program's keyword-only arguments. */
export interface CompileProgramOptions {
  sourceEncoding?: string;
  deferUnassignedReads?: boolean;
  browser?: boolean;
  sourceFilter?: any; // any: see CompileUnitOptions
  includeResolver?: any; // any: see CompileUnitOptions
  includeDepth?: number | null;
  builtinIncludes?: boolean;
  emulation?: string;
  linkPackages?: boolean;
  unitOptions?: CompileUnitOptions | null;
  utfAliases?: ReadonlyMap<string, string> | null;
  stubMissing?: boolean;
  utfTables?: ReadonlyMap<string, string> | null;
  utfRoutines?: ReadonlyMap<string, string> | null;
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
export function compileProgram(
  paths: readonly PyPath[],
  directories: readonly PyPath[],
  memoryFiles: readonly string[] = [],
  memoryDicts: readonly string[] = [],
  memoryLocks: readonly MemoryLock[] = [],
  {
    sourceEncoding = 'utf-8',
    deferUnassignedReads = false,
    browser = false,
    sourceFilter = null,
    includeResolver = null,
    includeDepth = null,
    builtinIncludes = true,
    emulation = 'prime',
    linkPackages = false,
    unitOptions = null,
    utfAliases = null,
    stubMissing = false,
    utfTables = null,
    utfRoutines = null,
  }: CompileProgramOptions = {},
): [string, string[]] {
  for (const [name] of memoryLocks) {
    if (!memoryFiles.includes(name)) {
      throw new Diagnostic(`--memory-lock requires --memory-file ${name}`);
    }
  }
  const units: Compiler[] = [];
  const routines = new Map<string, Compiler>();
  const programs: Compiler[] = [];
  const builtinUsed = new Set<string>();
  // A T24 unit test (*.tut) was written for TAFJ, which may take a word
  // jbccom reserves as a name; so may the routines it is built with.
  unitOptions = { ...(unitOptions ?? {}) };
  if (paths.some((path) => String(path).endsWith('.tut'))) {
    if (!('tafjSyntax' in unitOptions)) unitOptions.tafjSyntax = true;
  }
  for (let i = 0; i < paths.length; i++) {
    const path = paths[i]!;
    const explicit: CompileUnitOptions = {
      sourceEncoding: sourceEncoding,
      deferUnassignedReads: deferUnassignedReads,
      browser: browser,
      sourceFilter: sourceFilter,
      includeResolver: includeResolver,
      includeDepth: includeDepth,
      builtinIncludes: builtinIncludes,
      builtinUsed: builtinUsed,
      emulation: emulation,
    };
    // compile_unit(..., **unit_options) refuses a keyword given twice.
    for (const key of Object.keys(unitOptions)) {
      if (key in explicit) {
        throw new PyError('TypeError', `compile_unit() got multiple values for keyword argument '${key}'`);
      }
    }
    const unit = compileUnit(path, directories, i, { ...explicit, ...unitOptions });
    if (browser && Boolean(i) !== Boolean(unit.routine)) {
      if (unit.routine) {
        unit.error('entry file must be a main program', unit.routine);
      }
      throw new Diagnostic(`${path}:1:1: linked unit must declare a routine`);
    }
    if (paths.length > 1 && unit.packageDirectives.length > 0 && !linkPackages) {
      unit.error('package-aware linkage is unsupported', unit.packageDirectives[0]);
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
  return linkUnits(units, memoryFiles, memoryDicts, memoryLocks, {
    utfAliases: utfAliases,
    builtinUsed: builtinUsed,
    stubMissing: stubMissing,
    utfTables: utfTables,
    utfRoutines: utfRoutines,
  });
}

/** Check the linkage of compiled units, one main program and its
 * routines, and return the program's C source and libraries (link_parts
 * takes the same arguments). */
export function linkUnits(
  units: readonly Compiler[],
  memoryFiles: readonly string[] = [],
  memoryDicts: readonly string[] = [],
  memoryLocks: readonly MemoryLock[] = [],
  options: LinkPartsOptions = {},
): [string, string[]] {
  const parts = linkParts(units, memoryFiles, memoryDicts, memoryLocks, options);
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
  isFunction!: Map<string, boolean>;

  constructor(fields: {
    features: string;
    runtime: string;
    prototypes: string[];
    rendered: [Compiler, string][];
    stubs: string[];
    libraries: string[];
    signatures: Map<string, readonly boolean[]>;
    isFunction: Map<string, boolean>;
  }) {
    Object.assign(this, fields);
  }
}

/** link_parts' keyword-only arguments. */
export interface LinkPartsOptions {
  utfAliases?: ReadonlyMap<string, string> | null;
  builtinUsed?: Iterable<string> & ({ readonly size: number } | { readonly length: number });
  stubMissing?: boolean;
  utfTables?: ReadonlyMap<string, string> | null;
  utfRoutines?: ReadonlyMap<string, string> | null;
}

/** A COMMON block's member shapes: a matrix's dimensions (null for one
 * not yet known), or an empty tuple for a scalar. */
type Shape = readonly (number | null)[];

/** link_units' checks and C, in parts (LinkedParts). utf_tables and
 * utf_routines are render_utf_targets' tables and routines. Each unit
 * needs a distinct index (compile_unit's index). With stub_missing, a
 * routine no unit defines gets a body that answers from the UTF stubs
 * of a unit test (TUT.md). */
export function linkParts(
  units: readonly Compiler[],
  memoryFiles: readonly string[] = [],
  memoryDicts: readonly string[] = [],
  memoryLocks: readonly MemoryLock[] = [],
  {
    utfAliases = null,
    builtinUsed = [],
    stubMissing = false,
    utfTables = null,
    utfRoutines = null,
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
  if (stubMissing) {
    for (const unit of units) {
      for (const [target, kinds, isFunction] of unit.calls as [Token, CallKinds, boolean][]) {
        if (!routines.has(target.word)) {
          if (!stubs.has(target.word)) {
            stubs.set(target.word, [kinds.map((kind) => Boolean(kind)), isFunction]);
          }
        }
      }
    }
  }
  if (programs.length !== 1) {
    throw new Diagnostic('expected one main program among the input files');
  }
  programs[0]!.needsArguments = units.some((unit) => unit.needsArguments);
  programs[0]!.usesSession = units.some((unit) => unit.usesSession);
  programs[0]!.usesStartupClock = units.some((unit) => unit.usesStartupClock);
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
    for (const [target, kinds, isFunction] of unit.calls as [Token, CallKinds, boolean][]) {
      const stub = stubs.get(target.word);
      if (stub !== undefined) {
        const [formals, stubIsFunction] = stub;
        if (stubIsFunction !== isFunction) {
          unit.error(`calls to '${target.word}' disagree on a result`, target);
        }
        if (!compatibleCallKinds(kinds, formals)) {
          unit.error(`calls to '${target.word}' disagree on their arguments`, target);
        }
        continue;
      }
      if (!routines.has(target.word) || routines.get(target.word)!.isFunction !== isFunction) {
        const kind = isFunction ? 'function' : 'subroutine';
        unit.error(`unknown ${kind} '${target.word}'`, target);
      }
      if (kinds.length !== routines.get(target.word)!.formals.size) {
        unit.error(`wrong argument count for '${target.word}'`, target);
      }
      if (!compatibleCallKinds(kinds, [...routines.get(target.word)!.formals.values()] as boolean[])) {
        unit.error(`scalar/MAT argument mismatch for '${target.word}'`, target);
      }
    }
  }
  const runtime = readRuntime();
  const prototypes = [...routines.values()].map((u) => u.signature() + ';');
  prototypes.push(
    ...[...stubs].map(
      ([name, [kinds, isFunction]]) => routineSignature(routineSymbol(name), kinds, isFunction) + ';',
    ),
  );
  prototypes.push(renderIndirectCalls(units));
  prototypes.push(renderUtfTargets(units, utfAliases, utfTables, utfRoutines));
  prototypes.push(renderExitCallbacks(units));
  prototypes.push(renderCommonSizes(layouts));
  prototypes.push(renderSubroutineExists(units));
  const signatures = new Map<string, readonly boolean[]>();
  for (const [name, u] of routines) {
    signatures.set(routineSymbol(name), [...u.formals.values()] as boolean[]);
  }
  for (const [name, [kinds]] of stubs) {
    signatures.set(routineSymbol(name), kinds);
  }
  prototypes.push(renderEmptyArguments(units, signatures));
  let features = runtimeFeatures(units);
  if (layouts.size) {
    // Only a linked program defines jbc_common_size (render_common_sizes);
    // a unit rendered alone, as the corpus checker does, sizes each
    // block from its own declaration.
    features = [features, '#define JBC_COMMON_SIZES 1'].filter((x) => x !== '').join('\n');
  }
  for (const unit of units) {
    for (const warning of unit.warnings) {
      printStderr(String(warning));
    }
  }
  if (('size' in builtinUsed ? builtinUsed.size : builtinUsed.length) > 0) {
    printStderr(builtinIncludeNote(builtinUsed), '');
  }
  const libraries = units.some((unit) => unit.usesMath) ? ['-lm'] : [];
  return new LinkedParts({
    features: features,
    runtime: runtime,
    prototypes: prototypes,
    rendered: units.map((u): [Compiler, string] => [u, u.render(memoryFiles, memoryDicts, memoryLocks)]),
    stubs: [...stubs].map(([name, [kinds, f]]) => renderUtfStub(name, kinds, f)),
    libraries: libraries,
    signatures: signatures,
    isFunction: new Map<string, boolean>([
      ...[...routines].map(([n, u]): [string, boolean] => [routineSymbol(n), u.isFunction]),
      ...[...stubs].map(([n, [, f]]): [string, boolean] => [routineSymbol(n), f]),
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
export function unitDeclarations(unit: Compiler, parts: LinkedParts): string | null {
  if (!unit.routine) {
    return null;
  }
  let lines: string[] = [];
  if (unit.hasIndirectCall) {
    lines.push(INDIRECT_CALL_DECLARATIONS);
  }
  if (unit.usesSubroutineExists) {
    lines.push(SUBROUTINE_EXISTS_DECLARATION);
  }
  const empty = new Map<string, string>();
  const declared = new Set<string>();
  for (const [target, kinds] of unit.calls as [Token, CallKinds, boolean][]) {
    const symbol = unit.callSymbol(target.word, kinds);
    if (!parts.signatures.has(symbol)) {
      return null;
    }
    const formals = parts.signatures.get(symbol)!;
    if (!declared.has(symbol)) {
      declared.add(symbol);
      lines.push(routineSignature(symbol, formals, parts.isFunction.get(symbol)!) + ';');
    }
    for (let i = 0; i < kinds.length; i++) {
      const kind = kinds[i];
      if (kind === null || kind === undefined) {
        empty.set(emptyArgumentName(symbol, i), formals[i] ? '((jbc_matrix){0})' : EMPTY_SCALAR_ARGUMENT);
      }
    }
  }
  lines = [...lines, ...[...empty].map(([name, value]) => `#define ${name} ${value}`)];
  return lines.join('\n');
}

/** The body of a routine a unit test's program calls but doesn't
 * define: the UTF runtime answers from the test's stubs. */
export function renderUtfStub(name: string, kinds: readonly boolean[], isFunction: boolean): string {
  const args = kinds.map((matrix, i) => (matrix ? `{NULL, arg${i}, 0}` : `{arg${i}, {0}, 0}`)).join(', ');
  const vector = kinds.length ? 'args' : 'NULL';
  let lines = [routineSignature(routineSymbol(name), kinds, isFunction), '{'];
  if (kinds.length) {
    lines.push(`    jbc_utf_argument args[] = {${args}};`);
  }
  const call = `jbc_utf_stub(${cString(name)}, ${kinds.length}, ${vector})`;
  lines.push(isFunction ? `    *result = ${call};` : `    (void)${call};`);
  lines = [...lines, '}', ''];
  return lines.join('\n');
}

export function runtimeFeatures(units: readonly Compiler[]): string {
  const flags: string[] = [];
  if (units.some((unit) => unit.usesCallonexit)) flags.push('#define JBC_CALLONEXIT 1');
  if (units.some((unit) => unit.usesMath)) flags.push('#define JBC_MATH 1');
  if (units.some((unit) => unit.usesExecute)) flags.push('#define JBC_EXECUTE 1');
  if (units.some((unit) => unit.usesPutenv)) flags.push('#define JBC_PUTENV 1');
  if (units.some((unit) => unit.usesRegexp)) flags.push('#define JBC_REGEXP 1');
  if (units.some((unit) => unit.usesXml)) flags.push('#define JBC_XML 1');
  if (units.some((unit) => unit.usesCache)) flags.push('#define JBC_CACHE 1');
  if (units.some((unit) => unit.usesHostInfo)) flags.push('#define JBC_HOST_INFO 1');
  if (units.some((unit) => unit.usesChdir)) flags.push('#define JBC_CHDIR 1');
  if (units.some((unit) => unit.usesHush)) flags.push('#define JBC_HUSH 1');
  if (units.some((unit) => unit.usesTimestamp)) flags.push('#define JBC_TIMESTAMP 1');
  if (units.some((unit) => unit.usesSleep)) flags.push('#define JBC_SLEEP 1');
  if (units.some((unit) => unit.usesSequential)) flags.push('#define JBC_SEQUENTIAL 1');
  if (units.some((unit) => unit.usesSavedLists)) flags.push('#define JBC_SAVED_LISTS 1');
  if (units.some((unit) => unit.usesHashedFiles)) flags.push('#define JBC_HASHED_FILES 1');
  if (units.some((unit) => unit.usesReport)) flags.push('#define JBC_REPORT 1');
  if (units.some((unit) => unit.terminal)) flags.push('#define JBC_TERMINAL 1');
  if (units.some((unit) => unit.usesSession)) flags.push('#define JBC_SESSION 1');
  if (units.some((unit) => unit.usesUserstats)) flags.push('#define JBC_USERSTATS 1');
  if (units.some((unit) => unit.usesUtf)) flags.push('#define JBC_UTF 1');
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

export function runDriverCommand(
  command: readonly string[],
  { verbose }: { verbose: boolean },
  system: DriverSystem,
): { returncode: number } {
  if (verbose) {
    printStderr(shlexJoin(command));
  }
  return { returncode: system.run(command) };
}

export function buildExecutable(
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
    const cFile = new PyPath(directory).join('program.c');
    const binary = new PyPath(directory).join('program');
    system.writeFile(cFile, source);
    const command = [...compiler, '-std=c99', String(cFile), ...libraries, ...flags, '-o', String(binary)];
    const completed = runDriverCommand(command, { verbose: verbose }, system);
    if (completed.returncode) {
      throw new Diagnostic(`C compiler exited with status ${completed.returncode}`);
    }
    system.replace(binary, output);
  } finally {
    system.removeDir(directory);
  }
}
