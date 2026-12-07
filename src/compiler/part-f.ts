// Compiler methods `statement` … `render` (compiler.py lines 5884–7115).

import { Compiler } from './compiler.ts';
import { Token, printStderr, sameItems } from '../core.ts';
import { compareCodePoints } from '../jbc-text.ts';
import { DEFAULT_PRECISION, EXPRESSION_WRITES, STEP_OPERATORS } from '../tables.ts';
import { cString } from '../text.ts';
import { Matrix, matrixDeclarations } from '../matrix.ts';
import { routineParameters } from '../render.ts';

import { componentCallMember, parameter, subroutineName } from './calls.ts';
import { sequence } from './statements.ts';

declare module './compiler.ts' {
  interface Compiler {
    parseUnit(tokens: Token[]): void;
    resetSkippedSteps(target: string, activeFors: readonly number[]): string;
    renderUnit(
      memoryFiles?: Iterable<string>,
      memoryDicts?: Iterable<string>,
      memoryLocks?: Iterable<readonly [string, string]>,
    ): string;
  }
}

Compiler.prototype.parseUnit = function (this: Compiler, tokens: Token[]): void {
  this.hasExpressionWrites = tokens.some(
    (t, i) =>
      (t.kind === 'symbol' && STEP_OPERATORS.has(t.word)) ||
      (t.kind === 'name' && EXPRESSION_WRITES.has(t.word) && tokens[i + 1]!.word === '(') ||
      (this.componentMembers.size > 0 &&
        t.kind === 'name' &&
        tokens[i + 1]!.word === '(' &&
        componentCallMember(this, t.word) !== null) ||
      (t.word === 'CALLC' && tokens[i + 1]!.word === 'JBASESubroutineExist'),
  );
  this.hasUnstructuredJumps = tokens.some(
    (t, n) =>
      t.kind === 'name' &&
      (['GOTO', 'GOSUB'].includes(t.word) ||
        (t.word === 'RETURN' && n + 1 < tokens.length && tokens[n + 1]!.word === 'TO')),
  );
  // GO is also a legal identifier. Resolve tentative assignment diagnostics
  // once we know whether any use actually emitted a jump.
  this.possibleGo = tokens.some(
    (t, i) => t.kind === 'name' && t.word === 'GO' && ['name', 'number'].includes(tokens[i + 1]!.kind),
  );
  this.pendingAssignmentError = null;
  this.tokens = [...tokens];
  this.advance();
  while (this.word === '\n') {
    this.advance();
  }
  if (['SUBROUTINE', 'SUB', 'FUNCTION'].includes(this.word)) {
    const header = this.word;
    this.isFunction = header === 'FUNCTION';
    this.advance();
    this.routine = this.isFunction ? this.identifier() : subroutineName(this);
    if (this.routine.word.startsWith('"')) {
      this.tafcRejects(`a double-quoted ${header} name`, this.routine);
    }
    if (this.word === '(') {
      this.advance();
      if ((this.word as string) === ')') {
        this.tafcRejects(`empty parentheses after ${header} name`);
      }
      while ((this.word as string) !== ')') {
        const [param, isMatrix] = parameter(this);
        if (this.formals.has(param.word)) {
          this.error('duplicate parameter', param);
        }
        const i = this.formals.size;
        this.formals.set(param.word, isMatrix);
        if (isMatrix) {
          this.reservedName(param.word, param);
          this.matrices.set(param.word, new Matrix(`arg${i}`, null));
        } else {
          this.reservedName(param.word, param);
          this.names.set(param.word, `(*frame->arg${i})`);
          this.assigned.add(param.word);
        }
        if ((this.word as string) !== ',') {
          break;
        }
        this.advance();
        if ((this.word as string) === ')') {
          this.error('expected parameter');
        }
      }
      this.expect(')');
    }
    if (![';', '\n'].includes(this.word)) {
      this.error(`expected separator after ${header} declaration`);
    }
  }
  let index = 0;
  for (const [token, shape, block] of matrixDeclarations(tokens)) {
    if (!this.formals.has(token.word)) {
      this.matrices.set(token.word, new Matrix(`declared_matrix${index}`, shape, block));
      this.pendingMatrices.set(token.word, token);
    }
    index += 1;
  }
  sequence(this, new Set(['', 'END']));
  if (this.word === 'END') {
    this.advance();
    while ([';', '\n'].includes(this.word)) {
      this.advance();
    }
    // The reference warns about a stray END after the final END
    // ("END is misplaced", warning 47) and compiles the unit, as
    // in T24 R19 CRS.CHECK.SKIP.ACCOUNT. Other text is an error.
    while (this.word === 'END') {
      const token = this.current;
      printStderr(`${token.path}:${token.line}:${token.column}: warning: END after the final END ignored`);
      this.advance();
      while ([';', '\n'].includes(this.word)) {
        this.advance();
      }
    }
    if (this.word) {
      this.error('unexpected text after final END');
    }
  }
  // Set by this.sequence(), which TypeScript cannot see.
  const pending = this.pendingAssignmentError as readonly [string, Token] | null;
  if (pending && !this.hasGoto) {
    const [message, token] = pending;
    this.error(message, token);
  }
  if (this.hasGoto) {
    // GOTO makes the deferred-read warnings unreliable; keep the
    // component warnings, which do not depend on control flow.
    const kept = this.warnings.filter(
      (w: string) =>
        w.includes("warning: table '") || w.includes('for testing') || w.includes('not declared by its component'),
    );
    this.warnings.splice(0, this.warnings.length, ...kept);
  }
  for (const token of this.pendingMatrices.values()) {
    this.error(`expected a declaration of '${token.word}'`, token);
  }
  for (const [name, target] of this.returnTargets) {
    if (!this.labels.has(name)) {
      this.error(`unknown label '${name}'`, target);
    }
  }
  for (const target of this.references) {
    if (!this.labels.has(target.word)) {
      this.error(`unknown label '${target.word}'`, target);
    }
  }
};

