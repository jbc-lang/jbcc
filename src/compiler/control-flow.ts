// Control flow: IF and the THEN and ELSE arms of other statements,
// BEGIN CASE, LOOP, FOR, CONTINUE and EXIT, STOP and ABORT, and GOTO,
// GOSUB and ON ... GOTO with their labels.

import { type Compiler, factKey, isStop } from './compiler.ts';
import { type Expr, Token, printStderr } from '../core.ts';
import { LOOP_BOUNDARIES, OUTPUT_END, RESERVED_WORDS } from '../tables.ts';
import { addAll, difference, intersection, retainAll, union } from './sets.ts';
import { ForAssignments } from '../matrix.ts';
import { arithmetic, expression, recordedExpression, replayedExpression } from './expressions.ts';
import { sequence, statementBoundaryIsTarget } from './statements.ts';

export function conditional(c: Compiler): void {
  const opening = c.current;
  c.advance();
  const condition = expression(c);
  conditionalArms(c, opening, `jbc_truth(${condition})`, condition);
}

export function conditionalArms(
  c: Compiler,
  opening: Token,
  condition: string,
  expression: Expr | null = null,
  defaultElse: (() => void) | null = null,
): void {
  if (opening.word === 'MATREAD' && c.word === 'LOCKED') {
    // MATREAD takes no lock, so TAFC PB201214 compiles a LOCKED
    // clause that never runs.
    c.advance();
    const before = new Set(c.assigned);
    c.emit('if (0) {');
    clause(c, opening, new Set(['THEN', 'ELSE', '\n']));
    c.emit('}');
    c.assigned = before;
  }
  if (c.word !== 'THEN' && c.word !== 'ELSE') {
    c.error('expected THEN or ELSE');
  }
  const inverted = c.word === 'ELSE';
  c.advance();
  c.emit(`if (${inverted ? '!' : ''}${condition}) {`);
  const before = new Set(c.assigned);
  const beforeMaybe = new Set(c.maybeAssigned);
  addAll(c.assigned, c.assignmentFacts.get(factKey(expression, !inverted)) ?? []);
  clause(c, opening);
  const taken = c.assigned;
  const takenMaybe = c.maybeAssigned;
  c.assigned = before;
  c.maybeAssigned = beforeMaybe;
  addAll(c.assigned, c.assignmentFacts.get(factKey(expression, inverted)) ?? []);
  if (!inverted && (c.word as string) === 'ELSE') {
    c.advance();
    c.emit('} else {');
    // Only an enclosing one-line arm can take an ELSE after this one.
    const waiting = c.statementStops.has('ELSE');
    clause(c, opening, waiting ? null : new Set(['\n']));
  } else if (!inverted && defaultElse !== null && defaultElse !== undefined) {
    c.emit('} else {');
    c.depth += 1;
    defaultElse();
    c.depth -= 1;
  }
  // A later guard can protect a read after conditional initialization.
  let possible = union(taken, c.assigned);
  if (expression !== null && expression !== undefined && ['""', '"0"', '"1"'].includes(String(expression))) {
    if ((String(expression) === '"1"') !== inverted) {
      possible = taken;
      c.maybeAssigned = takenMaybe;
    } else {
      possible = c.assigned;
    }
  } else {
    addAll(c.maybeAssigned, takenMaybe);
  }
  c.assigned = intersection(taken, c.assigned);
  // CLEAR anticipates names even when no variable slot exists yet.
  addAll(c.maybeAssigned, intersection(difference(possible, c.assigned), c.names));
  c.emit('}');
}

export function clause(c: Compiler, opening: Token | null, inlineStops: Set<string> | null = null): void {
  if (c.word === 'END' && !statementBoundaryIsTarget(c)) {
    c.advance();
    return;
  }
  // A multiline arm has its own END. An inline arm can also end
  // where the enclosing loop resumes.
  c.depth += 1;
  if (c.word === '\n') {
    c.advance();
    sequence(c, new Set(['END']), opening);
    c.expect('END');
  } else {
    const stops = union(
      inlineStops !== null && inlineStops.size > 0 ? inlineStops : new Set(['ELSE', '\n']),
      intersection(c.statementStops, LOOP_BOUNDARIES),
    );
    sequence(c, stops, opening);
  }
  c.depth -= 1;
}

