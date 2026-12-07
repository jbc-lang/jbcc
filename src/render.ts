// compiler.py lines 7116-7417: the program-level C that links units
// together (routine symbols, indirect calls, UTF targets, COMMON sizes,
// exit callbacks, SUBROUTINE.EXISTS).

import type { Token } from './core.ts';
import { encodeUtf8 } from './core.ts';
import { PyError } from './py.ts';
import { compareCodePoints } from './jbc-text.ts';
import { cString } from './text.ts';
import type { Compiler } from './compiler/index.ts';

/** A call's argument kinds: true for MAT, false for scalar, null for an
 * omitted (empty) argument. */
export type CallKinds = readonly (boolean | null)[];

export function routineSymbol(name: string): string {
  // name.encode("utf8").hex(): strict UTF-8, as Python's encode.
  let hex = '';
  for (const b of encodeUtf8(name)) hex += b.toString(16).padStart(2, '0');
  return 'routine_' + hex;
}

export function routineParameters(kinds: readonly (boolean | null)[]): string[] {
  return kinds.map((matrix, i) => (matrix ? `jbc_matrix arg${i}` : `jbc_variable *arg${i}`));
}

export function routineSignature(
  symbol: string,
  kinds: readonly (boolean | null)[],
  isFunction: boolean,
): string {
  const params = isFunction ? ['const char **result'] : [];
  params.push(...routineParameters(kinds));
  return `void ${symbol}(${params.length ? params.join(', ') : 'void'})`;
}

export function argumentFields(kinds: readonly (boolean | null)[]): string[] {
  return kinds.map((matrix) => (matrix ? 'matrix' : 'scalar'));
}

export const EMPTY_SCALAR_ARGUMENT = '(&(jbc_variable){"", 0, 0})';

export function emptyArgumentName(symbol: string, index: number): string {
  return `JBCC_EMPTY_${symbol}_${index}`;
}

export function directArguments(symbol: string, args: readonly string[], kinds: CallKinds): string[] {
  const out: string[] = [];
  // zip(args, kinds) stops at the shorter.
  const n = Math.min(args.length, kinds.length);
  for (let i = 0; i < n; i++) {
    const arg = args[i]!;
    const kind = kinds[i];
    out.push(kind === null || kind === undefined ? emptyArgumentName(symbol, i) : arg);
  }
  return out;
}

export function compatibleCallKinds(actual: CallKinds, expected: CallKinds): boolean {
  if (actual.length !== expected.length) return false;
  for (let i = 0; i < actual.length; i++) {
    const a = actual[i];
    const b = expected[i];
    if (!(a === null || a === undefined || a === b)) return false;
  }
  return true;
}

/** signatures[symbol], raising KeyError as the Python dict does. */
function signatureOf(
  signatures: ReadonlyMap<string, readonly boolean[]>,
  symbol: string,
): readonly boolean[] {
  const found = signatures.get(symbol);
  if (found === undefined) throw new PyError('KeyError', `'${symbol}'`);
  return found;
}

export function renderEmptyArguments(
  units: readonly Compiler[],
  signatures: ReadonlyMap<string, readonly boolean[]>,
): string {
  const definitions = new Map<string, string>();
  for (const unit of units) {
    for (const [target, kinds] of unit.calls as [Token, CallKinds, boolean][]) {
      const symbol = unit.callSymbol(target.word, kinds);
      for (let i = 0; i < kinds.length; i++) {
        const kind = kinds[i];
        if (kind === null || kind === undefined) {
          const matrix = signatureOf(signatures, symbol)[i];
          definitions.set(
            emptyArgumentName(symbol, i),
            matrix ? '((jbc_matrix){0})' : EMPTY_SCALAR_ARGUMENT,
          );
        }
      }
    }
  }
  return [...definitions].map(([name, value]) => `#define ${name} ${value}`).join('\n');
}

export function kindString(kinds: CallKinds): string {
  return cString(
    kinds.map((matrix) => (matrix === null || matrix === undefined ? 'E' : matrix ? 'M' : 'S')).join(''),
  );
}

