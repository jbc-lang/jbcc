// Compiler methods expression … sequential_statement (compiler.py lines
// 2896–4049), attached to the class declared in ./core.ts.

import { Compiler } from './core.ts';
import { type Expr, NumericConstant, Token } from '../core.ts';
import { PyError, at, contains, lower, lstrip, pyEquals, tupleKey } from '../py.ts';
import {
  ASSIGNMENT_PREFIXES,
  COMPARISONS,
  CONCATENATION,
  FORMAT_BOUNDARIES,
  FORMAT_PRECEDENCE,
  LOGICAL,
  LOOP_BOUNDARIES,
  OUTPUT_END,
  PRECEDENCE,
  RESERVED_WORDS,
  REUSE_OPERATORS,
  SEQUENTIAL_CHECKED,
  foldConstants,
} from '../tables.ts';
import { cString } from '../text.ts';

/** A Python tuple or set of words that is only tested with `in`. */
type Stops = ReadonlySet<string> | readonly string[];

// ------------------------------------------------- local Python helpers

/** dict[key], raising KeyError when the key is missing. */
function item<V>(map: ReadonlyMap<string, V>, key: string): V {
  if (!map.has(key)) throw new PyError('KeyError', `'${key}'`);
  return map.get(key) as V;
}

/** a | b for sets. */
function union<T>(a: Iterable<T>, b: Iterable<T>): Set<T> {
  const result = new Set<T>(a);
  for (const value of b) result.add(value);
  return result;
}

/** a & b for sets. */
function intersection<T>(a: Iterable<T>, b: { has(value: T): boolean }): Set<T> {
  const result = new Set<T>();
  for (const value of a) if (b.has(value)) result.add(value);
  return result;
}

/** a - b for sets. */
function difference<T>(a: Iterable<T>, b: { has(value: T): boolean }): Set<T> {
  const result = new Set<T>();
  for (const value of a) if (!b.has(value)) result.add(value);
  return result;
}

/** a &= b: keeps the same set object, as Python's in-place operator. */
function intersectInPlace<T>(a: Set<T>, b: { has(value: T): boolean }): void {
  for (const value of [...a]) if (!b.has(value)) a.delete(value);
}

/** set.update(values). */
function update<T>(a: Set<T>, values: Iterable<T>): void {
  for (const value of values) a.add(value);
}

declare module './core.ts' {
  interface Compiler {
    expression(
      minimum?: number,
      colonStops?: Stops,
      locateSource?: boolean,
      formatStops?: Stops,
    ): Expr;
    isFormatMask(): boolean;
    missingConcatOperand(): boolean;
    expressionTail(
      left: Expr,
      minimum?: number,
      colonStops?: Stops,
      locateSource?: boolean,
      reuseLeft?: boolean,
      formatStops?: Stops,
    ): Expr;
    logicalExpression(
      left: Expr,
      operator: string,
      colonStops: Stops,
      locateSource: boolean,
      formatStops: Stops,
    ): string;
    conditionalExpression(): string;
    temporary(call: Expr): string;
    arithmetic(token: Token, left: Expr, right: Expr, op: string): string;
    clause(opening: Token | null, inlineStops?: Set<string> | null): void;
    conditional(): void;
    conditionalArms(
      opening: Token,
      condition: string,
      expression?: Expr | null,
      defaultElse?: (() => void) | null,
    ): void;
    variableSlot(token: Token): string;
    changeOrConvertStatement(): void;
    arrayUpdateFunction(): string;
    insStatement(): void;
    delStatement(): void;
    removeSourceSlot(source: Token): string;
    removeExpression(): string;
    removeStatement(): void;
    findStatement(): void;
    statementWord(word: string): boolean;
    groupstoreStatement(): void;
    locateStatement(): void;
    locateFunctionAhead(): boolean;
    locateFunction(opening: Token): void;
    locateCall(
      opening: Token,
      needle: Expr,
      source: Expr,
      coordinates: Expr[],
      start: Expr | null,
      order: Expr,
      target: Token,
    ): void;
    deleteStatement(): void;
    clearfileStatement(): void;
    handleName(start?: Token | null): void;
    fileHandleExpression(): Expr;
    optionalFileHandle(): Expr;
    fileLockStatement(): void;
    fileErrorAndLockArms(opening: Token, call: string, setting: string): void;
    fileErrorArm(opening: Token, call: string, setting: string): void;
    atProgramEnd(): boolean;
    fileFailed(opening: Token): string;
    fileFailureArguments(opening: Token): string;
    fileSetting(): string;
    calljStatement(): void;
    transactionStatement(): void;
    executeStatement(stops: Stops): void;
    tapeUnit(): Expr | null;
    tapeChannel(unit: Expr | null, keywords?: readonly string[]): Expr;
    ignoredExpression(): void;
    tapeStatement(): void;
    sequentialStatement(): void;
  }
}

Compiler.prototype.expression = function (
  this: Compiler,
  minimum = 1,
  colonStops: Stops = [],
  locateSource = false,
  formatStops: Stops = [],
): Expr {
  let reuseLeft = this.isReuseCall();
  let left: Expr;
  if (reuseLeft) {
    left = this.reuseScalar();
    if (!REUSE_OPERATORS.has(this.word) || minimum > item(PRECEDENCE, this.word)) {
      // Elsewhere REUSE of a value is the value, as TAFC PB201214
      // gives REUSE(2) + 3 as 5 (tests/tafc/reuse-scalars.b).
      reuseLeft = false;
    }
  } else {
    left = this.primary(locateSource);
  }
  return this.expressionTail(left, minimum, colonStops, locateSource, reuseLeft, formatStops);
};

Compiler.prototype.isFormatMask = function (this: Compiler): boolean {
  if (this.current.kind === 'string' || this.current.kind === 'number') {
    return true;
  }
  if (this.current.kind !== 'name' || FORMAT_BOUNDARIES.has(this.word)) {
    return false;
  }
  if (this.following!.word === '(') {
    return this.matrices.has(this.word);
  }
  return this.names.has(this.word) || this.hasUnstructuredJumps;
};