export function caseStatement(c: Compiler): void {
  const opening = c.current;
  c.advance();
  c.expect('CASE');
  if (c.word === ';' || c.word === '\n') {
    while (c.word === ';' || c.word === '\n') {
      c.advance();
    }
    if (c.word === 'END') {
      c.advance();
      c.expect('CASE');
      return;
    }
  }
  if (c.word !== 'CASE') {
    c.error('expected CASE clause', opening);
  }
  const before = new Set<string>(c.assigned);
  const beforeMaybe = new Set<string>(c.maybeAssigned);
  const outcomes: Set<string>[] = [];
  const possible = new Set<string>(beforeMaybe);
  let exhaustive = false;
  c.emit('do {');
  c.depth += 1;
  while (c.word === 'CASE') {
    c.advance();
    c.assigned = new Set<string>(before);
    c.maybeAssigned = new Set<string>(beforeMaybe);
    const condition = expression(c);
    if (
      (c.word as string) !== ';' &&
      (c.word as string) !== '\n' &&
      !(c.current.kind === 'name' && !RESERVED_WORDS.has(c.word) && ['=', '(', '<'].includes(c.following!.word))
    ) {
      c.tafcRejects("a statement other than an assignment after a CASE condition without ';'");
    }
    c.emit(`if (jbc_truth(${condition})) {`);
    c.depth += 1;
    addAll(c.assigned, c.assignmentFacts.get(factKey(condition, true)) ?? []);
    sequence(c, new Set(['CASE', 'END']), opening);
    if (!exhaustive && String(condition) !== '""' && String(condition) !== '"0"') {
      outcomes.push(c.assigned);
      addAll(possible, c.assigned);
      addAll(possible, c.maybeAssigned);
      exhaustive = String(condition) === '"1"';
    }
    c.emit('break;');
    c.depth -= 1;
    c.emit('}');
  }
  c.expect('END');
  c.expect('CASE');
  c.depth -= 1;
  c.emit('} while (0);');
  if (!exhaustive) {
    outcomes.push(before);
  }
  // set.intersection(*outcomes)
  let assigned = new Set(outcomes[0]);
  for (const outcome of outcomes.slice(1)) assigned = intersection(assigned, outcome);
  c.assigned = assigned;
  c.maybeAssigned = intersection(difference(possible, c.assigned), c.names);
}

export function loopStatement(c: Compiler): void {
  const opening = c.current;
  c.advance();
  beginLoop(c);
  let exits = guardedBody(c, opening, 'REPEAT');
  c.advance();
  endLoopBody(c);
  const bareExits = endLoop(c);
  if (bareExits !== null) {
    exits = exits === null ? bareExits : intersection(exits, bareExits);
  }
  if (exits !== null) {
    // A later iteration can exit before revisiting an assignment.
    addAll(c.maybeAssigned, intersection(difference(c.assigned, exits), c.names));
    c.assigned = exits;
  }
}

export function guard(c: Compiler): Set<string> {
  const until = c.word === 'UNTIL';
  c.advance();
  const condition = expression(c);
  c.emit(`if (${until ? '' : '!'}jbc_truth(${condition})) break;`);
  const exitAssigned = union(c.assigned, c.assignmentFacts.get(factKey(condition, until)) ?? []);
  addAll(c.assigned, c.assignmentFacts.get(factKey(condition, !until)) ?? []);
  return exitAssigned;
}

export function guardedBody(c: Compiler, opening: Token, terminator: string): Set<string> | null {
  let exits: Set<string> | null = null;
  while (true) {
    sequence(c, new Set(['WHILE', 'UNTIL', terminator]), opening);
    if (c.word === terminator) {
      return exits;
    }
    const exitAssigned = guard(c);
    exits = exits === null ? exitAssigned : intersection(exits, exitAssigned);
    if (c.word === 'DO') {
      c.advance();
    }
  }
}

