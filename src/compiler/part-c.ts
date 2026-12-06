// Compiler methods expression … sequential_statement (compiler.py lines
// 2896–4049), attached to the class declared in ./core.ts.

import { Compiler } from './core.ts';
import { type Expr, NumericConstant, Token } from '../core.ts';
import { PyError, at, contains, lower, lstrip, pyEquals, truthy, tupleKey } from '../py.ts';
import {
  ASSIGNMENT_PREFIXES,
  COMPARISONS,
  CONCATENATION,
  FORMAT_BOUNDARIES,
  FORMAT_PRECEDENCE,
  LOGICAL,
  LOOP_BOUNDARIES,
  OUTPUT_END,
  PRECEDENCE,
  RESERVED_WORDS,
  REUSE_OPERATORS,
  SEQUENTIAL_CHECKED,
  fold_constants,
} from '../tables.ts';
import { c_string } from '../text.ts';

/** A Python tuple or set of words that is only tested with `in`. */
type Stops = ReadonlySet<string> | readonly string[];

// ------------------------------------------------- local Python helpers

/** dict[key], raising KeyError when the key is missing. */
function item<V>(map: ReadonlyMap<string, V>, key: string): V {
  if (!map.has(key)) throw new PyError('KeyError', `'${key}'`);
  return map.get(key) as V;
}

/** a | b for sets. */
function union<T>(a: Iterable<T>, b: Iterable<T>): Set<T> {
  const result = new Set<T>(a);
  for (const value of b) result.add(value);
  return result;
}

/** a & b for sets. */
function intersection<T>(a: Iterable<T>, b: { has(value: T): boolean }): Set<T> {
  const result = new Set<T>();
  for (const value of a) if (b.has(value)) result.add(value);
  return result;
}

/** a - b for sets. */
function difference<T>(a: Iterable<T>, b: { has(value: T): boolean }): Set<T> {
  const result = new Set<T>();
  for (const value of a) if (!b.has(value)) result.add(value);
  return result;
}

/** a &= b: keeps the same set object, as Python's in-place operator. */
function intersectInPlace<T>(a: Set<T>, b: { has(value: T): boolean }): void {
  for (const value of [...a]) if (!b.has(value)) a.delete(value);
}

/** set.update(values). */
function update<T>(a: Set<T>, values: Iterable<T>): void {
  for (const value of values) a.add(value);
}

declare module './core.ts' {
  interface Compiler {
    expression(
      minimum?: number,
      colon_stops?: Stops,
      locate_source?: boolean,
      format_stops?: Stops,
    ): Expr;
    is_format_mask(): boolean;
    missing_concat_operand(): boolean;
    expression_tail(
      left: Expr,
      minimum?: number,
      colon_stops?: Stops,
      locate_source?: boolean,
      reuse_left?: boolean,
      format_stops?: Stops,
    ): Expr;
    logical_expression(
      left: Expr,
      operator: string,
      colon_stops: Stops,
      locate_source: boolean,
      format_stops: Stops,
    ): string;
    conditional_expression(): string;
    temporary(call: Expr): string;
    arithmetic(token: Token, left: Expr, right: Expr, op: string): string;
    clause(opening: Token | null, inline_stops?: Set<string> | null): void;
    conditional(): void;
    conditional_arms(
      opening: Token,
      condition: string,
      expression?: Expr | null,
      default_else?: (() => void) | null,
    ): void;
    variable_slot(token: Token): string;
    change_or_convert_statement(): void;
    array_update_function(): string;
    ins_statement(): void;
    del_statement(): void;
    remove_source_slot(source: Token): string;
    remove_expression(): string;
    remove_statement(): void;
    find_statement(): void;
    statement_word(word: string): boolean;
    groupstore_statement(): void;
    locate_statement(): void;
    locate_function_ahead(): boolean;
    locate_function(opening: Token): void;
    locate_call(
      opening: Token,
      needle: Expr,
      source: Expr,
      coordinates: Expr[],
      start: Expr | null,
      order: Expr,
      target: Token,
    ): void;
    delete_statement(): void;
    clearfile_statement(): void;
    handle_name(start?: Token | null): void;
    file_handle_expression(): Expr;
    optional_file_handle(): Expr;
    file_lock_statement(): void;
    file_error_and_lock_arms(opening: Token, call: string, setting: string): void;
    file_error_arm(opening: Token, call: string, setting: string): void;
    at_program_end(): boolean;
    file_failed(opening: Token): string;
    file_failure_arguments(opening: Token): string;
    file_setting(): string;
    callj_statement(): void;
    transaction_statement(): void;
    execute_statement(stops: Stops): void;
    tape_unit(): Expr | null;
    tape_channel(unit: Expr | null, keywords?: readonly string[]): Expr;
    ignored_expression(): void;
    tape_statement(): void;
    sequential_statement(): void;
  }
}

Compiler.prototype.expression = function (
  this: Compiler,
  minimum = 1,
  colon_stops: Stops = [],
  locate_source = false,
  format_stops: Stops = [],
): Expr {
  let reuse_left = this.is_reuse_call();
  let left: Expr;
  if (reuse_left) {
    left = this.reuse_scalar();
    if (!REUSE_OPERATORS.has(this.word) || minimum > item(PRECEDENCE, this.word)) {
      // Elsewhere REUSE of a value is the value, as TAFC PB201214
      // gives REUSE(2) + 3 as 5 (tests/tafc/reuse-scalars.b).
      reuse_left = false;
    }
  } else {
    left = this.primary(locate_source);
  }
  return this.expression_tail(left, minimum, colon_stops, locate_source, reuse_left, format_stops);
};

Compiler.prototype.is_format_mask = function (this: Compiler): boolean {
  if (this.current.kind === 'string' || this.current.kind === 'number') {
    return true;
  }
  if (this.current.kind !== 'name' || FORMAT_BOUNDARIES.has(this.word)) {
    return false;
  }
  if (this.following!.word === '(') {
    return this.matrices.has(this.word);
  }
  return this.names.has(this.word) || this.has_unstructured_jumps;
};

