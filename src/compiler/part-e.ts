// compiler.py lines 5196-5883: Compiler methods call_symbol ... step_value.

import { Compiler } from './core.ts';
import { Token, type Expr } from '../core.ts';
import { isdigit, lower, pyEquals, pyInt, slice, truthy, tupleKey } from '../py.ts';
import { C_FUNCTION_TYPES, RUNTIME_C_FUNCTIONS, SYSTEM_CONSTANTS } from '../tables.ts';
import { c_string } from '../text.ts';
import { CommonBlock, Matrix, is_common_block_name } from '../matrix.ts';
import { EMPTY_SCALAR_ARGUMENT, argument_fields, kind_string, routine_symbol } from '../render.ts';

/** A dimension bound: a constant, or the C name of a computed bound. */
type Bound = number | string;
/** A call argument kind: true for MAT, false for a scalar, null for an
 * omitted ("") argument. */
type ArgumentKind = boolean | null;

declare module './core.ts' {
  interface Compiler {
    call_symbol(name: string, kinds: readonly ArgumentKind[]): string;
    c_function_declaration(): void;
    c_function_call(): Expr;
    runtime_c_function_call(target: Token, count: number): Expr;
    xml_transform_expression(): Expr;
    call_arguments(statement?: boolean): [string[], ArgumentKind[]];
    subroutine_name(): Token;
    call_statement(): void;
    label_number(name: string): number;
    local_label(): Token;
    emit_jump(target: Token, jump: boolean): void;
    jump_operator(): boolean;
    indexed_jump(): void;
    dimension_bounds(): Bound[];
    declaration(): void;
    declaration_member(block_name: string | null, block: CommonBlock | null): void;
    dimension_common_scalar(token: Token): void;
    matrix_storage_call(
      previous: string,
      key: string,
      bounds: readonly Bound[],
      token: Token,
      mismatch?: string,
    ): string;
    redeclare_matrix(token: Token, matrix: Matrix, resize: boolean): void;
    matrix_name(): Token;
    checked_matrix(token: Token): Matrix;
    matrix_range(): [Expr, Expr];
    matrix_delimiter(): Expr;
    matbuild_statement(): void;
    matparse_statement(): void;
    matrix_assignment(): void;
    matrix_slot(token: Token, reading?: boolean, assigning?: boolean): string;
    prefix_step(statement?: boolean): Expr;
    get_argument_statement(): void;
    step_value(target: Token, operator: Token, slot: string, postfix?: boolean): Expr;
  }
}

/** Python's == between two Optional[str] values (None on either side). */
function sameOptional(a: string | null | undefined, b: string | null | undefined): boolean {
  return (a ?? null) === (b ?? null);
}

Compiler.prototype.call_symbol = function (this: Compiler, name: string, kinds: readonly ArgumentKind[]) {
  const symbol = routine_symbol(name);
  if (this.separate_external_arities && (!this.routine || this.routine.word !== name)) {
    return `${symbol}_arity_${kinds.length}`;
  }
  return symbol;
};

Compiler.prototype.c_function_declaration = function (this: Compiler) {
  const keyword = this.current;
  this.expect('DEFC');
  if (C_FUNCTION_TYPES.has(this.word)) {
    this.advance();
  }
  const fn = this.identifier(); // Python: function
  this.expect('(');
  const argument_types: string[] = [];
  if (this.word !== ')') {
    while (true) {
      if (!C_FUNCTION_TYPES.has(this.word)) {
        this.error('expected a DEFC argument type');
      }
      argument_types.push(this.word);
      this.advance();
      if (this.word !== ',') {
        break;
      }
      this.advance();
    }
  }
  this.expect(')');
  if (!pyEquals(RUNTIME_C_FUNCTIONS.get(fn.word), argument_types)) {
    this.host_only(keyword);
  }
  // The reference retains the original declaration when it sees a duplicate.
  if (!this.c_functions.has(fn.word)) {
    this.c_functions.set(fn.word, argument_types);
  }
};