export function renderIndirectCalls(units: readonly Compiler[]): string {
  if (!units.some((unit) => unit.hasIndirectCall)) {
    return '';
  }
  const lines = [
    'typedef union { jbc_variable *scalar; jbc_matrix matrix; } jbc_argument;',
    'int jbc_match_call_kinds(const char *actual, const char *expected)',
    '{',
    '    for (; *actual && *expected; ++actual, ++expected)',
    "        if (*actual != 'E' && *actual != *expected) return 0;",
    '    return *actual == *expected;',
    '}',
    'static void jbc_call_indirect(const char *name, const char *kinds, const jbc_argument *args,',
    '                              const char *file, int line, int column)',
    '{',
    '    (void)kinds;',
    '    (void)args;',
    '    const char *message = "unknown subroutine";',
  ];
  for (const unit of units) {
    if (!unit.routine || unit.isFunction) {
      continue;
    }
    const name = unit.routine.word;
    const kinds = [...unit.formals.values()] as boolean[];
    const args = kinds
      .map((matrix, i) =>
        matrix ? `(kinds[${i}] == 'E' ? (jbc_matrix){0} : args[${i}].matrix)` : `args[${i}].scalar`,
      )
      .join(', ');
    lines.push(
      `    if (strcmp(name, ${cString(name, unit.encoding)}) == 0) {`,
      `        if (jbc_match_call_kinds(kinds, ${kindString(kinds)})) {`,
      `            ${routineSymbol(name)}(${args});`,
      '            return;',
      '        }',
      '        message = "incompatible arguments for subroutine";',
      '    }',
    );
  }
  // In a unit test build, a routine the program lacks answers from the
  // test's stubs, as T24 code CALLs @methodName with a name the test
  // stubs (PP InwardMappingFramework.executeBulkLevel, 'ack.api').
  lines.push(
    '#ifdef JBC_UTF',
    '    if (!strcmp(message, "unknown subroutine")) {',
    '        int count = (int)strlen(kinds);',
    '        jbc_utf_argument utf_args[count ? count : 1];',
    '        for (int i = 0; i < count; ++i)',
    "            utf_args[i] = kinds[i] == 'M' ? (jbc_utf_argument){NULL, args[i].matrix, 0}",
    "                          : kinds[i] == 'S' ? (jbc_utf_argument){args[i].scalar, {0}, 0}",
    '                                            : (jbc_utf_argument){NULL, {0}, 0};',
    '        jbc_utf_stub(name, count, utf_args);',
    '        return;',
    '    }',
    '#endif',
  );
  lines.push(
    `    fprintf(stderr, "%s:%d:%d: %s '%s'\\n", file, line, column, message, name);`,
    '    jbc_terminate(EXIT_FAILURE);',
    '}',
  );
  return lines.join('\n');
}

/** jbc_utf_call_target for UTF.runTest: each SUBROUTINE or FUNCTION of
 * the program by name, with the test's parameters as its arguments.
 * aliases maps other target names, such as an R19 component method
 * (AA.Account.AccountMaintain), to the routine that implements it.
 * tables maps R19 component tables, as component calls name them, to
 * their T24 files, for the UTF records (jbc_utf_table_file), and
 * routines maps R19 component methods, as component calls name them, to
 * the routines that implement them, which stubs may name instead
 * (jbc_utf_routine_name). */
