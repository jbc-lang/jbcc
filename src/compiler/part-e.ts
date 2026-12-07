// compiler.py lines 5196-5883: Compiler methods call_symbol ... step_value.

import { Compiler, factKey } from './compiler.ts';
import { type Expr, Token, sameItems } from '../core.ts';
import { C_FUNCTION_TYPES, RUNTIME_C_FUNCTIONS } from '../tables.ts';
import { cString } from '../text.ts';
import { EMPTY_SCALAR_ARGUMENT, argumentFields, kindString, routineSymbol } from '../render.ts';
import { checkedMatrix, matrixName, matrixSlot } from './matrices.ts';

/** A call argument kind: true for MAT, false for a scalar, null for an
 * omitted ("") argument. */
type ArgumentKind = boolean | null;

declare module './compiler.ts' {
  interface Compiler {
    callSymbol(name: string, kinds: readonly ArgumentKind[]): string;
    cFunctionDeclaration(): void;
    cFunctionCall(): Expr;
    runtimeCFunctionCall(target: Token, count: number): Expr;
    xmlTransformExpression(): Expr;
    callArguments(statement?: boolean): [string[], ArgumentKind[]];
    subroutineName(): Token;
    callStatement(): void;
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

Compiler.prototype.callSymbol = function (this: Compiler, name: string, kinds: readonly ArgumentKind[]) {
  const symbol = routineSymbol(name);
  if (this.separateExternalArities && (!this.routine || this.routine.word !== name)) {
    return `${symbol}_arity_${kinds.length}`;
  }
  return symbol;
};

Compiler.prototype.cFunctionDeclaration = function (this: Compiler) {
  const keyword = this.current;
  this.expect('DEFC');
  if (C_FUNCTION_TYPES.has(this.word)) {
    this.advance();
  }
  const fn = this.identifier(); // Python: function
  this.expect('(');
  const argumentTypes: string[] = [];
  if (this.word !== ')') {
    while (true) {
      if (!C_FUNCTION_TYPES.has(this.word)) {
        this.error('expected a DEFC argument type');
      }
      argumentTypes.push(this.word);
      this.advance();
      if (this.word !== ',') {
        break;
      }
      this.advance();
    }
  }
  this.expect(')');
  if (!sameItems(RUNTIME_C_FUNCTIONS.get(fn.word), argumentTypes)) {
    this.hostOnly(keyword);
  }
  // The reference retains the original declaration when it sees a duplicate.
  if (!this.cFunctions.has(fn.word)) {
    this.cFunctions.set(fn.word, argumentTypes);
  }
};

Compiler.prototype.cFunctionCall = function (this: Compiler) {
  const target = this.identifier();
  const types = this.cFunctions.get(target.word)!;
  if (sameItems(RUNTIME_C_FUNCTIONS.get(target.word), types)) {
    return this.runtimeCFunctionCall(target, types.length);
  }
  this.expect('(');
  let index = 0;
  const stubArgs: string[] = [];
  if (this.word !== ')') {
    while (true) {
      if (index >= types.length) {
        this.error(`too many arguments for DEFC '${target.word}'`, target);
      }
      let argument: Expr;
      if (types[index] === 'VAR') {
        let name: string | null;
        [argument, name] = this.scalarArgument();
        if (name != null) {
          this.assigned.add(name);
        }
        stubArgs.push(`{${argument}, {0}, 0}`);
      } else {
        argument = this.expression();
        if (this.stubCFunctions) {
          stubArgs.push(`{${this.valueArgument(argument)}, {0}, 1}`);
        }
      }
      this.emit(`(void)(${argument});`);
      index += 1;
      if (this.word !== ',') {
        break;
      }
      this.advance();
      if ((this.word as string) === ')') {
        this.error('expected call argument');
      }
    }
  }
  this.expect(')');
  if (index !== types.length) {
    this.error(`too few arguments for DEFC '${target.word}'`, target);
  }
  this.recordApiCall(target, index, 'defc');
  if (this.stubCFunctions) {
    const vector = stubArgs.length > 0 ? `(jbc_utf_argument[]){${stubArgs.join(', ')}}` : 'NULL';
    return this.temporary(`jbc_utf_c_function(${cString(target.word)}, ${stubArgs.length}, ${vector})`);
  }
  const reason = cString(`C function '${target.word}' requires the jBASE C runtime`);
  return `(jbc_numeric_error(${this.location(target)}, ${reason}), (const char *)NULL)`;
};

Compiler.prototype.runtimeCFunctionCall = function (this: Compiler, target: Token, count: number) {
  this.expect('(');
  const args: Expr[] = [];
  while (this.word !== ')') {
    if (args.length > 0) {
      this.expect(',');
    }
    args.push(this.expression());
  }
  this.expect(')');
  if (args.length !== count) {
    const many = args.length > count ? 'many' : 'few';
    this.error(`too ${many} arguments for DEFC '${target.word}'`, target);
  }
  this.recordApiCall(target, count, 'defc');
  this.usesCache = true;
  // re.sub(r'(?<!^)(?=[A-Z])', '_', target.word[5:]).lower()
  const name = target.word
    .slice(5)
    .replace(/(?<!^)(?=[A-Z])/g, '_')
    .toLowerCase();
  return this.temporary(`jbc_cache_${name}(${args.join(', ')})`);
};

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

Compiler.prototype.callArguments = function (this: Compiler, statement = false) {
  const args: string[] = [];
  const kinds: ArgumentKind[] = [];
  if (this.word === '(') {
    this.advance();
    if (statement && (this.word as string) === ')') {
      this.tafcRejects('empty parentheses after CALL name');
    }
    while ((this.word as string) !== ')') {
      const matrixArgument = (this.word as string) === 'MAT';
      if (matrixArgument) {
        kinds.push(true);
        this.advance();
        const matrix = checkedMatrix(this, matrixName(this));
        args.push(matrix.argument());
      } else if (
        this.current.kind === 'string' &&
        this.word.length === 2 &&
        (this.following!.word === ',' || this.following!.word === ')')
      ) {
        kinds.push(null);
        this.advance();
        args.push(EMPTY_SCALAR_ARGUMENT);
      } else {
        kinds.push(false);
        const [argument, name] = this.scalarArgument();
        args.push(argument);
        if (name != null) {
          this.assigned.add(name);
        }
      }
      if ((this.word as string) !== ',') {
        break;
      }
      this.advance();
      if ((this.word as string) === ')') {
        this.error('expected call argument');
      }
    }
    this.expect(')');
  }
  return [args, [...kinds]];
};

Compiler.prototype.subroutineName = function (this: Compiler) {
  if (this.current.kind === 'routine_name') {
    const target = this.current;
    this.advance();
    return target;
  }
  if (this.word !== '!') {
    return this.identifier();
  }
  const prefix = this.current;
  this.advance();
  if (prefix.kind !== 'bang_prefix' || this.current.kind !== 'name') {
    this.error("expected a routine name immediately after '!'", prefix);
  }
  return prefix.replace({ word: '!' + this.identifier().word, kind: 'name' });
};

Compiler.prototype.callStatement = function (this: Compiler) {
  this.advance();
  if (this.word === '@' && this.current.kind !== 'routine_name') {
    const opening = this.current;
    this.advance();
    const target = this.current;
    if (!(target.kind === 'name' || target.kind === 'system_name')) {
      this.error('expected a variable after CALL @');
    }
    this.advance();
    let value: Expr;
    if (this.usesMatrix(target.word, this.word)) {
      value = this.checkedRead(matrixSlot(this, target, true), target);
    } else {
      value = this.readVariable(target);
    }
    const name = this.temporary(value);
    const [args, kinds] = this.callArguments(true);
    const fields = argumentFields(kinds);
    const values: string[] = [];
    for (let i = 0; i < fields.length && i < args.length; i++) {
      values.push(`{.${fields[i]} = ${args[i]}}`);
    }
    const packed = values.length > 0 ? '(jbc_argument[]){' + values.join(', ') + '}' : 'NULL';
    this.hasIndirectCall = true;
    this.emit(`jbc_call_indirect(${name}, ${kindString(kinds)}, ${packed}, ${this.location(opening)});`);
    return;
  }
  const target = this.subroutineName();
  if (this.word === '(' && this.componentCallMember(target.word) !== null) {
    this.componentCall(target);
    return;
  }
  const [args, kinds] = this.callArguments(true);
  this.emitDirectCall(target, args, kinds);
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