export function forStatement(c: Compiler): void {
  const opening = c.current;
  c.advance();
  const counter = c.current;
  if (counter.kind !== 'name') {
    c.error('expected FOR variable');
  }
  c.advance();
  c.expect('=');
  const initial = expression(c);
  const symbol = c.variable(counter.word);
  // Under prime, TAFC PB201214 assigns each value only once it passes
  // the bounds check: a loop that does not run leaves the variable
  // alone, and the variable ends at its last value, not one step past
  // it (tests/tafc/for-step.b). jbase assigns first and checks after.
  const candidate = `for_next_${c.loops + 1}`;
  c.forCandidates.push(candidate);
  c.emit(
    `${candidate} = jbc_for_start(${initial}); ` +
      `if (!jbc_emulation_prime) jbc_assign_value(&${symbol}, ${candidate});`,
  );
  const wasAssigned = c.assigned.has(counter.word);
  c.assigned.add(counter.word);
  c.expect('TO');
  beginLoop(c);
  c.forAssignments.push(new ForAssignments(new Set(), []));
  const limit = expression(c);
  c.forStack.push(c.loops);
  let step = '"1"';
  let stepTokens: Token[] | null = null;
  if (c.word === 'STEP') {
    c.advance();
    // Capture even a plain variable before the loop body can change it.
    step = `step_${c.loops}`;
    c.savedSteps.set(c.loops, step);
    let expression: Expr;
    [expression, stepTokens] = recordedExpression(c);
    c.emit(`${step} = ${expression};`);
  }
  const location = c.location(opening);
  c.emit(
    `if (!jbc_for_test(jbc_emulation_prime ? ${candidate} : ${symbol}.value, ` +
      `${limit}, ${step}, ${location})) break;`,
  );
  c.emit(`if (jbc_emulation_prime) jbc_assign_value(&${symbol}, ${candidate});`);
  const before = new Set<string>(c.assigned); // The bounds check can exit before the guard.
  if (c.word === 'WHILE' || c.word === 'UNTIL') {
    guard(c);
  }
  if (c.word !== ';' && c.word !== '\n') {
    c.error('expected statement separator after FOR');
  }
  guardedBody(c, opening, 'NEXT');
  const terminator = c.current;
  c.advance();
  if (c.current.kind === 'name' && !OUTPUT_END.has(c.word)) {
    if (c.word !== counter.word) {
      const name = c.current;
      const message =
        `${name.path}:${name.line}:${name.column}: warning: NEXT ${name.word} ` + `closes FOR ${counter.word}`;
      if (c.nextWarning === null || c.nextWarning === undefined) {
        printStderr(message);
      } else {
        c.nextWarning(message);
      }
    }
    c.advance();
  }
  endLoopBody(c);
  if (c.savedSteps.has(c.forStack.at(-1)!)) {
    c.emit(
      `if (!${step}) jbc_numeric_error(${c.location(terminator)}, ` +
        '"NEXT requires the STEP expression from the FOR header");',
    );
  }
  if (stepTokens !== null) {
    // NEXT adds the STEP as it is now: TAFC PB201214 reads it again,
    // as it reads the TO limit on each pass (tests/tafc/for-step.b).
    c.emit(`${step} = ${replayedExpression(c, stepTokens)};`);
  }
  const value = c.checkedRead(symbol, counter);
  const increment = arithmetic(c, opening, value, step, '+');
  c.emit(`${candidate} = ${increment}; ` + `if (!jbc_emulation_prime) jbc_assign_value(&${symbol}, ${candidate});`);
  c.forStack.pop();
  endLoop(c);
  // A plain assignment in the loop can supply a read on a later iteration.
  const assignments = c.forAssignments.pop()!;
  if (c.forAssignments.length > 0) {
    addAll(c.forAssignments.at(-1)!.initializers, assignments.initializers);
  }
  for (const [message, token, warn] of assignments.reads) {
    if (!assignments.initializers.has(token.word)) {
      c.assignmentError(message, token, { warn: warn });
    }
  }
  // The first bounds check can skip the body, so check its new scalars on read.
  addAll(c.maybeAssigned, intersection(difference(c.assigned, before), c.names));
  c.assigned = before;
  if (!wasAssigned) {
    // Under prime a loop that does not run leaves it unassigned.
    c.assigned.delete(counter.word);
    c.maybeAssigned.add(counter.word);
  }
}

export function beginLoop(c: Compiler): void {
  c.loops += 1;
  c.loopStack.push(c.loops);
  c.emit('for (;;) {');
  c.depth += 1;
}

export function endLoopBody(c: Compiler): void {
  const loop = c.loopStack.at(-1)!;
  if (c.continuedLoops.has(loop)) {
    c.emit(`continue_${loop}: ;`);
  }
}

export function endLoop(c: Compiler): Set<string> | null {
  c.emit('jbc_collect(entry_mark, live);');
  c.depth -= 1;
  c.emit('}');
  const loop = c.loopStack.pop()!;
  const exitAssigned = c.loopExitAssignments.get(loop) ?? null;
  c.loopExitAssignments.delete(loop);
  if (exitAssigned !== null) {
    c.emit(`exit_loop_${loop}: ;`);
  }
  c.emit('jbc_collect(entry_mark, live);');
  return exitAssigned;
}