export function renderUtfTargets(
  units: readonly Compiler[],
  aliases: ReadonlyMap<string, string> | null = null,
  tables: ReadonlyMap<string, string> | null = null,
  routines: ReadonlyMap<string, string> | null = null,
): string {
  if (!units.some((unit) => unit.usesUtf)) {
    return '';
  }
  const lines = [
    'const char *jbc_utf_table_file(const char *table)',
    '{',
    '    (void)table;',
    ...[...(tables ?? new Map<string, string>())].sort(([a], [b]) => compareCodePoints(a, b)).map(
      ([name, file]) => `    if (!strcmp(table, ${cString(name)})) return ${cString(file)};`,
    ),
    '    return NULL;',
    '}',
    'const char *jbc_utf_routine_name(const char *method)',
    '{',
    '    (void)method;',
    ...[...(routines ?? new Map<string, string>())].sort(([a], [b]) => compareCodePoints(a, b)).map(
      ([name, routine]) => `    if (!strcmp(method, ${cString(name)})) return ${cString(routine)};`,
    ),
    '    return NULL;',
    '}',
    'int jbc_utf_call_target(const char *name, int count, const jbc_utf_argument *params,',
    '                        const char **result)',
    '{',
    '    (void)name;',
    '    (void)count;',
    '    (void)params;',
    '    (void)result;',
  ];
  const aliasesOf = new Map<string, string[]>();
  for (const [alias, routine] of aliases ?? new Map<string, string>()) {
    let list = aliasesOf.get(routine);
    if (list === undefined) {
      list = [];
      aliasesOf.set(routine, list);
    }
    list.push(alias);
  }
  for (const unit of units) {
    if (!unit.routine) {
      continue;
    }
    const kinds = [...unit.formals.values()] as boolean[];
    // A scalar parameter for a MAT formal gives the routine a matrix of
    // its fields (jbc_utf_scalar_matrix).
    const fits = [
      `count <= ${kinds.length}`,
      ...kinds.flatMap((matrix, i) => (!matrix ? [`(count <= ${i} || params[${i}].scalar)`] : [])),
    ].join(' && ');
    const args = kinds.map((matrix, i) =>
      matrix ? `matrices[${i}]` : `(count > ${i} ? params[${i}].scalar : &spare[${i}])`,
    );
    const loose = kinds.flatMap((matrix, i) => (matrix ? [i] : []));
    if (unit.isFunction) {
      args.unshift('result');
    }
    const names = [unit.routine.word, ...[...(aliasesOf.get(unit.routine.word) ?? [])].sort(compareCodePoints)];
    const matches = names.map((n) => `strcmp(name, ${cString(n, unit.encoding)}) == 0`).join(' || ');
    lines.push(
      `    if (${matches}) {`,
      `        if (!(${fits})) return -1;`,
      ...(kinds.some((matrix) => !matrix)
        ? [
            `        jbc_variable spare[${kinds.length}];`,
            `        for (int i = 0; i < ${kinds.length}; ++i) spare[i] = (jbc_variable){"", 0, 0};`,
          ]
        : []),
      ...(loose.length
        ? [
            `        jbc_matrix matrices[${kinds.length}] = {{0}};`,
            ...loose.map(
              (i) =>
                `        if (count > ${i}) matrices[${i}] = params[${i}].scalar` +
                ` ? jbc_utf_scalar_matrix(params[${i}].scalar) : params[${i}].matrix;`,
            ),
          ]
        : []),
      `        ${routineSymbol(unit.routine.word)}(${args.join(', ')});`,
      ...loose.map(
        (i) =>
          `        if (count > ${i} && params[${i}].scalar) jbc_utf_scalar_back(params[${i}].scalar, matrices[${i}]);`,
      ),
      '        return 1;',
      '    }',
    );
  }
  lines.push('    return 0;', '}');
  return lines.join('\n');
}

/** jbc_common_size: the most members any unit declares for each named
 * COMMON block, so that its storage holds them all whichever unit runs
 * first (tests/tafc/common-members.b), or 0. Every program defines it,
 * as the runtime compiled once with every feature calls it (jbc.h). */
export function renderCommonSizes(layouts: ReadonlyMap<string, readonly unknown[]>): string {
  let lines = ['size_t jbc_common_size(const char *name)', '{', '    (void)name;'];
  for (const [name, shapes] of [...layouts].sort(([a], [b]) => compareCodePoints(a, b))) {
    lines.push(`    if (!strcmp(name, ${cString(name)})) return ${shapes.length};`);
  }
  lines = [...lines, '    return 0;', '}'];
  return lines.join('\n');
}

/** jbc_find_exit_callback: the routine CALLONEXIT names, or NULL. Every
 * program defines it (jbc.h). */
export function renderExitCallbacks(units: readonly Compiler[]): string {
  const lines = [
    'jbc_exit_callback jbc_find_exit_callback(const char *name, size_t length)',
    '{',
    '    (void)name;',
    '    (void)length;',
  ];
  for (const unit of units.some((u) => u.usesCallonexit) ? units : []) {
    const formals = [...unit.formals.values()];
    if (!unit.routine || unit.isFunction || !(formals.length === 1 && formals[0] === false)) {
      continue;
    }
    const name = unit.routine.word;
    const literal = cString(name, unit.encoding);
    lines.push(`    if (length == sizeof ${literal} - 1 && !memcmp(name, ${literal}, length))`);
    lines.push(`        return ${routineSymbol(name)};`);
  }
  lines.push('    return NULL;', '}');
  return lines.join('\n');
}

export function renderSubroutineExists(units: readonly Compiler[]): string {
  if (!units.some((unit) => unit.usesSubroutineExists)) {
    return '';
  }
  const lines = [
    'static const char *jbc_subroutine_exists(const char *name, jbc_variable *info)',
    '{',
    '    (void)name;',
    '    jbc_assign_value(info, "");',
  ];
  for (const unit of units) {
    if (unit.routine && !unit.isFunction) {
      const name = cString(unit.routine.word, unit.encoding);
      lines.push(`    if (!strcmp(name, ${name})) return "1";`);
    }
  }
  lines.push('    return "0";', '}');
  return lines.join('\n');
}
