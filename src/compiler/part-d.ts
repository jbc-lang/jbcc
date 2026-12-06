// Compiler methods record_read_destination … component_call
// (src/jbcc/compiler.py lines 4050–5195).

import { Compiler } from './core.ts';
import { type Expr, type Token, printStderr } from '../core.ts';
import {
  PyError,
  at,
  casefold,
  contains,
  count,
  isascii,
  isdigit,
  lstrip,
  pyEquals,
  pyInt,
  repr,
  rsplit,
  slice,
  truthy,
  tupleKey,
  upper,
} from '../py.ts';
import {
  CONCATENATION,
  OUTPUT_END,
  RECORD_READS,
  RECORD_VARIABLES,
  RESERVED_WORDS,
  SEQUENTIAL_CHECKED,
  TAFC_FILE_VARIABLE_STATEMENTS,
} from '../tables.ts';
import { ForAssignments } from '../matrix.ts';
import { type CallKinds, compatible_call_kinds, direct_arguments } from '../render.ts';
import { c_string } from '../text.ts';

// Local set helpers (Python set operations); py.ts has none.

/** a &= b, a.intersection_update(b): in place, as the Python mutates the
 * same set object that other lists may hold. */
function intersectionUpdate<T>(a: Set<T>, b: { has(value: T): boolean }): void {
  for (const value of a) if (!b.has(value)) a.delete(value);
}

/** a.update(b) */
function update<T>(a: Set<T>, b: Iterable<T>): void {
  for (const value of b) a.add(value);
}

/** a & b, a new set */
function intersection<T>(a: Iterable<T>, b: { has(value: T): boolean }): Set<T> {
  const result = new Set<T>();
  for (const value of a) if (b.has(value)) result.add(value);
  return result;
}

/** a - b, a new set */
function difference<T>(a: Iterable<T>, b: { has(value: T): boolean }): Set<T> {
  const result = new Set<T>();
  for (const value of a) if (!b.has(value)) result.add(value);
  return result;
}

/** a | b, a.union(b), a new set */
function union<T>(a: Iterable<T>, b: Iterable<T>): Set<T> {
  const result = new Set<T>(a);
  for (const value of b) result.add(value);
  return result;
}

// any: a component member is the tuple (access, kind, signature, owner)
// read from the T24 export; signature is a tuple of booleans or None.
type ComponentMember = any;

declare module './core.ts' {
  interface Compiler {
    record_read_destination(): [string | null, string];
    readv_statement(): void;
    matrix_file_statement(): void;
    file_key(opening?: Token | null): [Expr, Expr];
    field_file_key(): [Expr, Expr, Expr];
    read_record_statement(): void;
    record_read_arms(opening: Token, status: string, setting?: Expr): void;
    select_list(keyword: string, options?: { quoted_number?: boolean }): string;
    list_operand(assigning?: boolean, maximum?: number, options?: { quoted_number?: boolean }): string;
    clearselect_statement(): void;
    saved_list_statement(): void;
    select_statement(): void;
    readnext_call(): string;
    close_statement(): void;
    status_statement(): void;
    open_statement(): void;
    write_statement(): void;
    case_statement(): void;
    report_statement(): void;
    printer_statement(): void;
    print_statement(): void;
    begin_loop(): void;
    end_loop_body(): void;
    continue_statement(): void;
    exit_statement(): void;
    clear_statement(): void;
    termination_statement(stops: ReadonlySet<string> | readonly string[]): void;
    end_loop(): Set<string> | null;
    guard(): Set<string>;
    for_statement(): void;
    guarded_body(opening: Token, terminator: string): Set<string> | null;
    loop_statement(): void;
    identifier(): Token;
    value_argument(expression: Expr): string;
    scalar_argument(): [string, string | null];
    ioctl_expression(): string;
    subroutine_exists_call(): string;
    function_call(): string | null;
    emit_direct_call(target: Token, args: string[], kinds: CallKinds, options?: { is_function?: boolean }): string | null;
    component_call_member(word: string): ComponentMember | null;
    component_constant(word: string): ComponentMember | null;
    check_component_access(target: Token, access: string, owner: string | null): void;
    is_utf_call(word: string): boolean;
    utf_call(options?: { statement?: boolean }): string;
    utf_arguments(): string[];
    component_call(target: Token, options?: { expression?: boolean }): string | null;
  }
}

Compiler.prototype.record_read_destination = function (this: Compiler): [string | null, string] {
  if (this.word === '@') {
    this.advance();
    if (!RECORD_VARIABLES.has(this.word)) {
      this.error('expected @ID, @RECORD or @FILENAME as a record read destination');
    }
    const slot = RECORD_VARIABLES.get(this.word)!;
    this.advance();
    return [null, slot];
  }
  const target = this.identifier();
  return [target.word, this.variable_slot(target)];
};

Compiler.prototype.readv_statement = function (this: Compiler): void {
  const opening = this.current;
  this.advance();
  const [target, out] = this.record_read_destination();
  this.expect('FROM');
  const [handle, key, field] = this.field_file_key();
  const setting = this.file_setting();
  const status = `readv_status_${this.temporaries}`;
  this.temporaries += 1;
  const update = new Map<string, number>([
    ['READVU', 1],
    ['READVL', 2],
  ]).get(opening.word) ?? 0;
  this.emit(
    `int ${status} = jbc_read_field(${handle}, ${key}, ${field}, &${out}, ` +
      `${setting}, ${update}, ${this.location(opening)});`,
  );
  if (target !== null) {
    this.assigned.add(target);
  }
  this.record_read_arms(opening, status);
};