Compiler.prototype.missing_concat_operand = function (this: Compiler): boolean {
  if (
    this.current.kind === 'array_close' ||
    ['', ':', ',', ')', ']', ';', '\n'].includes(this.word)
  ) {
    return true;
  }
  if (PRECEDENCE.has(this.word)) {
    return this.word !== '+' && this.word !== '-';
  }
  // jbccom's grammar ends an expression at a colon (resultant ':'), so
  // a reserved word after one, not called, starts the next clause:
  // EXECUTE 'X': PASSLIST L passes L (T24 EB.COMPILE).
  if (
    !this.tafj_syntax &&
    this.current.kind === 'name' &&
    RESERVED_WORDS.has(this.word) &&
    this.following!.word !== '('
  ) {
    return true;
  }
  // IN with a parenthesized operand can also be a statement delimiter.
  if (this.word === 'IN' && this.following!.word === '(' && at(this.tokens, 1).word === ')') {
    return false;
  }
  return (
    FORMAT_BOUNDARIES.has(this.word) &&
    !this.names.has(this.word) &&
    !this.matrices.has(this.word) &&
    !this.functions.has(this.word)
  );
};

Compiler.prototype.expression_tail = function (
  this: Compiler,
  left: Expr,
  minimum = 1,
  colon_stops: Stops = [],
  locate_source = false,
  reuse_left = false,
  format_stops: Stops = [],
): Expr {
  while (this.current.kind !== 'array_open' && this.current.kind !== 'array_close') {
    const operator = this.word;
    const token = this.current;
    const precedence = PRECEDENCE.get(operator);
    if (precedence === undefined) {
      if (minimum > FORMAT_PRECEDENCE || contains(format_stops, operator) || !this.is_format_mask()) {
        break;
      }
      const mask = this.primary();
      left = this.temporary(`jbc_fmt(${left}, ${mask}, ${this.location(token)})`);
      continue;
    }
    const concatenating = CONCATENATION.has(operator);
    if (precedence < minimum || (concatenating && contains(colon_stops, this.following!.word))) {
      break;
    }
    this.advance();
    if (concatenating && this.missing_concat_operand()) {
      this.omitted_concatenations += 1;
      continue;
    }
    if (LOGICAL.has(operator)) {
      left = this.logical_expression(left, operator, colon_stops, locate_source, format_stops);
      continue;
    }
    const reuse_operator = REUSE_OPERATORS.get(operator);
    // Python: reuse_operator and self.is_reuse_call() (None, False or True).
    let reuse_right = reuse_operator !== undefined && this.is_reuse_call();
    let right: Expr;
    if (reuse_right) {
      const [context] = reuse_operator!;
      right = this.reuse_scalar(context);
      if ((PRECEDENCE.get(this.word) ?? 0) > precedence) {
        // A tighter operator after it takes the value: TAFC
        // gives 2 * REUSE(3) ^ 4 as 162.
        right = this.expression_tail(
          right,
          precedence + 1,
          colon_stops,
          locate_source,
          false,
          format_stops,
        );
        reuse_right = false;
      }
    } else {
      right = this.expression(precedence + 1, colon_stops, locate_source, format_stops);
    }
    if (reuse_left || reuse_right) {
      const [, fn] = reuse_operator!;
      left = this.temporary(
        `${fn}${left}, ${right}, ${Number(reuse_left)}, ` +
          `${Number(reuse_right)}, ${this.location(token)})`,
      );
      reuse_left = false;
      continue;
    }
    let call: string;
    if (COMPARISONS.has(operator)) {
      call = `(jbc_compare(${left}, ${right}, jbc_precision) ${COMPARISONS.get(operator)} 0 ? "1" : "0")`;
    } else if (operator === 'MATCH' || operator === 'MATCHES') {
      call = `jbc_matches(${left}, ${right})`;
    } else if (operator === '^' || operator === '**') {
      this.uses_math = true;
      call = `jbc_pwr(${left}, ${right}, ${this.location(token)})`;
      const folded = fold_constants(operator, left, right);
      if (folded !== null && folded !== undefined) {
        left = new NumericConstant(this.temporary(call), folded);
        continue;
      }
    } else if (concatenating) {
      call = `jbc_concat(${left}, ${right})`;
    } else {
      if (
        operator === '/' &&
        left instanceof NumericConstant &&
        right instanceof NumericConstant &&
        right.value.isZero()
      ) {
        this.error('constant expression divides by 0', token);
      }
      const folded = fold_constants(operator, left, right);
      left = this.arithmetic(token, left, right, operator);
      if (folded !== null && folded !== undefined) {
        left = new NumericConstant(left, folded);
      }
      continue;
    }
    left = this.temporary(call);
  }
  return left;
};

Compiler.prototype.logical_expression = function (
  this: Compiler,
  left: Expr,
  operator: string,
  colon_stops: Stops,
  locate_source: boolean,
  format_stops: Stops,
): string {
  const result = this.temporary(`jbc_truth(${left}) ? "1" : "0"`);
  const evaluate_at = operator === 'OR' || operator === '!' ? '0' : '1';
  this.emit(`if (*${result} == '${evaluate_at}') {`);
  this.depth += 1;
  // A call on the skipped path cannot definitely initialize an argument.
  const before = new Set(this.assigned);
  const both = evaluate_at === '1'; // AND needs both true, OR needs both false.
  const left_facts = this.assignment_facts.get(tupleKey(left, both)) ?? new Set<string>();
  update(this.assigned, left_facts);
  const right = this.expression(item(PRECEDENCE, operator) + 1, colon_stops, locate_source, format_stops);
  const facts = union(left_facts, this.assignment_facts.get(tupleKey(right, both)) ?? new Set<string>());
  if (truthy(facts)) {
    this.assignment_facts.set(tupleKey(result, both), facts);
  }
  this.assigned = before;
  this.emit(`${result} = jbc_truth(${right}) ? "1" : "0";`);
  this.depth -= 1;
  this.emit('}');
  return result;
};