Compiler.prototype.missingConcatOperand = function (this: Compiler): boolean {
  if (
    this.current.kind === 'array_close' ||
    ['', ':', ',', ')', ']', ';', '\n'].includes(this.word)
  ) {
    return true;
  }
  if (PRECEDENCE.has(this.word)) {
    return this.word !== '+' && this.word !== '-';
  }
  // jbccom's grammar ends an expression at a colon (resultant ':'), so
  // a reserved word after one, not called, starts the next clause:
  // EXECUTE 'X': PASSLIST L passes L (T24 EB.COMPILE).
  if (
    !this.tafjSyntax &&
    this.current.kind === 'name' &&
    RESERVED_WORDS.has(this.word) &&
    this.following!.word !== '('
  ) {
    return true;
  }
  // IN with a parenthesized operand can also be a statement delimiter.
  if (this.word === 'IN' && this.following!.word === '(' && at(this.tokens, 1).word === ')') {
    return false;
  }
  return (
    FORMAT_BOUNDARIES.has(this.word) &&
    !this.names.has(this.word) &&
    !this.matrices.has(this.word) &&
    !this.functions.has(this.word)
  );
};

Compiler.prototype.expressionTail = function (
  this: Compiler,
  left: Expr,
  minimum = 1,
  colonStops: Stops = [],
  locateSource = false,
  reuseLeft = false,
  formatStops: Stops = [],
): Expr {
  while (this.current.kind !== 'array_open' && this.current.kind !== 'array_close') {
    const operator = this.word;
    const token = this.current;
    const precedence = PRECEDENCE.get(operator);
    if (precedence === undefined) {
      if (minimum > FORMAT_PRECEDENCE || contains(formatStops, operator) || !this.isFormatMask()) {
        break;
      }
      const mask = this.primary();
      left = this.temporary(`jbc_fmt(${left}, ${mask}, ${this.location(token)})`);
      continue;
    }
    const concatenating = CONCATENATION.has(operator);
    if (precedence < minimum || (concatenating && contains(colonStops, this.following!.word))) {
      break;
    }
    this.advance();
    if (concatenating && this.missingConcatOperand()) {
      this.omittedConcatenations += 1;
      continue;
    }
    if (LOGICAL.has(operator)) {
      left = this.logicalExpression(left, operator, colonStops, locateSource, formatStops);
      continue;
    }
    const reuseOperator = REUSE_OPERATORS.get(operator);
    // Python: reuse_operator and self.is_reuse_call() (None, False or True).
    let reuseRight = reuseOperator !== undefined && this.isReuseCall();
    let right: Expr;
    if (reuseRight) {
      const [context] = reuseOperator!;
      right = this.reuseScalar(context);
      if ((PRECEDENCE.get(this.word) ?? 0) > precedence) {
        // A tighter operator after it takes the value: TAFC
        // gives 2 * REUSE(3) ^ 4 as 162.
        right = this.expressionTail(
          right,
          precedence + 1,
          colonStops,
          locateSource,
          false,
          formatStops,
        );
        reuseRight = false;
      }
    } else {
      right = this.expression(precedence + 1, colonStops, locateSource, formatStops);
    }
    if (reuseLeft || reuseRight) {
      const [, fn] = reuseOperator!;
      left = this.temporary(
        `${fn}${left}, ${right}, ${Number(reuseLeft)}, ` +
          `${Number(reuseRight)}, ${this.location(token)})`,
      );
      reuseLeft = false;
      continue;
    }
    let call: string;
    if (COMPARISONS.has(operator)) {
      call = `(jbc_compare(${left}, ${right}, jbc_precision) ${COMPARISONS.get(operator)} 0 ? "1" : "0")`;
    } else if (operator === 'MATCH' || operator === 'MATCHES') {
      call = `jbc_matches(${left}, ${right})`;
    } else if (operator === '^' || operator === '**') {
      this.usesMath = true;
      call = `jbc_pwr(${left}, ${right}, ${this.location(token)})`;
      const folded = foldConstants(operator, left, right);
      if (folded !== null && folded !== undefined) {
        left = new NumericConstant(this.temporary(call), folded);
        continue;
      }
    } else if (concatenating) {
      call = `jbc_concat(${left}, ${right})`;
    } else {
      if (
        operator === '/' &&
        left instanceof NumericConstant &&
        right instanceof NumericConstant &&
        right.value.isZero()
      ) {
        this.error('constant expression divides by 0', token);
      }
      const folded = foldConstants(operator, left, right);
      left = this.arithmetic(token, left, right, operator);
      if (folded !== null && folded !== undefined) {
        left = new NumericConstant(left, folded);
      }
      continue;
    }
    left = this.temporary(call);
  }
  return left;
};

Compiler.prototype.logicalExpression = function (
  this: Compiler,
  left: Expr,
  operator: string,
  colonStops: Stops,
  locateSource: boolean,
  formatStops: Stops,
): string {
  const result = this.temporary(`jbc_truth(${left}) ? "1" : "0"`);
  const evaluateAt = operator === 'OR' || operator === '!' ? '0' : '1';
  this.emit(`if (*${result} == '${evaluateAt}') {`);
  this.depth += 1;
  // A call on the skipped path cannot definitely initialize an argument.
  const before = new Set(this.assigned);
  const both = evaluateAt === '1'; // AND needs both true, OR needs both false.
  const leftFacts = this.assignmentFacts.get(tupleKey(left, both)) ?? new Set<string>();
  update(this.assigned, leftFacts);
  const right = this.expression(item(PRECEDENCE, operator) + 1, colonStops, locateSource, formatStops);
  const facts = union(leftFacts, this.assignmentFacts.get(tupleKey(right, both)) ?? new Set<string>());
  if (facts.size > 0) {
    this.assignmentFacts.set(tupleKey(result, both), facts);
  }
  this.assigned = before;
  this.emit(`${result} = jbc_truth(${right}) ? "1" : "0";`);
  this.depth -= 1;
  this.emit('}');
  return result;
};

