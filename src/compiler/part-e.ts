// compiler.py lines 5196-5883: Compiler methods call_symbol ... step_value.

import { Compiler } from './core.ts';
import { Token, type Expr } from '../core.ts';
import { isdigit, lower, pyEquals, pyInt, slice, truthy, tupleKey } from '../py.ts';
import { C_FUNCTION_TYPES, RUNTIME_C_FUNCTIONS, SYSTEM_CONSTANTS } from '../tables.ts';
import { cString } from '../text.ts';
import { CommonBlock, Matrix, isCommonBlockName } from '../matrix.ts';
import { EMPTY_SCALAR_ARGUMENT, argumentFields, kindString, routineSymbol } from '../render.ts';

/** A dimension bound: a constant, or the C name of a computed bound. */
type Bound = number | string;
/** A call argument kind: true for MAT, false for a scalar, null for an
 * omitted ("") argument. */
type ArgumentKind = boolean | null;

declare module './core.ts' {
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
    dimensionBounds(): Bound[];
    declaration(): void;
    declarationMember(blockName: string | null, block: CommonBlock | null): void;
    dimensionCommonScalar(token: Token): void;
    matrixStorageCall(
      previous: string,
      key: string,
      bounds: readonly Bound[],
      token: Token,
      mismatch?: string,
    ): string;
    redeclareMatrix(token: Token, matrix: Matrix, resize: boolean): void;
    matrixName(): Token;
    checkedMatrix(token: Token): Matrix;
    matrixRange(): [Expr, Expr];
    matrixDelimiter(): Expr;
    matbuildStatement(): void;
    matparseStatement(): void;
    matrixAssignment(): void;
    matrixSlot(token: Token, reading?: boolean, assigning?: boolean): string;
    prefixStep(statement?: boolean): Expr;
    getArgumentStatement(): void;
    stepValue(target: Token, operator: Token, slot: string, postfix?: boolean): Expr;
  }
}

