// Assignment targets: the slot of a variable or element, the <...>
// indices of a dynamic-array assignment, ++ and -- and the += family,
// and CLEAR.

import type { Compiler } from './compiler.ts';
import { type Expr, Token } from '../core.ts';
import { addAll } from './sets.ts';
import { matrixSlot } from './matrices.ts';
import { arithmetic, indexExpressions } from './expressions.ts';

export function variableSlot(c: Compiler, token: Token): string {
  if (c.matrices.has(token.word)) {
    return matrixSlot(c, token);
  }
  return c.variable(token.word);
}

export function assignmentIndices(c: Compiler): string | null {
  if (c.word !== '<') {
    return null;
  }
  if (c.current.kind !== 'array_open') {
    // A spaced < on an assignment target opens a selector. Mark its
    // terminator before parsing the indices with expression precedence.
    let depth = 0;
    for (let i = 0; i < c.tokens.length; i++) {
      const token = c.tokens[i]!;
      if (
        token.word === '\n' ||
        token.word === '' ||
        (depth === 0 && (token.word === 'THEN' || token.word === 'ELSE')) ||
        (token.word === ';' && token.kind === 'symbol')
      ) {
        c.error("expected closing '>' for dynamic-array assignment");
      }
      if (token.kind === 'array_open' || token.word === '(' || token.word === '[') {
        depth += 1;
      } else if (token.kind === 'array_close' || token.word === ')' || token.word === ']') {
        depth -= 1;
      } else if (depth === 0 && (token.word === '>' || token.word === '>=')) {
        c.tokens[i] = token.replace({ kind: 'array_close', word: '>' });
        if (token.word === '>=') {
          c.tokens.splice(i + 1, 0, token.replace({ word: '=', column: token.column + 1 }));
        }
        break;
      }
    }
  }
  return arrayIndices(c);
}

export function arrayIndices(c: Compiler): string {
  const indices = indexExpressions(c);
  return `(const char *[]){${indices.join(', ')}}, ${indices.length}`;
}

export function prefixStep(c: Compiler, statement: boolean = false): Expr {
  const operator = c.current;
  c.advance();
  const target = c.identifier();
  const slot = variableSlot(c, target);
  if (statement && (c.word === '<' || c.word === '[')) {
    c.error('increment and decrement require a variable or matrix element');
  }
  return stepValue(c, target, operator, slot);
}

export function stepValue(c: Compiler, target: Token, operator: Token, slot: string, postfix: boolean = false): Expr {
  const scalar = !c.matrices.has(target.word);
  if (scalar && !c.assigned.has(target.word) && !c.hasUnstructuredJumps) {
    c.unassignedRead(target, `unassigned variable '${target.word}'`);
  }
  const old = c.checkedRead(slot, target);
  const value = arithmetic(c, operator, old, '"1"', operator.word[0]!);
  c.emit(`jbc_assign_value(&${slot}, ${value});`);
  if (scalar) {
    c.assigned.add(target.word);
  }
  return postfix ? old : value;
}

export function clearStatement(c: Compiler): void {
  c.advance();
  if (c.clearAssignments === null || c.clearAssignments === undefined) {
    // Locals first mentioned after CLEAR also get a slot at routine entry.
    c.clearAssignments = new Set(c.names.keys());
    for (const token of c.tokens) {
      if (token.kind === 'name' && token.word !== 'IF') c.clearAssignments.add(token.word);
    }
  }
  addAll(c.assigned, c.clearAssignments);
  c.emit(`clear_locals_${c.unit}(frame);`);
}
