// Dimensioned arrays: DIM and COMMON declarations, the storage behind
// them, the slot of an element, and the MAT, MATBUILD and MATPARSE
// statements.

import type { Compiler } from './compiler.ts';
import { type Expr, Token, sameItems } from '../core.ts';
import { SYSTEM_CONSTANTS } from '../tables.ts';
import { cString } from '../text.ts';
import { CommonBlock, Matrix, isCommonBlockName } from '../matrix.ts';
import { variableSlot } from './assignment.ts';
import { expression } from './expressions.ts';

/** A dimension bound: a constant, or the C name of a computed bound. */
export type Bound = number | string;

/** Python's == between two Optional[str] values (None on either side). */
export function sameOptional(a: string | null | undefined, b: string | null | undefined): boolean {
  return (a ?? null) === (b ?? null);
}

export function dimensionBounds(c: Compiler): Bound[] {
  c.expect('(');
  const bounds: Bound[] = [];
  let token: Token;
  while (true) {
    token = c.current;
    if (
      token.kind === 'number' &&
      /^[0-9]+$/.test(token.word) &&
      (c.following!.word === ',' || c.following!.word === ')')
    ) {
      if (token.word.length > 9 || Number(token.word) === 0) {
        c.error('expected a positive constant dimension');
      }
      bounds.push(Number(token.word));
      c.advance();
    } else {
      const value = expression(c);
      const bound = `bound_${c.temporaries}`;
      c.temporaries += 1;
      c.emit(`int ${bound} = jbc_dimension(${value}, ${c.location(token)});`);
      bounds.push(bound);
    }
    if (c.word !== ',') {
      break;
    }
    c.advance();
  }
  c.expect(')');
  // math.prod(n + 1 for n in bounds if isinstance(n, int)); each bound has
  // at most 9 digits, so a double that loses precision is still past the limit.
  let product = 1;
  for (const n of bounds) {
    if (typeof n === 'number') product *= n + 1;
  }
  if (product > 2147483647) {
    c.error('dimensioned array is too large', token);
  }
  return [...bounds];
}

export function declaration(c: Compiler): void {
  const opening = c.current;
  const common = c.word === 'COM' || c.word === 'COMMON';
  c.advance();
  let blockName: string | null = null;
  let block: CommonBlock | null = null;
  if (common) {
    let name = '';
    if ((c.word as string) === '/') {
      c.advance();
      if ((c.word as string) !== '/') {
        if (!isCommonBlockName(c.current)) {
          c.error('expected a name');
        }
        name = c.word;
        c.advance();
      }
      c.expect('/');
    }
    if (!c.commons.has(name)) {
      c.commons.set(name, new CommonBlock(`common${c.commons.size}`, opening));
    }
    blockName = name;
    block = c.commons.get(name)!;
  }
  while (true) {
    declarationMember(c, blockName, block);
    if (c.word !== ',') {
      break;
    }
    c.advance();
    while ((c.word as string) === '\n') {
      c.advance();
    }
  }
}

export function declarationMember(c: Compiler, blockName: string | null, block: CommonBlock | null): void {
  const common = block !== null && block !== undefined;
  const token = c.identifier();
  const name = token.word;
  c.reservedName(name, token);
  let matrix: Matrix | null = c.matrices.get(name) ?? null;
  const pending = token.equals(c.pendingMatrices.get(name));
  if (common && c.word !== '(') {
    if (c.commonScalars.has(name) && sameOptional(c.commonScalars.get(name), blockName)) {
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
    c.word === '(' &&
    (!common || sameOptional(matrix.commonBlock, blockName))
  ) {
    redeclareMatrix(c, token, matrix, !common);
    return;
  }
  if (!common && c.commonScalars.has(name) && c.word === '(') {
    dimensionCommonScalar(c, token);
    return;
  }
  if (!common && c.formals.get(name)) {
    const bounds = dimensionBounds(c);
    matrix = c.matrices.get(name)! as Matrix;
    const field = `${matrix.field}_storage`;
    c.matParameterStorage.add(field);
    c.emit(
      `jbc_dimension_mat_parameter(&frame->${matrix.field}, &frame->${field}, ` +
        `${bounds.length}, (const int[]){${bounds.map(String).join(', ')}}, ${c.location(token)});`,
    );
    return;
  }
  if ((c.names.has(name) && (common || !pending)) || (matrix && !pending)) {
    c.error(`duplicate declaration of '${name}'`, token);
  }
  const bounds: Bound[] = c.word === '(' || !common ? dimensionBounds(c) : [];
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
      c.commonScalars.set(name, blockName!);
      block!.scalarSlots.set(name, member);
      c.names.set(name, `frame->${block!.field}[${member}]`);
      c.assigned.add(name);
      return;
    }
    block!.matrixSlots.set(name, member);
    field = pending ? matrix!.field : `${block!.field}_m${member}`;
  } else {
    field = pending ? matrix!.field : `matrix${c.localArrays.size}`;
    c.localArrays.set(field, shape.includes(null) ? null : [bounds, c.location(token)]);
  }

  if (common || shape.includes(null)) {
    const key = common ? cString(`${blockName}:${member}`) : 'NULL';
    const previous = common ? 'NULL' : `frame->${field}`;
    const call = matrixStorageCall(c, previous, key, bounds, token);
    if (shape.includes(null)) {
      c.emit(`frame->${field} = ${call};`);
    } else {
      block!.initializers.push(`frame.${field} = ${call};`);
    }
  }
  c.matrices.set(name, new Matrix(field, shape, blockName));
  if (pending) {
    c.pendingMatrices.delete(name);
  }
}