Compiler.prototype.conditional_expression = function (this: Compiler): string {
  this.advance();
  const condition = this.expression();
  this.expect('THEN');
  const result = this.temporary('NULL');
  const before = new Set(this.assigned);
  this.emit(`if (jbc_truth(${condition})) {`);
  this.depth += 1;
  update(this.assigned, this.assignment_facts.get(tupleKey(condition, true)) ?? []);
  const yes = this.expression();
  this.expect('ELSE');
  this.emit(`${result} = ${yes};`);
  const yes_assigned = this.assigned;
  this.depth -= 1;
  this.emit('} else {');
  this.depth += 1;
  this.assigned = union(before, this.assignment_facts.get(tupleKey(condition, false)) ?? []);
  // The reference grammar gives ELSE the left-associative precedence of ^.
  const no = this.expression(item(PRECEDENCE, '^') + 1);
  this.emit(`${result} = ${no};`);
  this.depth -= 1;
  this.emit('}');
  const no_assigned = this.assigned;
  this.assigned = intersection(yes_assigned, no_assigned);
  for (const truth of [true, false]) {
    const yes_facts = union(yes_assigned, this.assignment_facts.get(tupleKey(yes, truth)) ?? []);
    const no_facts = union(no_assigned, this.assignment_facts.get(tupleKey(no, truth)) ?? []);
    const facts = difference(intersection(yes_facts, no_facts), this.assigned);
    if (truthy(facts)) {
      this.assignment_facts.set(tupleKey(result, truth), facts);
    }
  }
  return result;
};

Compiler.prototype.temporary = function (this: Compiler, call: Expr): string {
  const name = `expr_${this.temporaries}`;
  this.temporaries += 1;
  this.emit(`const char *${name} = ${call};`);
  return name;
};

Compiler.prototype.arithmetic = function (
  this: Compiler,
  token: Token,
  left: Expr,
  right: Expr,
  op: string,
): string {
  const location = this.location(token);
  return this.temporary(`jbc_operator('${op}', ${left}, ${right}, ${location})`);
};

Compiler.prototype.clause = function (
  this: Compiler,
  opening: Token | null,
  inline_stops: Set<string> | null = null,
): void {
  if (this.word === 'END' && !this.statement_boundary_is_target()) {
    this.advance();
    return;
  }
  // A multiline arm has its own END. An inline arm can also end
  // where the enclosing loop resumes.
  this.depth += 1;
  if (this.word === '\n') {
    this.advance();
    this.sequence(new Set(['END']), opening);
    this.expect('END');
  } else {
    const stops = union(
      truthy(inline_stops) ? inline_stops! : new Set(['ELSE', '\n']),
      intersection(this.statement_stops, LOOP_BOUNDARIES),
    );
    this.sequence(stops, opening);
  }
  this.depth -= 1;
};

Compiler.prototype.conditional = function (this: Compiler): void {
  const opening = this.current;
  this.advance();
  const condition = this.expression();
  this.conditional_arms(opening, `jbc_truth(${condition})`, condition);
};

Compiler.prototype.conditional_arms = function (
  this: Compiler,
  opening: Token,
  condition: string,
  expression: Expr | null = null,
  default_else: (() => void) | null = null,
): void {
  if (opening.word === 'MATREAD' && this.word === 'LOCKED') {
    // MATREAD takes no lock, so TAFC PB201214 compiles a LOCKED
    // clause that never runs.
    this.advance();
    const before = new Set(this.assigned);
    this.emit('if (0) {');
    this.clause(opening, new Set(['THEN', 'ELSE', '\n']));
    this.emit('}');
    this.assigned = before;
  }
  if (this.word !== 'THEN' && this.word !== 'ELSE') {
    this.error('expected THEN or ELSE');
  }
  const inverted = this.word === 'ELSE';
  this.advance();
  this.emit(`if (${inverted ? '!' : ''}${condition}) {`);
  const before = new Set(this.assigned);
  const before_maybe = new Set(this.maybe_assigned);
  update(this.assigned, this.assignment_facts.get(tupleKey(expression, !inverted)) ?? []);
  this.clause(opening);
  const taken = this.assigned;
  const taken_maybe = this.maybe_assigned;
  this.assigned = before;
  this.maybe_assigned = before_maybe;
  update(this.assigned, this.assignment_facts.get(tupleKey(expression, inverted)) ?? []);
  if (!inverted && (this.word as string) === 'ELSE') {
    this.advance();
    this.emit('} else {');
    // Only an enclosing one-line arm can take an ELSE after this one.
    const waiting = this.statement_stops.has('ELSE');
    this.clause(opening, waiting ? null : new Set(['\n']));
  } else if (!inverted && default_else !== null && default_else !== undefined) {
    this.emit('} else {');
    this.depth += 1;
    default_else();
    this.depth -= 1;
  }
  // A later guard can protect a read after conditional initialization.
  let possible = union(taken, this.assigned);
  if (expression !== null && expression !== undefined && ['""', '"0"', '"1"'].includes(String(expression))) {
    if ((String(expression) === '"1"') !== inverted) {
      possible = taken;
      this.maybe_assigned = taken_maybe;
    } else {
      possible = this.assigned;
    }
  } else {
    update(this.maybe_assigned, taken_maybe);
  }
  this.assigned = intersection(taken, this.assigned);
  // CLEAR anticipates names even when no variable slot exists yet.
  update(this.maybe_assigned, intersection(difference(possible, this.assigned), this.names));
  this.emit('}');
};

Compiler.prototype.variable_slot = function (this: Compiler, token: Token): string {
  if (this.matrices.has(token.word)) {
    return this.matrix_slot(token);
  }
  return this.variable(token.word);
};

Compiler.prototype.change_or_convert_statement = function (this: Compiler): void {
  const change = this.word !== 'CONVERT';
  this.advance();
  const search = this.expression();
  if (change && this.word === 'WITH') {
    this.advance();
  } else {
    this.expect('TO');
  }
  const replacements = this.expression();
  this.expect('IN');
  const target = this.identifier();
  const slot = this.variable_slot(target);
  const scalar = !this.matrices.has(target.word);
  if (
    scalar &&
    !this.assigned.has(target.word) &&
    !this.maybe_assigned.has(target.word) &&
    !this.has_unstructured_jumps
  ) {
    // CONVERT and CHANGE read their target, so --defer-unassigned-reads
    // applies, as in R19 IN2BMT's CONVERT ... IN V$DISPLAY.VAL.
    this.unassigned_read(target, `unassigned variable '${target.word}'`);
  }
  const indices = this.current.kind === 'array_open' ? this.array_indices() : null;
  let value: Expr = this.checked_read(slot, target);
  if (truthy(indices)) {
    value = this.temporary(`jbc_array(${value}, ${indices}, NULL)`);
  }
  if (change) {
    value = this.temporary(`jbc_change_substrings(${value}, ${search}, ${replacements}, -1, 1)`);
  } else {
    value = this.temporary(`jbc_convert(${value}, ${search}, ${replacements})`);
  }
  if (truthy(indices)) {
    value = this.temporary(`jbc_array(${slot}.value, ${indices}, ${value})`);
  }
  this.emit(`jbc_assign_value(&${slot}, ${value});`);
  if (scalar) {
    this.assigned.add(target.word);
  }
};