Compiler.prototype.c_function_call = function (this: Compiler) {
  const target = this.identifier();
  const types = this.c_functions.get(target.word)!;
  if (pyEquals(RUNTIME_C_FUNCTIONS.get(target.word), types)) {
    return this.runtime_c_function_call(target, types.length);
  }
  this.expect('(');
  let index = 0;
  const stub_args: string[] = [];
  if (this.word !== ')') {
    while (true) {
      if (index >= types.length) {
        this.error(`too many arguments for DEFC '${target.word}'`, target);
      }
      let argument: Expr;
      if (types[index] === 'VAR') {
        let name: string | null;
        [argument, name] = this.scalar_argument();
        if (name != null) {
          this.assigned.add(name);
        }
        stub_args.push(`{${argument}, {0}, 0}`);
      } else {
        argument = this.expression();
        if (this.stub_c_functions) {
          stub_args.push(`{${this.value_argument(argument)}, {0}, 1}`);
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
  this.record_api_call(target, index, 'defc');
  if (this.stub_c_functions) {
    const vector = stub_args.length > 0 ? `(jbc_utf_argument[]){${stub_args.join(', ')}}` : 'NULL';
    return this.temporary(`jbc_utf_c_function(${c_string(target.word)}, ${stub_args.length}, ${vector})`);
  }
  const reason = c_string(`C function '${target.word}' requires the jBASE C runtime`);
  return `(jbc_numeric_error(${this.location(target)}, ${reason}), (const char *)NULL)`;
};

Compiler.prototype.runtime_c_function_call = function (this: Compiler, target: Token, count: number) {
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
  this.record_api_call(target, count, 'defc');
  this.uses_cache = true;
  // re.sub(r'(?<!^)(?=[A-Z])', '_', target.word[5:]).lower()
  const name = lower(slice(target.word, 5).replace(/(?<!^)(?=[A-Z])/g, '_'));
  return this.temporary(`jbc_cache_${name}(${args.join(', ')})`);
};

Compiler.prototype.xml_transform_expression = function (this: Compiler) {
  const opening = this.identifier();
  this.expect('(');
  const value = this.expression();
  this.expect(',');
  const stylesheet = this.expression();
  let status = 'NULL';
  if (this.word === ',') {
    this.advance();
    const target = this.identifier();
    status = '&' + this.variable_slot(target);
    if (!this.matrices.has(target.word)) {
      this.assigned.add(target.word);
    }
  } else if (opening.word !== 'DYNTOXMLEXT') {
    this.tafc_rejects(`${opening.word} with two arguments`, opening);
  }
  if (opening.word === 'DYNTOXMLEXT') {
    this.tafc_rejects('the function DYNTOXMLEXT', opening);
  }
  this.expect(')');
  this.record_api_call(opening, status === 'NULL' ? 2 : 3);
  const reason = c_string(`${opening.word} requires an XML backend`);
  if (opening.word !== 'DYNTOXMLEXT') {
    this.uses_xml = true;
  }
  return this.temporary(
    `jbc_xml_transform(${value}, ${stylesheet}, ${status}, ${reason}, ${this.location(opening)})`,
  );
};

Compiler.prototype.call_arguments = function (this: Compiler, statement = false) {
  const args: string[] = [];
  const kinds: ArgumentKind[] = [];
  if (this.word === '(') {
    this.advance();
    if (statement && (this.word as string) === ')') {
      this.tafc_rejects('empty parentheses after CALL name');
    }
    while ((this.word as string) !== ')') {
      const matrix_argument = (this.word as string) === 'MAT';
      if (matrix_argument) {
        kinds.push(true);
        this.advance();
        const matrix = this.checked_matrix(this.matrix_name());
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
        const [argument, name] = this.scalar_argument();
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

Compiler.prototype.subroutine_name = function (this: Compiler) {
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

Compiler.prototype.call_statement = function (this: Compiler) {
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
    if (this.uses_matrix(target.word, this.word)) {
      value = this.checked_read(this.matrix_slot(target, true), target);
    } else {
      value = this.read_variable(target);
    }
    const name = this.temporary(value);
    const [args, kinds] = this.call_arguments(true);
    const fields = argument_fields(kinds);
    const values: string[] = [];
    for (let i = 0; i < fields.length && i < args.length; i++) {
      values.push(`{.${fields[i]} = ${args[i]}}`);
    }
    const packed = values.length > 0 ? '(jbc_argument[]){' + values.join(', ') + '}' : 'NULL';
    this.has_indirect_call = true;
    this.emit(`jbc_call_indirect(${name}, ${kind_string(kinds)}, ${packed}, ${this.location(opening)});`);
    return;
  }
  const target = this.subroutine_name();
  if (this.word === '(' && truthy(this.component_call_member(target.word))) {
    this.component_call(target);
    return;
  }
  const [args, kinds] = this.call_arguments(true);
  this.emit_direct_call(target, args, kinds);
};

Compiler.prototype.label_number = function (this: Compiler, name: string) {
  // self.targets.setdefault(name, len(self.targets) + 1)
  if (!this.targets.has(name)) {
    this.targets.set(name, this.targets.size + 1);
  }
  return this.targets.get(name)!;
};

Compiler.prototype.local_label = function (this: Compiler) {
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

Compiler.prototype.emit_jump = function (this: Compiler, target: Token, jump: boolean) {
  const number = this.label_number(target.word);
  this.references.push(target);
  if (jump) {
    this.has_goto = true;
    this.emit('jbc_collect(entry_mark, live);');
    this.goto_sites.set(this.body.length, [target.word, [...this.for_stack]]);
    this.emit(`goto label_${number};`);
  } else {
    this.gosub_sites.set(this.body.length, [...this.for_stack]);
    this.emit(`body_${this.unit}(frame, ${number});`);
    if (this.is_function) {
      this.emit('if (frame->result) return 0;');
    }
  }
};

Compiler.prototype.jump_operator = function (this: Compiler) {
  const operator = this.current;
  this.advance();
  if (operator.word === 'GO' && this.word === 'TO' && this.following!.word !== ':') {
    this.advance();
  }
  return operator.word !== 'GOSUB';
};

Compiler.prototype.indexed_jump = function (this: Compiler) {
  const opening = this.current;
  this.advance();
  const index = this.expression();
  if (!['GO', 'GOTO', 'GOSUB'].includes(this.word)) {
    this.error('expected GOTO or GOSUB');
  }
  const jump = this.jump_operator();
  const targets = [this.local_label()];
  while (this.word === ',') {
    this.advance();
    targets.push(this.local_label());
  }
  this.emit(
    `switch (jbc_jump_index(${index}, ${targets.length}, ${jump ? 0 : 1}, ` + `${this.location(opening)})) {`,
  );
  for (let i = 0; i < targets.length; i++) {
    const position = i + 1;
    const target = targets[i]!;
    this.emit(`case ${position}:`);
    this.depth += 1;
    this.emit_jump(target, jump);
    if (!jump) {
      this.emit('break;');
    }
    this.depth -= 1;
  }
  this.emit('}');
};

Compiler.prototype.dimension_bounds = function (this: Compiler) {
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
  let block_name: string | null = null;
  let block: CommonBlock | null = null;
  if (common) {
    let name = '';
    if ((this.word as string) === '/') {
      this.advance();
      if ((this.word as string) !== '/') {
        if (!is_common_block_name(this.current)) {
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
    block_name = name;
    block = this.commons.get(name)!;
  }
  while (true) {
    this.declaration_member(block_name, block);
    if (this.word !== ',') {
      break;
    }
    this.advance();
    while ((this.word as string) === '\n') {
      this.advance();
    }
  }
};

Compiler.prototype.declaration_member = function (
  this: Compiler,
  block_name: string | null,
  block: CommonBlock | null,
) {
  const common = block !== null && block !== undefined;
  const token = this.identifier();
  const name = token.word;
  this.reserved_name(name, token);
  let matrix: Matrix | null = this.matrices.get(name) ?? null;
  const pending = pyEquals(this.pending_matrices.get(name), token);
  if (common && this.word !== '(') {
    if (this.common_scalars.has(name) && sameOptional(this.common_scalars.get(name), block_name)) {
      return;
    }
    if (matrix && sameOptional(matrix.common_block, block_name)) {
      if (!block!.matrix_slots.has(name)) {
        // Reserve the first slot. The dimensioned occurrence supplies its bounds.
        block!.matrix_slots.set(name, block!.shapes.length);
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
    (!common || sameOptional(matrix.common_block, block_name))
  ) {
    this.redeclare_matrix(token, matrix, !common);
    return;
  }
  if (!common && this.common_scalars.has(name) && this.word === '(') {
    this.dimension_common_scalar(token);
    return;
  }
  if (!common && truthy(this.formals.get(name))) {
    const bounds = this.dimension_bounds();
    matrix = this.matrices.get(name)! as Matrix;
    const field = `${matrix.field}_storage`;
    this.mat_parameter_storage.add(field);
    this.emit(
      `jbc_dimension_mat_parameter(&frame->${matrix.field}, &frame->${field}, ` +
        `${bounds.length}, (const int[]){${bounds.map(String).join(', ')}}, ${this.location(token)});`,
    );
    return;
  }
  if ((this.names.has(name) && (common || !pending)) || (matrix && !pending)) {
    this.error(`duplicate declaration of '${name}'`, token);
  }
  const bounds: Bound[] = this.word === '(' || !common ? this.dimension_bounds() : [];
  const shape = bounds.map((n: Bound) => (typeof n === 'number' ? n : null));
  let member!: number;
  let field: string;
  if (common) {
    member = block!.matrix_slots.get(name) ?? block!.shapes.length;
    if (member === block!.shapes.length) {
      block!.shapes.push(shape);
    } else {
      block!.shapes[member] = shape;
    }
    if (bounds.length === 0) {
      this.common_scalars.set(name, block_name!);
      block!.scalar_slots.set(name, member);
      this.names.set(name, `frame->${block!.field}[${member}]`);
      this.assigned.add(name);
      return;
    }
    block!.matrix_slots.set(name, member);
    field = pending ? matrix!.field : `${block!.field}_m${member}`;
  } else {
    field = pending ? matrix!.field : `matrix${this.local_arrays.size}`;
    this.local_arrays.set(field, shape.includes(null) ? null : [bounds, this.location(token)]);
  }

  if (common || shape.includes(null)) {
    const key = common ? c_string(`${block_name}:${member}`) : 'NULL';
    const previous = common ? 'NULL' : `frame->${field}`;
    const call = this.matrix_storage_call(previous, key, bounds, token);
    if (shape.includes(null)) {
      this.emit(`frame->${field} = ${call};`);
    } else {
      block!.initializers.push(`frame.${field} = ${call};`);
    }
  }
  this.matrices.set(name, new Matrix(field, shape, block_name));
  if (pending) {
    this.pending_matrices.delete(name);
  }
};

Compiler.prototype.dimension_common_scalar = function (this: Compiler, token: Token) {
  // The local jbccom 201015.001 reference accepts DIM of a scalar
  // COMMON member and dimensions the member's COMMON slot in place
  // (DECLARE_DYN_DIM), as T24 R13 AM.RECOMMEND.ALERT does. jbcc keys
  // the matrix by the block and member, so units that DIM the member
  // share it. The member's scalar slot is no longer used here.
  const name = token.word;
  const block_name = this.common_scalars.get(name)!;
  this.common_scalars.delete(name);
  const block = this.commons.get(block_name)!;
  const member = block.scalar_slots.get(name)!;
  this.names.delete(name);
  const bounds = this.dimension_bounds();
  const shape = bounds.map((n: Bound) => (typeof n === 'number' ? n : null));
  block.matrix_slots.set(name, member);
  const field = `${block.field}_m${member}`;
  const key = c_string(`${block_name}:${member}`);
  const call = this.matrix_storage_call('NULL', key, bounds, token);
  if (shape.includes(null)) {
    this.emit(`frame->${field} = ${call};`);
  } else {
    block.initializers.push(`frame.${field} = ${call};`);
  }
  this.matrices.set(name, new Matrix(field, shape, block_name));
};

Compiler.prototype.matrix_storage_call = function (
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

Compiler.prototype.redeclare_matrix = function (this: Compiler, token: Token, matrix: Matrix, resize: boolean) {
  void resize; // unused in the Python too
  const bounds = this.dimension_bounds();
  const shape = bounds.map((bound: Bound) => (typeof bound === 'number' ? bound : null));
  const block_name = matrix.common_block ?? null;
  const kind = block_name === null ? 'local' : 'COMMON';
  const message = `incompatible ${kind} matrix dimensions`;
  // Only the rank must agree: the storage resizes a local matrix and
  // keeps a COMMON matrix's first dimensions (jbc_matrix_storage).
  if (matrix.shape!.length !== shape.length) {
    if (block_name !== null) {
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
  if (block_name !== null) {
    const member = this.commons.get(block_name)!.matrix_slots.get(token.word)!;
    key = c_string(`${block_name}:${member}`);
  }
  const call = this.matrix_storage_call(slot, key, bounds, token, mismatch);
  this.emit(`${slot} = ${call};`);
};

Compiler.prototype.matrix_name = function (this: Compiler) {
  const token = this.identifier();
  if (!this.matrices.has(token.word)) {
    this.error(`expected a dimensioned array '${token.word}'`, token);
  }
  return token;
};

Compiler.prototype.checked_matrix = function (this: Compiler, token: Token) {
  const matrix = this.matrices.get(token.word)!;
  if (matrix.shape == null) {
    this.emit(
      `if (!${matrix.rank}) jbc_numeric_error(${this.location(token)}, ` +
        '"MAT parameter requires a matrix argument or DIM");',
    );
  } else if (matrix.shape.includes(null)) {
    const kind = matrix.common_block != null ? 'COMMON' : 'local';
    if (kind === 'local') {
      // In a unit test, a matrix used before its DIM runs is
      // allocated (inferred: R19 tests write MAT R = '' before
      // DIM R(...), which TAFC stops at but TAFJ runs); the DIM
      // then resizes it.
      const rank = matrix.shape.length;
      const bound = rank === 1 ? 1000 : rank === 2 ? 200 : 20;
      const call = this.matrix_storage_call('NULL', 'NULL', new Array<number>(rank).fill(bound), token);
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

Compiler.prototype.matrix_range = function (this: Compiler) {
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

Compiler.prototype.matrix_delimiter = function (this: Compiler) {
  let delimiter: Expr = SYSTEM_CONSTANTS.get('FM')!;
  if (this.word === 'USING' || this.word === ',') {
    this.advance();
    delimiter = this.expression();
  }
  return delimiter;
};

Compiler.prototype.matbuild_statement = function (this: Compiler) {
  const opening = this.current;
  this.advance();
  const target = this.identifier();
  const dest = this.variable_slot(target);
  this.expect('FROM');
  const source = this.matrix_name();
  const matrix = this.checked_matrix(source);
  const [start, end] = this.matrix_range();
  const delimiter = this.matrix_delimiter();
  const result = this.temporary(
    `jbc_matbuild(${matrix.base}, ${matrix.rank}, ${matrix.limits}, ` +
      `${start}, ${end}, ${delimiter}, ${c_string(source.word)}, ${this.location(opening)})`,
  );
  // A start past the end leaves the variable alone.
  this.emit(`if (${result}) jbc_assign_value(&${dest}, ${result});`);
  if (!this.matrices.has(target.word)) {
    this.assigned.add(target.word);
  }
};

Compiler.prototype.matparse_statement = function (this: Compiler) {
  const opening = this.current;
  this.advance();
  const matrix = this.checked_matrix(this.matrix_name());
  const [start, end] = this.matrix_range();
  this.expect('FROM');
  const source = this.expression();
  const delimiter = this.matrix_delimiter();
  let setting = 'NULL';
  if (this.word === 'SETTING') {
    this.advance();
    const target = this.identifier();
    setting = '&' + this.variable_slot(target);
    if (!this.matrices.has(target.word)) {
      this.assigned.add(target.word);
    }
  }
  this.emit(
    `jbc_matparse(${matrix.base}, ${matrix.rank}, ${matrix.limits}, ` +
      `${start}, ${end}, ${source}, ${delimiter}, ${setting}, ${this.location(opening)});`,
  );
};

Compiler.prototype.matrix_assignment = function (this: Compiler) {
  this.advance();
  const target = this.matrix_name();
  const dest = this.checked_matrix(target);
  this.expect('=');
  if (this.word === 'MAT') {
    this.advance();
    const source = this.matrix_name();
    const src = this.checked_matrix(source);
    this.emit(
      `jbc_matrix_copy(${dest.argument()}, ${src.argument()}, ` +
        `${c_string(source.word)}, ${this.location(source)});`,
    );
  } else {
    this.emit(`jbc_matrix_assign(${dest.base}, ${dest.rank}, ${dest.limits}, ` + `${this.expression()});`);
  }
};

/** The element a subscripted matrix names. A read takes a negative
 * subscript as 1, as TAFC PB201214 does; an assignment stops. */
Compiler.prototype.matrix_slot = function (this: Compiler, token: Token, reading = false, assigning = false) {
  const matrix = this.checked_matrix(token);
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
  } else if (matrix.common_block != null) {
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
    this.tafc_rejects(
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

Compiler.prototype.prefix_step = function (this: Compiler, statement = false) {
  const operator = this.current;
  this.advance();
  const target = this.identifier();
  const slot = this.variable_slot(target);
  if (statement && (this.word === '<' || this.word === '[')) {
    this.error('increment and decrement require a variable or matrix element');
  }
  return this.step_value(target, operator, slot);
};

Compiler.prototype.get_argument_statement = function (this: Compiler) {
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
  const slot = this.variable_slot(target);
  this.needs_arguments = true;
  const value = this.temporary(`jbc_get_argument(${position}, ${this.location(opening)})`);
  const scalar = !this.matrices.has(target.word);
  if (this.word === 'THEN' || this.word === 'ELSE') {
    this.emit(`if (${value}) jbc_assign_value(&${slot}, ${value});`);
    if (scalar) {
      this.assignment_facts.set(tupleKey(value, true), new Set([target.word]));
    }

    const assign_empty = (): void => {
      this.emit(`jbc_assign_value(&${slot}, "");`);
      if (scalar) {
        this.assigned.add(target.word);
      }
    };

    this.conditional_arms(opening, value, value, assign_empty);
  } else {
    this.emit(`jbc_assign_value(&${slot}, ${value} ? ${value} : "");`);
    if (scalar) {
      this.assigned.add(target.word);
    }
  }
};

Compiler.prototype.step_value = function (
  this: Compiler,
  target: Token,
  operator: Token,
  slot: string,
  postfix = false,
) {
  const scalar = !this.matrices.has(target.word);
  if (scalar && !this.assigned.has(target.word) && !this.has_unstructured_jumps) {
    this.unassigned_read(target, `unassigned variable '${target.word}'`);
  }
  const old = this.checked_read(slot, target);
  const value = this.arithmetic(operator, old, '"1"', operator.word[0]!);
  this.emit(`jbc_assign_value(&${slot}, ${value});`);
  if (scalar) {
    this.assigned.add(target.word);
  }
  return postfix ? old : value;
};