Compiler.prototype.conditionalExpression = function (this: Compiler): string {
  this.advance();
  const condition = this.expression();
  this.expect('THEN');
  const result = this.temporary('NULL');
  const before = new Set(this.assigned);
  this.emit(`if (jbc_truth(${condition})) {`);
  this.depth += 1;
  update(this.assigned, this.assignmentFacts.get(tupleKey(condition, true)) ?? []);
  const yes = this.expression();
  this.expect('ELSE');
  this.emit(`${result} = ${yes};`);
  const yesAssigned = this.assigned;
  this.depth -= 1;
  this.emit('} else {');
  this.depth += 1;
  this.assigned = union(before, this.assignmentFacts.get(tupleKey(condition, false)) ?? []);
  // The reference grammar gives ELSE the left-associative precedence of ^.
  const no = this.expression(item(PRECEDENCE, '^') + 1);
  this.emit(`${result} = ${no};`);
  this.depth -= 1;
  this.emit('}');
  const noAssigned = this.assigned;
  this.assigned = intersection(yesAssigned, noAssigned);
  for (const truth of [true, false]) {
    const yesFacts = union(yesAssigned, this.assignmentFacts.get(tupleKey(yes, truth)) ?? []);
    const noFacts = union(noAssigned, this.assignmentFacts.get(tupleKey(no, truth)) ?? []);
    const facts = difference(intersection(yesFacts, noFacts), this.assigned);
    if (facts.size > 0) {
      this.assignmentFacts.set(tupleKey(result, truth), facts);
    }
  }
  return result;
};

Compiler.prototype.temporary = function (this: Compiler, call: Expr): string {
  const name = `expr_${this.temporaries}`;
  this.temporaries += 1;
  this.emit(`const char *${name} = ${call};`);
  return name;
};

Compiler.prototype.arithmetic = function (
  this: Compiler,
  token: Token,
  left: Expr,
  right: Expr,
  op: string,
): string {
  const location = this.location(token);
  return this.temporary(`jbc_operator('${op}', ${left}, ${right}, ${location})`);
};

Compiler.prototype.clause = function (
  this: Compiler,
  opening: Token | null,
  inlineStops: Set<string> | null = null,
): void {
  if (this.word === 'END' && !this.statementBoundaryIsTarget()) {
    this.advance();
    return;
  }
  // A multiline arm has its own END. An inline arm can also end
  // where the enclosing loop resumes.
  this.depth += 1;
  if (this.word === '\n') {
    this.advance();
    this.sequence(new Set(['END']), opening);
    this.expect('END');
  } else {
    const stops = union(
      inlineStops !== null && inlineStops.size > 0 ? inlineStops : new Set(['ELSE', '\n']),
      intersection(this.statementStops, LOOP_BOUNDARIES),
    );
    this.sequence(stops, opening);
  }
  this.depth -= 1;
};

Compiler.prototype.conditional = function (this: Compiler): void {
  const opening = this.current;
  this.advance();
  const condition = this.expression();
  this.conditionalArms(opening, `jbc_truth(${condition})`, condition);
};

Compiler.prototype.conditionalArms = function (
  this: Compiler,
  opening: Token,
  condition: string,
  expression: Expr | null = null,
  defaultElse: (() => void) | null = null,
): void {
  if (opening.word === 'MATREAD' && this.word === 'LOCKED') {
    // MATREAD takes no lock, so TAFC PB201214 compiles a LOCKED
    // clause that never runs.
    this.advance();
    const before = new Set(this.assigned);
    this.emit('if (0) {');
    this.clause(opening, new Set(['THEN', 'ELSE', '\n']));
    this.emit('}');
    this.assigned = before;
  }
  if (this.word !== 'THEN' && this.word !== 'ELSE') {
    this.error('expected THEN or ELSE');
  }
  const inverted = this.word === 'ELSE';
  this.advance();
  this.emit(`if (${inverted ? '!' : ''}${condition}) {`);
  const before = new Set(this.assigned);
  const beforeMaybe = new Set(this.maybeAssigned);
  update(this.assigned, this.assignmentFacts.get(tupleKey(expression, !inverted)) ?? []);
  this.clause(opening);
  const taken = this.assigned;
  const takenMaybe = this.maybeAssigned;
  this.assigned = before;
  this.maybeAssigned = beforeMaybe;
  update(this.assigned, this.assignmentFacts.get(tupleKey(expression, inverted)) ?? []);
  if (!inverted && (this.word as string) === 'ELSE') {
    this.advance();
    this.emit('} else {');
    // Only an enclosing one-line arm can take an ELSE after this one.
    const waiting = this.statementStops.has('ELSE');
    this.clause(opening, waiting ? null : new Set(['\n']));
  } else if (!inverted && defaultElse !== null && defaultElse !== undefined) {
    this.emit('} else {');
    this.depth += 1;
    defaultElse();
    this.depth -= 1;
  }
  // A later guard can protect a read after conditional initialization.
  let possible = union(taken, this.assigned);
  if (expression !== null && expression !== undefined && ['""', '"0"', '"1"'].includes(String(expression))) {
    if ((String(expression) === '"1"') !== inverted) {
      possible = taken;
      this.maybeAssigned = takenMaybe;
    } else {
      possible = this.assigned;
    }
  } else {
    update(this.maybeAssigned, takenMaybe);
  }
  this.assigned = intersection(taken, this.assigned);
  // CLEAR anticipates names even when no variable slot exists yet.
  update(this.maybeAssigned, intersection(difference(possible, this.assigned), this.names));
  this.emit('}');
};

Compiler.prototype.variableSlot = function (this: Compiler, token: Token): string {
  if (this.matrices.has(token.word)) {
    return this.matrixSlot(token);
  }
  return this.variable(token.word);
};

Compiler.prototype.changeOrConvertStatement = function (this: Compiler): void {
  const change = this.word !== 'CONVERT';
  this.advance();
  const search = this.expression();
  if (change && this.word === 'WITH') {
    this.advance();
  } else {
    this.expect('TO');
  }
  const replacements = this.expression();
  this.expect('IN');
  const target = this.identifier();
  const slot = this.variableSlot(target);
  const scalar = !this.matrices.has(target.word);
  if (
    scalar &&
    !this.assigned.has(target.word) &&
    !this.maybeAssigned.has(target.word) &&
    !this.hasUnstructuredJumps
  ) {
    // CONVERT and CHANGE read their target, so --defer-unassigned-reads
    // applies, as in R19 IN2BMT's CONVERT ... IN V$DISPLAY.VAL.
    this.unassignedRead(target, `unassigned variable '${target.word}'`);
  }
  const indices = this.current.kind === 'array_open' ? this.arrayIndices() : null;
  let value: Expr = this.checkedRead(slot, target);
  if (indices) {
    value = this.temporary(`jbc_array(${value}, ${indices}, NULL)`);
  }
  if (change) {
    value = this.temporary(`jbc_change_substrings(${value}, ${search}, ${replacements}, -1, 1)`);
  } else {
    value = this.temporary(`jbc_convert(${value}, ${search}, ${replacements})`);
  }
  if (indices) {
    value = this.temporary(`jbc_array(${slot}.value, ${indices}, ${value})`);
  }
  this.emit(`jbc_assign_value(&${slot}, ${value});`);
  if (scalar) {
    this.assigned.add(target.word);
  }
};

