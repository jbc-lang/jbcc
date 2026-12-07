// Compiler methods `statement` … `render` (compiler.py lines 5884–7115).

import { Compiler } from './compiler.ts';
import { Token, printStderr, sameItems } from '../core.ts';
import { compareCodePoints } from '../jbc-text.ts';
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
import { isLabel } from '../lexer.ts';
import { cString } from '../text.ts';
import { ForAssignments, Matrix, matrixDeclarations } from '../matrix.ts';
import { routineParameters } from '../render.ts';
import { declaration, matbuildStatement, matparseStatement, matrixAssignment, matrixSlot } from './matrices.ts';
import {
  cFunctionCall,
  cFunctionDeclaration,
  callStatement,
  calljStatement,
  componentCall,
  componentCallMember,
  functionCall,
  isUtfCall,
  parameter,
  subroutineExistsCall,
  subroutineName,
  utfCall,
} from './calls.ts';
import {
  clearfileStatement,
  closeStatement,
  deleteStatement,
  fileErrorArm,
  fileKey,
  fileLockStatement,
  fileSetting,
  matrixFileStatement,
  openStatement,
  readRecordStatement,
  readvStatement,
  recordReadArms,
  sequentialStatement,
  statusStatement,
  tapeStatement,
  transactionStatement,
  writeStatement,
} from './files.ts';
import { clearselectStatement, readnextCall, savedListStatement, selectList, selectStatement } from './select-lists.ts';
import { executeStatement, getArgumentStatement, printStatement, printerStatement, reportStatement } from './io.ts';
import {
  changeOrConvertStatement,
  delStatement,
  findStatement,
  groupstoreStatement,
  insStatement,
  locateStatement,
  removeStatement,
} from './dynamic-arrays.ts';
import {
  caseStatement,
  conditional,
  conditionalArms,
  continueStatement,
  emitJump,
  exitStatement,
  forStatement,
  indexedJump,
  jumpOperator,
  labelNumber,
  localLabel,
  loopStatement,
  terminationStatement,
} from './control-flow.ts';
import { assignmentIndices, clearStatement, prefixStep, stepValue, variableSlot } from './assignment.ts';
import { arithmetic, bracketArguments, cursorExpression, expression, ignoredExpression } from './expressions.ts';

declare module './compiler.ts' {
  interface Compiler {
    statement(stops: Set<string>): void;
    statementBoundaryIsTarget(): boolean;
    sequence(stops: Set<string>, opening?: Token | null): void;

    parseUnit(tokens: Token[]): void;
    resetSkippedSteps(target: string, activeFors: readonly number[]): string;
    renderUnit(
      memoryFiles?: Iterable<string>,
      memoryDicts?: Iterable<string>,
      memoryLocks?: Iterable<readonly [string, string]>,
    ): string;
  }
}