/** Python's == between two Optional[str] values (None on either side). */
function sameOptional(a: string | null | undefined, b: string | null | undefined): boolean {
  return (a ?? null) === (b ?? null);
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
  if (!pyEquals(RUNTIME_C_FUNCTIONS.get(fn.word), argumentTypes)) {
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
  if (pyEquals(RUNTIME_C_FUNCTIONS.get(target.word), types)) {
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
  const name = lower(slice(target.word, 5).replace(/(?<!^)(?=[A-Z])/g, '_'));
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
  return this.temporary(
    `jbc_xml_transform(${value}, ${stylesheet}, ${status}, ${reason}, ${this.location(opening)})`,
  );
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
        const matrix = this.checkedMatrix(this.matrixName());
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
      value = this.checkedRead(this.matrixSlot(target, true), target);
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
  if (this.word === '(' && truthy(this.componentCallMember(target.word))) {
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
  this.emit(
    `switch (jbc_jump_index(${index}, ${targets.length}, ${jump ? 0 : 1}, ` + `${this.location(opening)})) {`,
  );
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

Compiler.prototype.dimensionBounds = function (this: Compiler) {
  this.expect('(');
  const bounds: Bound[] = [];
  let token: Token;
  while (true) {
    token = this.current;
    if (
      token.kind === 'number' &&
      isdigit(token.word) &&
      (this.following!.word === ',' || this.following!.word === ')')
    ) {
      if ([...token.word].length > 9 || pyInt(token.word) === 0) {
        this.error('expected a positive constant dimension');
      }
      bounds.push(pyInt(token.word));
      this.advance();
    } else {
      const value = this.expression();
      const bound = `bound_${this.temporaries}`;
      this.temporaries += 1;
      this.emit(`int ${bound} = jbc_dimension(${value}, ${this.location(token)});`);
      bounds.push(bound);
    }
    if (this.word !== ',') {
      break;
    }
    this.advance();
  }
  this.expect(')');
  // math.prod(n + 1 for n in bounds if isinstance(n, int)); each bound has
  // at most 9 digits, so a double that loses precision is still past the limit.
  let product = 1;
  for (const n of bounds) {
    if (typeof n === 'number') product *= n + 1;
  }
  if (product > 2147483647) {
    this.error('dimensioned array is too large', token);
  }
  return [...bounds];
};

Compiler.prototype.declaration = function (this: Compiler) {
  const opening = this.current;
  const common = this.word === 'COM' || this.word === 'COMMON';
  this.advance();
  let blockName: string | null = null;
  let block: CommonBlock | null = null;
  if (common) {
    let name = '';
    if ((this.word as string) === '/') {
      this.advance();
      if ((this.word as string) !== '/') {
        if (!isCommonBlockName(this.current)) {
          this.error('expected a name');
        }
        name = this.word;
        this.advance();
      }
      this.expect('/');
    }
    if (!this.commons.has(name)) {
      this.commons.set(name, new CommonBlock(`common${this.commons.size}`, opening));
    }
    blockName = name;
    block = this.commons.get(name)!;
  }
  while (true) {
    this.declarationMember(blockName, block);
    if (this.word !== ',') {
      break;
    }
    this.advance();
    while ((this.word as string) === '\n') {
      this.advance();
    }
  }
};

Compiler.prototype.declarationMember = function (
  this: Compiler,
  blockName: string | null,
  block: CommonBlock | null,
) {
  const common = block !== null && block !== undefined;
  const token = this.identifier();
  const name = token.word;
  this.reservedName(name, token);
  let matrix: Matrix | null = this.matrices.get(name) ?? null;
  const pending = pyEquals(this.pendingMatrices.get(name), token);
  if (common && this.word !== '(') {
    if (this.commonScalars.has(name) && sameOptional(this.commonScalars.get(name), blockName)) {
      return;
    }
    if (matrix && sameOptional(matrix.commonBlock, blockName)) {
      if (!block!.matrixSlots.has(name)) {
        // Reserve the first slot. The dimensioned occurrence supplies its bounds.
        block!.matrixSlots.set(name, block!.shapes.length);
        block!.shapes.push(matrix.shape);
      }
      return;
    }
  }
  if (
    matrix &&
    !pending &&
    matrix.shape != null &&
    this.word === '(' &&
    (!common || sameOptional(matrix.commonBlock, blockName))
  ) {
    this.redeclareMatrix(token, matrix, !common);
    return;
  }
  if (!common && this.commonScalars.has(name) && this.word === '(') {
    this.dimensionCommonScalar(token);
    return;
  }
  if (!common && truthy(this.formals.get(name))) {
    const bounds = this.dimensionBounds();
    matrix = this.matrices.get(name)! as Matrix;
    const field = `${matrix.field}_storage`;
    this.matParameterStorage.add(field);
    this.emit(
      `jbc_dimension_mat_parameter(&frame->${matrix.field}, &frame->${field}, ` +
        `${bounds.length}, (const int[]){${bounds.map(String).join(', ')}}, ${this.location(token)});`,
    );
    return;
  }
  if ((this.names.has(name) && (common || !pending)) || (matrix && !pending)) {
    this.error(`duplicate declaration of '${name}'`, token);
  }
  const bounds: Bound[] = this.word === '(' || !common ? this.dimensionBounds() : [];
  const shape = bounds.map((n: Bound) => (typeof n === 'number' ? n : null));
  let member!: number;
  let field: string;
  if (common) {
    member = block!.matrixSlots.get(name) ?? block!.shapes.length;
    if (member === block!.shapes.length) {
      block!.shapes.push(shape);
    } else {
      block!.shapes[member] = shape;
    }
    if (bounds.length === 0) {
      this.commonScalars.set(name, blockName!);
      block!.scalarSlots.set(name, member);
      this.names.set(name, `frame->${block!.field}[${member}]`);
      this.assigned.add(name);
      return;
    }
    block!.matrixSlots.set(name, member);
    field = pending ? matrix!.field : `${block!.field}_m${member}`;
  } else {
    field = pending ? matrix!.field : `matrix${this.localArrays.size}`;
    this.localArrays.set(field, shape.includes(null) ? null : [bounds, this.location(token)]);
  }

  if (common || shape.includes(null)) {
    const key = common ? cString(`${blockName}:${member}`) : 'NULL';
    const previous = common ? 'NULL' : `frame->${field}`;
    const call = this.matrixStorageCall(previous, key, bounds, token);
    if (shape.includes(null)) {
      this.emit(`frame->${field} = ${call};`);
    } else {
      block!.initializers.push(`frame.${field} = ${call};`);
    }
  }
  this.matrices.set(name, new Matrix(field, shape, blockName));
  if (pending) {
    this.pendingMatrices.delete(name);
  }
};

Compiler.prototype.dimensionCommonScalar = function (this: Compiler, token: Token) {
  // The local jbccom 201015.001 reference accepts DIM of a scalar
  // COMMON member and dimensions the member's COMMON slot in place
  // (DECLARE_DYN_DIM), as T24 R13 AM.RECOMMEND.ALERT does. jbcc keys
  // the matrix by the block and member, so units that DIM the member
  // share it. The member's scalar slot is no longer used here.
  const name = token.word;
  const blockName = this.commonScalars.get(name)!;
  this.commonScalars.delete(name);
  const block = this.commons.get(blockName)!;
  const member = block.scalarSlots.get(name)!;
  this.names.delete(name);
  const bounds = this.dimensionBounds();
  const shape = bounds.map((n: Bound) => (typeof n === 'number' ? n : null));
  block.matrixSlots.set(name, member);
  const field = `${block.field}_m${member}`;
  const key = cString(`${blockName}:${member}`);
  const call = this.matrixStorageCall('NULL', key, bounds, token);
  if (shape.includes(null)) {
    this.emit(`frame->${field} = ${call};`);
  } else {
    block.initializers.push(`frame.${field} = ${call};`);
  }
  this.matrices.set(name, new Matrix(field, shape, blockName));
};

Compiler.prototype.matrixStorageCall = function (
  this: Compiler,
  previous: string,
  key: string,
  bounds: readonly Bound[],
  token: Token,
  mismatch = 'NULL',
) {
  return (
    `jbc_matrix_storage(${previous}, ${key}, ${bounds.length}, ` +
    `(const int[]){${bounds.map(String).join(', ')}}, ${mismatch}, ${this.location(token)})`
  );
};

Compiler.prototype.redeclareMatrix = function (this: Compiler, token: Token, matrix: Matrix, resize: boolean) {
  void resize; // unused in the Python too
  const bounds = this.dimensionBounds();
  const shape = bounds.map((bound: Bound) => (typeof bound === 'number' ? bound : null));
  const blockName = matrix.commonBlock ?? null;
  const kind = blockName === null ? 'local' : 'COMMON';
  const message = `incompatible ${kind} matrix dimensions`;
  // Only the rank must agree: the storage resizes a local matrix and
  // keeps a COMMON matrix's first dimensions (jbc_matrix_storage).
  if (matrix.shape!.length !== shape.length) {
    if (blockName !== null) {
      this.error(message, token);
    }
    // A local DIM can change the number of dimensions; the code after
    // it takes the new ones (TAFC PB201214, tests/tafc/matrix-shapes.b).
    this.matrices.set(token.word, matrix.replace({ shape: shape }));
  }
  if (!shape.includes(null) && pyEquals(matrix.shape, shape)) {
    return;
  }

  const mismatch = 'NULL';
  const slot = `frame->${matrix.field}`;
  let key = 'NULL';
  if (blockName !== null) {
    const member = this.commons.get(blockName)!.matrixSlots.get(token.word)!;
    key = cString(`${blockName}:${member}`);
  }
  const call = this.matrixStorageCall(slot, key, bounds, token, mismatch);
  this.emit(`${slot} = ${call};`);
};

Compiler.prototype.matrixName = function (this: Compiler) {
  const token = this.identifier();
  if (!this.matrices.has(token.word)) {
    this.error(`expected a dimensioned array '${token.word}'`, token);
  }
  return token;
};

Compiler.prototype.checkedMatrix = function (this: Compiler, token: Token) {
  const matrix = this.matrices.get(token.word)!;
  if (matrix.shape == null) {
    this.emit(
      `if (!${matrix.rank}) jbc_numeric_error(${this.location(token)}, ` +
        '"MAT parameter requires a matrix argument or DIM");',
    );
  } else if (matrix.shape.includes(null)) {
    const kind = matrix.commonBlock != null ? 'COMMON' : 'local';
    if (kind === 'local') {
      // In a unit test, a matrix used before its DIM runs is
      // allocated (inferred: R19 tests write MAT R = '' before
      // DIM R(...), which TAFC stops at but TAFJ runs); the DIM
      // then resizes it.
      const rank = matrix.shape.length;
      const bound = rank === 1 ? 1000 : rank === 2 ? 200 : 20;
      const call = this.matrixStorageCall('NULL', 'NULL', new Array<number>(rank).fill(bound), token);
      this.emit('#ifdef JBC_UTF');
      this.emit(`if (!frame->${matrix.field}) frame->${matrix.field} = ${call};`);
      this.emit('#endif');
    }
    this.emit(
      `if (!frame->${matrix.field}) jbc_numeric_error(${this.location(token)}, ` +
        `"${kind} matrix declaration has not executed");`,
    );
  }
  return matrix;
};

Compiler.prototype.matrixRange = function (this: Compiler) {
  let start: Expr = 'NULL';
  let end: Expr = 'NULL';
  if (this.word === ',') {
    this.advance();
    start = this.expression();
    if (this.word === ',') {
      this.advance();
      end = this.expression();
    }
  }
  return [start, end];
};

Compiler.prototype.matrixDelimiter = function (this: Compiler) {
  let delimiter: Expr = SYSTEM_CONSTANTS.get('FM')!;
  if (this.word === 'USING' || this.word === ',') {
    this.advance();
    delimiter = this.expression();
  }
  return delimiter;
};

Compiler.prototype.matbuildStatement = function (this: Compiler) {
  const opening = this.current;
  this.advance();
  const target = this.identifier();
  const dest = this.variableSlot(target);
  this.expect('FROM');
  const source = this.matrixName();
  const matrix = this.checkedMatrix(source);
  const [start, end] = this.matrixRange();
  const delimiter = this.matrixDelimiter();
  const result = this.temporary(
    `jbc_matbuild(${matrix.base}, ${matrix.rank}, ${matrix.limits}, ` +
      `${start}, ${end}, ${delimiter}, ${cString(source.word)}, ${this.location(opening)})`,
  );
  // A start past the end leaves the variable alone.
  this.emit(`if (${result}) jbc_assign_value(&${dest}, ${result});`);
  if (!this.matrices.has(target.word)) {
    this.assigned.add(target.word);
  }
};

Compiler.prototype.matparseStatement = function (this: Compiler) {
  const opening = this.current;
  this.advance();
  const matrix = this.checkedMatrix(this.matrixName());
  const [start, end] = this.matrixRange();
  this.expect('FROM');
  const source = this.expression();
  const delimiter = this.matrixDelimiter();
  let setting = 'NULL';
  if (this.word === 'SETTING') {
    this.advance();
    const target = this.identifier();
    setting = '&' + this.variableSlot(target);
    if (!this.matrices.has(target.word)) {
      this.assigned.add(target.word);
    }
  }
  this.emit(
    `jbc_matparse(${matrix.base}, ${matrix.rank}, ${matrix.limits}, ` +
      `${start}, ${end}, ${source}, ${delimiter}, ${setting}, ${this.location(opening)});`,
  );
};

Compiler.prototype.matrixAssignment = function (this: Compiler) {
  this.advance();
  const target = this.matrixName();
  const dest = this.checkedMatrix(target);
  this.expect('=');
  if (this.word === 'MAT') {
    this.advance();
    const source = this.matrixName();
    const src = this.checkedMatrix(source);
    this.emit(
      `jbc_matrix_copy(${dest.argument()}, ${src.argument()}, ` +
        `${cString(source.word)}, ${this.location(source)});`,
    );
  } else {
    this.emit(`jbc_matrix_assign(${dest.base}, ${dest.rank}, ${dest.limits}, ` + `${this.expression()});`);
  }
};

/** The element a subscripted matrix names. A read takes a negative
 * subscript as 1, as TAFC PB201214 does; an assignment stops. */
Compiler.prototype.matrixSlot = function (this: Compiler, token: Token, reading = false, assigning = false) {
  const matrix = this.checkedMatrix(token);
  const rank = matrix.rank;
  this.expect('(');
  const subscripts: Expr[] = [this.expression()];
  while (this.word === ',') {
    this.advance();
    subscripts.push(this.expression());
  }
  this.expect(')');
  if (matrix.shape == null) {
    this.emit(
      `if (${rank} < ${subscripts.length}) jbc_numeric_error(${this.location(token)}, ` +
        '"wrong number of MAT parameter subscripts");',
    );
  } else if (matrix.commonBlock != null) {
    this.emit(
      `if (${rank} != ${subscripts.length}) jbc_numeric_error(${this.location(token)}, ` +
        '"COMMON matrix subscript count is unsupported");',
    );
  } else if (subscripts.length > (rank as number)) {
    this.error(`expected ${rank} subscripts for '${token.word}'`, token);
  }
  if (
    assigning &&
    matrix.shape != null &&
    (subscripts.length > (rank as number) || (rank === 2 && subscripts.length === 1))
  ) {
    this.tafcRejects(
      `an assignment to '${token.word}' with ${subscripts.length} ` + `of ${rank} subscripts`,
      token,
    );
  }
  // Fewer subscripts take the rest as 1: V(1,2) of DIM V(2,3,4) is
  // V(1,2,1) (TAFC PB201214, tests/tafc/matrix-shapes.b).
  const index = `index_${this.temporaries}`;
  this.temporaries += 1;
  this.emit(
    `size_t ${index} = jbc_matrix_${reading ? 'read_' : ''}index(${rank}, ${matrix.limits}, ${subscripts.length}, ` +
      `(const char *[]){${subscripts.join(', ')}}, ${this.location(token)});`,
  );
  return `(*jbc_element(${matrix.base}, ${index}))`;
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
      this.assignmentFacts.set(tupleKey(value, true), new Set([target.word]));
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
