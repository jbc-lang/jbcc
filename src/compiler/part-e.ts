// compiler.py lines 5196-5883: Compiler methods call_symbol ... step_value.

import { Compiler } from './compiler.ts';
import type { Expr } from '../core.ts';
import { cString } from '../text.ts';
import { variableSlot } from './assignment.ts';

declare module './compiler.ts' {
  interface Compiler {
    xmlTransformExpression(): Expr;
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
    status = '&' + variableSlot(this, target);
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