Compiler.prototype.array_update_function = function (this: Compiler): string {
  const target = this.current;
  this.advance();
  this.expect('(');
  const source = this.expression();
  this.expect(',');
  const indices: Expr[] = [this.expression()];
  while (this.word === ',' && indices.length < 3) {
    this.advance();
    indices.push(this.expression());
  }
  if (this.word === ',' && indices.length === 3) {
    this.advance();
  } else {
    this.expect(';');
  }
  const value = this.expression();
  this.expect(')');
  this.record_api_call(target, indices.length + 2);
  const positions = indices.join(', ');
  const inserting = Number(target.word === 'INSERT');
  return this.temporary(
    `jbc_update_array(${source}, ${value}, (const char *[]){${positions}}, ` +
      `${indices.length}, ${inserting}, ${this.location(target)})`,
  );
};

Compiler.prototype.ins_statement = function (this: Compiler): void {
  this.advance();
  const value = this.expression();
  this.expect('BEFORE');
  const target = this.identifier();
  const slot = this.variable_slot(target);
  if (this.current.kind !== 'array_open') {
    this.error('expected dynamic-array indices after INS target');
  }
  const indices = this.array_indices();
  this.emit(`jbc_ins(&${slot}, ${value}, ${indices}, ${this.location(target)});`);
  if (!this.matrices.has(target.word)) {
    this.assigned.add(target.word);
  }
};

Compiler.prototype.del_statement = function (this: Compiler): void {
  this.advance();
  const target = this.identifier();
  const slot = this.variable_slot(target);
  if (
    !this.matrices.has(target.word) &&
    !this.assigned.has(target.word) &&
    !this.has_unstructured_jumps
  ) {
    this.unassigned_read(target, `unassigned variable '${target.word}'`);
  }
  if (this.current.kind !== 'array_open') {
    this.error('expected dynamic-array indices after DEL target');
  }
  const indices = this.array_indices();
  this.emit(
    `jbc_del(&${slot}, ${indices}, ${c_string(target.word)}, ${this.location(target)});`,
  );
};

Compiler.prototype.remove_source_slot = function (this: Compiler, source: Token): string {
  if (
    !this.matrices.has(source.word) &&
    !this.assigned.has(source.word) &&
    !this.maybe_assigned.has(source.word) &&
    !this.has_unstructured_jumps
  ) {
    this.unassigned_read(source, `unassigned variable '${source.word}'`);
  }
  return this.variable_slot(source);
};

Compiler.prototype.remove_expression = function (this: Compiler): string {
  const opening = this.current;
  this.advance();
  this.expect('(');
  const token = this.current;
  let source: string;
  if (this.matrices.has(this.word)) {
    const slot = this.matrix_slot(this.identifier());
    if (this.word === ',') {
      source = '&' + slot;
    } else {
      const value = this.expression_tail(this.postfix(this.checked_read(slot, token)));
      source = this.value_argument(value);
    }
  } else if (token.kind === 'name' && this.following!.word === ',') {
    source = '&' + this.remove_source_slot(this.identifier());
  } else {
    source = this.value_argument(this.expression());
  }
  this.expect(',');
  const status = this.identifier();
  const setting = this.variable_slot(status);
  this.expect(')');
  this.record_api_call(opening, 2);
  if (!this.matrices.has(status.word)) {
    this.assigned.add(status.word);
  }
  return this.temporary(
    `jbc_remove(NULL, ${source}, &${setting}, ` +
      `${c_string(token.word)}, ${this.location(token)})`,
  );
};

Compiler.prototype.remove_statement = function (this: Compiler): void {
  this.advance();
  const target = this.identifier();
  const out = this.variable_slot(target);
  this.expect('FROM');
  const source = this.identifier();
  const array = this.remove_source_slot(source);
  this.expect('SETTING');
  const status = this.identifier();
  const setting = this.variable_slot(status);
  this.emit(
    `jbc_remove(&${out}, &${array}, &${setting}, ` +
      `${c_string(source.word)}, ${this.location(source)});`,
  );
  update(this.assigned, [target.word, status.word]);
};

Compiler.prototype.find_statement = function (this: Compiler): void {
  const opening = this.current;
  this.advance();
  const needle = this.expression();
  this.expect('IN');
  const source = this.expression();
  let occurrence: Expr = '"1"';
  if (this.word === ',') {
    this.advance();
    occurrence = this.expression();
  }
  this.expect('SETTING');
  const slots: string[] = [];
  const targets: string[] = [];
  while (true) {
    const target = this.identifier();
    slots.push('&' + this.variable_slot(target));
    targets.push(target.word);
    if (this.word !== ',') {
      break;
    }
    if (slots.length === 3) {
      this.error(`${opening.word} accepts at most three SETTING variables`);
    }
    this.advance();
  }
  for (let i = 0, n = 3 - slots.length; i < n; i++) slots.push('NULL');
  // A miss leaves the slots untouched. Reads still check them at runtime.
  update(this.assigned, targets);
  const substring = Number(opening.word === 'FINDSTR');
  const call =
    `jbc_find(${substring}, ${needle}, ${source}, ${occurrence}, ${slots.join(', ')}, ` +
    `${this.location(opening)})`;
  this.conditional_arms(opening, call);
};

/** The current word starts statement word, not an assignment to a
 * variable or matrix of that name. */
Compiler.prototype.statement_word = function (this: Compiler, word: string): boolean {
  return (
    this.word === word &&
    this.current.kind === 'name' &&
    (this.following === null ||
      this.following === undefined ||
      !ASSIGNMENT_PREFIXES.has(this.following.word)) &&
    !(this.matrices.has(this.word) && this.following!.word === '(')
  );
};

