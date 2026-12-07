// Statements: a sequence of statements up to its stop words, and the
// dispatch from a statement's first word to the code that compiles it.
// Assignments, labels and the shorter statements are compiled here.

import type { Compiler } from './compiler.ts';
import { Token } from '../core.ts';
import {
  ASSIGNMENTS,
  ASSIGNMENT_PREFIXES,
  CONCATENATION,
  LOOP_BOUNDARIES,
  OUTPUT_END,
  RECORD_VARIABLES,
  SELECT_WORDS,
  SESSION_VARIABLES,
  STEP_OPERATORS,
} from '../tables.ts';
import { isLabel } from '../lexer.ts';
import { cString } from '../text.ts';
import { ForAssignments } from '../matrix.ts';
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

export function sequence(c: Compiler, stops: Set<string>, opening: Token | null = null): void {
  const enclosingStops = c.statementStops;
  c.statementStops = stops;
  while (
    !stops.has(c.word) ||
    (c.word === 'END' && isLabel(c.current, c.following!)) ||
    (LOOP_BOUNDARIES.has(c.word) && opening!.word !== 'LOOP' && statementBoundaryIsTarget(c))
  ) {
    if (c.word === '') {
      c.error(`unterminated ${opening!.word}`, opening!);
    }
    if ([';', '\n'].includes(c.word)) {
      c.advance();
      continue;
    }
    if (isLabel(c.current, c.following!)) {
      // jbccom takes a label only at the start of a line, not after
      // a semicolon (TAFC PB201214: X = 1; L: Y = 2 is an error).
      const before = c.previous ?? null;
      if (!c.tafjSyntax && before != null && before.word === ';' && before.line === c.current.line) {
        c.error('a label must start a line');
      }
      const token = localLabel(c);
      if (c.labels.has(token.word)) {
        c.error('duplicate label', token);
      }
      c.labels.set(token.word, [...c.forStack]);
      c.emit(`label_${labelNumber(c, token.word)}: ;`);
      continue;
    }
    statement(c, stops);
    if (!stops.has(c.word) && ![';', '\n'].includes(c.word)) {
      c.error(`unexpected '${c.word}'`);
    }
  }
  c.statementStops = enclosingStops;
}

