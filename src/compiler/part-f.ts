// Compiler methods `statement` … `render` (compiler.py lines 5884–7115).

import { Compiler } from './core.ts';
import { Token, printStderr } from '../core.ts';
import { at, isdigit, lstrip, pyEquals, pyInt, slice, sliceList, sorted, times, truthy } from '../py.ts';
import {
  ASSIGNMENTS,
  ASSIGNMENT_PREFIXES,
  CONCATENATION,
  DEFAULT_PRECISION,
  EXPRESSION_WRITES,
  LOOP_BOUNDARIES,
  OUTPUT_END,
  RECORD_VARIABLES,
  SELECT_WORDS,
  SESSION_VARIABLES,
  STEP_OPERATORS,
} from '../tables.ts';
import { is_label } from '../lexer.ts';
import { c_string } from '../text.ts';
import { ForAssignments, Matrix, matrix_declarations } from '../matrix.ts';
import { routine_parameters, routine_signature, routine_symbol } from '../render.ts';

declare module './core.ts' {
  interface Compiler {
    statement(stops: Set<string>): void;
    statement_boundary_is_target(): boolean;
    sequence(stops: Set<string>, opening?: Token | null): void;
    parameter(): [Token, boolean];
    parse(tokens: Token[]): void;
    reset_skipped_steps(target: string, active_fors: readonly number[]): string;
    signature(): string;
    render(
      memory_files?: Iterable<string>,
      memory_dicts?: Iterable<string>,
      memory_locks?: Iterable<readonly [string, string]>,
    ): string;
  }
}