Compiler.prototype.matrix_file_statement = function (this: Compiler): void {
  const opening = this.current;
  this.advance();
  const target = this.matrix_name();
  const matrix = this.checked_matrix(target);
  const writing = opening.word === 'MATWRITE' || opening.word === 'MATWRITEU';
  if (writing) {
    if (this.word !== 'TO' && this.word !== 'ON') {
      this.error('expected TO or ON after MATWRITE matrix');
    }
    this.advance();
  } else {
    this.expect('FROM');
  }
  const [handle, key] = this.file_key(opening);
  const setting = this.file_setting();
  const args = `${handle}, ${key}, ${matrix.base}, ${matrix.rank}, ${matrix.limits}`;
  if (!writing) {
    const status = `matread_status_${this.temporaries}`;
    this.temporaries += 1;
    const update = opening.word === 'MATREADU' ? 1 : 0;
    this.emit(`int ${status} = jbc_matread(${args}, ${matrix.count}, ${setting}, ${update});`);
    this.record_read_arms(opening, status);
    return;
  }
  const keep_lock = opening.word === 'MATWRITEU' ? 1 : 0;
  const call = `jbc_matwrite(${args}, ${setting}, ${keep_lock}, ${c_string(target.word)}, ${this.location(opening)})`;
  if (this.word === 'ON') {
    this.advance();
    this.expect('ERROR');
    const status = `matwrite_status_${this.temporaries}`;
    this.temporaries += 1;
    this.emit(`int ${status} = ${call};`);
    this.emit(`if (${status} != 0 && ${status} != 128) {`);
    const before = new Set<string>(this.assigned);
    this.clause(opening);
    intersectionUpdate(this.assigned, before);
    this.emit('}');
  } else if (String(setting) === 'NULL') {
    this.emit(`if (${call}) ${this.file_failed(opening)}`);
  } else {
    this.emit(`${call};`);
  }
};

Compiler.prototype.file_key = function (this: Compiler, opening: Token | null = null): [Expr, Expr] {
  const start = this.current;
  const key = this.expression();
  if (this.word === ',') {
    if (
      opening !== null &&
      opening !== undefined &&
      TAFC_FILE_VARIABLE_STATEMENTS.has(opening.word) &&
      !(
        start.kind === 'name' &&
        (pyEquals(this.previous, start) || (this.matrices.has(start.word) && this.previous!.word === ')'))
      )
    ) {
      this.tafc_rejects(`a file after ${opening.word} that is not a variable`, start);
    }
    this.handle_name(start);
    this.advance();
    return [key, this.expression()];
  }
  this.handle_name();
  return ['jbc_default_file.value', key];
};

Compiler.prototype.field_file_key = function (this: Compiler): [Expr, Expr, Expr] {
  const start = this.current;
  let key: Expr = this.expression();
  const previous = this.previous;
  this.expect(',');
  let field: Expr = this.expression();
  let handle: Expr = 'jbc_default_file.value';
  this.handle_name();
  if (this.word === ',') {
    this.advance();
    this.file_handle_name =
      pyEquals(previous, start) && start.kind === 'name' ? c_string(start.word) : c_string('(UNKNOWN)');
    [handle, key, field] = [key, field, this.expression()];
  }
  return [handle, key, field];
};

Compiler.prototype.read_record_statement = function (this: Compiler): void {
  const opening = this.current;
  this.advance();
  const [target, out] = this.record_read_destination();
  this.expect('FROM');
  const [handle, key] = this.file_key(opening);
  const setting = this.file_setting();
  // READL takes a shared lock; within one process it holds the record
  // as READU does (TAFC PB201214, tests/tafc/shared-locks.b).
  const update = opening.word === 'READU' || opening.word === 'READXMLU' || opening.word === 'READL';
  if (update && this.word === 'WAIT') {
    this.error('READU WAIT requires a backend with timed locks');
  }
  const status = `read_status_${this.temporaries}`;
  this.temporaries += 1;
  if (opening.word === 'READXML' || opening.word === 'READXMLU') {
    // The transform uses the file's DICT @READXML style sheet.
    const reason = c_string(`${opening.word} requires an XML backend`);
    this.emit(
      `int ${status} = jbc_readxml(${handle}, ${key}, &${out}, ${setting}, ` +
        `${reason}, ${this.location(opening)});`,
    );
    if (target !== null) {
      this.assigned.add(target);
    }
    this.record_read_arms(opening, status);
    return;
  }
  const fn = opening.word === 'READL' ? 'jbc_readl' : update ? 'jbc_readu' : 'jbc_read_record';
  this.emit(`int ${status} = ${fn}(${handle}, ${key}, &${out}, ${setting});`);
  if (target !== null) {
    this.assigned.add(target);
  }
  this.record_read_arms(opening, status);
};

Compiler.prototype.record_read_arms = function (
  this: Compiler,
  opening: Token,
  status: string,
  setting: Expr = 'NULL',
): void {
  const before = new Set<string>(this.assigned);
  const branches: Set<string>[] = [];
  if (this.word === 'ON') {
    this.advance();
    this.expect('ERROR');
    this.emit(`if (${status} > 128) {`);
    this.clause(opening, new Set(['LOCKED', 'THEN', 'ELSE', '\n']));
    branches.push(this.assigned);
    this.assigned = new Set<string>(before);
    this.emit('} else {');
    this.depth += 1;
  } else if (opening.word === 'OSREAD') {
    this.emit(`if (${status} > 128) jbc_numeric_error(${this.location(opening)}, "OSREAD failed");`);
  } else if (RECORD_READS.has(opening.word) || SEQUENTIAL_CHECKED.has(opening.word)) {
    const args = this.file_failure_arguments(opening);
    this.emit(`if (${status} > 128) jbc_check_file(${args});`);
  }
  const sequential_open = ['OPENSEQ', 'OPENDEV', 'OSOPEN', 'DELETESEQ'].includes(opening.word);
  if (
    sequential_open ||
    ['READU', 'READL', 'READXMLU', 'READVU', 'READVL', 'MATREADU', 'RECORDLOCKU'].includes(opening.word)
  ) {
    if (this.word === 'LOCKED') {
      this.advance();
      this.emit(`if (${status} == JBC_LOCKED) {`);
      this.clause(opening, new Set(['THEN', 'ELSE', '\n']));
      branches.push(this.assigned);
      this.assigned = new Set<string>(before);
      this.emit('} else {');
      this.depth += 1;
    } else if (!sequential_open) {
      // Without LOCKED the statement waits for another process.
      // The call was emitted before the arms were seen, so the
      // flag goes around it now, on its line: the jump sites
      // count the lines of the body.
      const declaration = `int ${status} = `;
      for (let at = this.body.length - 1; at > -1; at--) {
        if (lstrip(this.body[at]!).startsWith(declaration)) {
          this.body[at] = `jbc_lock_waits = 1; ${lstrip(this.body[at]!)} ` + 'jbc_lock_waits = 0;';
          break;
        }
      }
      this.emit(
        `if (${status} == JBC_LOCKED) jbc_numeric_error(${this.location(opening)}, ` +
          `"${opening.word} cannot wait for a simulated foreign lock");`,
      );
    }
  }
  if (opening.word === 'RECORDLOCKU' && !this.tafc_arm('RECORDLOCKU')) {
    if (String(setting) === 'NULL') {
      this.emit(`if (${status}) ${this.file_failed(opening)}`);
    }
  } else if (
    ['WEOFSEQ', 'FLUSH', 'NOBUF'].includes(opening.word) &&
    this.word !== 'THEN' &&
    this.word !== 'ELSE'
  ) {
    if (String(setting) === 'NULL') {
      this.emit(`if (${status}) ${this.file_failed(opening)}`);
    }
  } else {
    this.conditional_arms(opening, `!${status}`);
  }
  for (const branch of [...branches].reverse()) {
    this.depth -= 1;
    this.emit('}');
    intersectionUpdate(this.assigned, branch);
  }
};