export function dimensionCommonScalar(c: Compiler, token: Token): void {
  // The local jbccom 201015.001 reference accepts DIM of a scalar
  // COMMON member and dimensions the member's COMMON slot in place
  // (DECLARE_DYN_DIM), as T24 R13 AM.RECOMMEND.ALERT does. jbcc keys
  // the matrix by the block and member, so units that DIM the member
  // share it. The member's scalar slot is no longer used here.
  const name = token.word;
  const blockName = c.commonScalars.get(name)!;
  c.commonScalars.delete(name);
  const block = c.commons.get(blockName)!;
  const member = block.scalarSlots.get(name)!;
  c.names.delete(name);
  const bounds = dimensionBounds(c);
  const shape = bounds.map((n: Bound) => (typeof n === 'number' ? n : null));
  block.matrixSlots.set(name, member);
  const field = `${block.field}_m${member}`;
  const key = cString(`${blockName}:${member}`);
  const call = matrixStorageCall(c, 'NULL', key, bounds, token);
  if (shape.includes(null)) {
    c.emit(`frame->${field} = ${call};`);
  } else {
    block.initializers.push(`frame.${field} = ${call};`);
  }
  c.matrices.set(name, new Matrix(field, shape, blockName));
}

export function matrixStorageCall(
  c: Compiler,
  previous: string,
  key: string,
  bounds: readonly Bound[],
  token: Token,
  mismatch: string = 'NULL',
): string {
  return (
    `jbc_matrix_storage(${previous}, ${key}, ${bounds.length}, ` +
    `(const int[]){${bounds.map(String).join(', ')}}, ${mismatch}, ${c.location(token)})`
  );
}

export function redeclareMatrix(c: Compiler, token: Token, matrix: Matrix, resize: boolean): void {
  void resize; // unused in the Python too
  const bounds = dimensionBounds(c);
  const shape = bounds.map((bound: Bound) => (typeof bound === 'number' ? bound : null));
  const blockName = matrix.commonBlock ?? null;
  const kind = blockName === null ? 'local' : 'COMMON';
  const message = `incompatible ${kind} matrix dimensions`;
  // Only the rank must agree: the storage resizes a local matrix and
  // keeps a COMMON matrix's first dimensions (jbc_matrix_storage).
  if (matrix.shape!.length !== shape.length) {
    if (blockName !== null) {
      c.error(message, token);
    }
    // A local DIM can change the number of dimensions; the code after
    // it takes the new ones (TAFC PB201214, tests/tafc/matrix-shapes.b).
    c.matrices.set(token.word, matrix.replace({ shape: shape }));
  }
  if (!shape.includes(null) && sameItems(matrix.shape, shape)) {
    return;
  }

  const mismatch = 'NULL';
  const slot = `frame->${matrix.field}`;
  let key = 'NULL';
  if (blockName !== null) {
    const member = c.commons.get(blockName)!.matrixSlots.get(token.word)!;
    key = cString(`${blockName}:${member}`);
  }
  const call = matrixStorageCall(c, slot, key, bounds, token, mismatch);
  c.emit(`${slot} = ${call};`);
}

export function matrixName(c: Compiler): Token {
  const token = c.identifier();
  if (!c.matrices.has(token.word)) {
    c.error(`expected a dimensioned array '${token.word}'`, token);
  }
  return token;
}

export function checkedMatrix(c: Compiler, token: Token): Matrix {
  const matrix = c.matrices.get(token.word)!;
  if (matrix.shape == null) {
    c.emit(
      `if (!${matrix.rank}) jbc_numeric_error(${c.location(token)}, ` +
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
      const call = matrixStorageCall(c, 'NULL', 'NULL', new Array<number>(rank).fill(bound), token);
      c.emit('#ifdef JBC_UTF');
      c.emit(`if (!frame->${matrix.field}) frame->${matrix.field} = ${call};`);
      c.emit('#endif');
    }
    c.emit(
      `if (!frame->${matrix.field}) jbc_numeric_error(${c.location(token)}, ` +
        `"${kind} matrix declaration has not executed");`,
    );
  }
  return matrix;
}

