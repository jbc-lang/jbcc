// compiler.py lines 5196-5883: Compiler methods call_symbol ... step_value.

import { Compiler, factKey } from './compiler.ts';
import { type Expr, Token } from '../core.ts';
import { cString } from '../text.ts';

declare module './compiler.ts' {
  interface Compiler {
    xmlTransformExpression(): Expr;

    labelNumber(name: string): number;
    localLabel(): Token;
    emitJump(target: Token, jump: boolean): void;
    jumpOperator(): boolean;
    indexedJump(): void;

    prefixStep(statement?: boolean): Expr;
    getArgumentStatement(): void;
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

Compiler.prototype.labelNumber = function (this: Compiler, name: string) {
  // self.targets.setdefault(name, len(self.targets) + 1)
  if (!this.targets.has(name)) {
    this.targets.set(name, this.targets.size + 1);
  }
  return this.targets.get(name)!;
};

Compiler.prototype.localLabel = function (this: Compiler) {
  if (!['name', 'number', 'line_label'].includes(this.current.kind)) {
    this.error('expected a label');
  }
  const token = this.current;
  this.advance();
  if (token.kind !== 'line_label' && this.word === ':') {
    this.advance();
  }
  return token;
};

Compiler.prototype.emitJump = function (this: Compiler, target: Token, jump: boolean) {
  const number = this.labelNumber(target.word);
  this.references.push(target);
  if (jump) {
    this.hasGoto = true;
    this.emit('jbc_collect(entry_mark, live);');
    this.gotoSites.set(this.body.length, [target.word, [...this.forStack]]);
    this.emit(`goto label_${number};`);
  } else {
    this.gosubSites.set(this.body.length, [...this.forStack]);
    this.emit(`body_${this.unit}(frame, ${number});`);
    if (this.isFunction) {
      this.emit('if (frame->result) return 0;');
    }
  }
};

Compiler.prototype.jumpOperator = function (this: Compiler) {
  const operator = this.current;
  this.advance();
  if (operator.word === 'GO' && this.word === 'TO' && this.following!.word !== ':') {
    this.advance();
  }
  return operator.word !== 'GOSUB';
};

Compiler.prototype.indexedJump = function (this: Compiler) {
  const opening = this.current;
  this.advance();
  const index = this.expression();
  if (!['GO', 'GOTO', 'GOSUB'].includes(this.word)) {
    this.error('expected GOTO or GOSUB');
  }
  const jump = this.jumpOperator();
  const targets = [this.localLabel()];
  while (this.word === ',') {
    this.advance();
    targets.push(this.localLabel());
  }
  this.emit(`switch (jbc_jump_index(${index}, ${targets.length}, ${jump ? 0 : 1}, ` + `${this.location(opening)})) {`);
  for (let i = 0; i < targets.length; i++) {
    const position = i + 1;
    const target = targets[i]!;
    this.emit(`case ${position}:`);
    this.depth += 1;
    this.emitJump(target, jump);
    if (!jump) {
      this.emit('break;');
    }
    this.depth -= 1;
  }
  this.emit('}');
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

Compiler.prototype.getArgumentStatement = function (this: Compiler) {
  const opening = this.current;
  this.advance();
  this.expect('(');
  this.expect('ARG.');
  let position = 'NULL';
  if (this.word === ',') {
    this.advance();
    position = this.temporary(this.expression());
  }
  this.expect(')');
  const target = this.identifier();
  const slot = this.variableSlot(target);
  this.needsArguments = true;
  const value = this.temporary(`jbc_get_argument(${position}, ${this.location(opening)})`);
  const scalar = !this.matrices.has(target.word);
  if (this.word === 'THEN' || this.word === 'ELSE') {
    this.emit(`if (${value}) jbc_assign_value(&${slot}, ${value});`);
    if (scalar) {
      this.assignmentFacts.set(factKey(value, true), new Set([target.word]));
    }

    const assignEmpty = (): void => {
      this.emit(`jbc_assign_value(&${slot}, "");`);
      if (scalar) {
        this.assigned.add(target.word);
      }
    };

    this.conditionalArms(opening, value, value, assignEmpty);
  } else {
    this.emit(`jbc_assign_value(&${slot}, ${value} ? ${value} : "");`);
    if (scalar) {
      this.assigned.add(target.word);
    }
  }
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