Compiler.prototype.select_list = function (
  this: Compiler,
  keyword: string,
  { quoted_number = false }: { quoted_number?: boolean } = {},
): string {
  if (this.word !== keyword) {
    return '&jbc_select_lists[0]';
  }
  this.advance();
  return this.list_operand(keyword === 'TO', undefined, { quoted_number: quoted_number });
};

Compiler.prototype.list_operand = function (
  this: Compiler,
  assigning = false,
  maximum = 10,
  { quoted_number = false }: { quoted_number?: boolean } = {},
): string {
  const quoted = quoted_number && this.current.kind === 'string';
  if (this.current.kind === 'number' || quoted) {
    const text = quoted ? slice(this.word, 1, -1) : this.word;
    const stripped = lstrip(text, '0');
    const number = truthy(stripped) ? stripped : '0';
    if (!truthy(text) || !isascii(number) || !isdigit(number)) {
      this.error(`select list number must be between 0 and ${maximum}`);
    }
    if (assigning && (number.length > 2 || pyInt(number) > maximum)) {
      // TAFC PB201214 compiles a list number past 10 and, at
      // runtime, warns that it cannot change a constant and goes
      // on (AMEND_CONSTANT): the list goes nowhere.
      this.advance();
      return '&jbc_constant_list';
    }
    if (number.length > 2 || pyInt(number) > maximum) {
      this.error(`select list number must be between 0 and ${maximum}`);
    }
    this.advance();
    return `&jbc_select_lists[${number}]`;
  }
  const target = this.identifier();
  const slot = this.variable_slot(target);
  if (assigning) {
    this.assigned.add(target.word);
  }
  return '&' + slot;
};

Compiler.prototype.clearselect_statement = function (this: Compiler): void {
  const opening = this.current;
  this.advance();
  let slot = '&jbc_select_lists[0]';
  if (this.word === 'ALL' && (OUTPUT_END.has(this.following!.word) || this.following!.word === '')) {
    // CLEARSELECT ALL clears every numbered list (TAFC PB201214,
    // tests/tafc/select-lists.b).
    this.advance();
    this.emit('jbc_clearselect_all();');
    return;
  }
  if (truthy(this.word) && !OUTPUT_END.has(this.word)) {
    slot = this.list_operand(false, 11);
  }
  this.emit(`jbc_clearselect(${slot}, ${this.location(opening)});`);
};

Compiler.prototype.saved_list_statement = function (this: Compiler): void {
  const opening = this.current;
  this.host_only(opening);
  this.advance();
  this.uses_saved_lists = true;
  if (opening.word === 'DELETELIST') {
    this.emit(`jbc_deletelist(${this.expression()}, ${this.location(opening)});`);
    return;
  }
  if (opening.word === 'GETLIST') {
    const name = this.temporary(this.expression());
    const dest = this.select_list('TO');
    const setting = this.file_setting();
    this.conditional_arms(opening, `jbc_readlist(${name}, ${dest}, ${setting})`);
    return;
  }
  if (opening.word === 'WRITELIST') {
    const value = this.temporary(this.expression());
    if (this.word !== 'ON' && this.word !== 'TO') {
      this.error('expected ON or TO after WRITELIST value');
    }
    this.advance();
    const name = this.expression();
    const setting = this.file_setting();
    this.file_error_arm(opening, `jbc_writelist(${value}, ${name}, ${setting})`, setting);
    return;
  }
  const target = this.identifier();
  const slot = this.variable_slot(target);
  let name: Expr = '""';
  if (this.word === 'FROM') {
    this.advance();
    if ((this.word as string) === '0' && ['THEN', 'ELSE', 'SETTING'].includes(this.following!.word)) {
      this.advance();
    } else {
      name = this.expression();
    }
  }
  const setting = this.file_setting();
  this.assigned.add(target.word);
  this.conditional_arms(opening, `jbc_readlist_from(${name}, &${slot}, ${setting})`);
};

Compiler.prototype.select_statement = function (this: Compiler): void {
  const opening = this.current;
  this.advance();
  let source: Expr = 'NULL';
  const sorted_selection = opening.word.startsWith('SS');
  if (!OUTPUT_END.has(this.word) && !['', 'TO', 'SETTING'].includes(this.word)) {
    if (this.word !== 'ON' || this.following!.word !== 'ERROR') {
      // jbccom's SELECT takes a variable (ident_options), not an
      // expression: SELECT '10' TO L is a syntax error in TAFC.
      if (!this.tafj_syntax && this.current.kind !== 'name') {
        this.error(`${opening.word} takes a variable, not '${this.word}'`);
      }
      source = this.expression();
    }
  }
  const dest = this.select_list('TO');
  const setting = this.file_setting();
  if (sorted_selection) {
    this.file_error_arm(opening, `jbc_sselect(${source}, ${dest}, ${setting})`, setting);
    return;
  }
  const call = `jbc_select(${source}, ${dest}, ${setting})`;
  if (this.word === 'ON') {
    // TAFC PB201214 takes ON ERROR after SELECT too.
    this.file_error_arm(opening, call, setting);
  } else if (String(setting) === 'NULL') {
    this.emit(
      `if (!${call}) jbc_numeric_error(${this.location(opening)}, "SELECT requires an open default file");`,
    );
  } else {
    this.emit(`${call};`);
  }
};

