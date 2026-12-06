// compiler.py lines 1682-1846: COMMON blocks, matrices and their
// declarations.

import { Token } from './core.ts';
import { isdigit, pyEquals, pyInt, tupleKey } from './py.ts';
import { is_label } from './lexer.ts';

/** A matrix shape: a bound per dimension, null where it is not a literal. */
export type Shape = readonly (number | null)[];

export class CommonBlock {
  field: string;
  token: Token;
  shapes: (Shape | null)[];
  matrix_slots: Map<string, number>;
  scalar_slots: Map<string, number>;
  initializers: string[];

  constructor(field: string, token: Token) {
    this.field = field;
    this.token = token;
    this.shapes = [];
    this.matrix_slots = new Map();
    this.scalar_slots = new Map();
    this.initializers = [];
  }
}

/** Matrix(NamedTuple): field, shape, common_block. */
export class Matrix {
  constructor(
    readonly field: string,
    readonly shape: Shape | null, // A caller supplies the shape of a MAT parameter.
    readonly common_block: string | null = null,
  ) {}

  get base(): string {
    if (this.shape == null) {
      return `frame->${this.field}.values`;
    }
    return `frame->${this.field}->values`;
  }

  // The storage holds the dimensions: a local DIM run again resizes it,
  // and a COMMON matrix keeps the dimensions it was first given.
  get limits(): string {
    if (this.shape == null) {
      return `frame->${this.field}.bounds`;
    }
    return `frame->${this.field}->bounds`;
  }

  get count(): string {
    if (this.shape == null) {
      return `frame->${this.field}.count`;
    }
    return `frame->${this.field}->count`;
  }

  get rank(): string | number {
    return this.shape == null ? `frame->${this.field}.rank` : this.shape.length;
  }

  argument(): string {
    if (this.shape == null) {
      return `frame->${this.field}`;
    }
    return `(jbc_matrix){${this.base}, ${this.limits}, ${this.rank}, ${this.count}}`;
  }

  /** matrix._replace(**fields) */
  replace(fields: { field?: string; shape?: Shape | null; common_block?: string | null }): Matrix {
    return new Matrix(
      'field' in fields ? fields.field! : this.field,
      'shape' in fields ? fields.shape! : this.shape,
      'common_block' in fields ? fields.common_block! : this.common_block,
    );
  }

  /** Tuple equality, as Python compares NamedTuples. */
  equals(other: unknown): boolean {
    return (
      other instanceof Matrix &&
      other.field === this.field &&
      pyEquals(other.shape, this.shape) &&
      other.common_block === this.common_block
    );
  }

  /** A Map or Set key with the same equality as equals(). */
  key(): string {
    return tupleKey(this.field, this.shape, this.common_block);
  }

  /** Destructuring: const [field, shape, common_block] = matrix. */
  *[Symbol.iterator](): Generator<string | Shape | null> {
    yield this.field;
    yield this.shape;
    yield this.common_block;
  }
}

export function compatible_dimensions(a: Shape, b: Shape): boolean {
  if (a.length !== b.length) return false;
  for (let k = 0; k < Math.min(a.length, b.length); k++) {
    const x = a[k]!;
    const y = b[k]!;
    if (!(x == null || y == null || x === y)) return false;
  }
  return true;
}

export function constant_dimension(tokens: readonly Token[], start: number, end: number): number | null {
  const token = tokens[start]!;
  if (
    end === start + 1 &&
    token.kind === 'number' &&
    isdigit(token.word) &&
    0 < [...token.word].length &&
    [...token.word].length <= 9
  ) {
    return pyInt(token.word);
  }
  return null;
}

/** Read the rank and literal bounds without evaluating any expressions. */
export function dimension_shape(tokens: readonly Token[], opening: number): [Shape, number] {
  const stack = [')'];
  const shape: (number | null)[] = [];
  let start = opening + 1;
  for (let i = start; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (token.kind === 'array_open') {
      stack.push('>');
    } else if (token.word === '(' || token.word === '[') {
      stack.push(token.word === '(' ? ')' : ']');
    } else if (
      token.word === stack[stack.length - 1] &&
      (token.word !== '>' || token.kind === 'array_close')
    ) {
      stack.pop();
      if (stack.length === 0) {
        shape.push(constant_dimension(tokens, start, i));
        return [shape, i + 1];
      }
    } else if (token.word === ',' && stack.length === 1) {
      shape.push(constant_dimension(tokens, start, i));
      start = i + 1;
    }
  }
  return [[], tokens.length - 1];
}

export function is_common_block_name(token: Token): boolean {
  return token.kind === 'name' || (token.kind === 'number' && isdigit(token.word));
}

/** Index the dimensions of each member before generating code. */
export function matrix_declarations(
  tokens: readonly Token[],
): Generator<[Token, Shape, string | null]> {
  const members = new Map<string, [Token, Shape, string | null]>();
  for (let k = 0; k < tokens.length; k++) {
    let i = k;
    const opening = tokens[k]!;
    if (
      opening.kind !== 'name' ||
      !['DIM', 'DIMENSION', 'COM', 'COMMON'].includes(opening.word)
    ) {
      continue;
    }
    if (
      i &&
      tokens[i - 1]!.kind !== 'line_label' &&
      !['\n', ';', 'THEN', 'ELSE', 'ERROR', 'LOCKED'].includes(tokens[i - 1]!.word) &&
      !(i > 1 && tokens[i - 1]!.word === ':' && is_label(tokens[i - 2]!, tokens[i - 1]!))
    ) {
      continue;
    }
    i += 1;
    let block_name: string | null = null;
    if (opening.word === 'COM' || opening.word === 'COMMON') {
      block_name = '';
      if (tokens[i]!.word === '/') {
        i += 1;
        if (is_common_block_name(tokens[i]!)) {
          block_name = tokens[i]!.word;
          i += 1;
        }
        if (tokens[i]!.word !== '/') {
          continue;
        }
        i += 1;
      }
    }
    while (tokens[i]!.kind === 'name') {
      const member = tokens[i]!;
      i += 1;
      let shape: Shape = [];
      if (tokens[i]!.word === '(') {
        [shape, i] = dimension_shape(tokens, i);
      } else if (block_name === null) {
        break;
      }
      const previous = members.get(member.word);
      if (
        previous === undefined ||
        (shape.length > 0 &&
          block_name !== null &&
          previous[1].length === 0 &&
          previous[2] === block_name)
      ) {
        members.set(member.word, [member, shape, block_name]);
      }
      if (tokens[i]!.word !== ',') {
        break;
      }
      i += 1;
      while (tokens[i]!.word === '\n') {
        i += 1;
      }
    }
  }
  return (function* () {
    for (const [token, shape, block] of members.values()) {
      if (shape.length > 0) yield [token, shape, block] as [Token, Shape, string | null];
    }
  })();
}

/** ForAssignments(NamedTuple): initializers, reads. */
export class ForAssignments {
  constructor(
    readonly initializers: Set<string>,
    readonly reads: [string, Token, boolean][], // (message, token, warn)
  ) {}

  equals(other: unknown): boolean {
    return (
      other instanceof ForAssignments &&
      pyEquals(other.initializers, this.initializers) &&
      pyEquals(other.reads, this.reads)
    );
  }
}