Compiler.prototype.arrayUpdateFunction = function (this: Compiler): string {
  const target = this.current;
  this.advance();
  this.expect('(');
  const source = this.expression();
  this.expect(',');
  const indices: Expr[] = [this.expression()];
  while (this.word === ',' && indices.length < 3) {
    this.advance();
    indices.push(this.expression());
  }
  if (this.word === ',' && indices.length === 3) {
    this.advance();
  } else {
    this.expect(';');
  }
  const value = this.expression();
  this.expect(')');
  this.recordApiCall(target, indices.length + 2);
  const positions = indices.join(', ');
  const inserting = Number(target.word === 'INSERT');
  return this.temporary(
    `jbc_update_array(${source}, ${value}, (const char *[]){${positions}}, ` +
      `${indices.length}, ${inserting}, ${this.location(target)})`,
  );
};

Compiler.prototype.insStatement = function (this: Compiler): void {
  this.advance();
  const value = this.expression();
  this.expect('BEFORE');
  const target = this.identifier();
  const slot = this.variableSlot(target);
  if (this.current.kind !== 'array_open') {
    this.error('expected dynamic-array indices after INS target');
  }
  const indices = this.arrayIndices();
  this.emit(`jbc_ins(&${slot}, ${value}, ${indices}, ${this.location(target)});`);
  if (!this.matrices.has(target.word)) {
    this.assigned.add(target.word);
  }
};

Compiler.prototype.delStatement = function (this: Compiler): void {
  this.advance();
  const target = this.identifier();
  const slot = this.variableSlot(target);
  if (
    !this.matrices.has(target.word) &&
    !this.assigned.has(target.word) &&
    !this.hasUnstructuredJumps
  ) {
    this.unassignedRead(target, `unassigned variable '${target.word}'`);
  }
  if (this.current.kind !== 'array_open') {
    this.error('expected dynamic-array indices after DEL target');
  }
  const indices = this.arrayIndices();
  this.emit(
    `jbc_del(&${slot}, ${indices}, ${cString(target.word)}, ${this.location(target)});`,
  );
};

Compiler.prototype.removeSourceSlot = function (this: Compiler, source: Token): string {
  if (
    !this.matrices.has(source.word) &&
    !this.assigned.has(source.word) &&
    !this.maybeAssigned.has(source.word) &&
    !this.hasUnstructuredJumps
  ) {
    this.unassignedRead(source, `unassigned variable '${source.word}'`);
  }
  return this.variableSlot(source);
};

Compiler.prototype.removeExpression = function (this: Compiler): string {
  const opening = this.current;
  this.advance();
  this.expect('(');
  const token = this.current;
  let source: string;
  if (this.matrices.has(this.word)) {
    const slot = this.matrixSlot(this.identifier());
    if (this.word === ',') {
      source = '&' + slot;
    } else {
      const value = this.expressionTail(this.postfix(this.checkedRead(slot, token)));
      source = this.valueArgument(value);
    }
  } else if (token.kind === 'name' && this.following!.word === ',') {
    source = '&' + this.removeSourceSlot(this.identifier());
  } else {
    source = this.valueArgument(this.expression());
  }
  this.expect(',');
  const status = this.identifier();
  const setting = this.variableSlot(status);
  this.expect(')');
  this.recordApiCall(opening, 2);
  if (!this.matrices.has(status.word)) {
    this.assigned.add(status.word);
  }
  return this.temporary(
    `jbc_remove(NULL, ${source}, &${setting}, ` +
      `${cString(token.word)}, ${this.location(token)})`,
  );
};

Compiler.prototype.removeStatement = function (this: Compiler): void {
  this.advance();
  const target = this.identifier();
  const out = this.variableSlot(target);
  this.expect('FROM');
  const source = this.identifier();
  const array = this.removeSourceSlot(source);
  this.expect('SETTING');
  const status = this.identifier();
  const setting = this.variableSlot(status);
  this.emit(
    `jbc_remove(&${out}, &${array}, &${setting}, ` +
      `${cString(source.word)}, ${this.location(source)});`,
  );
  update(this.assigned, [target.word, status.word]);
};

Compiler.prototype.findStatement = function (this: Compiler): void {
  const opening = this.current;
  this.advance();
  const needle = this.expression();
  this.expect('IN');
  const source = this.expression();
  let occurrence: Expr = '"1"';
  if (this.word === ',') {
    this.advance();
    occurrence = this.expression();
  }
  this.expect('SETTING');
  const slots: string[] = [];
  const targets: string[] = [];
  while (true) {
    const target = this.identifier();
    slots.push('&' + this.variableSlot(target));
    targets.push(target.word);
    if (this.word !== ',') {
      break;
    }
    if (slots.length === 3) {
      this.error(`${opening.word} accepts at most three SETTING variables`);
    }
    this.advance();
  }
  for (let i = 0, n = 3 - slots.length; i < n; i++) slots.push('NULL');
  // A miss leaves the slots untouched. Reads still check them at runtime.
  update(this.assigned, targets);
  const substring = Number(opening.word === 'FINDSTR');
  const call =
    `jbc_find(${substring}, ${needle}, ${source}, ${occurrence}, ${slots.join(', ')}, ` +
    `${this.location(opening)})`;
  this.conditionalArms(opening, call);
};

/** The current word starts statement word, not an assignment to a
 * variable or matrix of that name. */
Compiler.prototype.statementWord = function (this: Compiler, word: string): boolean {
  return (
    this.word === word &&
    this.current.kind === 'name' &&
    (this.following === null ||
      this.following === undefined ||
      !ASSIGNMENT_PREFIXES.has(this.following.word)) &&
    !(this.matrices.has(this.word) && this.following!.word === '(')
  );
};