export function matrixRange(c: Compiler): [Expr, Expr] {
  let start: Expr = 'NULL';
  let end: Expr = 'NULL';
  if (c.word === ',') {
    c.advance();
    start = expression(c);
    if (c.word === ',') {
      c.advance();
      end = expression(c);
    }
  }
  return [start, end];
}

export function matrixDelimiter(c: Compiler): Expr {
  let delimiter: Expr = SYSTEM_CONSTANTS.get('FM')!;
  if (c.word === 'USING' || c.word === ',') {
    c.advance();
    delimiter = expression(c);
  }
  return delimiter;
}

export function matbuildStatement(c: Compiler): void {
  const opening = c.current;
  c.advance();
  const target = c.identifier();
  const dest = variableSlot(c, target);
  c.expect('FROM');
  const source = matrixName(c);
  const matrix = checkedMatrix(c, source);
  const [start, end] = matrixRange(c);
  const delimiter = matrixDelimiter(c);
  const result = c.temporary(
    `jbc_matbuild(${matrix.base}, ${matrix.rank}, ${matrix.limits}, ` +
      `${start}, ${end}, ${delimiter}, ${cString(source.word)}, ${c.location(opening)})`,
  );
  // A start past the end leaves the variable alone.
  c.emit(`if (${result}) jbc_assign_value(&${dest}, ${result});`);
  if (!c.matrices.has(target.word)) {
    c.assigned.add(target.word);
  }
}

export function matparseStatement(c: Compiler): void {
  const opening = c.current;
  c.advance();
  const matrix = checkedMatrix(c, matrixName(c));
  const [start, end] = matrixRange(c);
  c.expect('FROM');
  const source = expression(c);
  const delimiter = matrixDelimiter(c);
  let setting = 'NULL';
  if (c.word === 'SETTING') {
    c.advance();
    const target = c.identifier();
    setting = '&' + variableSlot(c, target);
    if (!c.matrices.has(target.word)) {
      c.assigned.add(target.word);
    }
  }
  c.emit(
    `jbc_matparse(${matrix.base}, ${matrix.rank}, ${matrix.limits}, ` +
      `${start}, ${end}, ${source}, ${delimiter}, ${setting}, ${c.location(opening)});`,
  );
}

export function matrixAssignment(c: Compiler): void {
  c.advance();
  const target = matrixName(c);
  const dest = checkedMatrix(c, target);
  c.expect('=');
  if (c.word === 'MAT') {
    c.advance();
    const source = matrixName(c);
    const src = checkedMatrix(c, source);
    c.emit(
      `jbc_matrix_copy(${dest.argument()}, ${src.argument()}, ` + `${cString(source.word)}, ${c.location(source)});`,
    );
  } else {
    c.emit(`jbc_matrix_assign(${dest.base}, ${dest.rank}, ${dest.limits}, ` + `${expression(c)});`);
  }
}

/** The element a subscripted matrix names. A read takes a negative
 * subscript as 1, as TAFC PB201214 does; an assignment stops. */
export function matrixSlot(c: Compiler, token: Token, reading: boolean = false, assigning: boolean = false): string {
  const matrix = checkedMatrix(c, token);
  const rank = matrix.rank;
  c.expect('(');
  const subscripts: Expr[] = [expression(c)];
  while (c.word === ',') {
    c.advance();
    subscripts.push(expression(c));
  }
  c.expect(')');
  if (matrix.shape == null) {
    c.emit(
      `if (${rank} < ${subscripts.length}) jbc_numeric_error(${c.location(token)}, ` +
        '"wrong number of MAT parameter subscripts");',
    );
  } else if (matrix.commonBlock != null) {
    c.emit(
      `if (${rank} != ${subscripts.length}) jbc_numeric_error(${c.location(token)}, ` +
        '"COMMON matrix subscript count is unsupported");',
    );
  } else if (subscripts.length > (rank as number)) {
    c.error(`expected ${rank} subscripts for '${token.word}'`, token);
  }
  if (
    assigning &&
    matrix.shape != null &&
    (subscripts.length > (rank as number) || (rank === 2 && subscripts.length === 1))
  ) {
    c.tafcRejects(`an assignment to '${token.word}' with ${subscripts.length} ` + `of ${rank} subscripts`, token);
  }
  // Fewer subscripts take the rest as 1: V(1,2) of DIM V(2,3,4) is
  // V(1,2,1) (TAFC PB201214, tests/tafc/matrix-shapes.b).
  const index = `index_${c.temporaries}`;
  c.temporaries += 1;
  c.emit(
    `size_t ${index} = jbc_matrix_${reading ? 'read_' : ''}index(${rank}, ${matrix.limits}, ${subscripts.length}, ` +
      `(const char *[]){${subscripts.join(', ')}}, ${c.location(token)});`,
  );
  return `(*jbc_element(${matrix.base}, ${index}))`;
}