Compiler.prototype.readnext_call = function (this: Compiler): string {
  const opening = this.current;
  this.advance();
  let key: Token | null = null;
  let out: string;
  if (this.word === '@') {
    this.advance();
    this.expect('ID');
    out = 'jbc_record_id';
  } else {
    key = this.identifier();
    out = this.variable_slot(key);
  }
  let mv = 'NULL';
  if (this.word === ',') {
    this.advance();
    const target = this.identifier();
    mv = '&' + this.variable_slot(target);
    this.assigned.add(target.word);
  }
  const source = this.select_list('FROM');
  const setting = this.file_setting();
  // A Token is a non-empty tuple, so `if key:` is a None test.
  if (key !== null) {
    this.assigned.add(key.word);
  }
  return `jbc_readnext(${source}, &${out}, ${mv}, ${setting}, ${this.location(opening)})`;
};

Compiler.prototype.close_statement = function (this: Compiler): void {
  const opening = this.current;
  this.advance();
  let multiple = false;
  while (true) {
    const target = this.identifier();
    const slot = this.variable_slot(target);
    const call = `jbc_close_file(&${slot})`;
    if (!multiple && this.word === 'ON') {
      this.advance();
      this.expect('ERROR');
      this.emit(`if (!${call}) {`);
      const before = new Set<string>(this.assigned);
      this.clause(opening);
      intersectionUpdate(this.assigned, before);
      this.emit('}');
      return;
    }
    // CLOSE of a variable that holds no file does nothing, as in
    // TAFC PB201214 (tests/tafc/close-not-file.b).
    this.emit(`${call};`);
    if (this.word !== ',') {
      return;
    }
    this.advance();
    multiple = true;
  }
};

Compiler.prototype.status_statement = function (this: Compiler): void {
  const opening = this.current;
  this.advance();
  const target = this.identifier();
  const slot = this.variable_slot(target);
  this.expect('FROM');
  const handle = this.expression();
  const setting = this.file_setting();
  this.assigned.add(target.word);
  this.uses_session = true; // field 30 is the user
  const call = `jbc_file_status(${handle}, &${slot}, ${setting}, ${this.location(opening)})`;
  this.conditional_arms(opening, call);
};

Compiler.prototype.open_statement = function (this: Compiler): void {
  const opening = this.current;
  this.uses_hashed_files = true;
  this.advance();
  let section: Expr = '""';
  let name = this.expression();
  if (this.word === ',') {
    this.advance();
    section = this.temporary(name);
    name = this.expression();
  }
  let slot = 'jbc_default_file';
  let scope = 'NULL';
  if (this.word === 'TO') {
    this.advance();
    const setting_clause =
      (this.word as string) === 'SETTING' &&
      this.following!.kind === 'name' &&
      !['THEN', 'ELSE', 'SETTING', 'ON'].includes(this.following!.word);
    const error_clause = (this.word as string) === 'ON' && this.following!.word === 'ERROR';
    if ((this.word as string) !== 'THEN' && (this.word as string) !== 'ELSE' && !setting_clause && !error_clause) {
      const target = this.identifier();
      slot = this.variable_slot(target);
      this.assigned.add(target.word);
      const matrix = this.matrices.get(target.word);
      if (
        truthy(this.routine) &&
        !this.formals.has(target.word) &&
        !this.common_scalars.has(target.word) &&
        !(truthy(matrix) && matrix!.common_block !== null && matrix!.common_block !== undefined)
      ) {
        this.opens_local_files = true;
        scope = 'frame';
      }
    }
  }
  const setting = this.file_setting();
  const status = `open_status_${this.temporaries}`;
  this.temporaries += 1;
  this.emit(`int ${status} = jbc_open_file(${section}, ${name}, &${slot}, ${scope}, ${setting});`);
  this.record_read_arms(opening, status);
};

Compiler.prototype.write_statement = function (this: Compiler): void {
  const opening = this.current;
  this.advance();
  const op = opening.word;
  const value = this.expression();
  if (this.word !== 'ON' && this.word !== 'TO') {
    this.error(`expected ON or TO after ${op} value`);
  }
  this.advance();
  if (op === 'WRITEV' || op === 'WRITEVU') {
    const [handle, key, field] = this.field_file_key();
    const setting = this.file_setting();
    const keep_lock = op === 'WRITEVU' ? 1 : 0;
    const call =
      `jbc_write_field(${handle}, ${key}, ${field}, ${value}, ${setting}, ` +
      `${keep_lock}, ${this.location(opening)})`;
    this.file_error_arm(opening, call, setting);
    return;
  }
  const [handle, key] = this.file_key(opening);
  const setting = this.file_setting();
  const keep_lock = op === 'WRITEU' ? 1 : 0;
  const call = `jbc_write_record(${handle}, ${key}, ${value}, ${setting}, ${keep_lock})`;
  if (op === 'WRITE' && this.tafc_arm('WRITE')) {
    this.conditional_arms(opening, call);
  } else {
    this.file_error_arm(opening, call, setting);
  }
};

Compiler.prototype.case_statement = function (this: Compiler): void {
  const opening = this.current;
  this.advance();
  this.expect('CASE');
  if (this.word === ';' || this.word === '\n') {
    while (this.word === ';' || this.word === '\n') {
      this.advance();
    }
    if (this.word === 'END') {
      this.advance();
      this.expect('CASE');
      return;
    }
  }
  if (this.word !== 'CASE') {
    this.error('expected CASE clause', opening);
  }
  const before = new Set<string>(this.assigned);
  const before_maybe = new Set<string>(this.maybe_assigned);
  const outcomes: Set<string>[] = [];
  const possible = new Set<string>(before_maybe);
  let exhaustive = false;
  this.emit('do {');
  this.depth += 1;
  while (this.word === 'CASE') {
    this.advance();
    this.assigned = new Set<string>(before);
    this.maybe_assigned = new Set<string>(before_maybe);
    const condition = this.expression();
    if (
      (this.word as string) !== ';' &&
      (this.word as string) !== '\n' &&
      !(
        this.current.kind === 'name' &&
        !RESERVED_WORDS.has(this.word) &&
        ['=', '(', '<'].includes(this.following!.word)
      )
    ) {
      this.tafc_rejects("a statement other than an assignment after a CASE condition without ';'");
    }
    this.emit(`if (jbc_truth(${condition})) {`);
    this.depth += 1;
    update(this.assigned, this.assignment_facts.get(tupleKey(condition, true)) ?? []);
    this.sequence(new Set(['CASE', 'END']), opening);
    if (!exhaustive && String(condition) !== '""' && String(condition) !== '"0"') {
      outcomes.push(this.assigned);
      update(possible, this.assigned);
      update(possible, this.maybe_assigned);
      exhaustive = String(condition) === '"1"';
    }
    this.emit('break;');
    this.depth -= 1;
    this.emit('}');
  }
  this.expect('END');
  this.expect('CASE');
  this.depth -= 1;
  this.emit('} while (0);');
  if (!exhaustive) {
    outcomes.push(before);
  }
  // set.intersection(*outcomes)
  let assigned = new Set(outcomes[0]);
  for (const outcome of outcomes.slice(1)) assigned = intersection(assigned, outcome);
  this.assigned = assigned;
  this.maybe_assigned = intersection(difference(possible, this.assigned), this.names);
};