Compiler.prototype.statement = function (this: Compiler, stops: Set<string>): void {
  if (this.current.kind === 'program_header') {
    this.advance();
  } else if (this.word === 'PROGRAM' && [';', '\n', ''].includes(this.following!.word)) {
    this.error('expected a program name', this.following!);
  } else if (this.word === 'MAT') {
    matrixAssignment(this);
  } else if (this.word === 'MATPARSE') {
    matparseStatement(this);
  } else if (
    ['MATREAD', 'MATREADU', 'MATWRITE', 'MATWRITEU'].includes(this.word) &&
    !this.matrices.has(this.word) &&
    !ASSIGNMENT_PREFIXES.has(this.following!.word)
  ) {
    matrixFileStatement(this);
  } else if (this.word === 'MATBUILD') {
    matbuildStatement(this);
  } else if (
    this.word === 'CONVERT' ||
    (['CHANGE', 'EREPLACE', 'SWAP'].includes(this.word) &&
      !this.matrices.has(this.word) &&
      !ASSIGNMENT_PREFIXES.has(this.following!.word))
  ) {
    changeOrConvertStatement(this);
  } else if (this.word === 'INS') {
    insStatement(this);
  } else if (this.word === 'DEL') {
    delStatement(this);
  } else if (this.word === 'REMOVE') {
    removeStatement(this);
  } else if (
    ['FIND', 'FINDSTR'].includes(this.word) &&
    !this.matrices.has(this.word) &&
    !ASSIGNMENT_PREFIXES.has(this.following!.word)
  ) {
    findStatement(this);
  } else if (this.word === 'LOCATE') {
    locateStatement(this);
  } else if (this.word === 'NULL') {
    this.advance();
  } else if (this.word === 'PRECISION') {
    const token = this.current;
    this.advance();
    this.setsPrecision = true;
    if (
      this.defaultPrecision == null &&
      this.current.kind === 'number' &&
      /^[0-9]+$/.test(this.word) &&
      this.following != null &&
      ['\n', ';', ''].includes(this.following.word)
    ) {
      this.defaultPrecision = Number(this.word);
      if (!Number.isSafeInteger(this.defaultPrecision)) {
        throw new Error(`PRECISION ${this.word} is too large`);
      }
      this.advance();
    } else {
      this.emit(`jbc_set_precision(${expression(this)}, ${this.location(token)});`);
    }
  } else if (this.word === 'DEFFUN') {
    this.advance();
    // `function` in the Python; a reserved word in TypeScript.
    const function_ = this.identifier();
    const kinds: boolean[] = [];
    this.expect('(');
    if ((this.word as string) !== ')') {
      kinds.push(parameter(this)[1]);
      while ((this.word as string) === ',') {
        this.advance();
        kinds.push(parameter(this)[1]);
      }
    }
    this.functions.set(function_.word, [...kinds]);
    this.expect(')');
  } else if (this.word === 'DEFC') {
    cFunctionDeclaration(this);
  } else if (['DIM', 'DIMENSION', 'COM', 'COMMON'].includes(this.word)) {
    declaration(this);
  } else if (
    ['GOSUB', 'GOTO'].includes(this.word) ||
    (this.word === 'GO' && !ASSIGNMENT_PREFIXES.has(this.following!.word) && this.following!.word !== '(')
  ) {
    const jump = jumpOperator(this);
    emitJump(this, localLabel(this), jump);
  } else if (
    this.word === 'ON' &&
    !ASSIGNMENT_PREFIXES.has(this.following!.word) &&
    !(this.matrices.has(this.word) && this.following!.word === '(')
  ) {
    indexedJump(this);
  } else if (this.word === 'RETURN') {
    const opening = this.current;
    this.advance();
    if ((this.word as string) === 'TO') {
      if (this.isFunction) {
        this.error('RETURN TO is not allowed in a FUNCTION', opening);
      }
      this.advance();
      const target = localLabel(this);
      if (!this.routine) {
        this.emit(
          `if (!entry) jbc_numeric_error(${this.location(opening)}, ` + '"RETURN TO without an outstanding GOSUB");',
        );
      }
      this.returnTargets.set(target.word, target);
      this.emit(`return ${labelNumber(this, target.word)};`);
      return;
    }
    if (this.isFunction && !OUTPUT_END.has(this.word) && (this.word as string) !== '') {
      let value;
      if ((this.word as string) === '(' && this.following!.word === ')') {
        this.advance();
        this.advance();
        value = '""';
      } else {
        value = expression(this);
      }
      this.emit(`frame->result = ${value};`);
    }
    this.emit('return 0;');
  } else if (
    this.word === 'EXIT' ||
    (this.word === 'BREAK' && ([';', '\n'].includes(this.following!.word) || stops.has(this.following!.word)))
  ) {
    exitStatement(this);
  } else if (this.word === 'BREAK' && ['ON', 'OFF'].includes(this.following!.word) && !this.matrices.has(this.word)) {
    const opening = this.current;
    this.advance();
    this.hostOnly(opening);
    const enabled = Number((this.word as string) === 'ON');
    this.advance();
    this.terminal = true;
    this.emit(`jbc_break_key(${enabled}, ${this.location(opening)});`);
  } else if (this.word === 'DEBUG' && !this.matrices.has(this.word) && !ASSIGNMENT_PREFIXES.has(this.following!.word)) {
    const opening = this.current;
    this.advance();
    this.emit(`jbc_numeric_error(${this.location(opening)}, "DEBUG requires a jBC debugger");`);
  } else if (
    this.word === 'CALLJ' &&
    !ASSIGNMENT_PREFIXES.has(this.following!.word) &&
    !(this.matrices.has(this.word) && this.following!.word === '(')
  ) {
    calljStatement(this);
  } else if (
    ['TRANSTART', 'TRANSEND', 'TRANSABORT'].includes(this.word) &&
    !ASSIGNMENT_PREFIXES.has(this.following!.word) &&
    !(this.matrices.has(this.word) && this.following!.word === '(')
  ) {
    transactionStatement(this);
  } else if (this.word === 'TRANSACTION' && ['START', 'COMMIT', 'ABORT'].includes(this.following!.word)) {
    transactionStatement(this);
  } else if (
    ['STOP', 'ABORT'].includes(this.word) &&
    !ASSIGNMENT_PREFIXES.has(this.following!.word) &&
    !(this.matrices.has(this.word) && this.following!.word === '(')
  ) {
    terminationStatement(this, stops);
  } else if (
    ['DELETE', 'DELETEU', 'CLEARFILE'].includes(this.word) &&
    !this.matrices.has(this.word) &&
    !ASSIGNMENT_PREFIXES.has(this.following!.word)
  ) {
    if (['DELETE', 'DELETEU'].includes(this.word)) {
      deleteStatement(this);
    } else {
      clearfileStatement(this);
    }
  } else if (
    ['FILELOCK', 'FILEUNLOCK'].includes(this.word) &&
    !this.matrices.has(this.word) &&
    !ASSIGNMENT_PREFIXES.has(this.following!.word)
  ) {
    fileLockStatement(this);
  } else if (
    this.word === 'RELEASE' &&
    !this.matrices.has(this.word) &&
    !ASSIGNMENT_PREFIXES.has(this.following!.word)
  ) {
    const opening = this.current;
    this.advance();
    const onError = (this.word as string) === 'ON' && this.following!.word === 'ERROR';
    const [handle, key] = onError || !this.word || OUTPUT_END.has(this.word) ? ['NULL', 'NULL'] : fileKey(this);
    const call = `jbc_release_lock(${handle}, ${key})`;
    if ((this.word as string) === 'ON') {
      fileErrorArm(this, opening, `jbc_file_succeeded(${call})`, 'NULL');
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
    const [handle, key] = fileKey(this);
    const setting = fileSetting(this);
    const status = `lock_status_${this.temporaries}`;
    this.temporaries += 1;
    this.emit(`int ${status} = jbc_recordlocku(${handle}, ${key}, ${setting});`);
    recordReadArms(this, opening, status, setting);
  } else if (
    this.word === 'READ' ||
    (['READU', 'READL', 'READXML', 'READXMLU'].includes(this.word) &&
      !this.matrices.has(this.word) &&
      !ASSIGNMENT_PREFIXES.has(this.following!.word))
  ) {
    readRecordStatement(this);
  } else if (
    ['READV', 'READVU', 'READVL'].includes(this.word) &&
    !this.matrices.has(this.word) &&
    !ASSIGNMENT_PREFIXES.has(this.following!.word)
  ) {
    readvStatement(this);
  } else if (
    ['READLIST', 'WRITELIST', 'GETLIST', 'DELETELIST'].includes(this.word) &&
    !this.matrices.has(this.word) &&
    !ASSIGNMENT_PREFIXES.has(this.following!.word)
  ) {
    savedListStatement(this);
  } else if (
    this.word === 'FORMLIST' &&
    !this.matrices.has(this.word) &&
    !ASSIGNMENT_PREFIXES.has(this.following!.word)
  ) {
    this.advance();
    const source = this.temporary(expression(this));
    const dest = selectList(this, 'TO', { quotedNumber: true });
    const setting = fileSetting(this);
    this.emit(`jbc_formlist(${source}, ${dest}, ${setting});`);
  } else if (
    this.word === 'SELECTE' &&
    !this.matrices.has(this.word) &&
    !ASSIGNMENT_PREFIXES.has(this.following!.word)
  ) {
    this.advance();
    const dest = selectList(this, 'TO', { quotedNumber: true });
    const setting = fileSetting(this);
    this.emit(`jbc_selecte(${dest}, ${setting});`);
  } else if (
    (SELECT_WORDS.has(this.word) || this.word === 'READNEXT' || this.word === 'CLEARSELECT') &&
    !this.matrices.has(this.word) &&
    !ASSIGNMENT_PREFIXES.has(this.following!.word)
  ) {
    if (SELECT_WORDS.has(this.word)) {
      selectStatement(this);
    } else if (this.word === 'CLEARSELECT') {
      clearselectStatement(this);
    } else {
      const opening = this.current;
      conditionalArms(this, opening, readnextCall(this));
    }
  } else if (
    ['READT', 'REWIND', 'WEOF', 'WRITET'].includes(this.word) &&
    !this.matrices.has(this.word) &&
    !ASSIGNMENT_PREFIXES.has(this.following!.word)
  ) {
    tapeStatement(this);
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
    sequentialStatement(this);
  } else if (
    this.word === 'OPEN' ||
    (this.word === 'OPENPATH' && !this.matrices.has(this.word) && !ASSIGNMENT_PREFIXES.has(this.following!.word))
  ) {
    openStatement(this);
  } else if (this.word === 'CLOSE' && !this.matrices.has(this.word) && !ASSIGNMENT_PREFIXES.has(this.following!.word)) {
    closeStatement(this);
  } else if (this.word === 'STATUS' && this.following!.kind === 'name' && !this.matrices.has(this.word)) {
    statusStatement(this);
  } else if (
    this.word === 'WRITE' ||
    (['WRITEU', 'WRITEV', 'WRITEVU'].includes(this.word) &&
      !this.matrices.has(this.word) &&
      !ASSIGNMENT_PREFIXES.has(this.following!.word))
  ) {
    writeStatement(this);
  } else if (this.word === 'BEGIN') {
    caseStatement(this);
  } else if (this.word === 'CALL') {
    callStatement(this);
  } else if (this.word === 'IF') {
    conditional(this);
  } else if (this.word === 'FOR') {
    forStatement(this);
  } else if (this.word === 'CONTINUE') {
    continueStatement(this);
  } else if (this.word === 'LOOP') {
    loopStatement(this);
  } else if (
    this.word === 'ASSIGN' &&
    !ASSIGNMENT_PREFIXES.has(this.following!.word) &&
    !(this.matrices.has(this.word) && this.following!.word === '(')
  ) {
    const opening = this.current;
    this.advance();
    const value = this.temporary(expression(this));
    this.expect('TO');
    this.expect('SYSTEM');
    this.expect('(');
    const key = expression(this);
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
    clearStatement(this);
  } else if (
    this.word === 'DATA' &&
    !ASSIGNMENT_PREFIXES.has(this.following!.word) &&
    !(this.matrices.has(this.word) && this.following!.word === '(')
  ) {
    this.advance();
    while (true) {
      this.emit(`jbc_data(${expression(this)});`);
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
    executeStatement(this, stops);
  } else if (
    this.word === 'HUSH' &&
    !ASSIGNMENT_PREFIXES.has(this.following!.word) &&
    !(this.matrices.has(this.word) && this.following!.word === '(')
  ) {
    const opening = this.current;
    this.hostOnly(opening);
    this.advance();
    this.usesHush = true;
    let state;
    if (['ON', 'OFF'].includes(this.word)) {
      state = (this.word as string) === 'ON' ? '"1"' : '"0"';
      this.advance();
    } else if (!this.word || OUTPUT_END.has(this.word) || stops.has(this.word)) {
      // jbccom's HUSH takes ON, OFF or an expression.
      if (!this.tafjSyntax) {
        this.error('HUSH requires ON, OFF or an expression', opening);
      }
      state = 'NULL';
    } else {
      state = expression(this);
    }
    this.emit(`jbc_hush(${state}, ${this.location(opening)});`);
  } else if (
    this.word === 'ECHO' &&
    !ASSIGNMENT_PREFIXES.has(this.following!.word) &&
    !(this.matrices.has(this.word) && this.following!.word === '(')
  ) {
    this.hostOnly(this.current);
    this.advance();
    this.terminal = true;
    let state;
    if (['ON', 'OFF'].includes(this.word)) {
      state = Number((this.word as string) === 'ON');
      this.advance();
    } else {
      state = `jbc_truth(${expression(this)})`;
    }
    this.emit(`jbc_echo(${state});`);
  } else if (
    this.word === 'SLEEP' &&
    !ASSIGNMENT_PREFIXES.has(this.following!.word) &&
    !(this.matrices.has(this.word) && this.following!.word === '(')
  ) {
    const opening = this.current;
    this.advance();
    this.usesSleep = true;
    const duration = !this.word || OUTPUT_END.has(this.word) ? '"1"' : expression(this);
    this.emit(`jbc_sleep(${duration}, ${this.location(opening)});`);
  } else if (this.statementWord('RQM')) {
    // RQM is SLEEP under another name (guide, RQM).
    const opening = this.current;
    this.advance();
    this.usesSleep = true;
    const duration = !this.word || OUTPUT_END.has(this.word) ? '"1"' : expression(this);
    this.emit(`jbc_sleep(${duration}, ${this.location(opening)});`);
  } else if (this.statementWord('OUT')) {
    const opening = this.current;
    this.advance();
    this.emit(`jbc_out(${expression(this)}, ${this.location(opening)});`);
  } else if (this.statementWord('INPUTNULL')) {
    this.advance();
    this.emit(`jbc_inputnull(${expression(this)});`);
  } else if (this.statementWord('LOCK')) {
    // One process holds every execution lock it asks for, as TAFC
    // PB201214 lets a program take the same lock twice.
    const opening = this.current;
    this.advance();
    const lock = expression(this);
    this.emit(`(void)(${lock});`);
    if (['THEN', 'ELSE'].includes(this.word)) {
      conditionalArms(this, opening, '1');
    }
  } else if (this.statementWord('UNLOCK')) {
    this.advance();
    if (this.word && !OUTPUT_END.has(this.word)) {
      this.emit(`(void)(${expression(this)});`);
    }
  } else if (this.statementWord('PROCREAD')) {
    // No jCL program starts a jbcc program, so PROCREAD takes ELSE.
    const opening = this.current;
    this.advance();
    this.identifier();
    if (['THEN', 'ELSE'].includes(this.word)) {
      conditionalArms(this, opening, '0');
    }
  } else if (this.statementWord('PROCWRITE')) {
    this.advance();
    this.emit(`(void)(${expression(this)});`);
  } else if (this.statementWord('PAUSE')) {
    const opening = this.current;
    this.hostOnly(opening);
    this.advance();
    this.usesSleep = true;
    const timeout = !this.word || OUTPUT_END.has(this.word) ? 'NULL' : expression(this);
    this.emit(`jbc_pause(${timeout}, ${this.location(opening)});`);
  } else if (this.statementWord('WAKE')) {
    this.advance();
    this.emit(`jbc_wake(${expression(this)});`);
  } else if (this.statementWord('IN')) {
    const opening = this.current;
    this.hostOnly(opening, 'IN');
    this.terminal = true;
    this.advance();
    const target = this.identifier();
    const slot = variableSlot(this, target);
    let timeout = 'NULL';
    const timed = this.word === 'FOR';
    if (timed) {
      this.advance();
      timeout = String(expression(this));
    }
    const call = `jbc_in(&${slot}, ${timeout}, ${this.location(opening)})`;
    if (!this.matrices.has(target.word)) {
      this.assigned.add(target.word);
    }
    // TAFC PB201214 takes THEN and ELSE only after IN ... FOR,
    // and requires one of them there.
    if (timed && ['THEN', 'ELSE'].includes(this.word)) {
      conditionalArms(this, opening, call);
    } else if (!timed && this.tafcArm('IN')) {
      conditionalArms(this, opening, call);
    } else {
      if (timed) {
        this.tafcRejects('IN FOR without THEN or ELSE', opening);
      }
      this.emit(`${call};`);
    }
  } else if (this.statementWord('CHAIN') || this.statementWord('ENTER')) {
    const opening = this.current;
    this.hostOnly(opening);
    this.usesExecute = this.usesHashedFiles = true;
    this.advance();
    let command;
    if (opening.word === 'ENTER' && this.word === '@') {
      // ENTER @name: the program name is in the variable name.
      this.advance();
      const token = this.current;
      this.advance();
      command = this.readVariable(token);
    } else if (opening.word === 'ENTER' && this.current.kind === 'name' && !this.names.has(this.word)) {
      command = cString(this.word);
      this.advance();
    } else {
      command = expression(this);
    }
    this.emit(`jbc_chain(${command}, ${this.location(opening)});`);
  } else if (this.statementWord('COLLECTDATA')) {
    // The PASSDATA of the EXECUTE that ran this program, else ''.
    this.advance();
    const target = this.identifier();
    const slot = variableSlot(this, target);
    if (!this.matrices.has(target.word)) {
      this.assigned.add(target.word);
    }
    this.emit(`jbc_assign_value(&${slot}, jbc_collectdata());`);
  } else if (this.statementWord('RTNDATA')) {
    // For the RTNDATA clause of the EXECUTE that ran this program.
    this.advance();
    this.emit(`jbc_rtndata(${expression(this)});`);
  } else if (this.statementWord('PRINTERR')) {
    const opening = this.current;
    this.advance();
    this.emit(`jbc_printerr(${expression(this)}, ${this.location(opening)});`);
  } else if (this.statementWord('GROUPSTORE')) {
    groupstoreStatement(this);
  } else if (
    this.word === 'MSLEEP' &&
    !ASSIGNMENT_PREFIXES.has(this.following!.word) &&
    !(this.matrices.has(this.word) && this.following!.word === '(')
  ) {
    const opening = this.current;
    this.advance();
    this.usesSleep = true;
    const duration = !this.word || OUTPUT_END.has(this.word) ? '"1"' : expression(this);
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
        ignoredExpression(this);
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
    this.hostOnly(opening);
    this.emit(`jbc_inputclear(${this.location(opening)});`);
  } else if (
    this.word === 'GET' &&
    !this.matrices.has(this.word) &&
    this.following!.word === '(' &&
    this.tokens.length > 1 &&
    this.tokens[1]!.word === 'ARG.'
  ) {
    getArgumentStatement(this);
  } else if (
    ['INPUT', 'PROMPT'].includes(this.word) &&
    !this.matrices.has(this.word) &&
    !ASSIGNMENT_PREFIXES.has(this.following!.word)
  ) {
    const opening = this.current;
    this.advance();
    this.terminal = true;
    if (opening.word === 'PROMPT') {
      this.emit(`jbc_input_prompt = ${expression(this)};`);
    } else {
      let cursor = 'NULL';
      if (this.word === '@' && this.following!.word === '(') {
        const position = this.current;
        this.advance();
        cursor = String(cursorExpression(this, position));
        if ((this.word as string) === ':') {
          this.advance();
        }
      }
      const target = this.identifier();
      const slot = variableSlot(this, target);
      let limit = 'NULL';
      const omittedBefore = this.omittedConcatenations;
      if (this.word === ',') {
        this.advance();
        limit = String(expression(this, 1, new Set([...OUTPUT_END, 'FOR', '_'])));
        if (this.word === ',') {
          // The fill characters of the input field, as in
          // INPUT @(17,2):X,50,'_..':_ (TAFC PB201214 compiles
          // it); jbcc reads the line without drawing them.
          this.advance();
          const fill = expression(this, 1, new Set([...OUTPUT_END, 'FOR', '_']));
          this.emit(`(void)${fill};`);
        }
      }
      let suppress = this.omittedConcatenations !== omittedBefore;
      if (CONCATENATION.has(this.word)) {
        suppress = true;
        this.advance();
      }
      let discardExcess = this.word === '_';
      if (discardExcess) {
        // Without a length TAFC PB201214 takes the underscore
        // and reads a whole line.
        if (limit === 'NULL') {
          discardExcess = false;
        }
        this.advance();
        if (!suppress && CONCATENATION.has(this.word)) {
          suppress = true;
          this.advance();
        }
      }
      let timeout = 'NULL';
      if (this.word === 'FOR') {
        this.hostOnly(opening, 'timed INPUT');
        this.advance();
        timeout = String(expression(this));
      }
      const call =
        `jbc_input(&${slot}, ${cursor}, ${limit}, ${Number(suppress)}, ${Number(discardExcess)}, ` +
        `${timeout}, ${this.location(opening)})`;
      this.assigned.add(target.word);
      if (timeout === 'NULL') {
        this.emit(call + ';');
      } else {
        conditionalArms(this, opening, call);
      }
    }
  } else if (
    ['HEADING', 'HEADINGE', 'HEADINGN', 'FOOTING', 'PAGE'].includes(this.word) &&
    !this.matrices.has(this.word) &&
    !ASSIGNMENT_PREFIXES.has(this.following!.word)
  ) {
    reportStatement(this);
  } else if (this.word === 'PRINTER' && ['ON', 'OFF', 'CLOSE', 'RESET'].includes(this.following!.word)) {
    printerStatement(this);
  } else if (
    ['CRT', 'PRINT'].includes(this.word) ||
    (this.word === 'DISPLAY' &&
      !ASSIGNMENT_PREFIXES.has(this.following!.word) &&
      !(this.matrices.has(this.word) && this.following!.word === '('))
  ) {
    printStatement(this);
  } else if (
    this.word === '@' &&
    (RECORD_VARIABLES.has(this.following!.word) || SESSION_VARIABLES.has(this.following!.word))
  ) {
    this.advance();
    this.knownSystemName();
    const recordSlot = RECORD_VARIABLES.get(this.word);
    const slot = recordSlot || SESSION_VARIABLES.get(this.word)!;
    this.advance();
    this.expect('=');
    this.emit(`jbc_assign_value(&${slot}, ${expression(this)});`);
  } else if (this.word === '@' && this.following!.word === 'USER.ROOT') {
    const target = this.current;
    this.usesSession = true;
    this.advance();
    this.advance();
    this.expect('=');
    this.emit(`jbc_set_user_root(${expression(this)}, ${this.location(target)});`);
  } else if (this.word === 'CALLC' && this.following!.word === 'JBASESubroutineExist') {
    this.emit(`(void)${subroutineExistsCall(this)};`);
  } else if (
    this.functions.has(this.word) &&
    this.following!.word === '(' &&
    !this.usesMatrix(this.word, this.following!.word)
  ) {
    functionCall(this);
  } else if (isUtfCall(this, this.word)) {
    this.emit(`(void)${utfCall(this, { statement: true })};`);
  } else if (
    this.following!.word === '(' &&
    componentCallMember(this, this.word) !== null &&
    !this.usesMatrix(this.word, '(')
  ) {
    componentCall(this, this.identifier());
  } else if (this.cFunctions.has(this.word) && this.following!.word === '(') {
    this.emit(`(void)${cFunctionCall(this)};`);
  } else if (STEP_OPERATORS.has(this.word)) {
    prefixStep(this, true);
  } else if (this.current.kind === 'name') {
    const start = this.current;
    const assignments: ForAssignments | null = this.forAssignments.length ? this.forAssignments.at(-1)! : null;
    const firstRead = assignments ? assignments.reads.length : 0;
    this.advance();
    const matrix = this.usesMatrix(start.word, this.word);
    let var_ = matrix ? matrixSlot(this, start, false, true) : null;
    const indices = assignmentIndices(this);
    let substring: string | null = null;
    let delimited = false;
    if (this.word === '[') {
      const location = this.location(this.current);
      const bounds = bracketArguments(this, 1, 3);
      delimited = bounds.length === 3;
      if (bounds.length === 1) {
        bounds.unshift('NULL');
      }
      substring = `${bounds.join(', ')}, ${location}`;
    }
    const operator = this.current;
    if (STEP_OPERATORS.has(this.word)) {
      if (indices || substring) {
        this.error('increment and decrement require a variable or matrix element');
      }
      this.advance();
      stepValue(this, start, operator, var_ || this.variable(start.word));
      return;
    }
    if (!ASSIGNMENTS.has(this.word)) {
      this.error(`unsupported statement '${start.word}'`, start);
    }
    this.advance();
    let value = expression(this);
    var_ = var_ || this.variable(start.word);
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
        !this.maybeAssigned.has(start.word) &&
        !this.hasUnstructuredJumps
      ) {
        this.unassignedRead(start, `unassigned variable '${start.word}'`);
      }
      previous = String(this.checkedRead(var_, start));
    }
    if (indices && (substring || compound)) {
      text = this.temporary(`jbc_array(${previous}, ${indices}, NULL)`);
    }
    if (compound) {
      let old = indices ? text : previous;
      if (delimited) {
        text = old;
      } else {
        if (substring) {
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
          value = arithmetic(this, operator, old, value, operator.word[0]!);
        }
      }
    }
    if (delimited) {
      const append = Number(operator.word === ':=');
      value = this.temporary(`jbc_field_replace(${text}, ${substring}, ${value}, ${append})`);
    } else if (substring) {
      value = this.temporary(`jbc_substring(${text}, ${substring}, ${value})`);
    }
    if (indices) {
      value = this.temporary(`jbc_array(${base}, ${indices}, ${value})`);
    }
    this.emit(`jbc_assign_value(&${var_}, ${value});`);
    if (!matrix) {
      this.assigned.add(start.word);
      if (
        assignments &&
        !compound &&
        !assignments.reads.slice(firstRead).some(([, token]) => token.word === start.word)
      ) {
        assignments.initializers.add(start.word);
      }
    }
  } else {
    this.error('expected an assignment, CRT or IF');
  }
};

