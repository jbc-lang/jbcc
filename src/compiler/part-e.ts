// compiler.py lines 5196-5883: Compiler methods call_symbol ... step_value.

import { Compiler } from './compiler.ts';
import { type Expr, Token } from '../core.ts';
import { cString } from '../text.ts';

declare module './compiler.ts' {
  interface Compiler {
    xmlTransformExpression(): Expr;

    prefixStep(statement?: boolean): Expr;

    stepValue(target: Token, operator: Token, slot: string, postfix?: boolean): Expr;
  }
}

Compiler.prototype.xmlTransformExpression = function (this: Compiler) {
  const opening = this.identifier();
  this.expect('(');
  const value = this.expression();
  this.expect(',');
  const stylesheet = this.expression();
  let status = 'NULL';
  if (this.word === ',') {
    this.advance();
    const target = this.identifier();
    status = '&' + this.variableSlot(target);
    if (!this.matrices.has(target.word)) {
      this.assigned.add(target.word);
    }
  } else if (opening.word !== 'DYNTOXMLEXT') {
    this.tafcRejects(`${opening.word} with two arguments`, opening);
  }
  if (opening.word === 'DYNTOXMLEXT') {
    this.tafcRejects('the function DYNTOXMLEXT', opening);
  }
  this.expect(')');
  this.recordApiCall(opening, status === 'NULL' ? 2 : 3);
  const reason = cString(`${opening.word} requires an XML backend`);
  if (opening.word !== 'DYNTOXMLEXT') {
    this.usesXml = true;
  }
  return this.temporary(`jbc_xml_transform(${value}, ${stylesheet}, ${status}, ${reason}, ${this.location(opening)})`);
};

Compiler.prototype.prefixStep = function (this: Compiler, statement = false) {
  const operator = this.current;
  this.advance();
  const target = this.identifier();
  const slot = this.variableSlot(target);
  if (statement && (this.word === '<' || this.word === '[')) {
    this.error('increment and decrement require a variable or matrix element');
  }
  return this.stepValue(target, operator, slot);
};

Compiler.prototype.stepValue = function (
  this: Compiler,
  target: Token,
  operator: Token,
  slot: string,
  postfix = false,
) {
  const scalar = !this.matrices.has(target.word);
  if (scalar && !this.assigned.has(target.word) && !this.hasUnstructuredJumps) {
    this.unassignedRead(target, `unassigned variable '${target.word}'`);
  }
  const old = this.checkedRead(slot, target);
  const value = this.arithmetic(operator, old, '"1"', operator.word[0]!);
  this.emit(`jbc_assign_value(&${slot}, ${value});`);
  if (scalar) {
    this.assigned.add(target.word);
  }
  return postfix ? old : value;
};