Compiler.prototype.report_statement = function (this: Compiler): void {
  const opening = this.current;
  this.host_only(opening);
  this.advance();
  this.uses_report = true;
  let unit: Expr = 'NULL';
  if (this.word === 'ON') {
    this.advance();
    unit = this.temporary(this.primary());
  }
  const location = this.location(opening);
  if (opening.word === 'PAGE') {
    const number = !truthy(this.word) || OUTPUT_END.has(this.word) ? 'NULL' : this.expression();
    this.emit(`jbc_page(${unit}, ${number}, ${location});`);
  } else if (opening.word === 'FOOTING') {
    this.emit(`jbc_footing(${unit}, ${this.expression()}, ${location});`);
  } else {
    const heading = this.expression();
    this.emit(`jbc_heading(${unit}, ${heading}, ${opening.word === 'HEADINGN' ? 1 : 0}, ${location});`);
  }
};

Compiler.prototype.printer_statement = function (this: Compiler): void {
  const opening = this.current;
  this.host_only(opening);
  this.advance();
  const mode = this.word;
  this.advance();
  let unit: Expr = 'NULL';
  if (this.word === 'ON') {
    this.advance();
    unit = this.primary();
  }
  this.uses_report = true;
  this.emit(`jbc_printer(JBC_PRINTER_${mode}, ${unit}, ${this.location(opening)});`);
};

Compiler.prototype.print_statement = function (this: Compiler): void {
  const opening = this.current;
  const location = this.location(opening);
  const omitted_before = this.omitted_concatenations;
  this.advance();
  let destination = opening.word === 'PRINT' ? 'jbc_print_channel' : 'JBC_SCREEN';
  if (opening.word === 'PRINT' && this.word === 'ON') {
    this.host_only(opening, 'PRINT ON');
    this.uses_report = true;
    this.advance();
    let unit: Expr = this.primary();
    while ((this.word as string) === '+' || (this.word as string) === '-') {
      const op = this.current;
      this.advance();
      unit = this.arithmetic(op, unit, this.primary(), op.word);
    }
    destination = `jbc_report_channel(${unit}, ${location})`;
  }
  if (opening.word === 'PRINT') {
    const channel = `channel_${this.temporaries}`;
    this.temporaries += 1;
    this.emit(`int ${channel} = ${destination};`);
    if (this.word === ':') {
      this.emit(`(void)${channel};`);
    }
    destination = channel;
  }
  while (truthy(this.word) && !OUTPUT_END.has(this.word)) {
    if (this.word !== ':' && this.word !== ',') {
      // expression(minimum=1, colon_stops=OUTPUT_END)
      const value = this.expression(1, OUTPUT_END);
      this.emit(`jbc_output(${destination}, ${value}, ${location});`);
    }
    if (CONCATENATION.has(this.word)) {
      this.advance();
      return;
    }
    if (this.word !== ',') {
      break;
    }
    this.emit(`jbc_output(${destination}, "\\t", ${location});`);
    this.advance();
  }
  if (this.omitted_concatenations === omitted_before) {
    this.emit(`jbc_output(${destination}, "\\n", ${location});`);
  }
};

Compiler.prototype.begin_loop = function (this: Compiler): void {
  this.loops += 1;
  this.loop_stack.push(this.loops);
  this.emit('for (;;) {');
  this.depth += 1;
};

Compiler.prototype.end_loop_body = function (this: Compiler): void {
  const loop = at(this.loop_stack, -1);
  if (this.continued_loops.has(loop)) {
    this.emit(`continue_${loop}: ;`);
  }
};

Compiler.prototype.continue_statement = function (this: Compiler): void {
  const token = this.current;
  this.advance();
  if (truthy(this.loop_stack)) {
    const loop = at(this.loop_stack, -1);
    this.continued_loops.add(loop);
    this.emit(`goto continue_${loop};`);
  } else {
    printStderr(`${token.path}:${token.line}:${token.column}: warning: CONTINUE outside a loop ignored`);
  }
};

Compiler.prototype.exit_statement = function (this: Compiler): void {
  const token = this.current;
  this.advance();
  if (this.word === '(') {
    this.advance();
    const status = this.expression();
    this.expect(')');
    this.emit(`jbc_exit(${status}, ${this.location(token)});`);
  } else if (truthy(this.loop_stack)) {
    const loop = at(this.loop_stack, -1);
    if (this.loop_exit_assignments.has(loop)) {
      intersectionUpdate(this.loop_exit_assignments.get(loop)!, this.assigned);
    } else {
      this.loop_exit_assignments.set(loop, new Set<string>(this.assigned));
    }
    this.emit(`goto exit_loop_${loop};`);
  } else {
    printStderr(`${token.path}:${token.line}:${token.column}: warning: ${token.word} outside a loop ignored`);
  }
};

Compiler.prototype.clear_statement = function (this: Compiler): void {
  this.advance();
  if (this.clear_assignments === null || this.clear_assignments === undefined) {
    // Locals first mentioned after CLEAR also get a slot at routine entry.
    this.clear_assignments = new Set(this.names.keys());
    for (const token of this.tokens) {
      if (token.kind === 'name' && token.word !== 'IF') this.clear_assignments.add(token.word);
    }
  }
  update(this.assigned, this.clear_assignments);
  this.emit(`clear_locals_${this.unit}(frame);`);
};

