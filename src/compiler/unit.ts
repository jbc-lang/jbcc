// A whole unit: its header and parameters, its statements and the checks
// at its end, and its C (the frame, the body function and the entry
// point).

import type { Compiler } from './compiler.ts';
import { Token, printStderr, sameItems } from '../core.ts';
import { compareCodePoints } from '../jbc-text.ts';
import { DEFAULT_PRECISION, EXPRESSION_WRITES, STEP_OPERATORS } from '../tables.ts';
import { cString } from '../text.ts';
import { Matrix, matrixDeclarations } from '../matrix.ts';
import { routineParameters } from '../render.ts';
import { componentCallMember, parameter, subroutineName } from './calls.ts';
import { sequence } from './statements.ts';

export function parseUnit(c: Compiler, tokens: Token[]): void {
  c.hasExpressionWrites = tokens.some(
    (t, i) =>
      (t.kind === 'symbol' && STEP_OPERATORS.has(t.word)) ||
      (t.kind === 'name' && EXPRESSION_WRITES.has(t.word) && tokens[i + 1]!.word === '(') ||
      (c.componentMembers.size > 0 &&
        t.kind === 'name' &&
        tokens[i + 1]!.word === '(' &&
        componentCallMember(c, t.word) !== null) ||
      (t.word === 'CALLC' && tokens[i + 1]!.word === 'JBASESubroutineExist'),
  );
  c.hasUnstructuredJumps = tokens.some(
    (t, n) =>
      t.kind === 'name' &&
      (['GOTO', 'GOSUB'].includes(t.word) ||
        (t.word === 'RETURN' && n + 1 < tokens.length && tokens[n + 1]!.word === 'TO')),
  );
  // GO is also a legal identifier. Resolve tentative assignment diagnostics
  // once we know whether any use actually emitted a jump.
  c.possibleGo = tokens.some(
    (t, i) => t.kind === 'name' && t.word === 'GO' && ['name', 'number'].includes(tokens[i + 1]!.kind),
  );
  c.pendingAssignmentError = null;
  c.tokens = [...tokens];
  c.advance();
  while (c.word === '\n') {
    c.advance();
  }
  if (['SUBROUTINE', 'SUB', 'FUNCTION'].includes(c.word)) {
    const header = c.word;
    c.isFunction = header === 'FUNCTION';
    c.advance();
    c.routine = c.isFunction ? c.identifier() : subroutineName(c);
    if (c.routine.word.startsWith('"')) {
      c.tafcRejects(`a double-quoted ${header} name`, c.routine);
    }
    if (c.word === '(') {
      c.advance();
      if ((c.word as string) === ')') {
        c.tafcRejects(`empty parentheses after ${header} name`);
      }
      while ((c.word as string) !== ')') {
        const [param, isMatrix] = parameter(c);
        if (c.formals.has(param.word)) {
          c.error('duplicate parameter', param);
        }
        const i = c.formals.size;
        c.formals.set(param.word, isMatrix);
        if (isMatrix) {
          c.reservedName(param.word, param);
          c.matrices.set(param.word, new Matrix(`arg${i}`, null));
        } else {
          c.reservedName(param.word, param);
          c.names.set(param.word, `(*frame->arg${i})`);
          c.assigned.add(param.word);
        }
        if ((c.word as string) !== ',') {
          break;
        }
        c.advance();
        if ((c.word as string) === ')') {
          c.error('expected parameter');
        }
      }
      c.expect(')');
    }
    if (![';', '\n'].includes(c.word)) {
      c.error(`expected separator after ${header} declaration`);
    }
  }
  let index = 0;
  for (const [token, shape, block] of matrixDeclarations(tokens)) {
    if (!c.formals.has(token.word)) {
      c.matrices.set(token.word, new Matrix(`declared_matrix${index}`, shape, block));
      c.pendingMatrices.set(token.word, token);
    }
    index += 1;
  }
  sequence(c, new Set(['', 'END']));
  if (c.word === 'END') {
    c.advance();
    while ([';', '\n'].includes(c.word)) {
      c.advance();
    }
    // The reference warns about a stray END after the final END
    // ("END is misplaced", warning 47) and compiles the unit, as
    // in T24 R19 CRS.CHECK.SKIP.ACCOUNT. Other text is an error.
    while (c.word === 'END') {
      const token = c.current;
      printStderr(`${token.path}:${token.line}:${token.column}: warning: END after the final END ignored`);
      c.advance();
      while ([';', '\n'].includes(c.word)) {
        c.advance();
      }
    }
    if (c.word) {
      c.error('unexpected text after final END');
    }
  }
  // Set by this.sequence(), which TypeScript cannot see.
  const pending = c.pendingAssignmentError as readonly [string, Token] | null;
  if (pending && !c.hasGoto) {
    const [message, token] = pending;
    c.error(message, token);
  }
  if (c.hasGoto) {
    // GOTO makes the deferred-read warnings unreliable; keep the
    // component warnings, which do not depend on control flow.
    const kept = c.warnings.filter(
      (w: string) =>
        w.includes("warning: table '") || w.includes('for testing') || w.includes('not declared by its component'),
    );
    c.warnings.splice(0, c.warnings.length, ...kept);
  }
  for (const token of c.pendingMatrices.values()) {
    c.error(`expected a declaration of '${token.word}'`, token);
  }
  for (const [name, target] of c.returnTargets) {
    if (!c.labels.has(name)) {
      c.error(`unknown label '${name}'`, target);
    }
  }
  for (const target of c.references) {
    if (!c.labels.has(target.word)) {
      c.error(`unknown label '${target.word}'`, target);
    }
  }
}