Compiler.prototype.groupstore_statement = function (this: Compiler): void {
  // GROUPSTORE from IN to USING start, replace{, delimiter} (guide).
  const opening = this.current;
  this.advance();
  const value = this.expression();
  this.expect('IN');
  const target = this.identifier();
  const slot = this.variable_slot(target);
  this.expect('USING');
  const start = this.expression();
  this.expect(',');
  const replace = this.expression();
  let delimiter: Expr = '"\\376"';
  if (this.word === ',') {
    this.advance();
    delimiter = this.expression();
  }
  this.emit(
    `jbc_assign_value(&${slot}, jbc_groupstore(jbc_read(&${slot}, ` +
      `${c_string(target.word)}, ${this.location(target)}), ${value}, ${start}, ` +
      `${replace}, ${delimiter}, ${this.location(opening)}));`,
  );
  if (!this.matrices.has(target.word)) {
    this.assigned.add(target.word);
  }
};

Compiler.prototype.locate_statement = function (this: Compiler): void {
  const opening = this.current;
  this.advance();
  if (this.word === '(' && this.locate_function_ahead()) {
    this.locate_function(opening);
    return;
  }
  const needle = this.expression();
  this.expect('IN');
  const source = this.expression(1, [], true);
  let coordinates: Expr[] = [];
  if (this.current.kind === 'array_open') {
    coordinates = this.index_expressions();
  }
  let start: Expr | null = null;
  if (this.word === ',') {
    if (!this.prime && coordinates.length === 3) {
      this.error('LOCATE with both a subvalue start and a separate start is unsupported');
    }
    this.advance();
    start = this.expression();
  }
  let order: Expr = '""';
  if (this.word === 'BY') {
    this.advance();
    order = this.expression();
  }
  this.expect('SETTING');
  const target = this.identifier();
  this.locate_call(opening, needle, source, coordinates, start, order, target);
};

/** True when LOCATE( starts the function form, LOCATE(x, A; pos),
 * rather than a parenthesized needle: a ';' at the top level of the
 * parentheses. */