Compiler.prototype.groupstoreStatement = function (this: Compiler): void {
  // GROUPSTORE from IN to USING start, replace{, delimiter} (guide).
  const opening = this.current;
  this.advance();
  const value = this.expression();
  this.expect('IN');
  const target = this.identifier();
  const slot = this.variableSlot(target);
  this.expect('USING');
  const start = this.expression();
  this.expect(',');
  const replace = this.expression();
  let delimiter: Expr = '"\\376"';
  if (this.word === ',') {
    this.advance();
    delimiter = this.expression();
  }
  this.emit(
    `jbc_assign_value(&${slot}, jbc_groupstore(jbc_read(&${slot}, ` +
      `${cString(target.word)}, ${this.location(target)}), ${value}, ${start}, ` +
      `${replace}, ${delimiter}, ${this.location(opening)}));`,
  );
  if (!this.matrices.has(target.word)) {
    this.assigned.add(target.word);
  }
};

Compiler.prototype.locateStatement = function (this: Compiler): void {
  const opening = this.current;
  this.advance();
  if (this.word === '(' && this.locateFunctionAhead()) {
    this.locateFunction(opening);
    return;
  }
  const needle = this.expression();
  this.expect('IN');
  const source = this.expression(1, [], true);
  let coordinates: Expr[] = [];
  if (this.current.kind === 'array_open') {
    coordinates = this.indexExpressions();
  }
  let start: Expr | null = null;
  if (this.word === ',') {
    if (!this.prime && coordinates.length === 3) {
      this.error('LOCATE with both a subvalue start and a separate start is unsupported');
    }
    this.advance();
    start = this.expression();
  }
  let order: Expr = '""';
  if (this.word === 'BY') {
    this.advance();
    order = this.expression();
  }
  this.expect('SETTING');
  const target = this.identifier();
  this.locateCall(opening, needle, source, coordinates, start, order, target);
};

/** True when LOCATE( starts the function form, LOCATE(x, A; pos),
 * rather than a parenthesized needle: a ';' at the top level of the
 * parentheses. */
Compiler.prototype.locateFunctionAhead = function (this: Compiler): boolean {
  let depth = 1;
  for (const token of this.tokens) {
    if (token.word === '(' || token.word === '[') {
      depth += 1;
    } else if (token.word === ')' || token.word === ']') {
      depth -= 1;
      if (!depth) {
        return false;
      }
    } else if (token.word === ';' && depth === 1) {
      return true;
    } else if (token.word === '\n') {
      return false;
    }
  }
  return false;
};

Compiler.prototype.locateFunction = function (this: Compiler, opening: Token): void {
  // LOCATE(needle, array{, field{, value}}; position{; order}). The
  // coordinates mean the same as in LOCATE needle IN array<...>.
  this.advance();
  const needle = this.expression();
  this.expect(',');
  const source = this.expression();
  const coordinates: Expr[] = [];
  while (this.word === ',') {
    this.advance();
    coordinates.push(this.expression());
  }
  if (coordinates.length > 3) {
    this.error('LOCATE takes at most three coordinates');
  }
  this.expect(';');
  const target = this.identifier();
  let order: Expr = '""';
  if (this.word === ';') {
    this.advance();
    order = this.expression();
  }
  this.expect(')');
  this.locateCall(opening, needle, source, coordinates, null, order, target);
};

Compiler.prototype.locateCall = function (
  this: Compiler,
  opening: Token,
  needle: Expr,
  source: Expr,
  coordinates: Expr[],
  start: Expr | null,
  order: Expr,
  target: Token,
): void {
  let slot: string;
  if (this.matrices.has(target.word)) {
    slot = this.matrixSlot(target);
  } else {
    slot = this.variable(target.word);
    this.assigned.add(target.word);
  }
  // The runtime reads the coordinates as the emulation does, as TAFC
  // decides LOCATE at run time (TAFC-CROSSCHECK.md section 1).
  let array: string;
  if (coordinates.length > 0) {
    array = `(const char *[]){${coordinates.join(', ')}}`;
  } else {
    array = 'NULL';
  }
  const call =
    `jbc_locate_at(${needle}, ${source}, ${array}, ${coordinates.length}, ` +
    `${start !== null && start.length > 0 ? start : '"' + '1' + '"'}, ${order}, &${slot}, ` +
    `${this.location(opening)})`;
  this.conditionalArms(opening, call);
};

Compiler.prototype.deleteStatement = function (this: Compiler): void {
  const opening = this.current;
  this.advance();
  const [handle, key] = this.fileKey();
  const setting = this.fileSetting();
  this.fileErrorAndLockArms(opening, `jbc_delete_record(${handle}, ${key}, ${setting})`, setting);
};

Compiler.prototype.clearfileStatement = function (this: Compiler): void {
  const opening = this.current;
  this.advance();
  const handle = this.optionalFileHandle();
  const setting = this.fileSetting();
  this.fileErrorAndLockArms(opening, `jbc_clear_file(${handle}, ${setting})`, setting);
};

/** The name TAFC gives a file variable in NOT_FILE_VAR: the
 * variable's, or (UNKNOWN) for the default file or an expression. */
Compiler.prototype.handleName = function (this: Compiler, start: Token | null = null): void {
  if (start !== null && start !== undefined && pyEquals(this.previous, start) && start.kind === 'name') {
    this.fileHandleName = cString(start.word);
  } else {
    this.fileHandleName = cString('(UNKNOWN)');
  }
};

Compiler.prototype.fileHandleExpression = function (this: Compiler): Expr {
  const start = this.current;
  const handle = this.expression();
  this.handleName(start);
  return handle;
};

Compiler.prototype.optionalFileHandle = function (this: Compiler): Expr {
  if (OUTPUT_END.has(this.word) || ['', 'SETTING', 'ON', 'LOCKED'].includes(this.word)) {
    this.handleName();
    return 'jbc_default_file.value';
  }
  this.fileHandleName = cString(this.following!.word !== '(' ? this.word : '(UNKNOWN)');
  const target = this.identifier();
  if (this.matrices.has(target.word)) {
    return this.checkedRead(this.matrixSlot(target, true), target);
  }
  return this.readVariable(target);
};