Compiler.prototype.termination_statement = function (
  this: Compiler,
  stops: ReadonlySet<string> | readonly string[],
): void {
  const aborting = this.word === 'ABORT' ? 1 : 0;
  this.advance();
  if (!truthy(this.word) || OUTPUT_END.has(this.word) || contains(stops, this.word)) {
    this.emit(`jbc_stop(${aborting}, NULL, 0);`);
    return;
  }
  const args = [this.temporary(this.expression())];
  while (this.word === ',') {
    this.advance();
    args.push(this.temporary(this.expression()));
  }
  this.emit(`jbc_stop(${aborting}, (const char *[]){${args.join(', ')}}, ${args.length});`);
};

Compiler.prototype.end_loop = function (this: Compiler): Set<string> | null {
  this.emit('jbc_collect(entry_mark, live);');
  this.depth -= 1;
  this.emit('}');
  const loop = this.loop_stack.pop()!;
  const exit_assigned = this.loop_exit_assignments.get(loop) ?? null;
  this.loop_exit_assignments.delete(loop);
  if (exit_assigned !== null) {
    this.emit(`exit_loop_${loop}: ;`);
  }
  this.emit('jbc_collect(entry_mark, live);');
  return exit_assigned;
};

Compiler.prototype.guard = function (this: Compiler): Set<string> {
  const until = this.word === 'UNTIL';
  this.advance();
  const condition = this.expression();
  this.emit(`if (${until ? '' : '!'}jbc_truth(${condition})) break;`);
  const exit_assigned = union(this.assigned, this.assignment_facts.get(tupleKey(condition, until)) ?? []);
  update(this.assigned, this.assignment_facts.get(tupleKey(condition, !until)) ?? []);
  return exit_assigned;
};

Compiler.prototype.for_statement = function (this: Compiler): void {
  const opening = this.current;
  this.advance();
  const counter = this.current;
  if (counter.kind !== 'name') {
    this.error('expected FOR variable');
  }
  this.advance();
  this.expect('=');
  const initial = this.expression();
  const symbol = this.variable(counter.word);
  // Under prime, TAFC PB201214 assigns each value only once it passes
  // the bounds check: a loop that does not run leaves the variable
  // alone, and the variable ends at its last value, not one step past
  // it (tests/tafc/for-step.b). jbase assigns first and checks after.
  const candidate = `for_next_${this.loops + 1}`;
  this.for_candidates.push(candidate);
  this.emit(
    `${candidate} = jbc_for_start(${initial}); ` +
      `if (!jbc_emulation_prime) jbc_assign_value(&${symbol}, ${candidate});`,
  );
  const was_assigned = this.assigned.has(counter.word);
  this.assigned.add(counter.word);
  this.expect('TO');
  this.begin_loop();
  this.for_assignments.push(new ForAssignments(new Set(), []));
  const limit = this.expression();
  this.for_stack.push(this.loops);
  let step = '"1"';
  let step_tokens: Token[] | null = null;
  if (this.word === 'STEP') {
    this.advance();
    // Capture even a plain variable before the loop body can change it.
    step = `step_${this.loops}`;
    this.saved_steps.set(this.loops, step);
    let expression: Expr;
    [expression, step_tokens] = this.recorded_expression();
    this.emit(`${step} = ${expression};`);
  }
  const location = this.location(opening);
  this.emit(
    `if (!jbc_for_test(jbc_emulation_prime ? ${candidate} : ${symbol}.value, ` +
      `${limit}, ${step}, ${location})) break;`,
  );
  this.emit(`if (jbc_emulation_prime) jbc_assign_value(&${symbol}, ${candidate});`);
  const before = new Set<string>(this.assigned); // The bounds check can exit before the guard.
  if (this.word === 'WHILE' || this.word === 'UNTIL') {
    this.guard();
  }
  if (this.word !== ';' && this.word !== '\n') {
    this.error('expected statement separator after FOR');
  }
  this.guarded_body(opening, 'NEXT');
  const terminator = this.current;
  this.advance();
  if (this.current.kind === 'name' && !OUTPUT_END.has(this.word)) {
    if (this.word !== counter.word) {
      const name = this.current;
      const message =
        `${name.path}:${name.line}:${name.column}: warning: NEXT ${name.word} ` + `closes FOR ${counter.word}`;
      if (this.next_warning === null || this.next_warning === undefined) {
        printStderr(message);
      } else {
        this.next_warning(message);
      }
    }
    this.advance();
  }
  this.end_loop_body();
  if (this.saved_steps.has(at(this.for_stack, -1))) {
    this.emit(
      `if (!${step}) jbc_numeric_error(${this.location(terminator)}, ` +
        '"NEXT requires the STEP expression from the FOR header");',
    );
  }
  if (step_tokens !== null) {
    // NEXT adds the STEP as it is now: TAFC PB201214 reads it again,
    // as it reads the TO limit on each pass (tests/tafc/for-step.b).
    this.emit(`${step} = ${this.replayed_expression(step_tokens)};`);
  }
  const value = this.checked_read(symbol, counter);
  const increment = this.arithmetic(opening, value, step, '+');
  this.emit(
    `${candidate} = ${increment}; ` + `if (!jbc_emulation_prime) jbc_assign_value(&${symbol}, ${candidate});`,
  );
  this.for_stack.pop();
  this.end_loop();
  // A plain assignment in the loop can supply a read on a later iteration.
  const assignments = this.for_assignments.pop()!;
  if (truthy(this.for_assignments)) {
    update(at(this.for_assignments, -1).initializers, assignments.initializers);
  }
  for (const [message, token, warn] of assignments.reads) {
    if (!assignments.initializers.has(token.word)) {
      this.assignment_error(message, token, { warn: warn });
    }
  }
  // The first bounds check can skip the body, so check its new scalars on read.
  update(this.maybe_assigned, intersection(difference(this.assigned, before), this.names));
  this.assigned = before;
  if (!was_assigned) {
    // Under prime a loop that does not run leaves it unassigned.
    this.assigned.delete(counter.word);
    this.maybe_assigned.add(counter.word);
  }
};

Compiler.prototype.guarded_body = function (this: Compiler, opening: Token, terminator: string): Set<string> | null {
  let exits: Set<string> | null = null;
  while (true) {
    this.sequence(new Set(['WHILE', 'UNTIL', terminator]), opening);
    if (this.word === terminator) {
      return exits;
    }
    const exit_assigned = this.guard();
    exits = exits === null ? exit_assigned : intersection(exits, exit_assigned);
    if (this.word === 'DO') {
      this.advance();
    }
  }
};

