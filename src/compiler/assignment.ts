// Assignment targets: the slot of a variable or element, the <...>
// indices of a dynamic-array assignment, ++ and -- and the += family,
// CLEAR, and the assignment statement itself.

import type { Compiler } from './compiler.ts';
import { type Expr, Token } from '../core.ts';
import type { ForAssignments } from '../matrix.ts';
import { ASSIGNMENTS, STEP_OPERATORS } from '../tables.ts';
import { addAll } from './sets.ts';
import { matrixSlot } from './matrices.ts';
import { arithmetic, bracketArguments, expression, indexExpressions } from './expressions.ts';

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

export function prefixStep(c: Compiler, statement = false): Expr {
  const operator = c.current;
  c.advance();
  const target = c.identifier();
  const slot = variableSlot(c, target);
  if (statement && (c.word === '<' || c.word === '[')) {
    c.error('increment and decrement require a variable or matrix element');
  }
  return stepValue(c, target, operator, slot);
}

export function stepValue(c: Compiler, target: Token, operator: Token, slot: string, postfix = false): Expr {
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

/** An assignment to a variable, element, field or substring: =, the
 * compound operators (+=, :=, ...), or ++ and --. */
export function assignmentStatement(c: Compiler): void {
  const start = c.current;
  const assignments: ForAssignments | null = c.forAssignments.length ? c.forAssignments.at(-1)! : null;
  const firstRead = assignments ? assignments.reads.length : 0;
  c.advance();
  const matrix = c.usesMatrix(start.word, c.word);
  let var_ = matrix ? matrixSlot(c, start, false, true) : null;
  const indices = assignmentIndices(c);
  let substring: string | null = null;
  let delimited = false;
  if (c.word === '[') {
    const location = c.location(c.current);
    const bounds = bracketArguments(c, 1, 3);
    delimited = bounds.length === 3;
    if (bounds.length === 1) {
      bounds.unshift('NULL');
    }
    substring = `${bounds.join(', ')}, ${location}`;
  }
  const operator = c.current;
  if (STEP_OPERATORS.has(c.word)) {
    if (indices || substring) {
      c.error('increment and decrement require a variable or matrix element');
    }
    c.advance();
    stepValue(c, start, operator, var_ || c.variable(start.word));
    return;
  }
  if (!ASSIGNMENTS.has(c.word)) {
    c.error(`unsupported statement '${start.word}'`, start);
  }
  c.advance();
  let value = expression(c);
  var_ = var_ || c.variable(start.word);
  const base = `(${var_}.value ? ${var_}.value : "")`;
  // TAFC PB201214 compiles Text[1] += 1 too: the substring is read,
  // changed and written back.
  const compound = operator.word !== '=';
  let text = base;
  let previous: string = base;
  if (compound) {
    if (!matrix && !c.assigned.has(start.word) && !c.maybeAssigned.has(start.word) && !c.hasUnstructuredJumps) {
      c.unassignedRead(start, `unassigned variable '${start.word}'`);
    }
    previous = String(c.checkedRead(var_, start));
  }
  if (indices && (substring || compound)) {
    text = c.temporary(`jbc_array(${previous}, ${indices}, NULL)`);
  }
  if (compound) {
    let old = indices ? text : previous;
    if (delimited) {
      text = old;
    } else {
      if (substring) {
        old = c.temporary(`jbc_substring(${old}, ${substring}, NULL)`);
        if (operator.word !== ':=') {
          // TAFC PB201214 takes text in the substring as 0
          // without a warning: 'abc'[1] += 1 gives ab1.
          old = c.temporary(`jbc_quiet_number(${old})`);
        }
      }
      if (operator.word === ':=') {
        value = c.temporary(`jbc_concat(${old}, ${value})`);
      } else {
        value = arithmetic(c, operator, old, value, operator.word[0]!);
      }
    }
  }
  if (delimited) {
    const append = Number(operator.word === ':=');
    value = c.temporary(`jbc_field_replace(${text}, ${substring}, ${value}, ${append})`);
  } else if (substring) {
    value = c.temporary(`jbc_substring(${text}, ${substring}, ${value})`);
  }
  if (indices) {
    value = c.temporary(`jbc_array(${base}, ${indices}, ${value})`);
  }
  c.emit(`jbc_assign_value(&${var_}, ${value});`);
  if (!matrix) {
    c.assigned.add(start.word);
    if (
      assignments &&
      !compound &&
      !assignments.reads.slice(firstRead).some(([, token]) => token.word === start.word)
    ) {
      assignments.initializers.add(start.word);
    }
  }
}