Compiler.prototype.fileLockStatement = function (this: Compiler): void {
  const opening = this.current;
  this.advance();
  const handle = this.optionalFileHandle();
  if (opening.word === 'FILEUNLOCK') {
    this.fileErrorArm(opening, `jbc_fileunlock(${handle})`, 'NULL');
  } else {
    const setting = this.fileSetting();
    this.fileErrorAndLockArms(opening, `jbc_filelock(${handle}, ${setting})`, setting);
  }
};

Compiler.prototype.fileErrorAndLockArms = function (
  this: Compiler,
  opening: Token,
  call: string,
  setting: string,
): void {
  const before = new Set(this.assigned);
  // Python's local `switch` (a reserved word in JavaScript).
  const switch_ = this.body.length;
  this.emit(`switch (${call}) {`);
  this.emit('case 0: break;');
  this.emit('default: {');
  if (this.word === 'ON') {
    this.advance();
    this.expect('ERROR');
    this.clause(opening, new Set(['LOCKED', 'ELSE', '\n']));
    this.assigned = new Set(before);
  } else if (setting === 'NULL') {
    this.emit(`    ${this.fileFailed(opening)}`);
  }
  this.emit('    break;');
  this.emit('}');
  if (this.word === 'LOCKED') {
    this.advance();
    this.emit('case JBC_LOCKED: {');
    this.emit('    jbc_file_result(JBC_LOCKED);');
    if (setting !== 'NULL') {
      this.emit(`    jbc_assign_value(${setting}, "-2");`);
    }
    this.clause(opening);
    this.emit('    break;');
    this.emit('}');
    this.assigned = before;
  } else if (opening.word === 'FILELOCK') {
    // Without LOCKED it waits for another process (the runtime
    // clears the flag).
    this.body[switch_] = `jbc_lock_waits = 1; ${lstrip(this.body[switch_]!)}`;
  }
  this.emit('}');
};

Compiler.prototype.fileErrorArm = function (
  this: Compiler,
  opening: Token,
  call: string,
  setting: string,
): void {
  if (this.word === 'ON') {
    this.advance();
    this.expect('ERROR');
    this.emit(`if (!${call}) {`);
    const before = new Set(this.assigned);
    this.clause(opening);
    intersectInPlace(this.assigned, before);
    this.emit('}');
  } else if (setting === 'NULL') {
    this.emit(`if (!${call}) ${this.fileFailed(opening)}`);
  } else {
    this.emit(`${call};`);
  }
};

/** Whether only END and line ends are left in the source. */
Compiler.prototype.atProgramEnd = function (this: Compiler): boolean {
  for (const token of [this.current, ...this.tokens]) {
    if (token.kind === 'eof') {
      return true;
    }
    if (token.kind !== 'newline' && token.word !== 'END') {
      return false;
    }
  }
  return true;
};

/** A failed file statement without ON ERROR: TAFC PB201214 stops with
 * NOT_FILE_VAR when the variable holds no file (tests/tafc/
 * runtime-errors.b), and jbcc reports other failures. */
Compiler.prototype.fileFailed = function (this: Compiler, opening: Token): string {
  return `jbc_file_failed(${this.fileFailureArguments(opening)});`;
};

Compiler.prototype.fileFailureArguments = function (this: Compiler, opening: Token): string {
  // getattr(self, 'file_handle_name', None) or c_string('(UNKNOWN)')
  const handleName = this.fileHandleName;
  let name = handleName ? (handleName as string) : cString('(UNKNOWN)');
  if (SEQUENTIAL_CHECKED.has(opening.word)) {
    name = 'NULL';
  }
  return `${name}, "${opening.word} failed", ${this.location(opening)}`;
};

Compiler.prototype.fileSetting = function (this: Compiler): string {
  let setting = 'NULL';
  if (this.word === 'SETTING') {
    this.advance();
    const target = this.identifier();
    setting = '&' + this.variableSlot(target);
    this.assigned.add(target.word);
  }
  return setting;
};

Compiler.prototype.calljStatement = function (this: Compiler): void {
  const opening = this.current;
  this.advance();
  const className = this.temporary(this.expression());
  this.expect(',');
  const method = this.temporary(this.expression());
  this.expect(',');
  const argument = this.temporary(this.expression());
  this.expect('SETTING');
  const target = this.identifier();
  const result = '&' + this.variableSlot(target);
  this.assigned.add(target.word);
  const call = `jbc_callj(${className}, ${method}, ${argument}, ${result}, ${this.location(opening)})`;
  this.fileErrorArm(opening, call, result);
};

Compiler.prototype.transactionStatement = function (this: Compiler): void {
  const opening = this.current;
  this.advance();
  let name = opening.word;
  let sync = false;
  let note: Expr = 'NULL';
  if (name === 'TRANSACTION') {
    name += ' ' + this.word;
    this.tafcRejects(`${name}`, opening);
    this.advance();
  } else {
    sync = name === 'TRANSTART' && this.word === 'SYNC';
    if (sync) {
      this.advance();
    }
    if (!OUTPUT_END.has(this.word) && this.word !== '' && this.word !== 'THEN') {
      note = this.expression();
    }
  }
  const message = cString(`${name} requires a transaction backend`);
  const call = `jbc_transaction(${Number(sync)}, ${note}, ${this.location(opening)}, ${message})`;
  if (name === 'TRANSACTION ABORT') {
    this.emit(call + ';');
  } else {
    this.conditionalArms(opening, call);
  }
};