Compiler.prototype.resetSkippedSteps = function (
  this: Compiler,
  target: string,
  activeFors: readonly number[],
): string {
  // A jump can enter a loop that ran before. Discard its stale STEP.
  const entered = this.labels.get(target)!;
  let out = '';
  for (let depth = 1; depth <= entered.length; depth++) {
    const loop = entered[depth - 1]!;
    if (this.savedSteps.has(loop) && !sameItems(entered.slice(0, depth), activeFors.slice(0, depth))) {
      out += `${this.savedSteps.get(loop)} = NULL; `;
    }
  }
  return out;
};

Compiler.prototype.renderUnit = function (
  this: Compiler,
  memoryFiles: Iterable<string> = [],
  memoryDicts: Iterable<string> = [],
  memoryLocks: Iterable<readonly [string, string]> = [],
): string {
  const u = this.unit;
  const fields = routineParameters([...this.formals.values()]).map((arg) => arg + ';');
  if (this.isFunction) {
    fields.push('const char *result;');
  }
  const localScalars: string[] = [];
  for (const [name, var_] of this.names) {
    if (!this.formals.has(name) && !this.commonScalars.has(name)) {
      localScalars.push(var_);
    }
  }
  fields.push(...localScalars.map((var_) => `jbc_variable ${var_.split('->')[1]};`));
  fields.push(...[...this.commons.values()].map((b) => `jbc_variable *${b.field};`));
  fields.push(
    ...[...this.matrices.values()].filter((m) => m.shape != null).map((m) => `struct jbc_slots *${m.field};`),
  );
  fields.push(...[...this.matParameterStorage].sort(compareCodePoints).map((field) => `struct jbc_slots *${field};`));
  const lines: string[] = [
    `struct frame_${u} {`,
    ...(fields.length ? fields : ['char unused;']).map((f) => '    ' + f),
    '};',
  ];
  if (this.clearAssignments != null) {
    lines.push(`static void clear_locals_${u}(struct frame_${u} *frame)`, '{', '    (void)frame;');
    lines.push(...localScalars.map((var_) => `    jbc_assign_value(&${var_}, "0");`));
    for (const field of this.localArrays.keys()) {
      lines.push(
        `    if (frame->${field}) jbc_matrix_fill(frame->${field}->values, ` + `frame->${field}->count, "0");`,
      );
    }
    lines.push('}');
  }
  lines.push(`static int body_${u}(struct frame_${u} *frame, int entry)`, '{');
  lines.push('    (void)frame;', '    (void)entry;');
  if (this.loops !== 0 || this.hasGoto || (this.returnTargets.size > 0 && this.gosubSites.size > 0)) {
    lines.push('    struct jbc_buffer *entry_mark = jbc_buffers;');
    for (const step of [...this.savedSteps.values(), ...this.forCandidates]) {
      lines.push(`    const char *${step} = NULL;`);
    }
    const roots = [...this.names.values()].map((var_) => '&' + var_ + '.value');
    roots.push(...[...this.savedSteps.values()].map((step) => '&' + step));
    roots.push(...this.forCandidates.map((name: string) => '&' + name));
    roots.push('NULL');
    lines.push('    const char **live[] = {' + roots.join(', ') + '};');
  }
  if (this.labels.size > 0) {
    lines.push('    switch (entry) {');
    for (const name of this.labels.keys()) {
      const n = this.targets.get(name);
      lines.push(`    case ${n}: goto label_${n};`);
    }
    lines.push('    }');
  }
  for (let i = 0; i < this.body.length; i++) {
    let line = this.body[i]!;
    if (this.gosubSites.has(i) && this.returnTargets.size > 0) {
      const indent = '    ' + line.slice(0, line.length - line.trimStart().length);
      lines.push(indent + '{');
      lines.push(indent + '    int resume = ' + line.trimStart());
      lines.push(indent + '    if (resume) {');
      lines.push(indent + '        jbc_collect(entry_mark, live);');
      lines.push(indent + '        switch (resume) {');
      const activeFors = this.gosubSites.get(i)!;
      for (const name of this.returnTargets.keys()) {
        const n = this.targets.get(name);
        const resets = this.resetSkippedSteps(name, activeFors);
        lines.push(indent + `        case ${n}: ${resets}goto label_${n};`);
      }
      lines.push(indent + '        }', indent + '    }', indent + '}');
    } else {
      if (this.gotoSites.has(i)) {
        const [gotoTarget, gotoFors] = this.gotoSites.get(i)!;
        const resets = this.resetSkippedSteps(gotoTarget, gotoFors);
        if (resets) {
          const indent = ' '.repeat(line.length - line.trimStart().length);
          line = indent + resets + line.trimStart();
        }
      }
      lines.push('    ' + line);
    }
  }
  lines.push('    return 0;');
  lines.push('}', this.signature(), '{', `    struct frame_${u} frame = {0};`);
  for (let i = 0; i < this.formals.size; i++) {
    lines.push(`    frame.arg${i} = arg${i};`);
  }
  // Before any COMMON storage exists, whose start depends on it.
  if (!this.routine && !this.prime) {
    lines.push('    jbc_emulation_prime = 0;');
  }
  for (const [name, block] of this.commons) {
    lines.push(`    frame.${block.field} = jbc_storage(${block.shapes.length}, ${cString(name)});`);
    lines.push(...block.initializers.map((init: string) => '    ' + init));
  }
  for (const [field, static_] of this.localArrays) {
    if (static_ != null) {
      const [bounds, location] = static_;
      lines.push(
        `    frame.${field} = jbc_matrix_storage(NULL, NULL, ${bounds.length}, ` +
          `(const int[]){${bounds.map(String).join(', ')}}, NULL, ${location});`,
      );
    }
  }
  if (!this.routine) {
    // The default select list an EXECUTE caller passed.
    lines.push('    jbc_init_lists();');
    if (this.usesStartupClock) {
      lines.push('    jbc_init_startup_clock();');
    }
    if (this.usesSession) {
      lines.push('    jbc_init_session();');
    }
    if (this.needsArguments) {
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
  if (this.routine) {
    lines.push('    int saved_precision = jbc_precision;');
  }
  const precision = this.defaultPrecision == null ? DEFAULT_PRECISION : this.defaultPrecision;
  lines.push(`    jbc_precision = ${precision};`);
  const seqScope = Boolean(this.routine) && (this.usesSequential || this.calls.length > 0 || this.hasIndirectCall);
  if (seqScope) {
    lines.push('#ifdef JBC_SEQUENTIAL', '    ++jbc_seq_depth;', '#endif');
  }
  lines.push(`    body_${u}(&frame, 0);`);
  if (this.opensLocalFiles) {
    lines.push('    jbc_close_local_files(&frame);');
  }
  if (this.routine) {
    lines.push('    jbc_precision = saved_precision;');
  }
  if (this.isFunction) {
    lines.push('    *result = frame.result ? frame.result : "";');
  }
  for (const field of this.localArrays.keys()) {
    lines.push(`    if (frame.${field}) jbc_release(frame.${field}->values);`);
  }
  for (const field of [...this.matParameterStorage].sort(compareCodePoints)) {
    lines.push(`    if (frame.${field}) jbc_release(frame.${field}->values);`);
  }
  if (seqScope) {
    const roots: string[] = [];
    let i = 0;
    for (const matrix of this.formals.values()) {
      if (!matrix) {
        roots.push(`&arg${i}->value`);
      }
      i += 1;
    }
    if (this.isFunction) {
      roots.push('result');
    }
    roots.push('NULL');
    lines.push(
      '#ifdef JBC_SEQUENTIAL',
      '    jbc_leave_sequential((const char **[]){' + roots.join(', ') + '});',
      '#endif',
    );
  }
  if (!this.routine) {
    lines.push('    jbc_finish();', '    return 0;');
  }
  return [...lines, '}', ''].join('\n');
};