Compiler.prototype.statementBoundaryIsTarget = function (this: Compiler): boolean {
  // Assignments and labels can use words that also end a statement sequence.
  return (
    ASSIGNMENT_PREFIXES.has(this.following!.word) ||
    (this.matrices.has(this.word) && this.following!.word === '(') ||
    isLabel(this.current, this.following!)
  );
};

Compiler.prototype.sequence = function (this: Compiler, stops: Set<string>, opening: Token | null = null): void {
  const enclosingStops = this.statementStops;
  this.statementStops = stops;
  while (
    !stops.has(this.word) ||
    (this.word === 'END' && isLabel(this.current, this.following!)) ||
    (LOOP_BOUNDARIES.has(this.word) && opening!.word !== 'LOOP' && this.statementBoundaryIsTarget())
  ) {
    if (this.word === '') {
      this.error(`unterminated ${opening!.word}`, opening!);
    }
    if ([';', '\n'].includes(this.word)) {
      this.advance();
      continue;
    }
    if (isLabel(this.current, this.following!)) {
      // jbccom takes a label only at the start of a line, not after
      // a semicolon (TAFC PB201214: X = 1; L: Y = 2 is an error).
      const before = this.previous ?? null;
      if (!this.tafjSyntax && before != null && before.word === ';' && before.line === this.current.line) {
        this.error('a label must start a line');
      }
      const token = localLabel(this);
      if (this.labels.has(token.word)) {
        this.error('duplicate label', token);
      }
      this.labels.set(token.word, [...this.forStack]);
      this.emit(`label_${labelNumber(this, token.word)}: ;`);
      continue;
    }
    this.statement(stops);
    if (!stops.has(this.word) && ![';', '\n'].includes(this.word)) {
      this.error(`unexpected '${this.word}'`);
    }
  }
  this.statementStops = enclosingStops;
};