Compiler.prototype.locate_function_ahead = function (this: Compiler): boolean {
  let depth = 1;
  for (const token of this.tokens) {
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
};

Compiler.prototype.locate_function = function (this: Compiler, opening: Token): void {
  // LOCATE(needle, array{, field{, value}}; position{; order}). The
  // coordinates mean the same as in LOCATE needle IN array<...>.
  this.advance();
  const needle = this.expression();
  this.expect(',');
  const source = this.expression();
  const coordinates: Expr[] = [];
  while (this.word === ',') {
    this.advance();
    coordinates.push(this.expression());
  }
  if (coordinates.length > 3) {
    this.error('LOCATE takes at most three coordinates');
  }
  this.expect(';');
  const target = this.identifier();
  let order: Expr = '""';
  if (this.word === ';') {
    this.advance();
    order = this.expression();
  }
  this.expect(')');
  this.locate_call(opening, needle, source, coordinates, null, order, target);
};

Compiler.prototype.locate_call = function (
  this: Compiler,
  opening: Token,
  needle: Expr,
  source: Expr,
  coordinates: Expr[],
  start: Expr | null,
  order: Expr,
  target: Token,
): void {
  let slot: string;
  if (this.matrices.has(target.word)) {
    slot = this.matrix_slot(target);
  } else {
    slot = this.variable(target.word);
    this.assigned.add(target.word);
  }
  // The runtime reads the coordinates as the emulation does, as TAFC
  // decides LOCATE at run time (TAFC-CROSSCHECK.md section 1).
  let array: string;
  if (truthy(coordinates)) {
    array = `(const char *[]){${coordinates.join(', ')}}`;
  } else {
    array = 'NULL';
  }
  const call =
    `jbc_locate_at(${needle}, ${source}, ${array}, ${coordinates.length}, ` +
    `${truthy(start) ? start : '"' + '1' + '"'}, ${order}, &${slot}, ` +
    `${this.location(opening)})`;
  this.conditional_arms(opening, call);
};

Compiler.prototype.delete_statement = function (this: Compiler): void {
  const opening = this.current;
  this.advance();
  const [handle, key] = this.file_key();
  const setting = this.file_setting();
  this.file_error_and_lock_arms(opening, `jbc_delete_record(${handle}, ${key}, ${setting})`, setting);
};

Compiler.prototype.clearfile_statement = function (this: Compiler): void {
  const opening = this.current;
  this.advance();
  const handle = this.optional_file_handle();
  const setting = this.file_setting();
  this.file_error_and_lock_arms(opening, `jbc_clear_file(${handle}, ${setting})`, setting);
};

/** The name TAFC gives a file variable in NOT_FILE_VAR: the
 * variable's, or (UNKNOWN) for the default file or an expression. */
Compiler.prototype.handle_name = function (this: Compiler, start: Token | null = null): void {
  if (start !== null && start !== undefined && pyEquals(this.previous, start) && start.kind === 'name') {
    this.file_handle_name = c_string(start.word);
  } else {
    this.file_handle_name = c_string('(UNKNOWN)');
  }
};

Compiler.prototype.file_handle_expression = function (this: Compiler): Expr {
  const start = this.current;
  const handle = this.expression();
  this.handle_name(start);
  return handle;
};

Compiler.prototype.optional_file_handle = function (this: Compiler): Expr {
  if (OUTPUT_END.has(this.word) || ['', 'SETTING', 'ON', 'LOCKED'].includes(this.word)) {
    this.handle_name();
    return 'jbc_default_file.value';
  }
  this.file_handle_name = c_string(this.following!.word !== '(' ? this.word : '(UNKNOWN)');
  const target = this.identifier();
  if (this.matrices.has(target.word)) {
    return this.checked_read(this.matrix_slot(target, true), target);
  }
  return this.read_variable(target);
};

Compiler.prototype.file_lock_statement = function (this: Compiler): void {
  const opening = this.current;
  this.advance();
  const handle = this.optional_file_handle();
  if (opening.word === 'FILEUNLOCK') {
    this.file_error_arm(opening, `jbc_fileunlock(${handle})`, 'NULL');
  } else {
    const setting = this.file_setting();
    this.file_error_and_lock_arms(opening, `jbc_filelock(${handle}, ${setting})`, setting);
  }
};

Compiler.prototype.file_error_and_lock_arms = function (
  this: Compiler,
  opening: Token,
  call: string,
  setting: string,
): void {
  const before = new Set(this.assigned);
  // Python's local `switch` (a reserved word in JavaScript).
  const switch_ = this.body.length;
  this.emit(`switch (${call}) {`);
  this.emit('case 0: break;');
  this.emit('default: {');
  if (this.word === 'ON') {
    this.advance();
    this.expect('ERROR');
    this.clause(opening, new Set(['LOCKED', 'ELSE', '\n']));
    this.assigned = new Set(before);
  } else if (setting === 'NULL') {
    this.emit(`    ${this.file_failed(opening)}`);
  }
  this.emit('    break;');
  this.emit('}');
  if (this.word === 'LOCKED') {
    this.advance();
    this.emit('case JBC_LOCKED: {');
    this.emit('    jbc_file_result(JBC_LOCKED);');
    if (setting !== 'NULL') {
      this.emit(`    jbc_assign_value(${setting}, "-2");`);
    }
    this.clause(opening);
    this.emit('    break;');
    this.emit('}');
    this.assigned = before;
  } else if (opening.word === 'FILELOCK') {
    // Without LOCKED it waits for another process (the runtime
    // clears the flag).
    this.body[switch_] = `jbc_lock_waits = 1; ${lstrip(this.body[switch_]!)}`;
  }
  this.emit('}');
};

Compiler.prototype.file_error_arm = function (
  this: Compiler,
  opening: Token,
  call: string,
  setting: string,
): void {
  if (this.word === 'ON') {
    this.advance();
    this.expect('ERROR');
    this.emit(`if (!${call}) {`);
    const before = new Set(this.assigned);
    this.clause(opening);
    intersectInPlace(this.assigned, before);
    this.emit('}');
  } else if (setting === 'NULL') {
    this.emit(`if (!${call}) ${this.file_failed(opening)}`);
  } else {
    this.emit(`${call};`);
  }
};

/** Whether only END and line ends are left in the source. */
Compiler.prototype.at_program_end = function (this: Compiler): boolean {
  for (const token of [this.current, ...this.tokens]) {
    if (token.kind === 'eof') {
      return true;
    }
    if (token.kind !== 'newline' && token.word !== 'END') {
      return false;
    }
  }
  return true;
};

/** A failed file statement without ON ERROR: TAFC PB201214 stops with
 * NOT_FILE_VAR when the variable holds no file (tests/tafc/
 * runtime-errors.b), and jbcc reports other failures. */
Compiler.prototype.file_failed = function (this: Compiler, opening: Token): string {
  return `jbc_file_failed(${this.file_failure_arguments(opening)});`;
};

Compiler.prototype.file_failure_arguments = function (this: Compiler, opening: Token): string {
  // getattr(self, 'file_handle_name', None) or c_string('(UNKNOWN)')
  const handle_name = this.file_handle_name;
  let name = truthy(handle_name) ? (handle_name as string) : c_string('(UNKNOWN)');
  if (SEQUENTIAL_CHECKED.has(opening.word)) {
    name = 'NULL';
  }
  return `${name}, "${opening.word} failed", ${this.location(opening)}`;
};

Compiler.prototype.file_setting = function (this: Compiler): string {
  let setting = 'NULL';
  if (this.word === 'SETTING') {
    this.advance();
    const target = this.identifier();
    setting = '&' + this.variable_slot(target);
    this.assigned.add(target.word);
  }
  return setting;
};

Compiler.prototype.callj_statement = function (this: Compiler): void {
  const opening = this.current;
  this.advance();
  const class_name = this.temporary(this.expression());
  this.expect(',');
  const method = this.temporary(this.expression());
  this.expect(',');
  const argument = this.temporary(this.expression());
  this.expect('SETTING');
  const target = this.identifier();
  const result = '&' + this.variable_slot(target);
  this.assigned.add(target.word);
  const call = `jbc_callj(${class_name}, ${method}, ${argument}, ${result}, ${this.location(opening)})`;
  this.file_error_arm(opening, call, result);
};

Compiler.prototype.transaction_statement = function (this: Compiler): void {
  const opening = this.current;
  this.advance();
  let name = opening.word;
  let sync = false;
  let note: Expr = 'NULL';
  if (name === 'TRANSACTION') {
    name += ' ' + this.word;
    this.tafc_rejects(`${name}`, opening);
    this.advance();
  } else {
    sync = name === 'TRANSTART' && this.word === 'SYNC';
    if (sync) {
      this.advance();
    }
    if (!OUTPUT_END.has(this.word) && this.word !== '' && this.word !== 'THEN') {
      note = this.expression();
    }
  }
  const message = c_string(`${name} requires a transaction backend`);
  const call = `jbc_transaction(${Number(sync)}, ${note}, ${this.location(opening)}, ${message})`;
  if (name === 'TRANSACTION ABORT') {
    this.emit(call + ';');
  } else {
    this.conditional_arms(opening, call);
  }
};

Compiler.prototype.execute_statement = function (this: Compiler, stops: Stops): void {
  const opening = this.current;
  this.host_only(opening);
  this.advance();
  this.uses_execute = this.uses_hashed_files = true;
  const clauses = [
    'CAPTURING',
    'RETURNING',
    'SETTING',
    'RTNLIST',
    'PASSLIST',
    'PASSDATA',
    'RTNDATA',
  ];
  const command = this.expression(1, [], false, clauses);
  const outputs = new Map<string, Expr>();
  const assigned: string[] = [];
  while (clauses.includes(this.word)) {
    const clause = this.word === 'SETTING' ? 'RETURNING' : this.word;
    if (outputs.has(clause)) {
      this.error(`duplicate ${clause} clause`);
    }
    this.advance();
    if (clause === 'PASSDATA') {
      outputs.set(clause, this.expression(1, [], false, clauses));
      continue;
    }
    if (clause === 'PASSLIST') {
      // Without an expression, the default select list, which
      // the child shares anyway.
      if (
        truthy(this.word) &&
        !OUTPUT_END.has(this.word) &&
        !contains(stops, this.word) &&
        !clauses.includes(this.word)
      ) {
        outputs.set(clause, this.expression(1, [], false, clauses));
      }
      continue;
    }
    if (clause === 'RTNLIST') {
      if (
        !truthy(this.word) ||
        OUTPUT_END.has(this.word) ||
        contains(stops, this.word) ||
        clauses.includes(this.word)
      ) {
        outputs.set(clause, '&jbc_select_lists[0]');
        continue;
      }
      if (this.current.kind === 'number' || this.current.kind === 'string') {
        outputs.set(clause, this.value_argument(this.primary()));
        continue;
      }
    }
    const target = this.identifier();
    outputs.set(clause, '&' + this.variable_slot(target));
    assigned.push(target.word);
  }
  update(this.assigned, assigned);
  this.emit(
    `jbc_execute(${command}, ${outputs.get('CAPTURING') ?? 'NULL'}, ` +
      `${outputs.get('RETURNING') ?? 'NULL'}, ${outputs.get('RTNLIST') ?? 'NULL'}, ` +
      `${outputs.get('PASSLIST') ?? 'NULL'}, ` +
      `${outputs.get('PASSDATA') ?? 'NULL'}, ${outputs.get('RTNDATA') ?? 'NULL'}, ` +
      `${this.location(opening)});`,
  );
};

Compiler.prototype.tape_unit = function (this: Compiler): Expr | null {
  if (this.word !== 'UNIT') {
    return null;
  }
  this.advance();
  this.expect('(');
  const unit = this.expression();
  this.expect(')');
  return unit;
};

Compiler.prototype.tape_channel = function (
  this: Compiler,
  unit: Expr | null,
  keywords: readonly string[] = ['ON', 'FROM'],
): Expr {
  if (!keywords.includes(this.word)) {
    return unit !== null && unit !== undefined ? unit : '"0"';
  }
  this.advance();
  if (unit === null || unit === undefined) {
    return this.expression();
  }
  // The reference generator uses UNIT in preference to a trailing channel.
  this.ignored_expression();
  return unit;
};

Compiler.prototype.ignored_expression = function (this: Compiler): void {
  const before = new Set(this.assigned);
  this.emit('if (0) {');
  this.depth += 1;
  this.emit(`(void)${this.expression()};`);
  this.depth -= 1;
  this.emit('}');
  this.assigned = before;
};

Compiler.prototype.tape_statement = function (this: Compiler): void {
  const opening = this.current;
  this.advance();
  const unit = this.tape_unit();
  let call: string;
  if (opening.word === 'READT') {
    const target = this.identifier();
    const slot = this.variable_slot(target);
    const channel = this.tape_channel(unit);
    this.assigned.add(target.word);
    call = `jbc_readt(&${slot}, ${channel}, ${this.location(opening)})`;
  } else if (opening.word === 'WRITET') {
    const record = this.temporary(this.expression());
    // jbccom's tape channel is ON or FROM (on_from); the guide's TO
    // is TAFJ syntax.
    const channel = this.tape_channel(
      unit,
      this.tafj_syntax ? ['ON', 'TO', 'FROM'] : ['ON', 'FROM'],
    );
    call = `jbc_writet(${record}, ${channel}, ${this.location(opening)})`;
  } else {
    const channel = this.tape_channel(unit);
    call = `jbc_${lower(opening.word)}(${channel}, ${this.location(opening)})`;
  }
  this.conditional_arms(opening, call);
};

Compiler.prototype.sequential_statement = function (this: Compiler): void {
  const opening = this.current;
  this.host_only(opening);
  const op = opening.word;
  this.advance();
  this.uses_sequential = true;
  let call: string;
  if (op === 'OPENSEQ' || op === 'OPENDEV' || op === 'OSOPEN') {
    const osopen = op === 'OSOPEN';
    const existing = this.word === 'EXISTING';
    if (existing) {
      this.advance();
    }
    const append = this.word === 'APPEND';
    if (append) {
      this.advance();
    }
    let path: Expr = this.expression();
    let name: Expr = 'NULL';
    if (this.word === ',') {
      this.advance();
      path = this.temporary(path);
      name = this.expression();
    }
    let mode = 'SEQ_READ_WRITE';
    if (this.word === 'READONLY' || (osopen && this.word === 'WRITEONLY')) {
      mode = this.word === 'READONLY' ? 'SEQ_READ_ONLY' : 'SEQ_WRITE_ONLY';
      this.advance();
    }
    this.expect('TO');
    const target = this.identifier();
    const slot = this.variable_slot(target);
    this.assigned.add(target.word);
    call = `jbc_openseq(${path}, ${name}, ${Number(existing)}, ${Number(append)}, ${mode}, ${Number(osopen)}, &${slot})`;
  } else if (op === 'READSEQ' || op === 'READBLK') {
    const target = this.identifier();
    const slot = this.variable_slot(target);
    this.expect('FROM');
    const handle = this.expression();
    this.assigned.add(target.word);
    if (op === 'READBLK') {
      this.expect(',');
      const size = this.expression();
      call = `jbc_readblk(${handle}, ${size}, &${slot}, ${this.location(opening)})`;
    } else {
      call = `jbc_readseq(${handle}, &${slot})`;
    }
  } else if (op === 'OSBREAD') {
    const [target, slot] = this.record_read_destination();
    this.expect('FROM');
    const handle = this.temporary(this.expression(1, [], false, ['AT', 'LENGTH']));
    let offset = 'NULL';
    if (this.word !== 'AT') {
      this.tafc_rejects('OSBREAD without AT');
    }
    if (this.word === 'AT') {
      this.advance();
      offset = this.temporary(this.expression(1, [], false, ['LENGTH']));
    }
    this.expect('LENGTH');
    const length = this.expression();
    if (target !== null && target !== undefined) {
      this.assigned.add(target);
    }
    call = `jbc_osbread(${handle}, ${offset}, ${length}, &${slot})`;
  } else if (op === 'OSBWRITE') {
    const value = this.temporary(this.expression());
    if (this.word !== 'ON' && this.word !== 'TO') {
      this.error('expected ON or TO after OSBWRITE value');
    }
    this.advance();
    const handle = this.temporary(this.expression(1, [], false, ['AT', 'NODELAY']));
    let offset: Expr = 'NULL';
    if ((this.word as string) !== 'AT') {
      this.tafc_rejects('OSBWRITE without AT');
    }
    if ((this.word as string) === 'AT') {
      this.advance();
      offset = this.expression(1, [], false, ['NODELAY']);
    }
    const nodelay = (this.word as string) === 'NODELAY';
    if (nodelay) {
      this.advance();
    }
    call = `jbc_osbwrite(${handle}, ${offset}, ${value}, ${Number(nodelay)})`;
  } else if (op === 'OSWRITE') {
    const value = this.temporary(this.expression());
    const append = this.word === 'APPEND';
    if (append) {
      this.advance();
    }
    if (this.word !== 'ON' && this.word !== 'TO') {
      this.error('expected ON or TO after OSWRITE value');
    }
    this.advance();
    const path = this.expression();
    call = `jbc_oswrite(${path}, ${value}, ${Number(append)})`;
  } else if (op === 'OSDELETE') {
    const path = this.expression();
    call = `jbc_osdelete(${path})`;
  } else if (op === 'DELETESEQ') {
    let path: Expr = this.expression();
    let name: Expr = 'NULL';
    if (this.word === ',') {
      this.advance();
      path = this.temporary(path);
      name = this.expression();
    }
    call = `jbc_deleteseq(${path}, ${name})`;
  } else if (op === 'TTYGET') {
    const target = this.identifier();
    const slot = this.variable_slot(target);
    this.expect('FROM');
    const handle = this.expression();
    this.assigned.add(target.word);
    call = `jbc_ttyget(${handle}, &${slot})`;
  } else if (op === 'TTYSET') {
    const value = this.temporary(this.expression());
    this.expect('ON');
    const handle = this.expression();
    call = `jbc_ttyset(${handle}, ${value})`;
  } else if (op === 'OSREAD') {
    const [target, slot] = this.record_read_destination();
    this.expect('FROM');
    const path = this.expression();
    if (target !== null && target !== undefined) {
      this.assigned.add(target);
    }
    call = `jbc_osread(${path}, &${slot})`;
  } else if (op === 'TIMEOUT') {
    const handle = this.temporary(this.expression());
    this.expect(',');
    const seconds = this.expression();
    this.emit(`jbc_timeout(${handle}, ${seconds}, ${this.location(opening)});`);
    return;
  } else if (op === 'SEEK') {
    const handle = this.expression();
    let offset: Expr = '"0"';
    let origin: Expr = '"0"';
    if (this.word === ',') {
      this.advance();
      offset = this.expression();
      if (this.word === ',') {
        this.advance();
        origin = this.expression();
      }
    }
    call = `jbc_seek(${handle}, ${offset}, ${origin}, ${this.location(opening)})`;
  } else if (op === 'CREATE') {
    call = `jbc_createseq(${this.expression()}, ${this.location(opening)})`;
  } else if (op === 'FLUSH') {
    call = `jbc_flushseq(${this.expression()}, ${this.location(opening)})`;
  } else if (op === 'NOBUF') {
    call = `jbc_nobuf(${this.expression()})`;
  } else if (op === 'WEOFSEQ') {
    const target = this.identifier();
    let handle: Expr;
    if (this.matrices.has(target.word)) {
      handle = this.checked_read(this.matrix_slot(target, true), target);
    } else {
      handle = this.read_variable(target);
    }
    call = `jbc_weofseq(${handle})`;
  } else if (op === 'CLOSESEQ' || op === 'OSCLOSE') {
    const target = this.identifier();
    const slot = this.variable_slot(target);
    call = `jbc_closeseq(&${slot})`;
    if (this.word === 'ON') {
      this.advance();
      this.expect('ERROR');
      const before = new Set(this.assigned);
      this.emit(`if (!${call}) {`);
      this.clause(opening);
      intersectInPlace(this.assigned, before);
      this.emit('}');
    } else if (this.tafc_arm(op)) {
      this.conditional_arms(opening, call);
    } else if (this.at_program_end()) {
      // TAFC PB201214 reports a failed CLOSESEQ when the next
      // statement starts, so one that ends the program is silent
      // (tests/tafc/closeseq-last.b).
      this.emit(`${call};`);
    } else {
      this.emit(`if (!${call}) ${this.file_failed(opening)}`);
    }
    return;
  } else {
    const value = this.expression();
    const append = op !== 'WRITEBLK' && this.word === 'APPEND';
    if (append) {
      this.advance();
    }
    if (this.word !== 'ON' && this.word !== 'TO') {
      this.error(`expected ON or TO after ${op} value`);
    }
    this.advance();
    const handle = this.expression();
    if (op === 'WRITEBLK') {
      call = `jbc_writeblk(${handle}, ${value}, ${this.location(opening)})`;
    } else {
      call = `jbc_writeseq(${handle}, ${value}, ${Number(append)}, ${Number(op === 'WRITESEQF')})`;
    }
  }
  const setting = this.file_setting();
  const status = `seq_status_${this.temporaries}`;
  this.temporaries += 1;
  this.emit(`int ${status} = ${call};`);
  if (setting !== 'NULL') {
    this.emit(`jbc_seq_setting(${setting}, ${status});`);
  }
  if (op === 'OSDELETE' && this.word !== 'ON') {
    // A failed OSDELETE without ON ERROR runs on (TAFC PB201214,
    // tests/tafc/os-file-status.b).
    this.emit(`(void)${status};`);
  } else if (['OSBREAD', 'OSBWRITE', 'OSWRITE', 'OSDELETE'].includes(op)) {
    this.file_error_arm(opening, `!${status}`, 'NULL');
  } else if (op === 'CREATE' || op === 'SEEK') {
    if (op === 'SEEK') {
      // SEEK of a handle that holds no open file stops (TAFC
      // PB201214, tests/tafc/seek-pending.b).
      const arguments_ = this.file_failure_arguments(opening);
      this.emit(`if (${status} > 128) jbc_check_file(${arguments_});`);
    }
    this.conditional_arms(opening, `!${status}`);
  } else {
    this.record_read_arms(opening, status, setting);
  }
};