export function statement(c: Compiler, stops: Set<string>): void {
  if (c.current.kind === 'program_header') {
    c.advance();
  } else if (c.word === 'PROGRAM' && [';', '\n', ''].includes(c.following!.word)) {
    c.error('expected a program name', c.following!);
  } else if (c.word === 'MAT') {
    matrixAssignment(c);
  } else if (c.word === 'MATPARSE') {
    matparseStatement(c);
  } else if (
    ['MATREAD', 'MATREADU', 'MATWRITE', 'MATWRITEU'].includes(c.word) &&
    !c.matrices.has(c.word) &&
    !ASSIGNMENT_PREFIXES.has(c.following!.word)
  ) {
    matrixFileStatement(c);
  } else if (c.word === 'MATBUILD') {
    matbuildStatement(c);
  } else if (
    c.word === 'CONVERT' ||
    (['CHANGE', 'EREPLACE', 'SWAP'].includes(c.word) &&
      !c.matrices.has(c.word) &&
      !ASSIGNMENT_PREFIXES.has(c.following!.word))
  ) {
    changeOrConvertStatement(c);
  } else if (c.word === 'INS') {
    insStatement(c);
  } else if (c.word === 'DEL') {
    delStatement(c);
  } else if (c.word === 'REMOVE') {
    removeStatement(c);
  } else if (
    ['FIND', 'FINDSTR'].includes(c.word) &&
    !c.matrices.has(c.word) &&
    !ASSIGNMENT_PREFIXES.has(c.following!.word)
  ) {
    findStatement(c);
  } else if (c.word === 'LOCATE') {
    locateStatement(c);
  } else if (c.word === 'NULL') {
    c.advance();
  } else if (c.word === 'PRECISION') {
    const token = c.current;
    c.advance();
    c.setsPrecision = true;
    if (
      c.defaultPrecision == null &&
      c.current.kind === 'number' &&
      /^[0-9]+$/.test(c.word) &&
      c.following != null &&
      ['\n', ';', ''].includes(c.following.word)
    ) {
      c.defaultPrecision = Number(c.word);
      if (!Number.isSafeInteger(c.defaultPrecision)) {
        throw new Error(`PRECISION ${c.word} is too large`);
      }
      c.advance();
    } else {
      c.emit(`jbc_set_precision(${expression(c)}, ${c.location(token)});`);
    }
  } else if (c.word === 'DEFFUN') {
    c.advance();
    // `function` in the Python; a reserved word in TypeScript.
    const function_ = c.identifier();
    const kinds: boolean[] = [];
    c.expect('(');
    if ((c.word as string) !== ')') {
      kinds.push(parameter(c)[1]);
      while ((c.word as string) === ',') {
        c.advance();
        kinds.push(parameter(c)[1]);
      }
    }
    c.functions.set(function_.word, [...kinds]);
    c.expect(')');
  } else if (c.word === 'DEFC') {
    cFunctionDeclaration(c);
  } else if (['DIM', 'DIMENSION', 'COM', 'COMMON'].includes(c.word)) {
    declaration(c);
  } else if (
    ['GOSUB', 'GOTO'].includes(c.word) ||
    (c.word === 'GO' && !ASSIGNMENT_PREFIXES.has(c.following!.word) && c.following!.word !== '(')
  ) {
    const jump = jumpOperator(c);
    emitJump(c, localLabel(c), jump);
  } else if (
    c.word === 'ON' &&
    !ASSIGNMENT_PREFIXES.has(c.following!.word) &&
    !(c.matrices.has(c.word) && c.following!.word === '(')
  ) {
    indexedJump(c);
  } else if (c.word === 'RETURN') {
    const opening = c.current;
    c.advance();
    if ((c.word as string) === 'TO') {
      if (c.isFunction) {
        c.error('RETURN TO is not allowed in a FUNCTION', opening);
      }
      c.advance();
      const target = localLabel(c);
      if (!c.routine) {
        c.emit(`if (!entry) jbc_numeric_error(${c.location(opening)}, ` + '"RETURN TO without an outstanding GOSUB");');
      }
      c.returnTargets.set(target.word, target);
      c.emit(`return ${labelNumber(c, target.word)};`);
      return;
    }
    if (c.isFunction && !OUTPUT_END.has(c.word) && (c.word as string) !== '') {
      let value;
      if ((c.word as string) === '(' && c.following!.word === ')') {
        c.advance();
        c.advance();
        value = '""';
      } else {
        value = expression(c);
      }
      c.emit(`frame->result = ${value};`);
    }
    c.emit('return 0;');
  } else if (
    c.word === 'EXIT' ||
    (c.word === 'BREAK' && ([';', '\n'].includes(c.following!.word) || stops.has(c.following!.word)))
  ) {
    exitStatement(c);
  } else if (c.word === 'BREAK' && ['ON', 'OFF'].includes(c.following!.word) && !c.matrices.has(c.word)) {
    const opening = c.current;
    c.advance();
    c.hostOnly(opening);
    const enabled = Number((c.word as string) === 'ON');
    c.advance();
    c.features.terminal = true;
    c.emit(`jbc_break_key(${enabled}, ${c.location(opening)});`);
  } else if (c.word === 'DEBUG' && !c.matrices.has(c.word) && !ASSIGNMENT_PREFIXES.has(c.following!.word)) {
    const opening = c.current;
    c.advance();
    c.emit(`jbc_numeric_error(${c.location(opening)}, "DEBUG requires a jBC debugger");`);
  } else if (
    c.word === 'CALLJ' &&
    !ASSIGNMENT_PREFIXES.has(c.following!.word) &&
    !(c.matrices.has(c.word) && c.following!.word === '(')
  ) {
    calljStatement(c);
  } else if (
    ['TRANSTART', 'TRANSEND', 'TRANSABORT'].includes(c.word) &&
    !ASSIGNMENT_PREFIXES.has(c.following!.word) &&
    !(c.matrices.has(c.word) && c.following!.word === '(')
  ) {
    transactionStatement(c);
  } else if (c.word === 'TRANSACTION' && ['START', 'COMMIT', 'ABORT'].includes(c.following!.word)) {
    transactionStatement(c);
  } else if (
    ['STOP', 'ABORT'].includes(c.word) &&
    !ASSIGNMENT_PREFIXES.has(c.following!.word) &&
    !(c.matrices.has(c.word) && c.following!.word === '(')
  ) {
    terminationStatement(c, stops);
  } else if (
    ['DELETE', 'DELETEU', 'CLEARFILE'].includes(c.word) &&
    !c.matrices.has(c.word) &&
    !ASSIGNMENT_PREFIXES.has(c.following!.word)
  ) {
    if (['DELETE', 'DELETEU'].includes(c.word)) {
      deleteStatement(c);
    } else {
      clearfileStatement(c);
    }
  } else if (
    ['FILELOCK', 'FILEUNLOCK'].includes(c.word) &&
    !c.matrices.has(c.word) &&
    !ASSIGNMENT_PREFIXES.has(c.following!.word)
  ) {
    fileLockStatement(c);
  } else if (c.word === 'RELEASE' && !c.matrices.has(c.word) && !ASSIGNMENT_PREFIXES.has(c.following!.word)) {
    const opening = c.current;
    c.advance();
    const onError = (c.word as string) === 'ON' && c.following!.word === 'ERROR';
    const [handle, key] = onError || !c.word || OUTPUT_END.has(c.word) ? ['NULL', 'NULL'] : fileKey(c);
    const call = `jbc_release_lock(${handle}, ${key})`;
    if ((c.word as string) === 'ON') {
      fileErrorArm(c, opening, `jbc_file_succeeded(${call})`, 'NULL');
    } else {
      c.emit(`${call};`);
    }
  } else if (c.word === 'RECORDLOCKU' && !c.matrices.has(c.word) && !ASSIGNMENT_PREFIXES.has(c.following!.word)) {
    const opening = c.current;
    c.advance();
    const [handle, key] = fileKey(c);
    const setting = fileSetting(c);
    const status = `lock_status_${c.temporaries}`;
    c.temporaries += 1;
    c.emit(`int ${status} = jbc_recordlocku(${handle}, ${key}, ${setting});`);
    recordReadArms(c, opening, status, setting);
  } else if (
    c.word === 'READ' ||
    (['READU', 'READL', 'READXML', 'READXMLU'].includes(c.word) &&
      !c.matrices.has(c.word) &&
      !ASSIGNMENT_PREFIXES.has(c.following!.word))
  ) {
    readRecordStatement(c);
  } else if (
    ['READV', 'READVU', 'READVL'].includes(c.word) &&
    !c.matrices.has(c.word) &&
    !ASSIGNMENT_PREFIXES.has(c.following!.word)
  ) {
    readvStatement(c);
  } else if (
    ['READLIST', 'WRITELIST', 'GETLIST', 'DELETELIST'].includes(c.word) &&
    !c.matrices.has(c.word) &&
    !ASSIGNMENT_PREFIXES.has(c.following!.word)
  ) {
    savedListStatement(c);
  } else if (c.word === 'FORMLIST' && !c.matrices.has(c.word) && !ASSIGNMENT_PREFIXES.has(c.following!.word)) {
    c.advance();
    const source = c.temporary(expression(c));
    const dest = selectList(c, 'TO', { quotedNumber: true });
    const setting = fileSetting(c);
    c.emit(`jbc_formlist(${source}, ${dest}, ${setting});`);
  } else if (c.word === 'SELECTE' && !c.matrices.has(c.word) && !ASSIGNMENT_PREFIXES.has(c.following!.word)) {
    c.advance();
    const dest = selectList(c, 'TO', { quotedNumber: true });
    const setting = fileSetting(c);
    c.emit(`jbc_selecte(${dest}, ${setting});`);
  } else if (
    (SELECT_WORDS.has(c.word) || c.word === 'READNEXT' || c.word === 'CLEARSELECT') &&
    !c.matrices.has(c.word) &&
    !ASSIGNMENT_PREFIXES.has(c.following!.word)
  ) {
    if (SELECT_WORDS.has(c.word)) {
      selectStatement(c);
    } else if (c.word === 'CLEARSELECT') {
      clearselectStatement(c);
    } else {
      const opening = c.current;
      conditionalArms(c, opening, readnextCall(c));
    }
  } else if (
    ['READT', 'REWIND', 'WEOF', 'WRITET'].includes(c.word) &&
    !c.matrices.has(c.word) &&
    !ASSIGNMENT_PREFIXES.has(c.following!.word)
  ) {
    tapeStatement(c);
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
    ].includes(c.word) &&
    !c.matrices.has(c.word) &&
    !ASSIGNMENT_PREFIXES.has(c.following!.word)
  ) {
    sequentialStatement(c);
  } else if (
    c.word === 'OPEN' ||
    (c.word === 'OPENPATH' && !c.matrices.has(c.word) && !ASSIGNMENT_PREFIXES.has(c.following!.word))
  ) {
    openStatement(c);
  } else if (c.word === 'CLOSE' && !c.matrices.has(c.word) && !ASSIGNMENT_PREFIXES.has(c.following!.word)) {
    closeStatement(c);
  } else if (c.word === 'STATUS' && c.following!.kind === 'name' && !c.matrices.has(c.word)) {
    statusStatement(c);
  } else if (
    c.word === 'WRITE' ||
    (['WRITEU', 'WRITEV', 'WRITEVU'].includes(c.word) &&
      !c.matrices.has(c.word) &&
      !ASSIGNMENT_PREFIXES.has(c.following!.word))
  ) {
    writeStatement(c);
  } else if (c.word === 'BEGIN') {
    caseStatement(c);
  } else if (c.word === 'CALL') {
    callStatement(c);
  } else if (c.word === 'IF') {
    conditional(c);
  } else if (c.word === 'FOR') {
    forStatement(c);
  } else if (c.word === 'CONTINUE') {
    continueStatement(c);
  } else if (c.word === 'LOOP') {
    loopStatement(c);
  } else if (
    c.word === 'ASSIGN' &&
    !ASSIGNMENT_PREFIXES.has(c.following!.word) &&
    !(c.matrices.has(c.word) && c.following!.word === '(')
  ) {
    const opening = c.current;
    c.advance();
    const value = c.temporary(expression(c));
    c.expect('TO');
    c.expect('SYSTEM');
    c.expect('(');
    const key = expression(c);
    c.expect(')');
    c.emit(`jbc_assign_system(${value}, ${key}, ${c.location(opening)});`);
  } else if (c.word === 'CLEARDATA' && !c.matrices.has(c.word) && !ASSIGNMENT_PREFIXES.has(c.following!.word)) {
    c.advance();
    c.emit('jbc_cleardata();');
  } else if (c.word === 'CLEARCOMMON' && !c.matrices.has(c.word) && !ASSIGNMENT_PREFIXES.has(c.following!.word)) {
    c.advance();
    c.emit('jbc_clearcommon();');
  } else if (
    c.word === 'CLEAR' &&
    !ASSIGNMENT_PREFIXES.has(c.following!.word) &&
    !(c.matrices.has(c.word) && c.following!.word === '(')
  ) {
    clearStatement(c);
  } else if (
    c.word === 'DATA' &&
    !ASSIGNMENT_PREFIXES.has(c.following!.word) &&
    !(c.matrices.has(c.word) && c.following!.word === '(')
  ) {
    c.advance();
    while (true) {
      c.emit(`jbc_data(${expression(c)});`);
      if ((c.word as string) !== ',') {
        break;
      }
      c.advance();
    }
  } else if (
    ['EXECUTE', 'EXEC', 'PERFORM'].includes(c.word) &&
    !ASSIGNMENT_PREFIXES.has(c.following!.word) &&
    !(c.matrices.has(c.word) && c.following!.word === '(')
  ) {
    executeStatement(c, stops);
  } else if (
    c.word === 'HUSH' &&
    !ASSIGNMENT_PREFIXES.has(c.following!.word) &&
    !(c.matrices.has(c.word) && c.following!.word === '(')
  ) {
    const opening = c.current;
    c.hostOnly(opening);
    c.advance();
    c.features.hush = true;
    let state;
    if (['ON', 'OFF'].includes(c.word)) {
      state = (c.word as string) === 'ON' ? '"1"' : '"0"';
      c.advance();
    } else if (!c.word || OUTPUT_END.has(c.word) || stops.has(c.word)) {
      // jbccom's HUSH takes ON, OFF or an expression.
      if (!c.tafjSyntax) {
        c.error('HUSH requires ON, OFF or an expression', opening);
      }
      state = 'NULL';
    } else {
      state = expression(c);
    }
    c.emit(`jbc_hush(${state}, ${c.location(opening)});`);
  } else if (
    c.word === 'ECHO' &&
    !ASSIGNMENT_PREFIXES.has(c.following!.word) &&
    !(c.matrices.has(c.word) && c.following!.word === '(')
  ) {
    c.hostOnly(c.current);
    c.advance();
    c.features.terminal = true;
    let state;
    if (['ON', 'OFF'].includes(c.word)) {
      state = Number((c.word as string) === 'ON');
      c.advance();
    } else {
      state = `jbc_truth(${expression(c)})`;
    }
    c.emit(`jbc_echo(${state});`);
  } else if (
    c.word === 'SLEEP' &&
    !ASSIGNMENT_PREFIXES.has(c.following!.word) &&
    !(c.matrices.has(c.word) && c.following!.word === '(')
  ) {
    const opening = c.current;
    c.advance();
    c.features.sleep = true;
    const duration = !c.word || OUTPUT_END.has(c.word) ? '"1"' : expression(c);
    c.emit(`jbc_sleep(${duration}, ${c.location(opening)});`);
  } else if (c.statementWord('RQM')) {
    // RQM is SLEEP under another name (guide, RQM).
    const opening = c.current;
    c.advance();
    c.features.sleep = true;
    const duration = !c.word || OUTPUT_END.has(c.word) ? '"1"' : expression(c);
    c.emit(`jbc_sleep(${duration}, ${c.location(opening)});`);
  } else if (c.statementWord('OUT')) {
    const opening = c.current;
    c.advance();
    c.emit(`jbc_out(${expression(c)}, ${c.location(opening)});`);
  } else if (c.statementWord('INPUTNULL')) {
    c.advance();
    c.emit(`jbc_inputnull(${expression(c)});`);
  } else if (c.statementWord('LOCK')) {
    // One process holds every execution lock it asks for, as TAFC
    // PB201214 lets a program take the same lock twice.
    const opening = c.current;
    c.advance();
    const lock = expression(c);
    c.emit(`(void)(${lock});`);
    if (['THEN', 'ELSE'].includes(c.word)) {
      conditionalArms(c, opening, '1');
    }
  } else if (c.statementWord('UNLOCK')) {
    c.advance();
    if (c.word && !OUTPUT_END.has(c.word)) {
      c.emit(`(void)(${expression(c)});`);
    }
  } else if (c.statementWord('PROCREAD')) {
    // No jCL program starts a jbcc program, so PROCREAD takes ELSE.
    const opening = c.current;
    c.advance();
    c.identifier();
    if (['THEN', 'ELSE'].includes(c.word)) {
      conditionalArms(c, opening, '0');
    }
  } else if (c.statementWord('PROCWRITE')) {
    c.advance();
    c.emit(`(void)(${expression(c)});`);
  } else if (c.statementWord('PAUSE')) {
    const opening = c.current;
    c.hostOnly(opening);
    c.advance();
    c.features.sleep = true;
    const timeout = !c.word || OUTPUT_END.has(c.word) ? 'NULL' : expression(c);
    c.emit(`jbc_pause(${timeout}, ${c.location(opening)});`);
  } else if (c.statementWord('WAKE')) {
    c.advance();
    c.emit(`jbc_wake(${expression(c)});`);
  } else if (c.statementWord('IN')) {
    const opening = c.current;
    c.hostOnly(opening, 'IN');
    c.features.terminal = true;
    c.advance();
    const target = c.identifier();
    const slot = variableSlot(c, target);
    let timeout = 'NULL';
    const timed = c.word === 'FOR';
    if (timed) {
      c.advance();
      timeout = String(expression(c));
    }
    const call = `jbc_in(&${slot}, ${timeout}, ${c.location(opening)})`;
    if (!c.matrices.has(target.word)) {
      c.assigned.add(target.word);
    }
    // TAFC PB201214 takes THEN and ELSE only after IN ... FOR,
    // and requires one of them there.
    if (timed && ['THEN', 'ELSE'].includes(c.word)) {
      conditionalArms(c, opening, call);
    } else if (!timed && c.tafcArm('IN')) {
      conditionalArms(c, opening, call);
    } else {
      if (timed) {
        c.tafcRejects('IN FOR without THEN or ELSE', opening);
      }
      c.emit(`${call};`);
    }
  } else if (c.statementWord('CHAIN') || c.statementWord('ENTER')) {
    const opening = c.current;
    c.hostOnly(opening);
    c.features.execute = c.features.hashedFiles = true;
    c.advance();
    let command;
    if (opening.word === 'ENTER' && c.word === '@') {
      // ENTER @name: the program name is in the variable name.
      c.advance();
      const token = c.current;
      c.advance();
      command = c.readVariable(token);
    } else if (opening.word === 'ENTER' && c.current.kind === 'name' && !c.names.has(c.word)) {
      command = cString(c.word);
      c.advance();
    } else {
      command = expression(c);
    }
    c.emit(`jbc_chain(${command}, ${c.location(opening)});`);
  } else if (c.statementWord('COLLECTDATA')) {
    // The PASSDATA of the EXECUTE that ran this program, else ''.
    c.advance();
    const target = c.identifier();
    const slot = variableSlot(c, target);
    if (!c.matrices.has(target.word)) {
      c.assigned.add(target.word);
    }
    c.emit(`jbc_assign_value(&${slot}, jbc_collectdata());`);
  } else if (c.statementWord('RTNDATA')) {
    // For the RTNDATA clause of the EXECUTE that ran this program.
    c.advance();
    c.emit(`jbc_rtndata(${expression(c)});`);
  } else if (c.statementWord('PRINTERR')) {
    const opening = c.current;
    c.advance();
    c.emit(`jbc_printerr(${expression(c)}, ${c.location(opening)});`);
  } else if (c.statementWord('GROUPSTORE')) {
    groupstoreStatement(c);
  } else if (
    c.word === 'MSLEEP' &&
    !ASSIGNMENT_PREFIXES.has(c.following!.word) &&
    !(c.matrices.has(c.word) && c.following!.word === '(')
  ) {
    const opening = c.current;
    c.advance();
    c.features.sleep = true;
    const duration = !c.word || OUTPUT_END.has(c.word) ? '"1"' : expression(c);
    c.emit(`jbc_msleep(${duration}, ${c.location(opening)});`);
  } else if (c.word === 'RANDOMIZE' && !ASSIGNMENT_PREFIXES.has(c.following!.word) && !c.matrices.has(c.word)) {
    c.advance();
    if ((c.word as string) === '(') {
      c.advance();
      if ((c.word as string) !== ')') {
        ignoredExpression(c);
      }
      c.expect(')');
    }
  } else if (
    ['INPUTCLEAR', 'CLEARINPUT'].includes(c.word) &&
    !c.matrices.has(c.word) &&
    !ASSIGNMENT_PREFIXES.has(c.following!.word)
  ) {
    const opening = c.current;
    c.advance();
    c.features.terminal = true;
    c.hostOnly(opening);
    c.emit(`jbc_inputclear(${c.location(opening)});`);
  } else if (
    c.word === 'GET' &&
    !c.matrices.has(c.word) &&
    c.following!.word === '(' &&
    c.tokens.length > 1 &&
    c.tokens[1]!.word === 'ARG.'
  ) {
    getArgumentStatement(c);
  } else if (
    ['INPUT', 'PROMPT'].includes(c.word) &&
    !c.matrices.has(c.word) &&
    !ASSIGNMENT_PREFIXES.has(c.following!.word)
  ) {
    const opening = c.current;
    c.advance();
    c.features.terminal = true;
    if (opening.word === 'PROMPT') {
      c.emit(`jbc_input_prompt = ${expression(c)};`);
    } else {
      let cursor = 'NULL';
      if (c.word === '@' && c.following!.word === '(') {
        const position = c.current;
        c.advance();
        cursor = String(cursorExpression(c, position));
        if ((c.word as string) === ':') {
          c.advance();
        }
      }
      const target = c.identifier();
      const slot = variableSlot(c, target);
      let limit = 'NULL';
      const omittedBefore = c.omittedConcatenations;
      if (c.word === ',') {
        c.advance();
        limit = String(expression(c, 1, new Set([...OUTPUT_END, 'FOR', '_'])));
        if (c.word === ',') {
          // The fill characters of the input field, as in
          // INPUT @(17,2):X,50,'_..':_ (TAFC PB201214 compiles
          // it); jbcc reads the line without drawing them.
          c.advance();
          const fill = expression(c, 1, new Set([...OUTPUT_END, 'FOR', '_']));
          c.emit(`(void)${fill};`);
        }
      }
      let suppress = c.omittedConcatenations !== omittedBefore;
      if (CONCATENATION.has(c.word)) {
        suppress = true;
        c.advance();
      }
      let discardExcess = c.word === '_';
      if (discardExcess) {
        // Without a length TAFC PB201214 takes the underscore
        // and reads a whole line.
        if (limit === 'NULL') {
          discardExcess = false;
        }
        c.advance();
        if (!suppress && CONCATENATION.has(c.word)) {
          suppress = true;
          c.advance();
        }
      }
      let timeout = 'NULL';
      if (c.word === 'FOR') {
        c.hostOnly(opening, 'timed INPUT');
        c.advance();
        timeout = String(expression(c));
      }
      const call =
        `jbc_input(&${slot}, ${cursor}, ${limit}, ${Number(suppress)}, ${Number(discardExcess)}, ` +
        `${timeout}, ${c.location(opening)})`;
      c.assigned.add(target.word);
      if (timeout === 'NULL') {
        c.emit(call + ';');
      } else {
        conditionalArms(c, opening, call);
      }
    }
  } else if (
    ['HEADING', 'HEADINGE', 'HEADINGN', 'FOOTING', 'PAGE'].includes(c.word) &&
    !c.matrices.has(c.word) &&
    !ASSIGNMENT_PREFIXES.has(c.following!.word)
  ) {
    reportStatement(c);
  } else if (c.word === 'PRINTER' && ['ON', 'OFF', 'CLOSE', 'RESET'].includes(c.following!.word)) {
    printerStatement(c);
  } else if (
    ['CRT', 'PRINT'].includes(c.word) ||
    (c.word === 'DISPLAY' &&
      !ASSIGNMENT_PREFIXES.has(c.following!.word) &&
      !(c.matrices.has(c.word) && c.following!.word === '('))
  ) {
    printStatement(c);
  } else if (c.word === '@' && (RECORD_VARIABLES.has(c.following!.word) || SESSION_VARIABLES.has(c.following!.word))) {
    c.advance();
    c.knownSystemName();
    const recordSlot = RECORD_VARIABLES.get(c.word);
    const slot = recordSlot || SESSION_VARIABLES.get(c.word)!;
    c.advance();
    c.expect('=');
    c.emit(`jbc_assign_value(&${slot}, ${expression(c)});`);
  } else if (c.word === '@' && c.following!.word === 'USER.ROOT') {
    const target = c.current;
    c.features.session = true;
    c.advance();
    c.advance();
    c.expect('=');
    c.emit(`jbc_set_user_root(${expression(c)}, ${c.location(target)});`);
  } else if (c.word === 'CALLC' && c.following!.word === 'JBASESubroutineExist') {
    c.emit(`(void)${subroutineExistsCall(c)};`);
  } else if (c.functions.has(c.word) && c.following!.word === '(' && !c.usesMatrix(c.word, c.following!.word)) {
    functionCall(c);
  } else if (isUtfCall(c, c.word)) {
    c.emit(`(void)${utfCall(c, { statement: true })};`);
  } else if (c.following!.word === '(' && componentCallMember(c, c.word) !== null && !c.usesMatrix(c.word, '(')) {
    componentCall(c, c.identifier());
  } else if (c.cFunctions.has(c.word) && c.following!.word === '(') {
    c.emit(`(void)${cFunctionCall(c)};`);
  } else if (STEP_OPERATORS.has(c.word)) {
    prefixStep(c, true);
  } else if (c.current.kind === 'name') {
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
  } else {
    c.error('expected an assignment, CRT or IF');
  }
}

export function statementBoundaryIsTarget(c: Compiler): boolean {
  // Assignments and labels can use words that also end a statement sequence.
  return (
    ASSIGNMENT_PREFIXES.has(c.following!.word) ||
    (c.matrices.has(c.word) && c.following!.word === '(') ||
    isLabel(c.current, c.following!)
  );
}