export function renderUnit(
  c: Compiler,
  memoryFiles: Iterable<string> = [],
  memoryDicts: Iterable<string> = [],
  memoryLocks: Iterable<readonly [string, string]> = [],
): string {
  const u = c.unit;
  const fields = routineParameters([...c.formals.values()]).map((arg) => arg + ';');
  if (c.isFunction) {
    fields.push('const char *result;');
  }
  const localScalars: string[] = [];
  for (const [name, var_] of c.names) {
    if (!c.formals.has(name) && !c.commonScalars.has(name)) {
      localScalars.push(var_);
    }
  }
  fields.push(...localScalars.map((var_) => `jbc_variable ${var_.split('->')[1]};`));
  fields.push(...[...c.commons.values()].map((b) => `jbc_variable *${b.field};`));
  fields.push(...[...c.matrices.values()].filter((m) => m.shape != null).map((m) => `struct jbc_slots *${m.field};`));
  fields.push(...[...c.matParameterStorage].sort(compareCodePoints).map((field) => `struct jbc_slots *${field};`));
  const lines: string[] = [
    `struct frame_${u} {`,
    ...(fields.length ? fields : ['char unused;']).map((f) => '    ' + f),
    '};',
  ];
  if (c.clearAssignments != null) {
    lines.push(`static void clear_locals_${u}(struct frame_${u} *frame)`, '{', '    (void)frame;');
    lines.push(...localScalars.map((var_) => `    jbc_assign_value(&${var_}, "0");`));
    for (const field of c.localArrays.keys()) {
      lines.push(
        `    if (frame->${field}) jbc_matrix_fill(frame->${field}->values, ` + `frame->${field}->count, "0");`,
      );
    }
    lines.push('}');
  }
  lines.push(`static int body_${u}(struct frame_${u} *frame, int entry)`, '{');
  lines.push('    (void)frame;', '    (void)entry;');
  if (c.loops !== 0 || c.hasGoto || (c.returnTargets.size > 0 && c.gosubSites.size > 0)) {
    lines.push('    struct jbc_buffer *entry_mark = jbc_buffers;');
    for (const step of [...c.savedSteps.values(), ...c.forCandidates]) {
      lines.push(`    const char *${step} = NULL;`);
    }
    const roots = [...c.names.values()].map((var_) => '&' + var_ + '.value');
    roots.push(...[...c.savedSteps.values()].map((step) => '&' + step));
    roots.push(...c.forCandidates.map((name: string) => '&' + name));
    roots.push('NULL');
    lines.push('    const char **live[] = {' + roots.join(', ') + '};');
  }
  if (c.labels.size > 0) {
    lines.push('    switch (entry) {');
    for (const name of c.labels.keys()) {
      const n = c.targets.get(name);
      lines.push(`    case ${n}: goto label_${n};`);
    }
    lines.push('    }');
  }
  for (let i = 0; i < c.body.length; i++) {
    let line = c.body[i]!;
    if (c.gosubSites.has(i) && c.returnTargets.size > 0) {
      const indent = '    ' + line.slice(0, line.length - line.trimStart().length);
      lines.push(indent + '{');
      lines.push(indent + '    int resume = ' + line.trimStart());
      lines.push(indent + '    if (resume) {');
      lines.push(indent + '        jbc_collect(entry_mark, live);');
      lines.push(indent + '        switch (resume) {');
      const activeFors = c.gosubSites.get(i)!;
      for (const name of c.returnTargets.keys()) {
        const n = c.targets.get(name);
        const resets = resetSkippedSteps(c, name, activeFors);
        lines.push(indent + `        case ${n}: ${resets}goto label_${n};`);
      }
      lines.push(indent + '        }', indent + '    }', indent + '}');
    } else {
      if (c.gotoSites.has(i)) {
        const [gotoTarget, gotoFors] = c.gotoSites.get(i)!;
        const resets = resetSkippedSteps(c, gotoTarget, gotoFors);
        if (resets) {
          const indent = ' '.repeat(line.length - line.trimStart().length);
          line = indent + resets + line.trimStart();
        }
      }
      lines.push('    ' + line);
    }
  }
  lines.push('    return 0;');
  lines.push('}', c.signature(), '{', `    struct frame_${u} frame = {0};`);
  for (let i = 0; i < c.formals.size; i++) {
    lines.push(`    frame.arg${i} = arg${i};`);
  }
  // Before any COMMON storage exists, whose start depends on it.
  if (!c.routine && !c.prime) {
    lines.push('    jbc_emulation_prime = 0;');
  }
  for (const [name, block] of c.commons) {
    lines.push(`    frame.${block.field} = jbc_storage(${block.shapes.length}, ${cString(name)});`);
    lines.push(...block.initializers.map((init: string) => '    ' + init));
  }
  for (const [field, static_] of c.localArrays) {
    if (static_ != null) {
      const [bounds, location] = static_;
      lines.push(
        `    frame.${field} = jbc_matrix_storage(NULL, NULL, ${bounds.length}, ` +
          `(const int[]){${bounds.map(String).join(', ')}}, NULL, ${location});`,
      );
    }
  }
  if (!c.routine) {
    // The default select list an EXECUTE caller passed.
    lines.push('    jbc_init_lists();');
    if (c.features.startupClock) {
      lines.push('    jbc_init_startup_clock();');
    }
    if (c.features.session) {
      lines.push('    jbc_init_session();');
    }
    if (c.needsArguments) {
      lines.push('    jbc_init_arguments(argc, argv);');
    }
    for (const [section, names] of [
      ['', memoryFiles],
      ['DICT', memoryDicts],
    ] as const) {
      for (const name of names) {
        lines.push(`    jbc_create_memory_file(${cString(section)}, ${cString(name)});`);
      }
    }
    for (const [name, key] of memoryLocks) {
      lines.push(`    jbc_seed_memory_lock(${cString(name)}, ${cString(key)});`);
    }
  }
  // Each unit runs at its own precision: the first PRECISION in it, or
  // 4. A routine restores its caller's on return (observed TAFC run).
  if (c.routine) {
    lines.push('    int saved_precision = jbc_precision;');
  }
  const precision = c.defaultPrecision == null ? DEFAULT_PRECISION : c.defaultPrecision;
  lines.push(`    jbc_precision = ${precision};`);
  const seqScope = Boolean(c.routine) && (c.features.sequential || c.calls.length > 0 || c.hasIndirectCall);
  if (seqScope) {
    lines.push('#ifdef JBC_SEQUENTIAL', '    ++jbc_seq_depth;', '#endif');
  }
  lines.push(`    body_${u}(&frame, 0);`);
  if (c.opensLocalFiles) {
    lines.push('    jbc_close_local_files(&frame);');
  }
  if (c.routine) {
    lines.push('    jbc_precision = saved_precision;');
  }
  if (c.isFunction) {
    lines.push('    *result = frame.result ? frame.result : "";');
  }
  for (const field of c.localArrays.keys()) {
    lines.push(`    if (frame.${field}) jbc_release(frame.${field}->values);`);
  }
  for (const field of [...c.matParameterStorage].sort(compareCodePoints)) {
    lines.push(`    if (frame.${field}) jbc_release(frame.${field}->values);`);
  }
  if (seqScope) {
    const roots: string[] = [];
    let i = 0;
    for (const matrix of c.formals.values()) {
      if (!matrix) {
        roots.push(`&arg${i}->value`);
      }
      i += 1;
    }
    if (c.isFunction) {
      roots.push('result');
    }
    roots.push('NULL');
    lines.push(
      '#ifdef JBC_SEQUENTIAL',
      '    jbc_leave_sequential((const char **[]){' + roots.join(', ') + '});',
      '#endif',
    );
  }
  if (!c.routine) {
    lines.push('    jbc_finish();', '    return 0;');
  }
  return [...lines, '}', ''].join('\n');
}

export function resetSkippedSteps(c: Compiler, target: string, activeFors: readonly number[]): string {
  // A jump can enter a loop that ran before. Discard its stale STEP.
  const entered = c.labels.get(target)!;
  let out = '';
  for (let depth = 1; depth <= entered.length; depth++) {
    const loop = entered[depth - 1]!;
    if (c.savedSteps.has(loop) && !sameItems(entered.slice(0, depth), activeFors.slice(0, depth))) {
      out += `${c.savedSteps.get(loop)} = NULL; `;
    }
  }
  return out;
}