Compiler.prototype.executeStatement = function (this: Compiler, stops: Stops): void {
  const opening = this.current;
  this.hostOnly(opening);
  this.advance();
  this.usesExecute = this.usesHashedFiles = true;
  const clauses = [
    'CAPTURING',
    'RETURNING',
    'SETTING',
    'RTNLIST',
    'PASSLIST',
    'PASSDATA',
    'RTNDATA',
  ];
  const command = this.expression(1, [], false, clauses);
  const outputs = new Map<string, Expr>();
  const assigned: string[] = [];
  while (clauses.includes(this.word)) {
    const clause = this.word === 'SETTING' ? 'RETURNING' : this.word;
    if (outputs.has(clause)) {
      this.error(`duplicate ${clause} clause`);
    }
    this.advance();
    if (clause === 'PASSDATA') {
      outputs.set(clause, this.expression(1, [], false, clauses));
      continue;
    }
    if (clause === 'PASSLIST') {
      // Without an expression, the default select list, which
      // the child shares anyway.
      if (
        this.word &&
        !OUTPUT_END.has(this.word) &&
        !contains(stops, this.word) &&
        !clauses.includes(this.word)
      ) {
        outputs.set(clause, this.expression(1, [], false, clauses));
      }
      continue;
    }
    if (clause === 'RTNLIST') {
      if (
        !this.word ||
        OUTPUT_END.has(this.word) ||
        contains(stops, this.word) ||
        clauses.includes(this.word)
      ) {
        outputs.set(clause, '&jbc_select_lists[0]');
        continue;
      }
      if (this.current.kind === 'number' || this.current.kind === 'string') {
        outputs.set(clause, this.valueArgument(this.primary()));
        continue;
      }
    }
    const target = this.identifier();
    outputs.set(clause, '&' + this.variableSlot(target));
    assigned.push(target.word);
  }
  update(this.assigned, assigned);
  this.emit(
    `jbc_execute(${command}, ${outputs.get('CAPTURING') ?? 'NULL'}, ` +
      `${outputs.get('RETURNING') ?? 'NULL'}, ${outputs.get('RTNLIST') ?? 'NULL'}, ` +
      `${outputs.get('PASSLIST') ?? 'NULL'}, ` +
      `${outputs.get('PASSDATA') ?? 'NULL'}, ${outputs.get('RTNDATA') ?? 'NULL'}, ` +
      `${this.location(opening)});`,
  );
};

Compiler.prototype.tapeUnit = function (this: Compiler): Expr | null {
  if (this.word !== 'UNIT') {
    return null;
  }
  this.advance();
  this.expect('(');
  const unit = this.expression();
  this.expect(')');
  return unit;
};

Compiler.prototype.tapeChannel = function (
  this: Compiler,
  unit: Expr | null,
  keywords: readonly string[] = ['ON', 'FROM'],
): Expr {
  if (!keywords.includes(this.word)) {
    return unit !== null && unit !== undefined ? unit : '"0"';
  }
  this.advance();
  if (unit === null || unit === undefined) {
    return this.expression();
  }
  // The reference generator uses UNIT in preference to a trailing channel.
  this.ignoredExpression();
  return unit;
};

Compiler.prototype.ignoredExpression = function (this: Compiler): void {
  const before = new Set(this.assigned);
  this.emit('if (0) {');
  this.depth += 1;
  this.emit(`(void)${this.expression()};`);
  this.depth -= 1;
  this.emit('}');
  this.assigned = before;
};

Compiler.prototype.tapeStatement = function (this: Compiler): void {
  const opening = this.current;
  this.advance();
  const unit = this.tapeUnit();
  let call: string;
  if (opening.word === 'READT') {
    const target = this.identifier();
    const slot = this.variableSlot(target);
    const channel = this.tapeChannel(unit);
    this.assigned.add(target.word);
    call = `jbc_readt(&${slot}, ${channel}, ${this.location(opening)})`;
  } else if (opening.word === 'WRITET') {
    const record = this.temporary(this.expression());
    // jbccom's tape channel is ON or FROM (on_from); the guide's TO
    // is TAFJ syntax.
    const channel = this.tapeChannel(
      unit,
      this.tafjSyntax ? ['ON', 'TO', 'FROM'] : ['ON', 'FROM'],
    );
    call = `jbc_writet(${record}, ${channel}, ${this.location(opening)})`;
  } else {
    const channel = this.tapeChannel(unit);
    call = `jbc_${lower(opening.word)}(${channel}, ${this.location(opening)})`;
  }
  this.conditionalArms(opening, call);
};

