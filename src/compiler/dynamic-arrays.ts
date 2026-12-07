// Dynamic arrays: INS, DEL, REMOVE, FIND and FINDSTR, LOCATE in its
// statement and function forms, GROUPSTORE, and CHANGE, CONVERT,
// EREPLACE and SWAP.

import type { Compiler } from './compiler.ts';
import { type Expr, Token } from '../core.ts';
import { cString } from '../text.ts';
import { addAll } from './sets.ts';
import { matrixSlot } from './matrices.ts';
import { conditionalArms } from './control-flow.ts';
import { arrayIndices, variableSlot } from './assignment.ts';
import { expression, expressionTail, indexExpressions, postfix, valueArgument } from './expressions.ts';

export function insStatement(c: Compiler): void {
  c.advance();
  const value = expression(c);
  c.expect('BEFORE');
  const target = c.identifier();
  const slot = variableSlot(c, target);
  if (c.current.kind !== 'array_open') {
    c.error('expected dynamic-array indices after INS target');
  }
  const indices = arrayIndices(c);
  c.emit(`jbc_ins(&${slot}, ${value}, ${indices}, ${c.location(target)});`);
  if (!c.matrices.has(target.word)) {
    c.assigned.add(target.word);
  }
}

export function delStatement(c: Compiler): void {
  c.advance();
  const target = c.identifier();
  const slot = variableSlot(c, target);
  if (!c.matrices.has(target.word) && !c.assigned.has(target.word) && !c.hasUnstructuredJumps) {
    c.unassignedRead(target, `unassigned variable '${target.word}'`);
  }
  if (c.current.kind !== 'array_open') {
    c.error('expected dynamic-array indices after DEL target');
  }
  const indices = arrayIndices(c);
  c.emit(`jbc_del(&${slot}, ${indices}, ${cString(target.word)}, ${c.location(target)});`);
}

export function arrayUpdateFunction(c: Compiler): string {
  const target = c.current;
  c.advance();
  c.expect('(');
  const source = expression(c);
  c.expect(',');
  const indices: Expr[] = [expression(c)];
  while (c.word === ',' && indices.length < 3) {
    c.advance();
    indices.push(expression(c));
  }
  if (c.word === ',' && indices.length === 3) {
    c.advance();
  } else {
    c.expect(';');
  }
  const value = expression(c);
  c.expect(')');
  c.recordApiCall(target, indices.length + 2);
  const positions = indices.join(', ');
  const inserting = Number(target.word === 'INSERT');
  return c.temporary(
    `jbc_update_array(${source}, ${value}, (const char *[]){${positions}}, ` +
      `${indices.length}, ${inserting}, ${c.location(target)})`,
  );
}

export function removeStatement(c: Compiler): void {
  c.advance();
  const target = c.identifier();
  const out = variableSlot(c, target);
  c.expect('FROM');
  const source = c.identifier();
  const array = removeSourceSlot(c, source);
  c.expect('SETTING');
  const status = c.identifier();
  const setting = variableSlot(c, status);
  c.emit(`jbc_remove(&${out}, &${array}, &${setting}, ` + `${cString(source.word)}, ${c.location(source)});`);
  addAll(c.assigned, [target.word, status.word]);
}

export function removeExpression(c: Compiler): string {
  const opening = c.current;
  c.advance();
  c.expect('(');
  const token = c.current;
  let source: string;
  if (c.matrices.has(c.word)) {
    const slot = matrixSlot(c, c.identifier());
    if (c.word === ',') {
      source = '&' + slot;
    } else {
      const value = expressionTail(c, postfix(c, c.checkedRead(slot, token)));
      source = valueArgument(c, value);
    }
  } else if (token.kind === 'name' && c.following!.word === ',') {
    source = '&' + removeSourceSlot(c, c.identifier());
  } else {
    source = valueArgument(c, expression(c));
  }
  c.expect(',');
  const status = c.identifier();
  const setting = variableSlot(c, status);
  c.expect(')');
  c.recordApiCall(opening, 2);
  if (!c.matrices.has(status.word)) {
    c.assigned.add(status.word);
  }
  return c.temporary(`jbc_remove(NULL, ${source}, &${setting}, ` + `${cString(token.word)}, ${c.location(token)})`);
}