Compiler.prototype.parseUnit = function (this: Compiler, tokens: Token[]): void {
  this.hasExpressionWrites = tokens.some(
    (t, i) =>
      (t.kind === 'symbol' && STEP_OPERATORS.has(t.word)) ||
      (t.kind === 'name' && EXPRESSION_WRITES.has(t.word) && tokens[i + 1]!.word === '(') ||
      (this.componentMembers.size > 0 &&
        t.kind === 'name' &&
        tokens[i + 1]!.word === '(' &&
        componentCallMember(this, t.word) !== null) ||
      (t.word === 'CALLC' && tokens[i + 1]!.word === 'JBASESubroutineExist'),
  );
  this.hasUnstructuredJumps = tokens.some(
    (t, n) =>
      t.kind === 'name' &&
      (['GOTO', 'GOSUB'].includes(t.word) ||
        (t.word === 'RETURN' && n + 1 < tokens.length && tokens[n + 1]!.word === 'TO')),
  );
  // GO is also a legal identifier. Resolve tentative assignment diagnostics
  // once we know whether any use actually emitted a jump.
  this.possibleGo = tokens.some(
    (t, i) => t.kind === 'name' && t.word === 'GO' && ['name', 'number'].includes(tokens[i + 1]!.kind),
  );
  this.pendingAssignmentError = null;
  this.tokens = [...tokens];
  this.advance();
  while (this.word === '\n') {
    this.advance();
  }
  if (['SUBROUTINE', 'SUB', 'FUNCTION'].includes(this.word)) {
    const header = this.word;
    this.isFunction = header === 'FUNCTION';
    this.advance();
    this.routine = this.isFunction ? this.identifier() : subroutineName(this);
    if (this.routine.word.startsWith('"')) {
      this.tafcRejects(`a double-quoted ${header} name`, this.routine);
    }
    if (this.word === '(') {
      this.advance();
      if ((this.word as string) === ')') {
        this.tafcRejects(`empty parentheses after ${header} name`);
      }
      while ((this.word as string) !== ')') {
        const [param, isMatrix] = parameter(this);
        if (this.formals.has(param.word)) {
          this.error('duplicate parameter', param);
        }
        const i = this.formals.size;
        this.formals.set(param.word, isMatrix);
        if (isMatrix) {
          this.reservedName(param.word, param);
          this.matrices.set(param.word, new Matrix(`arg${i}`, null));
        } else {
          this.reservedName(param.word, param);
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
  for (const [token, shape, block] of matrixDeclarations(tokens)) {
    if (!this.formals.has(token.word)) {
      this.matrices.set(token.word, new Matrix(`declared_matrix${index}`, shape, block));
      this.pendingMatrices.set(token.word, token);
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
      printStderr(`${token.path}:${token.line}:${token.column}: warning: END after the final END ignored`);
      this.advance();
      while ([';', '\n'].includes(this.word)) {
        this.advance();
      }
    }
    if (this.word) {
      this.error('unexpected text after final END');
    }
  }
  // Set by this.sequence(), which TypeScript cannot see.
  const pending = this.pendingAssignmentError as readonly [string, Token] | null;
  if (pending && !this.hasGoto) {
    const [message, token] = pending;
    this.error(message, token);
  }
  if (this.hasGoto) {
    // GOTO makes the deferred-read warnings unreliable; keep the
    // component warnings, which do not depend on control flow.
    const kept = this.warnings.filter(
      (w: string) =>
        w.includes("warning: table '") || w.includes('for testing') || w.includes('not declared by its component'),
    );
    this.warnings.splice(0, this.warnings.length, ...kept);
  }
  for (const token of this.pendingMatrices.values()) {
    this.error(`expected a declaration of '${token.word}'`, token);
  }
  for (const [name, target] of this.returnTargets) {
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

Compiler.prototype.resetSkippedSteps = function (
  this: Compiler,
  target: string,
  activeFors: readonly number[],
): string {
  // A jump can enter a loop that ran before. Discard its stale STEP.
  const entered = this.labels.get(target)!;
  let out = '';
  for (let depth = 1; depth <= entered.length; depth++) {
    const loop = entered[depth - 1]!;
    if (this.savedSteps.has(loop) && !sameItems(entered.slice(0, depth), activeFors.slice(0, depth))) {
      out += `${this.savedSteps.get(loop)} = NULL; `;
    }
  }
  return out;
};

Compiler.prototype.renderUnit = function (
  this: Compiler,
  memoryFiles: Iterable<string> = [],
  memoryDicts: Iterable<string> = [],
  memoryLocks: Iterable<readonly [string, string]> = [],
): string {
  const u = this.unit;
  const fields = routineParameters([...this.formals.values()]).map((arg) => arg + ';');
  if (this.isFunction) {
    fields.push('const char *result;');
  }
  const localScalars: string[] = [];
  for (const [name, var_] of this.names) {
    if (!this.formals.has(name) && !this.commonScalars.has(name)) {
      localScalars.push(var_);
    }
  }
  fields.push(...localScalars.map((var_) => `jbc_variable ${var_.split('->')[1]};`));
  fields.push(...[...this.commons.values()].map((b) => `jbc_variable *${b.field};`));
  fields.push(
    ...[...this.matrices.values()].filter((m) => m.shape != null).map((m) => `struct jbc_slots *${m.field};`),
  );
  fields.push(...[...this.matParameterStorage].sort(compareCodePoints).map((field) => `struct jbc_slots *${field};`));
  const lines: string[] = [
    `struct frame_${u} {`,
    ...(fields.length ? fields : ['char unused;']).map((f) => '    ' + f),
    '};',
  ];
  if (this.clearAssignments != null) {
    lines.push(`static void clear_locals_${u}(struct frame_${u} *frame)`, '{', '    (void)frame;');
    lines.push(...localScalars.map((var_) => `    jbc_assign_value(&${var_}, "0");`));
    for (const field of this.localArrays.keys()) {
      lines.push(
        `    if (frame->${field}) jbc_matrix_fill(frame->${field}->values, ` + `frame->${field}->count, "0");`,
      );
    }
    lines.push('}');
  }
  lines.push(`static int body_${u}(struct frame_${u} *frame, int entry)`, '{');
  lines.push('    (void)frame;', '    (void)entry;');
  if (this.loops !== 0 || this.hasGoto || (this.returnTargets.size > 0 && this.gosubSites.size > 0)) {
    lines.push('    struct jbc_buffer *entry_mark = jbc_buffers;');
    for (const step of [...this.savedSteps.values(), ...this.forCandidates]) {
      lines.push(`    const char *${step} = NULL;`);
    }
    const roots = [...this.names.values()].map((var_) => '&' + var_ + '.value');
    roots.push(...[...this.savedSteps.values()].map((step) => '&' + step));
    roots.push(...this.forCandidates.map((name: string) => '&' + name));
    roots.push('NULL');
    lines.push('    const char **live[] = {' + roots.join(', ') + '};');
  }
  if (this.labels.size > 0) {
    lines.push('    switch (entry) {');
    for (const name of this.labels.keys()) {
      const n = this.targets.get(name);
      lines.push(`    case ${n}: goto label_${n};`);
    }
    lines.push('    }');
  }
  for (let i = 0; i < this.body.length; i++) {
    let line = this.body[i]!;
    if (this.gosubSites.has(i) && this.returnTargets.size > 0) {
      const indent = '    ' + line.slice(0, line.length - line.trimStart().length);
      lines.push(indent + '{');
      lines.push(indent + '    int resume = ' + line.trimStart());
      lines.push(indent + '    if (resume) {');
      lines.push(indent + '        jbc_collect(entry_mark, live);');
      lines.push(indent + '        switch (resume) {');
      const activeFors = this.gosubSites.get(i)!;
      for (const name of this.returnTargets.keys()) {
        const n = this.targets.get(name);
        const resets = this.resetSkippedSteps(name, activeFors);
        lines.push(indent + `        case ${n}: ${resets}goto label_${n};`);
      }
      lines.push(indent + '        }', indent + '    }', indent + '}');
    } else {
      if (this.gotoSites.has(i)) {
        const [gotoTarget, gotoFors] = this.gotoSites.get(i)!;
        const resets = this.resetSkippedSteps(gotoTarget, gotoFors);
        if (resets) {
          const indent = ' '.repeat(line.length - line.trimStart().length);
          line = indent + resets + line.trimStart();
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
  if (!this.routine && !this.prime) {
    lines.push('    jbc_emulation_prime = 0;');
  }
  for (const [name, block] of this.commons) {
    lines.push(`    frame.${block.field} = jbc_storage(${block.shapes.length}, ${cString(name)});`);
    lines.push(...block.initializers.map((init: string) => '    ' + init));
  }
  for (const [field, static_] of this.localArrays) {
    if (static_ != null) {
      const [bounds, location] = static_;
      lines.push(
        `    frame.${field} = jbc_matrix_storage(NULL, NULL, ${bounds.length}, ` +
          `(const int[]){${bounds.map(String).join(', ')}}, NULL, ${location});`,
      );
    }
  }
  if (!this.routine) {
    // The default select list an EXECUTE caller passed.
    lines.push('    jbc_init_lists();');
    if (this.usesStartupClock) {
      lines.push('    jbc_init_startup_clock();');
    }
    if (this.usesSession) {
      lines.push('    jbc_init_session();');
    }
    if (this.needsArguments) {
      lines.push('    jbc_init_arguments(argc, argv);');
    }
    for (const [section, names] of [
      ['', memoryFiles],
      ['DICT', memoryDicts],
    ] as const) {
      for (const name of names) {
        lines.push(`    jbc_create_memory_file(${cString(section)}, ${cString(name)});`);
      }
    }
    for (const [name, key] of memoryLocks) {
      lines.push(`    jbc_seed_memory_lock(${cString(name)}, ${cString(key)});`);
    }
  }
  // Each unit runs at its own precision: the first PRECISION in it, or
  // 4. A routine restores its caller's on return (observed TAFC run).
  if (this.routine) {
    lines.push('    int saved_precision = jbc_precision;');
  }
  const precision = this.defaultPrecision == null ? DEFAULT_PRECISION : this.defaultPrecision;
  lines.push(`    jbc_precision = ${precision};`);
  const seqScope = Boolean(this.routine) && (this.usesSequential || this.calls.length > 0 || this.hasIndirectCall);
  if (seqScope) {
    lines.push('#ifdef JBC_SEQUENTIAL', '    ++jbc_seq_depth;', '#endif');
  }
  lines.push(`    body_${u}(&frame, 0);`);
  if (this.opensLocalFiles) {
    lines.push('    jbc_close_local_files(&frame);');
  }
  if (this.routine) {
    lines.push('    jbc_precision = saved_precision;');
  }
  if (this.isFunction) {
    lines.push('    *result = frame.result ? frame.result : "";');
  }
  for (const field of this.localArrays.keys()) {
    lines.push(`    if (frame.${field}) jbc_release(frame.${field}->values);`);
  }
  for (const field of [...this.matParameterStorage].sort(compareCodePoints)) {
    lines.push(`    if (frame.${field}) jbc_release(frame.${field}->values);`);
  }
  if (seqScope) {
    const roots: string[] = [];
    let i = 0;
    for (const matrix of this.formals.values()) {
      if (!matrix) {
        roots.push(`&arg${i}->value`);
      }
      i += 1;
    }
    if (this.isFunction) {
      roots.push('result');
    }
    roots.push('NULL');
    lines.push(
      '#ifdef JBC_SEQUENTIAL',
      '    jbc_leave_sequential((const char **[]){' + roots.join(', ') + '});',
      '#endif',
    );
  }
  if (!this.routine) {
    lines.push('    jbc_finish();', '    return 0;');
  }
  return [...lines, '}', ''].join('\n');
};