Compiler.prototype.sequentialStatement = function (this: Compiler): void {
  const opening = this.current;
  this.hostOnly(opening);
  const op = opening.word;
  this.advance();
  this.usesSequential = true;
  let call: string;
  if (op === 'OPENSEQ' || op === 'OPENDEV' || op === 'OSOPEN') {
    const osopen = op === 'OSOPEN';
    const existing = this.word === 'EXISTING';
    if (existing) {
      this.advance();
    }
    const append = this.word === 'APPEND';
    if (append) {
      this.advance();
    }
    let path: Expr = this.expression();
    let name: Expr = 'NULL';
    if (this.word === ',') {
      this.advance();
      path = this.temporary(path);
      name = this.expression();
    }
    let mode = 'SEQ_READ_WRITE';
    if (this.word === 'READONLY' || (osopen && this.word === 'WRITEONLY')) {
      mode = this.word === 'READONLY' ? 'SEQ_READ_ONLY' : 'SEQ_WRITE_ONLY';
      this.advance();
    }
    this.expect('TO');
    const target = this.identifier();
    const slot = this.variableSlot(target);
    this.assigned.add(target.word);
    call = `jbc_openseq(${path}, ${name}, ${Number(existing)}, ${Number(append)}, ${mode}, ${Number(osopen)}, &${slot})`;
  } else if (op === 'READSEQ' || op === 'READBLK') {
    const target = this.identifier();
    const slot = this.variableSlot(target);
    this.expect('FROM');
    const handle = this.expression();
    this.assigned.add(target.word);
    if (op === 'READBLK') {
      this.expect(',');
      const size = this.expression();
      call = `jbc_readblk(${handle}, ${size}, &${slot}, ${this.location(opening)})`;
    } else {
      call = `jbc_readseq(${handle}, &${slot})`;
    }
  } else if (op === 'OSBREAD') {
    const [target, slot] = this.recordReadDestination();
    this.expect('FROM');
    const handle = this.temporary(this.expression(1, [], false, ['AT', 'LENGTH']));
    let offset = 'NULL';
    if (this.word !== 'AT') {
      this.tafcRejects('OSBREAD without AT');
    }
    if (this.word === 'AT') {
      this.advance();
      offset = this.temporary(this.expression(1, [], false, ['LENGTH']));
    }
    this.expect('LENGTH');
    const length = this.expression();
    if (target !== null && target !== undefined) {
      this.assigned.add(target);
    }
    call = `jbc_osbread(${handle}, ${offset}, ${length}, &${slot})`;
  } else if (op === 'OSBWRITE') {
    const value = this.temporary(this.expression());
    if (this.word !== 'ON' && this.word !== 'TO') {
      this.error('expected ON or TO after OSBWRITE value');
    }
    this.advance();
    const handle = this.temporary(this.expression(1, [], false, ['AT', 'NODELAY']));
    let offset: Expr = 'NULL';
    if ((this.word as string) !== 'AT') {
      this.tafcRejects('OSBWRITE without AT');
    }
    if ((this.word as string) === 'AT') {
      this.advance();
      offset = this.expression(1, [], false, ['NODELAY']);
    }
    const nodelay = (this.word as string) === 'NODELAY';
    if (nodelay) {
      this.advance();
    }
    call = `jbc_osbwrite(${handle}, ${offset}, ${value}, ${Number(nodelay)})`;
  } else if (op === 'OSWRITE') {
    const value = this.temporary(this.expression());
    const append = this.word === 'APPEND';
    if (append) {
      this.advance();
    }
    if (this.word !== 'ON' && this.word !== 'TO') {
      this.error('expected ON or TO after OSWRITE value');
    }
    this.advance();
    const path = this.expression();
    call = `jbc_oswrite(${path}, ${value}, ${Number(append)})`;
  } else if (op === 'OSDELETE') {
    const path = this.expression();
    call = `jbc_osdelete(${path})`;
  } else if (op === 'DELETESEQ') {
    let path: Expr = this.expression();
    let name: Expr = 'NULL';
    if (this.word === ',') {
      this.advance();
      path = this.temporary(path);
      name = this.expression();
    }
    call = `jbc_deleteseq(${path}, ${name})`;
  } else if (op === 'TTYGET') {
    const target = this.identifier();
    const slot = this.variableSlot(target);
    this.expect('FROM');
    const handle = this.expression();
    this.assigned.add(target.word);
    call = `jbc_ttyget(${handle}, &${slot})`;
  } else if (op === 'TTYSET') {
    const value = this.temporary(this.expression());
    this.expect('ON');
    const handle = this.expression();
    call = `jbc_ttyset(${handle}, ${value})`;
  } else if (op === 'OSREAD') {
    const [target, slot] = this.recordReadDestination();
    this.expect('FROM');
    const path = this.expression();
    if (target !== null && target !== undefined) {
      this.assigned.add(target);
    }
    call = `jbc_osread(${path}, &${slot})`;
  } else if (op === 'TIMEOUT') {
    const handle = this.temporary(this.expression());
    this.expect(',');
    const seconds = this.expression();
    this.emit(`jbc_timeout(${handle}, ${seconds}, ${this.location(opening)});`);
    return;
  } else if (op === 'SEEK') {
    const handle = this.expression();
    let offset: Expr = '"0"';
    let origin: Expr = '"0"';
    if (this.word === ',') {
      this.advance();
      offset = this.expression();
      if (this.word === ',') {
        this.advance();
        origin = this.expression();
      }
    }
    call = `jbc_seek(${handle}, ${offset}, ${origin}, ${this.location(opening)})`;
  } else if (op === 'CREATE') {
    call = `jbc_createseq(${this.expression()}, ${this.location(opening)})`;
  } else if (op === 'FLUSH') {
    call = `jbc_flushseq(${this.expression()}, ${this.location(opening)})`;
  } else if (op === 'NOBUF') {
    call = `jbc_nobuf(${this.expression()})`;
  } else if (op === 'WEOFSEQ') {
    const target = this.identifier();
    let handle: Expr;
    if (this.matrices.has(target.word)) {
      handle = this.checkedRead(this.matrixSlot(target, true), target);
    } else {
      handle = this.readVariable(target);
    }
    call = `jbc_weofseq(${handle})`;
  } else if (op === 'CLOSESEQ' || op === 'OSCLOSE') {
    const target = this.identifier();
    const slot = this.variableSlot(target);
    call = `jbc_closeseq(&${slot})`;
    if (this.word === 'ON') {
      this.advance();
      this.expect('ERROR');
      const before = new Set(this.assigned);
      this.emit(`if (!${call}) {`);
      this.clause(opening);
      intersectInPlace(this.assigned, before);
      this.emit('}');
    } else if (this.tafcArm(op)) {
      this.conditionalArms(opening, call);
    } else if (this.atProgramEnd()) {
      // TAFC PB201214 reports a failed CLOSESEQ when the next
      // statement starts, so one that ends the program is silent
      // (tests/tafc/closeseq-last.b).
      this.emit(`${call};`);
    } else {
      this.emit(`if (!${call}) ${this.fileFailed(opening)}`);
    }
    return;
  } else {
    const value = this.expression();
    const append = op !== 'WRITEBLK' && this.word === 'APPEND';
    if (append) {
      this.advance();
    }
    if (this.word !== 'ON' && this.word !== 'TO') {
      this.error(`expected ON or TO after ${op} value`);
    }
    this.advance();
    const handle = this.expression();
    if (op === 'WRITEBLK') {
      call = `jbc_writeblk(${handle}, ${value}, ${this.location(opening)})`;
    } else {
      call = `jbc_writeseq(${handle}, ${value}, ${Number(append)}, ${Number(op === 'WRITESEQF')})`;
    }
  }
  const setting = this.fileSetting();
  const status = `seq_status_${this.temporaries}`;
  this.temporaries += 1;
  this.emit(`int ${status} = ${call};`);
  if (setting !== 'NULL') {
    this.emit(`jbc_seq_setting(${setting}, ${status});`);
  }
  if (op === 'OSDELETE' && this.word !== 'ON') {
    // A failed OSDELETE without ON ERROR runs on (TAFC PB201214,
    // tests/tafc/os-file-status.b).
    this.emit(`(void)${status};`);
  } else if (['OSBREAD', 'OSBWRITE', 'OSWRITE', 'OSDELETE'].includes(op)) {
    this.fileErrorArm(opening, `!${status}`, 'NULL');
  } else if (op === 'CREATE' || op === 'SEEK') {
    if (op === 'SEEK') {
      // SEEK of a handle that holds no open file stops (TAFC
      // PB201214, tests/tafc/seek-pending.b).
      const arguments_ = this.fileFailureArguments(opening);
      this.emit(`if (${status} > 128) jbc_check_file(${arguments_});`);
    }
    this.conditionalArms(opening, `!${status}`);
  } else {
    this.recordReadArms(opening, status, setting);
  }
};