export function continueStatement(c: Compiler): void {
  const token = c.current;
  c.advance();
  if (c.loopStack.length > 0) {
    const loop = c.loopStack.at(-1)!;
    c.continuedLoops.add(loop);
    c.emit(`goto continue_${loop};`);
  } else {
    printStderr(`${token.path}:${token.line}:${token.column}: warning: CONTINUE outside a loop ignored`);
  }
}

export function exitStatement(c: Compiler): void {
  const token = c.current;
  c.advance();
  if (c.word === '(') {
    c.advance();
    const status = expression(c);
    c.expect(')');
    c.emit(`jbc_exit(${status}, ${c.location(token)});`);
  } else if (c.loopStack.length > 0) {
    const loop = c.loopStack.at(-1)!;
    if (c.loopExitAssignments.has(loop)) {
      retainAll(c.loopExitAssignments.get(loop)!, c.assigned);
    } else {
      c.loopExitAssignments.set(loop, new Set<string>(c.assigned));
    }
    c.emit(`goto exit_loop_${loop};`);
  } else {
    printStderr(`${token.path}:${token.line}:${token.column}: warning: ${token.word} outside a loop ignored`);
  }
}

export function terminationStatement(c: Compiler, stops: ReadonlySet<string> | readonly string[]): void {
  const aborting = c.word === 'ABORT' ? 1 : 0;
  c.advance();
  if (!c.word || OUTPUT_END.has(c.word) || isStop(stops, c.word)) {
    c.emit(`jbc_stop(${aborting}, NULL, 0);`);
    return;
  }
  const args = [c.temporary(expression(c))];
  while (c.word === ',') {
    c.advance();
    args.push(c.temporary(expression(c)));
  }
  c.emit(`jbc_stop(${aborting}, (const char *[]){${args.join(', ')}}, ${args.length});`);
}

export function jumpOperator(c: Compiler): boolean {
  const operator = c.current;
  c.advance();
  if (operator.word === 'GO' && c.word === 'TO' && c.following!.word !== ':') {
    c.advance();
  }
  return operator.word !== 'GOSUB';
}

export function localLabel(c: Compiler): Token {
  if (!['name', 'number', 'line_label'].includes(c.current.kind)) {
    c.error('expected a label');
  }
  const token = c.current;
  c.advance();
  if (token.kind !== 'line_label' && c.word === ':') {
    c.advance();
  }
  return token;
}

export function labelNumber(c: Compiler, name: string): number {
  // self.targets.setdefault(name, len(self.targets) + 1)
  if (!c.targets.has(name)) {
    c.targets.set(name, c.targets.size + 1);
  }
  return c.targets.get(name)!;
}

export function emitJump(c: Compiler, target: Token, jump: boolean): void {
  const number = labelNumber(c, target.word);
  c.references.push(target);
  if (jump) {
    c.hasGoto = true;
    c.emit('jbc_collect(entry_mark, live);');
    c.gotoSites.set(c.body.length, [target.word, [...c.forStack]]);
    c.emit(`goto label_${number};`);
  } else {
    c.gosubSites.set(c.body.length, [...c.forStack]);
    c.emit(`body_${c.unit}(frame, ${number});`);
    if (c.isFunction) {
      c.emit('if (frame->result) return 0;');
    }
  }
}

export function indexedJump(c: Compiler): void {
  const opening = c.current;
  c.advance();
  const index = expression(c);
  if (!['GO', 'GOTO', 'GOSUB'].includes(c.word)) {
    c.error('expected GOTO or GOSUB');
  }
  const jump = jumpOperator(c);
  const targets = [localLabel(c)];
  while (c.word === ',') {
    c.advance();
    targets.push(localLabel(c));
  }
  c.emit(`switch (jbc_jump_index(${index}, ${targets.length}, ${jump ? 0 : 1}, ` + `${c.location(opening)})) {`);
  for (let i = 0; i < targets.length; i++) {
    const position = i + 1;
    const target = targets[i]!;
    c.emit(`case ${position}:`);
    c.depth += 1;
    emitJump(c, target, jump);
    if (!jump) {
      c.emit('break;');
    }
    c.depth -= 1;
  }
  c.emit('}');
}