Compiler.prototype.loop_statement = function (this: Compiler): void {
  const opening = this.current;
  this.advance();
  this.begin_loop();
  let exits = this.guarded_body(opening, 'REPEAT');
  this.advance();
  this.end_loop_body();
  const bare_exits = this.end_loop();
  if (bare_exits !== null) {
    exits = exits === null ? bare_exits : intersection(exits, bare_exits);
  }
  if (exits !== null) {
    // A later iteration can exit before revisiting an assignment.
    update(this.maybe_assigned, intersection(difference(this.assigned, exits), this.names));
    this.assigned = exits;
  }
};

Compiler.prototype.identifier = function (this: Compiler): Token {
  const token = this.current;
  if (token.kind !== 'name') {
    this.error('expected a name');
  }
  this.advance();
  return token;
};

Compiler.prototype.value_argument = function (this: Compiler, expression: Expr): string {
  // Capture the expression before a later argument can change its value.
  const value = this.temporary(expression);
  return `&(jbc_variable){${value}, 0, 0}`;
};

Compiler.prototype.scalar_argument = function (this: Compiler): [string, string | null] {
  if (this.uses_matrix(this.word, this.following!.word)) {
    const target = this.identifier();
    const slot = this.matrix_slot(target);
    if (this.word === ',' || this.word === ')') {
      return ['&' + slot, null];
    }
    const value = this.variable_expression(target, slot);
    return [this.value_argument(this.expression_tail(value)), null];
  }
  if (
    this.current.kind === 'name' &&
    [',', ')'].includes(this.following!.word) &&
    !truthy(this.component_constant(this.word))
  ) {
    const name = this.identifier().word;
    return ['&' + this.variable(name), name];
  }
  return [this.value_argument(this.expression()), null];
};

Compiler.prototype.ioctl_expression = function (this: Compiler): string {
  const opening = this.identifier();
  this.expect('(');
  let handle: string;
  if (this.current.kind === 'name' && this.following!.word === ',' && !this.matrices.has(this.word)) {
    const slot = this.variable(this.identifier().word);
    handle = this.temporary(`${slot}.value`);
  } else {
    handle = this.temporary(this.expression());
  }
  this.expect(',');
  const command = this.temporary(this.expression());
  this.expect(',');
  const [output, name] = this.scalar_argument();
  this.expect(')');
  this.record_api_call(opening, 3);
  const value = this.temporary(`jbc_ioctl(${handle}, ${command}, ${output}, ${this.location(opening)})`);
  if (name !== null) {
    this.assignment_facts.set(tupleKey(value, true), new Set([name]));
  }
  return value;
};

Compiler.prototype.subroutine_exists_call = function (this: Compiler): string {
  const opening = this.current;
  this.advance();
  const fn = this.current;
  this.expect('JBASESubroutineExist');
  this.expect('(');
  const name = this.expression();
  this.expect(',');
  const [info, target] = this.scalar_argument();
  this.expect(')');
  // record_api_call(opening, 2, form=function.word)
  this.record_api_call(opening, 2, 'expression', fn.word);
  this.record_api_call(fn, 2);
  if (target !== null) {
    this.assigned.add(target);
  }
  this.uses_subroutine_exists = true;
  return `jbc_subroutine_exists(${name}, ${info})`;
};

Compiler.prototype.function_call = function (this: Compiler): string | null {
  const target = this.identifier();
  const [args, kinds] = this.call_arguments();
  // self.functions[target.word]: a KeyError if missing.
  if (!this.functions.has(target.word)) {
    throw new PyError('KeyError', repr(target.word));
  }
  const declared = this.functions.get(target.word)!;
  if (
    truthy(declared) &&
    (declared.some((kind: unknown) => truthy(kind)) || kinds.some((kind: unknown) => truthy(kind))) &&
    !compatible_call_kinds(kinds, declared)
  ) {
    this.error(`arguments disagree with DEFFUN for '${target.word}'`, target);
  }
  return this.emit_direct_call(target, args, kinds, { is_function: true });
};

Compiler.prototype.emit_direct_call = function (
  this: Compiler,
  target: Token,
  args: string[],
  kinds: CallKinds,
  { is_function = false }: { is_function?: boolean } = {},
): string | null {
  this.calls.push([target, kinds, is_function]);
  const symbol = this.call_symbol(target.word, kinds);
  const direct = direct_arguments(symbol, args, kinds);
  let result: string | null = null;
  if (is_function) {
    result = this.temporary('NULL');
    direct.unshift('&' + result);
  }
  this.emit(`${symbol}(${direct.join(', ')});`);
  return result;
};

Compiler.prototype.component_call_member = function (this: Compiler, word: string): ComponentMember | null {
  if (!truthy(this.component_members)) {
    return null;
  }
  let member: ComponentMember | null = this.component_members.get(casefold(word)) ?? null;
  if (member === null && count(word, '.') >= 3) {
    // A standard operation on a table the export does not declare,
    // with a known component: see read_component_members. Generated
    // names are mixed case (PptSodeodjoblist.Read); an upper-case
    // routine name such as EB.CONVERSION.LOG.WRITE never matches.
    const [component, table, operation] = rsplit(word, '.', 2) as [string, string, string];
    if (table !== upper(table) && operation !== upper(operation)) {
      member = this.component_members.get(`${casefold(component)}.*.${casefold(operation)}`) ?? null;
    }
    if (member !== null) {
      this.undeclared_tables.add(rsplit(word, '.', 1)[0]!);
    }
  }
  if (member === null && count(word, '.') >= 2) {
    // A get/set/clear accessor of a property the export does not
    // declare, on a catalogued component (one with table entries),
    // as in R19 LC.Foundation.getFDrawings(): accept its arguments
    // as given and report it.
    const [component, accessor] = rsplit(word, '.', 1) as [string, string];
    // re.match(r'(get|set|clear)(?=[A-Z])', accessor)
    const prefix = /^(get|set|clear)(?=[A-Z])/.exec(accessor);
    const owner = casefold(component);
    if (
      prefix !== null &&
      this.component_members.has(`${owner}.*.read`) &&
      !this.component_members.has(`${owner}.!${casefold(accessor)}`)
    ) {
      member = ['public', prefix[1] === 'get' ? 'function' : 'subroutine', null, owner];
      this.undeclared_accessors.add(word);
    }
  }
  return truthy(member) && member[1] !== 'constant' ? member : null;
};