Compiler.prototype.statement = function (this: Compiler, stops: Set<string>): void {
  if (this.current.kind === 'program_header') {
    this.advance();
  } else if (this.word === 'PROGRAM' && [';', '\n', ''].includes(this.following!.word)) {
    this.error('expected a program name', this.following!);
  } else if (this.word === 'MAT') {
    this.matrix_assignment();
  } else if (this.word === 'MATPARSE') {
    this.matparse_statement();
  } else if (
    ['MATREAD', 'MATREADU', 'MATWRITE', 'MATWRITEU'].includes(this.word) &&
    !this.matrices.has(this.word) &&
    !ASSIGNMENT_PREFIXES.has(this.following!.word)
  ) {
    this.matrix_file_statement();
  } else if (this.word === 'MATBUILD') {
    this.matbuild_statement();
  } else if (
    this.word === 'CONVERT' ||
    (['CHANGE', 'EREPLACE', 'SWAP'].includes(this.word) &&
      !this.matrices.has(this.word) &&
      !ASSIGNMENT_PREFIXES.has(this.following!.word))
  ) {
    this.change_or_convert_statement();
  } else if (this.word === 'INS') {
    this.ins_statement();
  } else if (this.word === 'DEL') {
    this.del_statement();
  } else if (this.word === 'REMOVE') {
    this.remove_statement();
  } else if (
    ['FIND', 'FINDSTR'].includes(this.word) &&
    !this.matrices.has(this.word) &&
    !ASSIGNMENT_PREFIXES.has(this.following!.word)
  ) {
    this.find_statement();
  } else if (this.word === 'LOCATE') {
    this.locate_statement();
  } else if (this.word === 'NULL') {
    this.advance();
  } else if (this.word === 'PRECISION') {
    const token = this.current;
    this.advance();
    this.sets_precision = true;
    if (
      this.default_precision == null &&
      this.current.kind === 'number' &&
      isdigit(this.word) &&
      this.following != null &&
      ['\n', ';', ''].includes(this.following.word)
    ) {
      this.default_precision = pyInt(this.word);
      this.advance();
    } else {
      this.emit(`jbc_set_precision(${this.expression()}, ${this.location(token)});`);
    }
  } else if (this.word === 'DEFFUN') {
    this.advance();
    // `function` in the Python; a reserved word in TypeScript.
    const function_ = this.identifier();
    const kinds: boolean[] = [];
    this.expect('(');
    if ((this.word as string) !== ')') {
      kinds.push(this.parameter()[1]);
      while ((this.word as string) === ',') {
        this.advance();
        kinds.push(this.parameter()[1]);
      }
    }
    this.functions.set(function_.word, [...kinds]);
    this.expect(')');
  } else if (this.word === 'DEFC') {
    this.c_function_declaration();
  } else if (['DIM', 'DIMENSION', 'COM', 'COMMON'].includes(this.word)) {
    this.declaration();
  } else if (
    ['GOSUB', 'GOTO'].includes(this.word) ||
    (this.word === 'GO' &&
      !ASSIGNMENT_PREFIXES.has(this.following!.word) &&
      this.following!.word !== '(')
  ) {
    const jump = this.jump_operator();
    this.emit_jump(this.local_label(), jump);
  } else if (
    this.word === 'ON' &&
    !ASSIGNMENT_PREFIXES.has(this.following!.word) &&
    !(this.matrices.has(this.word) && this.following!.word === '(')
  ) {
    this.indexed_jump();
  } else if (this.word === 'RETURN') {
    const opening = this.current;
    this.advance();
    if ((this.word as string) === 'TO') {
      if (this.is_function) {
        this.error('RETURN TO is not allowed in a FUNCTION', opening);
      }
      this.advance();
      const target = this.local_label();
      if (!truthy(this.routine)) {
        this.emit(
          `if (!entry) jbc_numeric_error(${this.location(opening)}, ` +
            '"RETURN TO without an outstanding GOSUB");',
        );
      }
      this.return_targets.set(target.word, target);
      this.emit(`return ${this.label_number(target.word)};`);
      return;
    }
    if (this.is_function && !OUTPUT_END.has(this.word) && (this.word as string) !== '') {
      let value;
      if ((this.word as string) === '(' && this.following!.word === ')') {
        this.advance();
        this.advance();
        value = '""';
      } else {
        value = this.expression();
      }
      this.emit(`frame->result = ${value};`);
    }
    this.emit('return 0;');
  } else if (
    this.word === 'EXIT' ||
    (this.word === 'BREAK' &&
      ([';', '\n'].includes(this.following!.word) || stops.has(this.following!.word)))
  ) {
    this.exit_statement();
  } else if (
    this.word === 'BREAK' &&
    ['ON', 'OFF'].includes(this.following!.word) &&
    !this.matrices.has(this.word)
  ) {
    const opening = this.current;
    this.advance();
    this.host_only(opening);
    const enabled = Number((this.word as string) === 'ON');
    this.advance();
    this.terminal = true;
    this.emit(`jbc_break_key(${enabled}, ${this.location(opening)});`);
  } else if (
    this.word === 'DEBUG' &&
    !this.matrices.has(this.word) &&
    !ASSIGNMENT_PREFIXES.has(this.following!.word)
  ) {
    const opening = this.current;
    this.advance();
    this.emit(`jbc_numeric_error(${this.location(opening)}, "DEBUG requires a jBC debugger");`);
  } else if (
    this.word === 'CALLJ' &&
    !ASSIGNMENT_PREFIXES.has(this.following!.word) &&
    !(this.matrices.has(this.word) && this.following!.word === '(')
  ) {
    this.callj_statement();
  } else if (
    ['TRANSTART', 'TRANSEND', 'TRANSABORT'].includes(this.word) &&
    !ASSIGNMENT_PREFIXES.has(this.following!.word) &&
    !(this.matrices.has(this.word) && this.following!.word === '(')
  ) {
    this.transaction_statement();
  } else if (
    this.word === 'TRANSACTION' &&
    ['START', 'COMMIT', 'ABORT'].includes(this.following!.word)
  ) {
    this.transaction_statement();
  } else if (
    ['STOP', 'ABORT'].includes(this.word) &&
    !ASSIGNMENT_PREFIXES.has(this.following!.word) &&
    !(this.matrices.has(this.word) && this.following!.word === '(')
  ) {
    this.termination_statement(stops);
  } else if (
    ['DELETE', 'DELETEU', 'CLEARFILE'].includes(this.word) &&
    !this.matrices.has(this.word) &&
    !ASSIGNMENT_PREFIXES.has(this.following!.word)
  ) {
    if (['DELETE', 'DELETEU'].includes(this.word)) {
      this.delete_statement();
    } else {
      this.clearfile_statement();
    }
  } else if (
    ['FILELOCK', 'FILEUNLOCK'].includes(this.word) &&
    !this.matrices.has(this.word) &&
    !ASSIGNMENT_PREFIXES.has(this.following!.word)
  ) {
    this.file_lock_statement();
  } else if (
    this.word === 'RELEASE' &&
    !this.matrices.has(this.word) &&
    !ASSIGNMENT_PREFIXES.has(this.following!.word)
  ) {
    const opening = this.current;
    this.advance();
    const on_error = (this.word as string) === 'ON' && this.following!.word === 'ERROR';
    const [handle, key] =
      on_error || !truthy(this.word) || OUTPUT_END.has(this.word)
        ? ['NULL', 'NULL']
        : this.file_key();
    const call = `jbc_release_lock(${handle}, ${key})`;
    if ((this.word as string) === 'ON') {
      this.file_error_arm(opening, `jbc_file_succeeded(${call})`, 'NULL');
    } else {
      this.emit(`${call};`);
    }
  } else if (
    this.word === 'RECORDLOCKU' &&
    !this.matrices.has(this.word) &&
    !ASSIGNMENT_PREFIXES.has(this.following!.word)
  ) {
    const opening = this.current;
    this.advance();
    const [handle, key] = this.file_key();
    const setting = this.file_setting();
    const status = `lock_status_${this.temporaries}`;
    this.temporaries += 1;
    this.emit(`int ${status} = jbc_recordlocku(${handle}, ${key}, ${setting});`);
    this.record_read_arms(opening, status, setting);
  } else if (
    this.word === 'READ' ||
    (['READU', 'READL', 'READXML', 'READXMLU'].includes(this.word) &&
      !this.matrices.has(this.word) &&
      !ASSIGNMENT_PREFIXES.has(this.following!.word))
  ) {
    this.read_record_statement();
  } else if (
    ['READV', 'READVU', 'READVL'].includes(this.word) &&
    !this.matrices.has(this.word) &&
    !ASSIGNMENT_PREFIXES.has(this.following!.word)
  ) {
    this.readv_statement();
  } else if (
    ['READLIST', 'WRITELIST', 'GETLIST', 'DELETELIST'].includes(this.word) &&
    !this.matrices.has(this.word) &&
    !ASSIGNMENT_PREFIXES.has(this.following!.word)
  ) {
    this.saved_list_statement();
  } else if (
    this.word === 'FORMLIST' &&
    !this.matrices.has(this.word) &&
    !ASSIGNMENT_PREFIXES.has(this.following!.word)
  ) {
    this.advance();
    const source = this.temporary(this.expression());
    const dest = this.select_list('TO', { quoted_number: true });
    const setting = this.file_setting();
    this.emit(`jbc_formlist(${source}, ${dest}, ${setting});`);
  } else if (
    this.word === 'SELECTE' &&
    !this.matrices.has(this.word) &&
    !ASSIGNMENT_PREFIXES.has(this.following!.word)
  ) {
    this.advance();
    const dest = this.select_list('TO', { quoted_number: true });
    const setting = this.file_setting();
    this.emit(`jbc_selecte(${dest}, ${setting});`);
  } else if (
    (SELECT_WORDS.has(this.word) || this.word === 'READNEXT' || this.word === 'CLEARSELECT') &&
    !this.matrices.has(this.word) &&
    !ASSIGNMENT_PREFIXES.has(this.following!.word)
  ) {
    if (SELECT_WORDS.has(this.word)) {
      this.select_statement();
    } else if (this.word === 'CLEARSELECT') {
      this.clearselect_statement();
    } else {
      const opening = this.current;
      this.conditional_arms(opening, this.readnext_call());
    }
  } else if (
    ['READT', 'REWIND', 'WEOF', 'WRITET'].includes(this.word) &&
    !this.matrices.has(this.word) &&
    !ASSIGNMENT_PREFIXES.has(this.following!.word)
  ) {
    this.tape_statement();
  } else if (
    [
      'OPENSEQ',
      'OPENDEV',
      'READSEQ',
      'READBLK',
      'WRITESEQ',
      'WRITESEQF',
      'WRITEBLK',
      'CLOSESEQ',
      'CREATE',
      'WEOFSEQ',
      'SEEK',
      'FLUSH',
      'NOBUF',
      'TIMEOUT',
      'OSREAD',
      'OSOPEN',
      'OSCLOSE',
      'OSBREAD',
      'OSBWRITE',
      'OSWRITE',
      'OSDELETE',
      'DELETESEQ',
      'TTYGET',
      'TTYSET',
    ].includes(this.word) &&
    !this.matrices.has(this.word) &&
    !ASSIGNMENT_PREFIXES.has(this.following!.word)
  ) {
    this.sequential_statement();
  } else if (
    this.word === 'OPEN' ||
    (this.word === 'OPENPATH' &&
      !this.matrices.has(this.word) &&
      !ASSIGNMENT_PREFIXES.has(this.following!.word))
  ) {
    this.open_statement();
  } else if (
    this.word === 'CLOSE' &&
    !this.matrices.has(this.word) &&
    !ASSIGNMENT_PREFIXES.has(this.following!.word)
  ) {
    this.close_statement();
  } else if (
    this.word === 'STATUS' &&
    this.following!.kind === 'name' &&
    !this.matrices.has(this.word)
  ) {
    this.status_statement();
  } else if (
    this.word === 'WRITE' ||
    (['WRITEU', 'WRITEV', 'WRITEVU'].includes(this.word) &&
      !this.matrices.has(this.word) &&
      !ASSIGNMENT_PREFIXES.has(this.following!.word))
  ) {
    this.write_statement();
  } else if (this.word === 'BEGIN') {
    this.case_statement();
  } else if (this.word === 'CALL') {
    this.call_statement();
  } else if (this.word === 'IF') {
    this.conditional();
  } else if (this.word === 'FOR') {
    this.for_statement();
  } else if (this.word === 'CONTINUE') {
    this.continue_statement();
  } else if (this.word === 'LOOP') {
    this.loop_statement();
  } else if (
    this.word === 'ASSIGN' &&
    !ASSIGNMENT_PREFIXES.has(this.following!.word) &&
    !(this.matrices.has(this.word) && this.following!.word === '(')
  ) {
    const opening = this.current;
    this.advance();
    const value = this.temporary(this.expression());
    this.expect('TO');
    this.expect('SYSTEM');
    this.expect('(');
    const key = this.expression();
    this.expect(')');
    this.emit(`jbc_assign_system(${value}, ${key}, ${this.location(opening)});`);
  } else if (
    this.word === 'CLEARDATA' &&
    !this.matrices.has(this.word) &&
    !ASSIGNMENT_PREFIXES.has(this.following!.word)
  ) {
    this.advance();
    this.emit('jbc_cleardata();');
  } else if (
    this.word === 'CLEARCOMMON' &&
    !this.matrices.has(this.word) &&
    !ASSIGNMENT_PREFIXES.has(this.following!.word)
  ) {
    this.advance();
    this.emit('jbc_clearcommon();');
  } else if (
    this.word === 'CLEAR' &&
    !ASSIGNMENT_PREFIXES.has(this.following!.word) &&
    !(this.matrices.has(this.word) && this.following!.word === '(')
  ) {
    this.clear_statement();
  } else if (
    this.word === 'DATA' &&
    !ASSIGNMENT_PREFIXES.has(this.following!.word) &&
    !(this.matrices.has(this.word) && this.following!.word === '(')
  ) {
    this.advance();
    while (true) {
      this.emit(`jbc_data(${this.expression()});`);
      if ((this.word as string) !== ',') {
        break;
      }
      this.advance();
    }
  } else if (
    ['EXECUTE', 'EXEC', 'PERFORM'].includes(this.word) &&
    !ASSIGNMENT_PREFIXES.has(this.following!.word) &&
    !(this.matrices.has(this.word) && this.following!.word === '(')
  ) {
    this.execute_statement(stops);
  } else if (
    this.word === 'HUSH' &&
    !ASSIGNMENT_PREFIXES.has(this.following!.word) &&
    !(this.matrices.has(this.word) && this.following!.word === '(')
  ) {
    const opening = this.current;
    this.host_only(opening);
    this.advance();
    this.uses_hush = true;
    let state;
    if (['ON', 'OFF'].includes(this.word)) {
      state = (this.word as string) === 'ON' ? '"1"' : '"0"';
      this.advance();
    } else if (!truthy(this.word) || OUTPUT_END.has(this.word) || stops.has(this.word)) {
      // jbccom's HUSH takes ON, OFF or an expression.
      if (!this.tafj_syntax) {
        this.error('HUSH requires ON, OFF or an expression', opening);
      }
      state = 'NULL';
    } else {
      state = this.expression();
    }
    this.emit(`jbc_hush(${state}, ${this.location(opening)});`);
  } else if (
    this.word === 'ECHO' &&
    !ASSIGNMENT_PREFIXES.has(this.following!.word) &&
    !(this.matrices.has(this.word) && this.following!.word === '(')
  ) {
    this.host_only(this.current);
    this.advance();
    this.terminal = true;
    let state;
    if (['ON', 'OFF'].includes(this.word)) {
      state = Number((this.word as string) === 'ON');
      this.advance();
    } else {
      state = `jbc_truth(${this.expression()})`;
    }
    this.emit(`jbc_echo(${state});`);
  } else if (
    this.word === 'SLEEP' &&
    !ASSIGNMENT_PREFIXES.has(this.following!.word) &&
    !(this.matrices.has(this.word) && this.following!.word === '(')
  ) {
    const opening = this.current;
    this.advance();
    this.uses_sleep = true;
    const duration = !truthy(this.word) || OUTPUT_END.has(this.word) ? '"1"' : this.expression();
    this.emit(`jbc_sleep(${duration}, ${this.location(opening)});`);
  } else if (this.statement_word('RQM')) {
    // RQM is SLEEP under another name (guide, RQM).
    const opening = this.current;
    this.advance();
    this.uses_sleep = true;
    const duration = !truthy(this.word) || OUTPUT_END.has(this.word) ? '"1"' : this.expression();
    this.emit(`jbc_sleep(${duration}, ${this.location(opening)});`);
  } else if (this.statement_word('OUT')) {
    const opening = this.current;
    this.advance();
    this.emit(`jbc_out(${this.expression()}, ${this.location(opening)});`);
  } else if (this.statement_word('INPUTNULL')) {
    this.advance();
    this.emit(`jbc_inputnull(${this.expression()});`);
  } else if (this.statement_word('LOCK')) {
    // One process holds every execution lock it asks for, as TAFC
    // PB201214 lets a program take the same lock twice.
    const opening = this.current;
    this.advance();
    const lock = this.expression();
    this.emit(`(void)(${lock});`);
    if (['THEN', 'ELSE'].includes(this.word)) {
      this.conditional_arms(opening, '1');
    }
  } else if (this.statement_word('UNLOCK')) {
    this.advance();
    if (truthy(this.word) && !OUTPUT_END.has(this.word)) {
      this.emit(`(void)(${this.expression()});`);
    }
  } else if (this.statement_word('PROCREAD')) {
    // No jCL program starts a jbcc program, so PROCREAD takes ELSE.
    const opening = this.current;
    this.advance();
    this.identifier();
    if (['THEN', 'ELSE'].includes(this.word)) {
      this.conditional_arms(opening, '0');
    }
  } else if (this.statement_word('PROCWRITE')) {
    this.advance();
    this.emit(`(void)(${this.expression()});`);
  } else if (this.statement_word('PAUSE')) {
    const opening = this.current;
    this.host_only(opening);
    this.advance();
    this.uses_sleep = true;
    const timeout = !truthy(this.word) || OUTPUT_END.has(this.word) ? 'NULL' : this.expression();
    this.emit(`jbc_pause(${timeout}, ${this.location(opening)});`);
  } else if (this.statement_word('WAKE')) {
    this.advance();
    this.emit(`jbc_wake(${this.expression()});`);
  } else if (this.statement_word('IN')) {
    const opening = this.current;
    this.host_only(opening, 'IN');
    this.terminal = true;
    this.advance();
    const target = this.identifier();
    const slot = this.variable_slot(target);
    let timeout = 'NULL';
    const timed = this.word === 'FOR';
    if (timed) {
      this.advance();
      timeout = String(this.expression());
    }
    const call = `jbc_in(&${slot}, ${timeout}, ${this.location(opening)})`;
    if (!this.matrices.has(target.word)) {
      this.assigned.add(target.word);
    }
    // TAFC PB201214 takes THEN and ELSE only after IN ... FOR,
    // and requires one of them there.
    if (timed && ['THEN', 'ELSE'].includes(this.word)) {
      this.conditional_arms(opening, call);
    } else if (!timed && this.tafc_arm('IN')) {
      this.conditional_arms(opening, call);
    } else {
      if (timed) {
        this.tafc_rejects('IN FOR without THEN or ELSE', opening);
      }
      this.emit(`${call};`);
    }
  } else if (this.statement_word('CHAIN') || this.statement_word('ENTER')) {
    const opening = this.current;
    this.host_only(opening);
    this.uses_execute = this.uses_hashed_files = true;
    this.advance();
    let command;
    if (opening.word === 'ENTER' && this.word === '@') {
      // ENTER @name: the program name is in the variable name.
      this.advance();
      const token = this.current;
      this.advance();
      command = this.read_variable(token);
    } else if (
      opening.word === 'ENTER' &&
      this.current.kind === 'name' &&
      !this.names.has(this.word)
    ) {
      command = c_string(this.word);
      this.advance();
    } else {
      command = this.expression();
    }
    this.emit(`jbc_chain(${command}, ${this.location(opening)});`);
  } else if (this.statement_word('COLLECTDATA')) {
    // The PASSDATA of the EXECUTE that ran this program, else ''.
    this.advance();
    const target = this.identifier();
    const slot = this.variable_slot(target);
    if (!this.matrices.has(target.word)) {
      this.assigned.add(target.word);
    }
    this.emit(`jbc_assign_value(&${slot}, jbc_collectdata());`);
  } else if (this.statement_word('RTNDATA')) {
    // For the RTNDATA clause of the EXECUTE that ran this program.
    this.advance();
    this.emit(`jbc_rtndata(${this.expression()});`);
  } else if (this.statement_word('PRINTERR')) {
    const opening = this.current;
    this.advance();
    this.emit(`jbc_printerr(${this.expression()}, ${this.location(opening)});`);
  } else if (this.statement_word('GROUPSTORE')) {
    this.groupstore_statement();
  } else if (
    this.word === 'MSLEEP' &&
    !ASSIGNMENT_PREFIXES.has(this.following!.word) &&
    !(this.matrices.has(this.word) && this.following!.word === '(')
  ) {
    const opening = this.current;
    this.advance();
    this.uses_sleep = true;
    const duration = !truthy(this.word) || OUTPUT_END.has(this.word) ? '"1"' : this.expression();
    this.emit(`jbc_msleep(${duration}, ${this.location(opening)});`);
  } else if (
    this.word === 'RANDOMIZE' &&
    !ASSIGNMENT_PREFIXES.has(this.following!.word) &&
    !this.matrices.has(this.word)
  ) {
    this.advance();
    if ((this.word as string) === '(') {
      this.advance();
      if ((this.word as string) !== ')') {
        this.ignored_expression();
      }
      this.expect(')');
    }
  } else if (
    ['INPUTCLEAR', 'CLEARINPUT'].includes(this.word) &&
    !this.matrices.has(this.word) &&
    !ASSIGNMENT_PREFIXES.has(this.following!.word)
  ) {
    const opening = this.current;
    this.advance();
    this.terminal = true;
    this.host_only(opening);
    this.emit(`jbc_inputclear(${this.location(opening)});`);
  } else if (
    this.word === 'GET' &&
    !this.matrices.has(this.word) &&
    this.following!.word === '(' &&
    this.tokens.length > 1 &&
    this.tokens[1]!.word === 'ARG.'
  ) {
    this.get_argument_statement();
  } else if (
    ['INPUT', 'PROMPT'].includes(this.word) &&
    !this.matrices.has(this.word) &&
    !ASSIGNMENT_PREFIXES.has(this.following!.word)
  ) {
    const opening = this.current;
    this.advance();
    this.terminal = true;
    if (opening.word === 'PROMPT') {
      this.emit(`jbc_input_prompt = ${this.expression()};`);
    } else {
      let cursor = 'NULL';
      if (this.word === '@' && this.following!.word === '(') {
        const position = this.current;
        this.advance();
        cursor = String(this.cursor_expression(position));
        if ((this.word as string) === ':') {
          this.advance();
        }
      }
      const target = this.identifier();
      const slot = this.variable_slot(target);
      let limit = 'NULL';
      const omitted_before = this.omitted_concatenations;
      if (this.word === ',') {
        this.advance();
        limit = String(this.expression(1, new Set([...OUTPUT_END, 'FOR', '_'])));
        if (this.word === ',') {
          // The fill characters of the input field, as in
          // INPUT @(17,2):X,50,'_..':_ (TAFC PB201214 compiles
          // it); jbcc reads the line without drawing them.
          this.advance();
          const fill = this.expression(1, new Set([...OUTPUT_END, 'FOR', '_']));
          this.emit(`(void)${fill};`);
        }
      }
      let suppress = this.omitted_concatenations !== omitted_before;
      if (CONCATENATION.has(this.word)) {
        suppress = true;
        this.advance();
      }
      let discard_excess = this.word === '_';
      if (discard_excess) {
        // Without a length TAFC PB201214 takes the underscore
        // and reads a whole line.
        if (limit === 'NULL') {
          discard_excess = false;
        }
        this.advance();
        if (!suppress && CONCATENATION.has(this.word)) {
          suppress = true;
          this.advance();
        }
      }
      let timeout = 'NULL';
      if (this.word === 'FOR') {
        this.host_only(opening, 'timed INPUT');
        this.advance();
        timeout = String(this.expression());
      }
      const call =
        `jbc_input(&${slot}, ${cursor}, ${limit}, ${Number(suppress)}, ${Number(discard_excess)}, ` +
        `${timeout}, ${this.location(opening)})`;
      this.assigned.add(target.word);
      if (timeout === 'NULL') {
        this.emit(call + ';');
      } else {
        this.conditional_arms(opening, call);
      }
    }
  } else if (
    ['HEADING', 'HEADINGE', 'HEADINGN', 'FOOTING', 'PAGE'].includes(this.word) &&
    !this.matrices.has(this.word) &&
    !ASSIGNMENT_PREFIXES.has(this.following!.word)
  ) {
    this.report_statement();
  } else if (
    this.word === 'PRINTER' &&
    ['ON', 'OFF', 'CLOSE', 'RESET'].includes(this.following!.word)
  ) {
    this.printer_statement();
  } else if (
    ['CRT', 'PRINT'].includes(this.word) ||
    (this.word === 'DISPLAY' &&
      !ASSIGNMENT_PREFIXES.has(this.following!.word) &&
      !(this.matrices.has(this.word) && this.following!.word === '('))
  ) {
    this.print_statement();
  } else if (
    this.word === '@' &&
    (RECORD_VARIABLES.has(this.following!.word) || SESSION_VARIABLES.has(this.following!.word))
  ) {
    this.advance();
    this.known_system_name();
    const record_slot = RECORD_VARIABLES.get(this.word);
    const slot = truthy(record_slot) ? record_slot! : SESSION_VARIABLES.get(this.word)!;
    this.advance();
    this.expect('=');
    this.emit(`jbc_assign_value(&${slot}, ${this.expression()});`);
  } else if (this.word === '@' && this.following!.word === 'USER.ROOT') {
    const target = this.current;
    this.uses_session = true;
    this.advance();
    this.advance();
    this.expect('=');
    this.emit(`jbc_set_user_root(${this.expression()}, ${this.location(target)});`);
  } else if (this.word === 'CALLC' && this.following!.word === 'JBASESubroutineExist') {
    this.emit(`(void)${this.subroutine_exists_call()};`);
  } else if (
    this.functions.has(this.word) &&
    this.following!.word === '(' &&
    !this.uses_matrix(this.word, this.following!.word)
  ) {
    this.function_call();
  } else if (this.is_utf_call(this.word)) {
    this.emit(`(void)${this.utf_call({ statement: true })};`);
  } else if (
    this.following!.word === '(' &&
    truthy(this.component_call_member(this.word)) &&
    !this.uses_matrix(this.word, '(')
  ) {
    this.component_call(this.identifier());
  } else if (this.c_functions.has(this.word) && this.following!.word === '(') {
    this.emit(`(void)${this.c_function_call()};`);
  } else if (STEP_OPERATORS.has(this.word)) {
    this.prefix_step(true);
  } else if (this.current.kind === 'name') {
    const start = this.current;
    const assignments: ForAssignments | null = this.for_assignments.length
      ? at(this.for_assignments, -1)
      : null;
    const first_read = assignments ? assignments.reads.length : 0;
    this.advance();
    const matrix = this.uses_matrix(start.word, this.word);
    let var_ = matrix ? this.matrix_slot(start, false, true) : null;
    const indices = this.assignment_indices();
    let substring: string | null = null;
    let delimited = false;
    if (this.word === '[') {
      const location = this.location(this.current);
      const bounds = this.bracket_arguments(1, 3);
      delimited = bounds.length === 3;
      if (bounds.length === 1) {
        bounds.unshift('NULL');
      }
      substring = `${bounds.join(', ')}, ${location}`;
    }
    const operator = this.current;
    if (STEP_OPERATORS.has(this.word)) {
      if (truthy(indices) || truthy(substring)) {
        this.error('increment and decrement require a variable or matrix element');
      }
      this.advance();
      this.step_value(start, operator, truthy(var_) ? var_! : this.variable(start.word));
      return;
    }
    if (!ASSIGNMENTS.has(this.word)) {
      this.error(`unsupported statement '${start.word}'`, start);
    }
    this.advance();
    let value = this.expression();
    var_ = truthy(var_) ? var_! : this.variable(start.word);
    const base = `(${var_}.value ? ${var_}.value : "")`;
    // TAFC PB201214 compiles Text[1] += 1 too: the substring is read,
    // changed and written back.
    const compound = operator.word !== '=';
    let text = base;
    let previous: string = base;
    if (compound) {
      if (
        !matrix &&
        !this.assigned.has(start.word) &&
        !this.maybe_assigned.has(start.word) &&
        !this.has_unstructured_jumps
      ) {
        this.unassigned_read(start, `unassigned variable '${start.word}'`);
      }
      previous = String(this.checked_read(var_, start));
    }
    if (truthy(indices) && (truthy(substring) || compound)) {
      text = this.temporary(`jbc_array(${previous}, ${indices}, NULL)`);
    }
    if (compound) {
      let old = truthy(indices) ? text : previous;
      if (delimited) {
        text = old;
      } else {
        if (truthy(substring)) {
          old = this.temporary(`jbc_substring(${old}, ${substring}, NULL)`);
          if (operator.word !== ':=') {
            // TAFC PB201214 takes text in the substring as 0
            // without a warning: 'abc'[1] += 1 gives ab1.
            old = this.temporary(`jbc_quiet_number(${old})`);
          }
        }
        if (operator.word === ':=') {
          value = this.temporary(`jbc_concat(${old}, ${value})`);
        } else {
          value = this.arithmetic(operator, old, value, operator.word[0]!);
        }
      }
    }
    if (delimited) {
      const append = Number(operator.word === ':=');
      value = this.temporary(`jbc_field_replace(${text}, ${substring}, ${value}, ${append})`);
    } else if (truthy(substring)) {
      value = this.temporary(`jbc_substring(${text}, ${substring}, ${value})`);
    }
    if (truthy(indices)) {
      value = this.temporary(`jbc_array(${base}, ${indices}, ${value})`);
    }
    this.emit(`jbc_assign_value(&${var_}, ${value});`);
    if (!matrix) {
      this.assigned.add(start.word);
      if (
        assignments &&
        !compound &&
        !sliceList(assignments.reads, first_read).some(([, token]) => token.word === start.word)
      ) {
        assignments.initializers.add(start.word);
      }
    }
  } else {
    this.error('expected an assignment, CRT or IF');
  }
};

