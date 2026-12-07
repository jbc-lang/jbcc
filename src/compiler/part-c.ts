// Compiler methods expression … sequential_statement (compiler.py lines
// 2896–4049), attached to the class declared in ./compiler.ts.

import { Compiler, type Stops, factKey, isStop } from './compiler.ts';
import { type Expr, NumericConstant, Token } from '../core.ts';
import {
  COMPARISONS,
  CONCATENATION,
  FORMAT_BOUNDARIES,
  FORMAT_PRECEDENCE,
  LOGICAL,
  PRECEDENCE,
  RESERVED_WORDS,
  REUSE_OPERATORS,
  foldConstants,
} from '../tables.ts';
import { addAll, difference, intersection, union } from './sets.ts';
import { matrixSlot } from './matrices.ts';

/** map.get(key) for a key that must be there. */
function item<V>(map: ReadonlyMap<string, V>, key: string): V {
  if (!map.has(key)) throw new Error(`no entry for '${key}'`);
  return map.get(key) as V;
}

declare module './compiler.ts' {
  interface Compiler {
    expression(minimum?: number, colonStops?: Stops, locateSource?: boolean, formatStops?: Stops): Expr;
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
    arithmetic(token: Token, left: Expr, right: Expr, op: string): string;

    variableSlot(token: Token): string;

    ignoredExpression(): void;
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
  if (this.current.kind === 'array_close' || ['', ':', ',', ')', ']', ';', '\n'].includes(this.word)) {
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
  if (this.word === 'IN' && this.following!.word === '(' && this.tokens[1]!.word === ')') {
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
      if (minimum > FORMAT_PRECEDENCE || isStop(formatStops, operator) || !this.isFormatMask()) {
        break;
      }
      const mask = this.primary();
      left = this.temporary(`jbc_fmt(${left}, ${mask}, ${this.location(token)})`);
      continue;
    }
    const concatenating = CONCATENATION.has(operator);
    if (precedence < minimum || (concatenating && isStop(colonStops, this.following!.word))) {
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
        right = this.expressionTail(right, precedence + 1, colonStops, locateSource, false, formatStops);
        reuseRight = false;
      }
    } else {
      right = this.expression(precedence + 1, colonStops, locateSource, formatStops);
    }
    if (reuseLeft || reuseRight) {
      const [, fn] = reuseOperator!;
      left = this.temporary(
        `${fn}${left}, ${right}, ${Number(reuseLeft)}, ` + `${Number(reuseRight)}, ${this.location(token)})`,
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
  const leftFacts = this.assignmentFacts.get(factKey(left, both)) ?? new Set<string>();
  addAll(this.assigned, leftFacts);
  const right = this.expression(item(PRECEDENCE, operator) + 1, colonStops, locateSource, formatStops);
  const facts = union(leftFacts, this.assignmentFacts.get(factKey(right, both)) ?? new Set<string>());
  if (facts.size > 0) {
    this.assignmentFacts.set(factKey(result, both), facts);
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
  addAll(this.assigned, this.assignmentFacts.get(factKey(condition, true)) ?? []);
  const yes = this.expression();
  this.expect('ELSE');
  this.emit(`${result} = ${yes};`);
  const yesAssigned = this.assigned;
  this.depth -= 1;
  this.emit('} else {');
  this.depth += 1;
  this.assigned = union(before, this.assignmentFacts.get(factKey(condition, false)) ?? []);
  // The reference grammar gives ELSE the left-associative precedence of ^.
  const no = this.expression(item(PRECEDENCE, '^') + 1);
  this.emit(`${result} = ${no};`);
  this.depth -= 1;
  this.emit('}');
  const noAssigned = this.assigned;
  this.assigned = intersection(yesAssigned, noAssigned);
  for (const truth of [true, false]) {
    const yesFacts = union(yesAssigned, this.assignmentFacts.get(factKey(yes, truth)) ?? []);
    const noFacts = union(noAssigned, this.assignmentFacts.get(factKey(no, truth)) ?? []);
    const facts = difference(intersection(yesFacts, noFacts), this.assigned);
    if (facts.size > 0) {
      this.assignmentFacts.set(factKey(result, truth), facts);
    }
  }
  return result;
};

Compiler.prototype.arithmetic = function (this: Compiler, token: Token, left: Expr, right: Expr, op: string): string {
  const location = this.location(token);
  return this.temporary(`jbc_operator('${op}', ${left}, ${right}, ${location})`);
};

Compiler.prototype.variableSlot = function (this: Compiler, token: Token): string {
  if (this.matrices.has(token.word)) {
    return matrixSlot(this, token);
  }
  return this.variable(token.word);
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