Compiler.prototype.component_constant = function (this: Compiler, word: string): ComponentMember | null {
  const member = truthy(this.component_members) ? (this.component_members.get(casefold(word)) ?? null) : null;
  return truthy(member) && member![1] === 'constant' ? member : null;
};

Compiler.prototype.check_component_access = function (
  this: Compiler,
  target: Token,
  access: string,
  owner: string | null,
): void {
  if (
    access === 'public' ||
    owner === this.package ||
    (access === 'module' && owner!.split('.')[0] === this.package!.split('.')[0])
  ) {
    return;
  }
  const message = `component member '${target.word}' has ${access} access`;
  if (truthy(this.relax_access)) {
    // Corpus testing only (--t24-relax-access).
    this.warnings.push(`${target.path}:${target.line}:${target.column}: warning: ` + `${message}; allowed for testing`);
    return;
  }
  this.error(message, target);
};

/** UTF.method(...): a call into the T24 unit-test framework that
 * .tut files drive (TUT.md). */
Compiler.prototype.is_utf_call = function (this: Compiler, word: string): boolean {
  return (
    word.startsWith('UTF.') &&
    word.length > 4 &&
    this.following!.word === '(' &&
    !truthy(this.uses_matrix(word, '('))
  );
};

/** Each argument is passed by reference when it is a variable, as
 * UTF.addParam(X) needs: the test reads X back after UTF.runTest(). */
Compiler.prototype.utf_call = function (
  this: Compiler,
  { statement = false }: { statement?: boolean } = {},
): string {
  const target = this.identifier();
  this.uses_utf = true;
  const args = this.utf_arguments();
  const vector = truthy(args) ? `(jbc_utf_argument[]){${args.join(', ')}}` : 'NULL';
  const call = `jbc_utf(${c_string(slice(target.word, 4))}, ${args.length}, ${vector}, ` + `${this.location(target)})`;
  return statement ? call : this.temporary(call);
};

/** UTF arguments: a scalar by reference, or a whole matrix, written
 * MAT X or, as the tests often do, just X when X is dimensioned. */
Compiler.prototype.utf_arguments = function (this: Compiler): string[] {
  const args: string[] = [];
  this.expect('(');
  while (this.word !== ')') {
    if (
      this.word === 'MAT' ||
      (this.current.kind === 'name' && this.matrices.has(this.word) && [',', ')'].includes(this.following!.word))
    ) {
      if (this.word === 'MAT') {
        this.advance();
      }
      const matrix = this.checked_matrix(this.matrix_name());
      args.push(`{NULL, ${matrix.argument()}, 0}`);
    } else {
      const [argument, name] = this.scalar_argument();
      if (name !== null) {
        this.assigned.add(name);
      }
      // An expression's temporary lives only for this statement,
      // so the runtime copies it before keeping it.
      const by_value = argument.startsWith('&(jbc_variable)') ? 1 : 0;
      args.push(`{${argument}, {0}, ${by_value}}`);
    }
    if (this.word !== ',') {
      break;
    }
    this.advance();
  }
  this.expect(')');
  return args;
};

Compiler.prototype.component_call = function (
  this: Compiler,
  target: Token,
  { expression = false }: { expression?: boolean } = {},
): string | null {
  // A TypeError in Python if the member is None.
  const [access, kind, signature0, owner] = this.component_call_member(target.word)!;
  let signature = signature0;
  const table = rsplit(target.word, '.', 1)[0]!;
  if (this.undeclared_tables.has(table) && !this.warned_tables.has(table)) {
    this.warned_tables.add(table);
    this.warnings.push(
      `${target.path}:${target.line}:${target.column}: warning: table ` +
        `'${table}' is not declared by its component; ` +
        'using the standard table operations',
    );
  }
  this.check_component_access(target, access, owner);
  const is_function = kind === 'function';
  let stub_result = false;
  if (expression && !is_function) {
    if (!truthy(this.stub_void_results)) {
      this.error(`component method '${target.word}' has no return value`, target);
    }
    // Corpus testing only: R19 uses a few methods without a result
    // as values, as in AF = EB.SystemTables.setAf(X). Call the method
    // and use 0, and report it.
    stub_result = true;
    this.warnings.push(
      `${target.path}:${target.line}:${target.column}: warning: ` +
        `component method '${target.word}' has no return value; ` +
        'using 0 for testing',
    );
  }
  const [args, kinds] = this.call_arguments();
  if (signature === null || signature === undefined) {
    // An undeclared accessor, or a member stubbed for corpus testing
    // (--t24-stub-members): accept the arguments as given and report.
    signature = kinds.map((kind: unknown) => truthy(kind));
    const detail = this.undeclared_accessors.has(target.word)
      ? 'is not declared by its component; accepting its arguments'
      : 'is stubbed for testing';
    this.warnings.push(
      `${target.path}:${target.line}:${target.column}: warning: ` + `component member '${target.word}' ${detail}`,
    );
  }
  // R19 passes a placeholder scalar for a matrix parameter it does not
  // use, as in ST.CompanyCreation.EbReadParameter(file, lock, DIM.REC,
  // R.REC, ...) where the caller reads only the dynamic record. The
  // scalar is passed as an empty matrix, like '', and keeps its value.
  const placeholders: CallKinds = kinds.map((actual: boolean | null, i: number): boolean | null =>
    actual === false && i < signature.length && truthy(signature[i]) ? null : actual,
  );
  if (!compatible_call_kinds(placeholders, signature)) {
    this.error(`arguments disagree with component declaration for '${target.word}'`, target);
  }
  for (let i = 0; i < Math.min(placeholders.length, signature.length); i++) {
    const actual = placeholders[i];
    const matrix = signature[i];
    if (actual === null && truthy(matrix)) {
      args[i] = '((jbc_matrix){0})';
    }
  }
  const result = this.emit_direct_call(target.replace({ word: casefold(target.word) }), args, signature, {
    is_function: is_function,
  });
  return stub_result ? '"0"' : result;
};