Compiler.prototype.statement_boundary_is_target = function (this: Compiler): boolean {
  // Assignments and labels can use words that also end a statement sequence.
  return (
    ASSIGNMENT_PREFIXES.has(this.following!.word) ||
    (this.matrices.has(this.word) && this.following!.word === '(') ||
    is_label(this.current, this.following!)
  );
};

Compiler.prototype.sequence = function (
  this: Compiler,
  stops: Set<string>,
  opening: Token | null = null,
): void {
  const enclosing_stops = this.statement_stops;
  this.statement_stops = stops;
  while (
    !stops.has(this.word) ||
    (this.word === 'END' && is_label(this.current, this.following!)) ||
    (LOOP_BOUNDARIES.has(this.word) &&
      opening!.word !== 'LOOP' &&
      this.statement_boundary_is_target())
  ) {
    if (this.word === '') {
      this.error(`unterminated ${opening!.word}`, opening!);
    }
    if ([';', '\n'].includes(this.word)) {
      this.advance();
      continue;
    }
    if (is_label(this.current, this.following!)) {
      // jbccom takes a label only at the start of a line, not after
      // a semicolon (TAFC PB201214: X = 1; L: Y = 2 is an error).
      const before = this.previous ?? null;
      if (
        !this.tafj_syntax &&
        before != null &&
        before.word === ';' &&
        before.line === this.current.line
      ) {
        this.error('a label must start a line');
      }
      const token = this.local_label();
      if (this.labels.has(token.word)) {
        this.error('duplicate label', token);
      }
      this.labels.set(token.word, [...this.for_stack]);
      this.emit(`label_${this.label_number(token.word)}: ;`);
      continue;
    }
    this.statement(stops);
    if (!stops.has(this.word) && ![';', '\n'].includes(this.word)) {
      this.error(`unexpected '${this.word}'`);
    }
  }
  this.statement_stops = enclosing_stops;
};