export function removeSourceSlot(c: Compiler, source: Token): string {
  if (
    !c.matrices.has(source.word) &&
    !c.assigned.has(source.word) &&
    !c.maybeAssigned.has(source.word) &&
    !c.hasUnstructuredJumps
  ) {
    c.unassignedRead(source, `unassigned variable '${source.word}'`);
  }
  return variableSlot(c, source);
}

export function findStatement(c: Compiler): void {
  const opening = c.current;
  c.advance();
  const needle = expression(c);
  c.expect('IN');
  const source = expression(c);
  let occurrence: Expr = '"1"';
  if (c.word === ',') {
    c.advance();
    occurrence = expression(c);
  }
  c.expect('SETTING');
  const slots: string[] = [];
  const targets: string[] = [];
  while (true) {
    const target = c.identifier();
    slots.push('&' + variableSlot(c, target));
    targets.push(target.word);
    if (c.word !== ',') {
      break;
    }
    if (slots.length === 3) {
      c.error(`${opening.word} accepts at most three SETTING variables`);
    }
    c.advance();
  }
  for (let i = 0, n = 3 - slots.length; i < n; i++) slots.push('NULL');
  // A miss leaves the slots untouched. Reads still check them at runtime.
  addAll(c.assigned, targets);
  const substring = Number(opening.word === 'FINDSTR');
  const call =
    `jbc_find(${substring}, ${needle}, ${source}, ${occurrence}, ${slots.join(', ')}, ` + `${c.location(opening)})`;
  conditionalArms(c, opening, call);
}

export function locateStatement(c: Compiler): void {
  const opening = c.current;
  c.advance();
  if (c.word === '(' && locateFunctionAhead(c)) {
    locateFunction(c, opening);
    return;
  }
  const needle = expression(c);
  c.expect('IN');
  const source = expression(c, 1, [], true);
  let coordinates: Expr[] = [];
  if (c.current.kind === 'array_open') {
    coordinates = indexExpressions(c);
  }
  let start: Expr | null = null;
  if (c.word === ',') {
    if (!c.prime && coordinates.length === 3) {
      c.error('LOCATE with both a subvalue start and a separate start is unsupported');
    }
    c.advance();
    start = expression(c);
  }
  let order: Expr = '""';
  if (c.word === 'BY') {
    c.advance();
    order = expression(c);
  }
  c.expect('SETTING');
  const target = c.identifier();
  locateCall(c, opening, needle, source, coordinates, start, order, target);
}

/** True when LOCATE( starts the function form, LOCATE(x, A; pos),
 * rather than a parenthesized needle: a ';' at the top level of the
 * parentheses. */
export function locateFunctionAhead(c: Compiler): boolean {
  let depth = 1;
  for (const token of c.tokens) {
    if (token.word === '(' || token.word === '[') {
      depth += 1;
    } else if (token.word === ')' || token.word === ']') {
      depth -= 1;
      if (!depth) {
        return false;
      }
    } else if (token.word === ';' && depth === 1) {
      return true;
    } else if (token.word === '\n') {
      return false;
    }
  }
  return false;
}

export function locateFunction(c: Compiler, opening: Token): void {
  // LOCATE(needle, array{, field{, value}}; position{; order}). The
  // coordinates mean the same as in LOCATE needle IN array<...>.
  c.advance();
  const needle = expression(c);
  c.expect(',');
  const source = expression(c);
  const coordinates: Expr[] = [];
  while (c.word === ',') {
    c.advance();
    coordinates.push(expression(c));
  }
  if (coordinates.length > 3) {
    c.error('LOCATE takes at most three coordinates');
  }
  c.expect(';');
  const target = c.identifier();
  let order: Expr = '""';
  if (c.word === ';') {
    c.advance();
    order = expression(c);
  }
  c.expect(')');
  locateCall(c, opening, needle, source, coordinates, null, order, target);
}

