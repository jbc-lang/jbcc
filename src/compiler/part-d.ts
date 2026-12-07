// Compiler methods record_read_destination … component_call
// (src/jbcc/compiler.py lines 4050–5195).

import { Compiler, factKey } from './compiler.ts';
import type { Expr } from '../core.ts';
import { addAll } from './sets.ts';
import { matrixSlot } from './matrices.ts';
import { componentConstant } from './calls.ts';

declare module './compiler.ts' {
  interface Compiler {
    clearStatement(): void;

    valueArgument(expression: Expr): string;
    scalarArgument(): [string, string | null];
    ioctlExpression(): string;
  }
}

Compiler.prototype.clearStatement = function (this: Compiler): void {
  this.advance();
  if (this.clearAssignments === null || this.clearAssignments === undefined) {
    // Locals first mentioned after CLEAR also get a slot at routine entry.
    this.clearAssignments = new Set(this.names.keys());
    for (const token of this.tokens) {
      if (token.kind === 'name' && token.word !== 'IF') this.clearAssignments.add(token.word);
    }
  }
  addAll(this.assigned, this.clearAssignments);
  this.emit(`clear_locals_${this.unit}(frame);`);
};

Compiler.prototype.valueArgument = function (this: Compiler, expression: Expr): string {
  // Capture the expression before a later argument can change its value.
  const value = this.temporary(expression);
  return `&(jbc_variable){${value}, 0, 0}`;
};

Compiler.prototype.scalarArgument = function (this: Compiler): [string, string | null] {
  if (this.usesMatrix(this.word, this.following!.word)) {
    const target = this.identifier();
    const slot = matrixSlot(this, target);
    if (this.word === ',' || this.word === ')') {
      return ['&' + slot, null];
    }
    const value = this.variableExpression(target, slot);
    return [this.valueArgument(this.expressionTail(value)), null];
  }
  if (
    this.current.kind === 'name' &&
    [',', ')'].includes(this.following!.word) &&
    componentConstant(this, this.word) === null
  ) {
    const name = this.identifier().word;
    return ['&' + this.variable(name), name];
  }
  return [this.valueArgument(this.expression()), null];
};

Compiler.prototype.ioctlExpression = function (this: Compiler): string {
  const opening = this.identifier();
  this.expect('(');
  let handle: string;
  if (this.current.kind === 'name' && this.following!.word === ',' && !this.matrices.has(this.word)) {
    const slot = this.variable(this.identifier().word);
    handle = this.temporary(`${slot}.value`);
  } else {
    handle = this.temporary(this.expression());
  }
  this.expect(',');
  const command = this.temporary(this.expression());
  this.expect(',');
  const [output, name] = this.scalarArgument();
  this.expect(')');
  this.recordApiCall(opening, 3);
  const value = this.temporary(`jbc_ioctl(${handle}, ${command}, ${output}, ${this.location(opening)})`);
  if (name !== null) {
    this.assignmentFacts.set(factKey(value, true), new Set([name]));
  }
  return value;
};