Compiler.prototype.parameter = function (this: Compiler): [Token, boolean] {
  const is_matrix = this.word === 'MAT';
  if (is_matrix) {
    this.advance();
  }
  return [this.identifier(), is_matrix];
};

Compiler.prototype.parse = function (this: Compiler, tokens: Token[]): void {
  this.has_expression_writes = tokens.some(
    (t, i) =>
      (t.kind === 'symbol' && STEP_OPERATORS.has(t.word)) ||
      (t.kind === 'name' && EXPRESSION_WRITES.has(t.word) && tokens[i + 1]!.word === '(') ||
      (truthy(this.component_members) &&
        t.kind === 'name' &&
        tokens[i + 1]!.word === '(' &&
        truthy(this.component_call_member(t.word))) ||
      (t.word === 'CALLC' && tokens[i + 1]!.word === 'JBASESubroutineExist'),
  );
  this.has_unstructured_jumps = tokens.some(
    (t, n) =>
      t.kind === 'name' &&
      (['GOTO', 'GOSUB'].includes(t.word) ||
        (t.word === 'RETURN' && n + 1 < tokens.length && tokens[n + 1]!.word === 'TO')),
  );
  // GO is also a legal identifier. Resolve tentative assignment diagnostics
  // once we know whether any use actually emitted a jump.
  this.possible_go = tokens.some(
    (t, i) =>
      t.kind === 'name' && t.word === 'GO' && ['name', 'number'].includes(tokens[i + 1]!.kind),
  );
  this.pending_assignment_error = null;
  this.tokens = [...tokens];
  this.advance();
  while (this.word === '\n') {
    this.advance();
  }
  if (['SUBROUTINE', 'SUB', 'FUNCTION'].includes(this.word)) {
    const header = this.word;
    this.is_function = header === 'FUNCTION';
    this.advance();
    this.routine = this.is_function ? this.identifier() : this.subroutine_name();
    if (slice(this.routine.word, 0, 1) === '"') {
      this.tafc_rejects(`a double-quoted ${header} name`, this.routine);
    }
    if (this.word === '(') {
      this.advance();
      if ((this.word as string) === ')') {
        this.tafc_rejects(`empty parentheses after ${header} name`);
      }
      while ((this.word as string) !== ')') {
        const [param, is_matrix] = this.parameter();
        if (this.formals.has(param.word)) {
          this.error('duplicate parameter', param);
        }
        const i = this.formals.size;
        this.formals.set(param.word, is_matrix);
        if (is_matrix) {
          this.reserved_name(param.word, param);
          this.matrices.set(param.word, new Matrix(`arg${i}`, null));
        } else {
          this.reserved_name(param.word, param);
          this.names.set(param.word, `(*frame->arg${i})`);
          this.assigned.add(param.word);
        }
        if ((this.word as string) !== ',') {
          break;
        }
        this.advance();
        if ((this.word as string) === ')') {
          this.error('expected parameter');
        }
      }
      this.expect(')');
    }
    if (![';', '\n'].includes(this.word)) {
      this.error(`expected separator after ${header} declaration`);
    }
  }
  let index = 0;
  for (const [token, shape, block] of matrix_declarations(tokens)) {
    if (!this.formals.has(token.word)) {
      this.matrices.set(token.word, new Matrix(`declared_matrix${index}`, shape, block));
      this.pending_matrices.set(token.word, token);
    }
    index += 1;
  }
  this.sequence(new Set(['', 'END']));
  if (this.word === 'END') {
    this.advance();
    while ([';', '\n'].includes(this.word)) {
      this.advance();
    }
    // The reference warns about a stray END after the final END
    // ("END is misplaced", warning 47) and compiles the unit, as
    // in T24 R19 CRS.CHECK.SKIP.ACCOUNT. Other text is an error.
    while (this.word === 'END') {
      const token = this.current;
      printStderr(
        `${token.path}:${token.line}:${token.column}: warning: END after the final END ignored`,
      );
      this.advance();
      while ([';', '\n'].includes(this.word)) {
        this.advance();
      }
    }
    if (truthy(this.word)) {
      this.error('unexpected text after final END');
    }
  }
  if (truthy(this.pending_assignment_error) && !this.has_goto) {
    const [message, token] = this.pending_assignment_error!;
    this.error(message, token);
  }
  if (this.has_goto) {
    // GOTO makes the deferred-read warnings unreliable; keep the
    // component warnings, which do not depend on control flow.
    const kept = this.warnings.filter(
      (w: string) =>
        w.includes("warning: table '") ||
        w.includes('for testing') ||
        w.includes('not declared by its component'),
    );
    this.warnings.splice(0, this.warnings.length, ...kept);
  }
  for (const token of this.pending_matrices.values()) {
    this.error(`expected a declaration of '${token.word}'`, token);
  }
  for (const [name, target] of this.return_targets) {
    if (!this.labels.has(name)) {
      this.error(`unknown label '${name}'`, target);
    }
  }
  for (const target of this.references) {
    if (!this.labels.has(target.word)) {
      this.error(`unknown label '${target.word}'`, target);
    }
  }
};