export function locateCall(
  c: Compiler,
  opening: Token,
  needle: Expr,
  source: Expr,
  coordinates: Expr[],
  start: Expr | null,
  order: Expr,
  target: Token,
): void {
  let slot: string;
  if (c.matrices.has(target.word)) {
    slot = matrixSlot(c, target);
  } else {
    slot = c.variable(target.word);
    c.assigned.add(target.word);
  }
  // The runtime reads the coordinates as the emulation does, as TAFC
  // decides LOCATE at run time (TAFC-CROSSCHECK.md section 1).
  let array: string;
  if (coordinates.length > 0) {
    array = `(const char *[]){${coordinates.join(', ')}}`;
  } else {
    array = 'NULL';
  }
  const call =
    `jbc_locate_at(${needle}, ${source}, ${array}, ${coordinates.length}, ` +
    `${start !== null && start.length > 0 ? start : '"' + '1' + '"'}, ${order}, &${slot}, ` +
    `${c.location(opening)})`;
  conditionalArms(c, opening, call);
}

export function groupstoreStatement(c: Compiler): void {
  // GROUPSTORE from IN to USING start, replace{, delimiter} (guide).
  const opening = c.current;
  c.advance();
  const value = expression(c);
  c.expect('IN');
  const target = c.identifier();
  const slot = variableSlot(c, target);
  c.expect('USING');
  const start = expression(c);
  c.expect(',');
  const replace = expression(c);
  let delimiter: Expr = '"\\376"';
  if (c.word === ',') {
    c.advance();
    delimiter = expression(c);
  }
  c.emit(
    `jbc_assign_value(&${slot}, jbc_groupstore(jbc_read(&${slot}, ` +
      `${cString(target.word)}, ${c.location(target)}), ${value}, ${start}, ` +
      `${replace}, ${delimiter}, ${c.location(opening)}));`,
  );
  if (!c.matrices.has(target.word)) {
    c.assigned.add(target.word);
  }
}

export function changeOrConvertStatement(c: Compiler): void {
  const change = c.word !== 'CONVERT';
  c.advance();
  const search = expression(c);
  if (change && c.word === 'WITH') {
    c.advance();
  } else {
    c.expect('TO');
  }
  const replacements = expression(c);
  c.expect('IN');
  const target = c.identifier();
  const slot = variableSlot(c, target);
  const scalar = !c.matrices.has(target.word);
  if (scalar && !c.assigned.has(target.word) && !c.maybeAssigned.has(target.word) && !c.hasUnstructuredJumps) {
    // CONVERT and CHANGE read their target, so --defer-unassigned-reads
    // applies, as in R19 IN2BMT's CONVERT ... IN V$DISPLAY.VAL.
    c.unassignedRead(target, `unassigned variable '${target.word}'`);
  }
  const indices = c.current.kind === 'array_open' ? arrayIndices(c) : null;
  let value: Expr = c.checkedRead(slot, target);
  if (indices) {
    value = c.temporary(`jbc_array(${value}, ${indices}, NULL)`);
  }
  if (change) {
    value = c.temporary(`jbc_change_substrings(${value}, ${search}, ${replacements}, -1, 1)`);
  } else {
    value = c.temporary(`jbc_convert(${value}, ${search}, ${replacements})`);
  }
  if (indices) {
    value = c.temporary(`jbc_array(${slot}.value, ${indices}, ${value})`);
  }
  c.emit(`jbc_assign_value(&${slot}, ${value});`);
  if (scalar) {
    c.assigned.add(target.word);
  }
}