Compiler.prototype.reset_skipped_steps = function (
  this: Compiler,
  target: string,
  active_fors: readonly number[],
): string {
  // A jump can enter a loop that ran before. Discard its stale STEP.
  const entered = this.labels.get(target)!;
  let out = '';
  for (let depth = 1; depth <= entered.length; depth++) {
    const loop = entered[depth - 1]!;
    if (
      this.saved_steps.has(loop) &&
      !pyEquals(sliceList(entered, 0, depth), sliceList(active_fors, 0, depth))
    ) {
      out += `${this.saved_steps.get(loop)} = NULL; `;
    }
  }
  return out;
};

Compiler.prototype.signature = function (this: Compiler): string {
  if (!truthy(this.routine)) {
    return this.needs_arguments ? 'int main(int argc, char **argv)' : 'int main(void)';
  }
  return routine_signature(
    routine_symbol(this.routine!.word),
    [...this.formals.values()],
    this.is_function,
  );
};

Compiler.prototype.render = function (
  this: Compiler,
  memory_files: Iterable<string> = [],
  memory_dicts: Iterable<string> = [],
  memory_locks: Iterable<readonly [string, string]> = [],
): string {
  const u = this.unit;
  const fields = routine_parameters([...this.formals.values()]).map((arg) => arg + ';');
  if (this.is_function) {
    fields.push('const char *result;');
  }
  const local_scalars: string[] = [];
  for (const [name, var_] of this.names) {
    if (!this.formals.has(name) && !this.common_scalars.has(name)) {
      local_scalars.push(var_);
    }
  }
  fields.push(...local_scalars.map((var_) => `jbc_variable ${var_.split('->')[1]};`));
  fields.push(...[...this.commons.values()].map((b) => `jbc_variable *${b.field};`));
  fields.push(
    ...[...this.matrices.values()]
      .filter((m) => m.shape != null)
      .map((m) => `struct jbc_slots *${m.field};`),
  );
  fields.push(
    ...sorted(this.mat_parameter_storage).map((field) => `struct jbc_slots *${field};`),
  );
  const lines: string[] = [
    `struct frame_${u} {`,
    ...(fields.length ? fields : ['char unused;']).map((f) => '    ' + f),
    '};',
  ];
  if (this.clear_assignments != null) {
    lines.push(
      `static void clear_locals_${u}(struct frame_${u} *frame)`,
      '{',
      '    (void)frame;',
    );
    lines.push(...local_scalars.map((var_) => `    jbc_assign_value(&${var_}, "0");`));
    for (const field of this.local_arrays.keys()) {
      lines.push(
        `    if (frame->${field}) jbc_matrix_fill(frame->${field}->values, ` +
          `frame->${field}->count, "0");`,
      );
    }
    lines.push('}');
  }
  lines.push(`static int body_${u}(struct frame_${u} *frame, int entry)`, '{');
  lines.push('    (void)frame;', '    (void)entry;');
  if (
    truthy(this.loops) ||
    this.has_goto ||
    (truthy(this.return_targets) && truthy(this.gosub_sites))
  ) {
    lines.push('    struct jbc_buffer *entry_mark = jbc_buffers;');
    for (const step of [...this.saved_steps.values(), ...this.for_candidates]) {
      lines.push(`    const char *${step} = NULL;`);
    }
    const roots = [...this.names.values()].map((var_) => '&' + var_ + '.value');
    roots.push(...[...this.saved_steps.values()].map((step) => '&' + step));
    roots.push(...this.for_candidates.map((name: string) => '&' + name));
    roots.push('NULL');
    lines.push('    const char **live[] = {' + roots.join(', ') + '};');
  }
  if (truthy(this.labels)) {
    lines.push('    switch (entry) {');
    for (const name of this.labels.keys()) {
      const n = this.targets.get(name);
      lines.push(`    case ${n}: goto label_${n};`);
    }
    lines.push('    }');
  }
  for (let i = 0; i < this.body.length; i++) {
    let line = this.body[i]!;
    if (this.gosub_sites.has(i) && truthy(this.return_targets)) {
      const indent = '    ' + line.slice(0, line.length - lstrip(line).length);
      lines.push(indent + '{');
      lines.push(indent + '    int resume = ' + lstrip(line));
      lines.push(indent + '    if (resume) {');
      lines.push(indent + '        jbc_collect(entry_mark, live);');
      lines.push(indent + '        switch (resume) {');
      const active_fors = this.gosub_sites.get(i)!;
      for (const name of this.return_targets.keys()) {
        const n = this.targets.get(name);
        const resets = this.reset_skipped_steps(name, active_fors);
        lines.push(indent + `        case ${n}: ${resets}goto label_${n};`);
      }
      lines.push(indent + '        }', indent + '    }', indent + '}');
    } else {
      if (this.goto_sites.has(i)) {
        const [goto_target, goto_fors] = this.goto_sites.get(i)!;
        const resets = this.reset_skipped_steps(goto_target, goto_fors);
        if (truthy(resets)) {
          const indent = times(' ', line.length - lstrip(line).length);
          line = indent + resets + lstrip(line);
        }
      }
      lines.push('    ' + line);
    }
  }
  lines.push('    return 0;');
  lines.push('}', this.signature(), '{', `    struct frame_${u} frame = {0};`);
  for (let i = 0; i < this.formals.size; i++) {
    lines.push(`    frame.arg${i} = arg${i};`);
  }
  // Before any COMMON storage exists, whose start depends on it.
  if (!truthy(this.routine) && !this.prime) {
    lines.push('    jbc_emulation_prime = 0;');
  }
  for (const [name, block] of this.commons) {
    lines.push(`    frame.${block.field} = jbc_storage(${block.shapes.length}, ${c_string(name)});`);
    lines.push(...block.initializers.map((init: string) => '    ' + init));
  }
  for (const [field, static_] of this.local_arrays) {
    if (static_ != null) {
      const [bounds, location] = static_;
      lines.push(
        `    frame.${field} = jbc_matrix_storage(NULL, NULL, ${bounds.length}, ` +
          `(const int[]){${bounds.map(String).join(', ')}}, NULL, ${location});`,
      );
    }
  }
  if (!truthy(this.routine)) {
    // The default select list an EXECUTE caller passed.
    lines.push('    jbc_init_lists();');
    if (this.uses_startup_clock) {
      lines.push('    jbc_init_startup_clock();');
    }
    if (this.uses_session) {
      lines.push('    jbc_init_session();');
    }
    if (this.needs_arguments) {
      lines.push('    jbc_init_arguments(argc, argv);');
    }
    for (const [section, names] of [
      ['', memory_files],
      ['DICT', memory_dicts],
    ] as const) {
      for (const name of names) {
        lines.push(`    jbc_create_memory_file(${c_string(section)}, ${c_string(name)});`);
      }
    }
    for (const [name, key] of memory_locks) {
      lines.push(`    jbc_seed_memory_lock(${c_string(name)}, ${c_string(key)});`);
    }
  }
  // Each unit runs at its own precision: the first PRECISION in it, or
  // 4. A routine restores its caller's on return (observed TAFC run).
  if (truthy(this.routine)) {
    lines.push('    int saved_precision = jbc_precision;');
  }
  const precision = this.default_precision == null ? DEFAULT_PRECISION : this.default_precision;
  lines.push(`    jbc_precision = ${precision};`);
  const seq_scope =
    truthy(this.routine) &&
    (this.uses_sequential || truthy(this.calls) || this.has_indirect_call);
  if (seq_scope) {
    lines.push('#ifdef JBC_SEQUENTIAL', '    ++jbc_seq_depth;', '#endif');
  }
  lines.push(`    body_${u}(&frame, 0);`);
  if (this.opens_local_files) {
    lines.push('    jbc_close_local_files(&frame);');
  }
  if (truthy(this.routine)) {
    lines.push('    jbc_precision = saved_precision;');
  }
  if (this.is_function) {
    lines.push('    *result = frame.result ? frame.result : "";');
  }
  for (const field of this.local_arrays.keys()) {
    lines.push(`    if (frame.${field}) jbc_release(frame.${field}->values);`);
  }
  for (const field of sorted(this.mat_parameter_storage)) {
    lines.push(`    if (frame.${field}) jbc_release(frame.${field}->values);`);
  }
  if (seq_scope) {
    const roots: string[] = [];
    let i = 0;
    for (const matrix of this.formals.values()) {
      if (!matrix) {
        roots.push(`&arg${i}->value`);
      }
      i += 1;
    }
    if (this.is_function) {
      roots.push('result');
    }
    roots.push('NULL');
    lines.push(
      '#ifdef JBC_SEQUENTIAL',
      '    jbc_leave_sequential((const char **[]){' + roots.join(', ') + '});',
      '#endif',
    );
  }
  if (!truthy(this.routine)) {
    lines.push('    jbc_finish();', '    return 0;');
  }
  return [...lines, '}', ''].join('\n');
};
