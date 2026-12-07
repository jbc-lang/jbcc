// Files and records: OPEN, CLOSE, READ, WRITE, DELETE and their
// variants, record locks, the ON ERROR, LOCKED, THEN and ELSE arms of
// file statements, transactions, sequential files and tape units.

import type { Compiler } from './compiler.ts';
import { type Expr, Token } from '../core.ts';
import {
  OUTPUT_END,
  RECORD_READS,
  RECORD_VARIABLES,
  SEQUENTIAL_CHECKED,
  TAFC_FILE_VARIABLE_STATEMENTS,
} from '../tables.ts';
import { cString } from '../text.ts';
import { retainAll } from './sets.ts';
import { checkedMatrix, matrixName, matrixSlot } from './matrices.ts';
import { clause, conditionalArms } from './control-flow.ts';
import { variableSlot } from './assignment.ts';
import { expression, ignoredExpression } from './expressions.ts';

export function openStatement(c: Compiler): void {
  const opening = c.current;
  c.features.hashedFiles = true;
  c.advance();
  let section: Expr = '""';
  let name = expression(c);
  if (c.word === ',') {
    c.advance();
    section = c.temporary(name);
    name = expression(c);
  }
  let slot = 'jbc_default_file';
  let scope = 'NULL';
  if (c.word === 'TO') {
    c.advance();
    const settingClause =
      (c.word as string) === 'SETTING' &&
      c.following!.kind === 'name' &&
      !['THEN', 'ELSE', 'SETTING', 'ON'].includes(c.following!.word);
    const errorClause = (c.word as string) === 'ON' && c.following!.word === 'ERROR';
    if ((c.word as string) !== 'THEN' && (c.word as string) !== 'ELSE' && !settingClause && !errorClause) {
      const target = c.identifier();
      slot = variableSlot(c, target);
      c.assigned.add(target.word);
      const matrix = c.matrices.get(target.word);
      if (
        c.routine &&
        !c.formals.has(target.word) &&
        !c.commonScalars.has(target.word) &&
        !(matrix && matrix!.commonBlock !== null && matrix!.commonBlock !== undefined)
      ) {
        c.opensLocalFiles = true;
        scope = 'frame';
      }
    }
  }
  const setting = fileSetting(c);
  const status = `open_status_${c.temporaries}`;
  c.temporaries += 1;
  c.emit(`int ${status} = jbc_open_file(${section}, ${name}, &${slot}, ${scope}, ${setting});`);
  recordReadArms(c, opening, status);
}

export function closeStatement(c: Compiler): void {
  const opening = c.current;
  c.advance();
  let multiple = false;
  while (true) {
    const target = c.identifier();
    const slot = variableSlot(c, target);
    const call = `jbc_close_file(&${slot})`;
    if (!multiple && c.word === 'ON') {
      c.advance();
      c.expect('ERROR');
      c.emit(`if (!${call}) {`);
      const before = new Set<string>(c.assigned);
      clause(c, opening);
      retainAll(c.assigned, before);
      c.emit('}');
      return;
    }
    // CLOSE of a variable that holds no file does nothing, as in
    // TAFC PB201214 (tests/tafc/close-not-file.b).
    c.emit(`${call};`);
    if (c.word !== ',') {
      return;
    }
    c.advance();
    multiple = true;
  }
}

export function statusStatement(c: Compiler): void {
  const opening = c.current;
  c.advance();
  const target = c.identifier();
  const slot = variableSlot(c, target);
  c.expect('FROM');
  const handle = expression(c);
  const setting = fileSetting(c);
  c.assigned.add(target.word);
  c.features.session = true; // field 30 is the user
  const call = `jbc_file_status(${handle}, &${slot}, ${setting}, ${c.location(opening)})`;
  conditionalArms(c, opening, call);
}

/** The name TAFC gives a file variable in NOT_FILE_VAR: the
 * variable's, or (UNKNOWN) for the default file or an expression. */
export function handleName(c: Compiler, start: Token | null = null): void {
  if (start !== null && start !== undefined && start.equals(c.previous) && start.kind === 'name') {
    c.fileHandleName = cString(start.word);
  } else {
    c.fileHandleName = cString('(UNKNOWN)');
  }
}

export function fileHandleExpression(c: Compiler): Expr {
  const start = c.current;
  const handle = expression(c);
  handleName(c, start);
  return handle;
}

export function optionalFileHandle(c: Compiler): Expr {
  if (OUTPUT_END.has(c.word) || ['', 'SETTING', 'ON', 'LOCKED'].includes(c.word)) {
    handleName(c);
    return 'jbc_default_file.value';
  }
  c.fileHandleName = cString(c.following!.word !== '(' ? c.word : '(UNKNOWN)');
  const target = c.identifier();
  if (c.matrices.has(target.word)) {
    return c.checkedRead(matrixSlot(c, target, true), target);
  }
  return c.readVariable(target);
}

export function fileKey(c: Compiler, opening: Token | null = null): [Expr, Expr] {
  const start = c.current;
  const key = expression(c);
  if (c.word === ',') {
    if (
      opening !== null &&
      opening !== undefined &&
      TAFC_FILE_VARIABLE_STATEMENTS.has(opening.word) &&
      !(start.kind === 'name' && (start.equals(c.previous) || (c.matrices.has(start.word) && c.previous!.word === ')')))
    ) {
      c.tafcRejects(`a file after ${opening.word} that is not a variable`, start);
    }
    handleName(c, start);
    c.advance();
    return [key, expression(c)];
  }
  handleName(c);
  return ['jbc_default_file.value', key];
}

export function fieldFileKey(c: Compiler): [Expr, Expr, Expr] {
  const start = c.current;
  let key: Expr = expression(c);
  const previous = c.previous;
  c.expect(',');
  let field: Expr = expression(c);
  let handle: Expr = 'jbc_default_file.value';
  handleName(c);
  if (c.word === ',') {
    c.advance();
    c.fileHandleName = start.equals(previous) && start.kind === 'name' ? cString(start.word) : cString('(UNKNOWN)');
    [handle, key, field] = [key, field, expression(c)];
  }
  return [handle, key, field];
}

export function recordReadDestination(c: Compiler): [string | null, string] {
  if (c.word === '@') {
    c.advance();
    if (!RECORD_VARIABLES.has(c.word)) {
      c.error('expected @ID, @RECORD or @FILENAME as a record read destination');
    }
    const slot = RECORD_VARIABLES.get(c.word)!;
    c.advance();
    return [null, slot];
  }
  const target = c.identifier();
  return [target.word, variableSlot(c, target)];
}

export function readRecordStatement(c: Compiler): void {
  const opening = c.current;
  c.advance();
  const [target, out] = recordReadDestination(c);
  c.expect('FROM');
  const [handle, key] = fileKey(c, opening);
  const setting = fileSetting(c);
  // READL takes a shared lock; within one process it holds the record
  // as READU does (TAFC PB201214, tests/tafc/shared-locks.b).
  const update = opening.word === 'READU' || opening.word === 'READXMLU' || opening.word === 'READL';
  if (update && c.word === 'WAIT') {
    c.error('READU WAIT requires a backend with timed locks');
  }
  const status = `read_status_${c.temporaries}`;
  c.temporaries += 1;
  if (opening.word === 'READXML' || opening.word === 'READXMLU') {
    // The transform uses the file's DICT @READXML style sheet.
    const reason = cString(`${opening.word} requires an XML backend`);
    c.emit(
      `int ${status} = jbc_readxml(${handle}, ${key}, &${out}, ${setting}, ` + `${reason}, ${c.location(opening)});`,
    );
    if (target !== null) {
      c.assigned.add(target);
    }
    recordReadArms(c, opening, status);
    return;
  }
  const fn = opening.word === 'READL' ? 'jbc_readl' : update ? 'jbc_readu' : 'jbc_read_record';
  c.emit(`int ${status} = ${fn}(${handle}, ${key}, &${out}, ${setting});`);
  if (target !== null) {
    c.assigned.add(target);
  }
  recordReadArms(c, opening, status);
}

export function recordReadArms(c: Compiler, opening: Token, status: string, setting: Expr = 'NULL'): void {
  const before = new Set<string>(c.assigned);
  const branches: Set<string>[] = [];
  if (c.word === 'ON') {
    c.advance();
    c.expect('ERROR');
    c.emit(`if (${status} > 128) {`);
    clause(c, opening, new Set(['LOCKED', 'THEN', 'ELSE', '\n']));
    branches.push(c.assigned);
    c.assigned = new Set<string>(before);
    c.emit('} else {');
    c.depth += 1;
  } else if (opening.word === 'OSREAD') {
    c.emit(`if (${status} > 128) jbc_numeric_error(${c.location(opening)}, "OSREAD failed");`);
  } else if (RECORD_READS.has(opening.word) || SEQUENTIAL_CHECKED.has(opening.word)) {
    const args = fileFailureArguments(c, opening);
    c.emit(`if (${status} > 128) jbc_check_file(${args});`);
  }
  const sequentialOpen = ['OPENSEQ', 'OPENDEV', 'OSOPEN', 'DELETESEQ'].includes(opening.word);
  if (
    sequentialOpen ||
    ['READU', 'READL', 'READXMLU', 'READVU', 'READVL', 'MATREADU', 'RECORDLOCKU'].includes(opening.word)
  ) {
    if (c.word === 'LOCKED') {
      c.advance();
      c.emit(`if (${status} == JBC_LOCKED) {`);
      clause(c, opening, new Set(['THEN', 'ELSE', '\n']));
      branches.push(c.assigned);
      c.assigned = new Set<string>(before);
      c.emit('} else {');
      c.depth += 1;
    } else if (!sequentialOpen) {
      // Without LOCKED the statement waits for another process.
      // The call was emitted before the arms were seen, so the
      // flag goes around it now, on its line: the jump sites
      // count the lines of the body.
      const declaration = `int ${status} = `;
      for (let at = c.body.length - 1; at > -1; at--) {
        if (c.body[at]!.trimStart().startsWith(declaration)) {
          c.body[at] = `jbc_lock_waits = 1; ${c.body[at]!.trimStart()} ` + 'jbc_lock_waits = 0;';
          break;
        }
      }
      c.emit(
        `if (${status} == JBC_LOCKED) jbc_numeric_error(${c.location(opening)}, ` +
          `"${opening.word} cannot wait for a simulated foreign lock");`,
      );
    }
  }
  if (opening.word === 'RECORDLOCKU' && !c.tafcArm('RECORDLOCKU')) {
    if (String(setting) === 'NULL') {
      c.emit(`if (${status}) ${fileFailed(c, opening)}`);
    }
  } else if (['WEOFSEQ', 'FLUSH', 'NOBUF'].includes(opening.word) && c.word !== 'THEN' && c.word !== 'ELSE') {
    if (String(setting) === 'NULL') {
      c.emit(`if (${status}) ${fileFailed(c, opening)}`);
    }
  } else {
    conditionalArms(c, opening, `!${status}`);
  }
  for (const branch of [...branches].reverse()) {
    c.depth -= 1;
    c.emit('}');
    retainAll(c.assigned, branch);
  }
}

export function readvStatement(c: Compiler): void {
  const opening = c.current;
  c.advance();
  const [target, out] = recordReadDestination(c);
  c.expect('FROM');
  const [handle, key, field] = fieldFileKey(c);
  const setting = fileSetting(c);
  const status = `readv_status_${c.temporaries}`;
  c.temporaries += 1;
  const update =
    new Map<string, number>([
      ['READVU', 1],
      ['READVL', 2],
    ]).get(opening.word) ?? 0;
  c.emit(
    `int ${status} = jbc_read_field(${handle}, ${key}, ${field}, &${out}, ` +
      `${setting}, ${update}, ${c.location(opening)});`,
  );
  if (target !== null) {
    c.assigned.add(target);
  }
  recordReadArms(c, opening, status);
}

export function matrixFileStatement(c: Compiler): void {
  const opening = c.current;
  c.advance();
  const target = matrixName(c);
  const matrix = checkedMatrix(c, target);
  const writing = opening.word === 'MATWRITE' || opening.word === 'MATWRITEU';
  if (writing) {
    if (c.word !== 'TO' && c.word !== 'ON') {
      c.error('expected TO or ON after MATWRITE matrix');
    }
    c.advance();
  } else {
    c.expect('FROM');
  }
  const [handle, key] = fileKey(c, opening);
  const setting = fileSetting(c);
  const args = `${handle}, ${key}, ${matrix.base}, ${matrix.rank}, ${matrix.limits}`;
  if (!writing) {
    const status = `matread_status_${c.temporaries}`;
    c.temporaries += 1;
    const update = opening.word === 'MATREADU' ? 1 : 0;
    c.emit(`int ${status} = jbc_matread(${args}, ${matrix.count}, ${setting}, ${update});`);
    recordReadArms(c, opening, status);
    return;
  }
  const keepLock = opening.word === 'MATWRITEU' ? 1 : 0;
  const call = `jbc_matwrite(${args}, ${setting}, ${keepLock}, ${cString(target.word)}, ${c.location(opening)})`;
  if (c.word === 'ON') {
    c.advance();
    c.expect('ERROR');
    const status = `matwrite_status_${c.temporaries}`;
    c.temporaries += 1;
    c.emit(`int ${status} = ${call};`);
    c.emit(`if (${status} != 0 && ${status} != 128) {`);
    const before = new Set<string>(c.assigned);
    clause(c, opening);
    retainAll(c.assigned, before);
    c.emit('}');
  } else if (String(setting) === 'NULL') {
    c.emit(`if (${call}) ${fileFailed(c, opening)}`);
  } else {
    c.emit(`${call};`);
  }
}

export function writeStatement(c: Compiler): void {
  const opening = c.current;
  c.advance();
  const op = opening.word;
  const value = expression(c);
  if (c.word !== 'ON' && c.word !== 'TO') {
    c.error(`expected ON or TO after ${op} value`);
  }
  c.advance();
  if (op === 'WRITEV' || op === 'WRITEVU') {
    const [handle, key, field] = fieldFileKey(c);
    const setting = fileSetting(c);
    const keepLock = op === 'WRITEVU' ? 1 : 0;
    const call =
      `jbc_write_field(${handle}, ${key}, ${field}, ${value}, ${setting}, ` + `${keepLock}, ${c.location(opening)})`;
    fileErrorArm(c, opening, call, setting);
    return;
  }
  const [handle, key] = fileKey(c, opening);
  const setting = fileSetting(c);
  const keepLock = op === 'WRITEU' ? 1 : 0;
  const call = `jbc_write_record(${handle}, ${key}, ${value}, ${setting}, ${keepLock})`;
  if (op === 'WRITE' && c.tafcArm('WRITE')) {
    conditionalArms(c, opening, call);
  } else {
    fileErrorArm(c, opening, call, setting);
  }
}

export function deleteStatement(c: Compiler): void {
  const opening = c.current;
  c.advance();
  const [handle, key] = fileKey(c);
  const setting = fileSetting(c);
  fileErrorAndLockArms(c, opening, `jbc_delete_record(${handle}, ${key}, ${setting})`, setting);
}

export function clearfileStatement(c: Compiler): void {
  const opening = c.current;
  c.advance();
  const handle = optionalFileHandle(c);
  const setting = fileSetting(c);
  fileErrorAndLockArms(c, opening, `jbc_clear_file(${handle}, ${setting})`, setting);
}

export function fileLockStatement(c: Compiler): void {
  const opening = c.current;
  c.advance();
  const handle = optionalFileHandle(c);
  if (opening.word === 'FILEUNLOCK') {
    fileErrorArm(c, opening, `jbc_fileunlock(${handle})`, 'NULL');
  } else {
    const setting = fileSetting(c);
    fileErrorAndLockArms(c, opening, `jbc_filelock(${handle}, ${setting})`, setting);
  }
}

export function fileErrorAndLockArms(c: Compiler, opening: Token, call: string, setting: string): void {
  const before = new Set(c.assigned);
  // Python's local `switch` (a reserved word in JavaScript).
  const switch_ = c.body.length;
  c.emit(`switch (${call}) {`);
  c.emit('case 0: break;');
  c.emit('default: {');
  if (c.word === 'ON') {
    c.advance();
    c.expect('ERROR');
    clause(c, opening, new Set(['LOCKED', 'ELSE', '\n']));
    c.assigned = new Set(before);
  } else if (setting === 'NULL') {
    c.emit(`    ${fileFailed(c, opening)}`);
  }
  c.emit('    break;');
  c.emit('}');
  if (c.word === 'LOCKED') {
    c.advance();
    c.emit('case JBC_LOCKED: {');
    c.emit('    jbc_file_result(JBC_LOCKED);');
    if (setting !== 'NULL') {
      c.emit(`    jbc_assign_value(${setting}, "-2");`);
    }
    clause(c, opening);
    c.emit('    break;');
    c.emit('}');
    c.assigned = before;
  } else if (opening.word === 'FILELOCK') {
    // Without LOCKED it waits for another process (the runtime
    // clears the flag).
    c.body[switch_] = `jbc_lock_waits = 1; ${c.body[switch_]!.trimStart()}`;
  }
  c.emit('}');
}

export function fileErrorArm(c: Compiler, opening: Token, call: string, setting: string): void {
  if (c.word === 'ON') {
    c.advance();
    c.expect('ERROR');
    c.emit(`if (!${call}) {`);
    const before = new Set(c.assigned);
    clause(c, opening);
    retainAll(c.assigned, before);
    c.emit('}');
  } else if (setting === 'NULL') {
    c.emit(`if (!${call}) ${fileFailed(c, opening)}`);
  } else {
    c.emit(`${call};`);
  }
}

/** A failed file statement without ON ERROR: TAFC PB201214 stops with
 * NOT_FILE_VAR when the variable holds no file (tests/tafc/
 * runtime-errors.b), and jbcc reports other failures. */
export function fileFailed(c: Compiler, opening: Token): string {
  return `jbc_file_failed(${fileFailureArguments(c, opening)});`;
}

export function fileFailureArguments(c: Compiler, opening: Token): string {
  // getattr(self, 'file_handle_name', None) or c_string('(UNKNOWN)')
  const handleName = c.fileHandleName;
  let name = handleName ? (handleName as string) : cString('(UNKNOWN)');
  if (SEQUENTIAL_CHECKED.has(opening.word)) {
    name = 'NULL';
  }
  return `${name}, "${opening.word} failed", ${c.location(opening)}`;
}

export function fileSetting(c: Compiler): string {
  let setting = 'NULL';
  if (c.word === 'SETTING') {
    c.advance();
    const target = c.identifier();
    setting = '&' + variableSlot(c, target);
    c.assigned.add(target.word);
  }
  return setting;
}

export function transactionStatement(c: Compiler): void {
  const opening = c.current;
  c.advance();
  let name = opening.word;
  let sync = false;
  let note: Expr = 'NULL';
  if (name === 'TRANSACTION') {
    name += ' ' + c.word;
    c.tafcRejects(`${name}`, opening);
    c.advance();
  } else {
    sync = name === 'TRANSTART' && c.word === 'SYNC';
    if (sync) {
      c.advance();
    }
    if (!OUTPUT_END.has(c.word) && c.word !== '' && c.word !== 'THEN') {
      note = expression(c);
    }
  }
  const message = cString(`${name} requires a transaction backend`);
  const call = `jbc_transaction(${Number(sync)}, ${note}, ${c.location(opening)}, ${message})`;
  if (name === 'TRANSACTION ABORT') {
    c.emit(call + ';');
  } else {
    conditionalArms(c, opening, call);
  }
}

export function sequentialStatement(c: Compiler): void {
  const opening = c.current;
  c.hostOnly(opening);
  const op = opening.word;
  c.advance();
  c.features.sequential = true;
  let call: string;
  if (op === 'OPENSEQ' || op === 'OPENDEV' || op === 'OSOPEN') {
    const osopen = op === 'OSOPEN';
    const existing = c.word === 'EXISTING';
    if (existing) {
      c.advance();
    }
    const append = c.word === 'APPEND';
    if (append) {
      c.advance();
    }
    let path: Expr = expression(c);
    let name: Expr = 'NULL';
    if (c.word === ',') {
      c.advance();
      path = c.temporary(path);
      name = expression(c);
    }
    let mode = 'SEQ_READ_WRITE';
    if (c.word === 'READONLY' || (osopen && c.word === 'WRITEONLY')) {
      mode = c.word === 'READONLY' ? 'SEQ_READ_ONLY' : 'SEQ_WRITE_ONLY';
      c.advance();
    }
    c.expect('TO');
    const target = c.identifier();
    const slot = variableSlot(c, target);
    c.assigned.add(target.word);
    call = `jbc_openseq(${path}, ${name}, ${Number(existing)}, ${Number(append)}, ${mode}, ${Number(osopen)}, &${slot})`;
  } else if (op === 'READSEQ' || op === 'READBLK') {
    const target = c.identifier();
    const slot = variableSlot(c, target);
    c.expect('FROM');
    const handle = expression(c);
    c.assigned.add(target.word);
    if (op === 'READBLK') {
      c.expect(',');
      const size = expression(c);
      call = `jbc_readblk(${handle}, ${size}, &${slot}, ${c.location(opening)})`;
    } else {
      call = `jbc_readseq(${handle}, &${slot})`;
    }
  } else if (op === 'OSBREAD') {
    const [target, slot] = recordReadDestination(c);
    c.expect('FROM');
    const handle = c.temporary(expression(c, 1, [], false, ['AT', 'LENGTH']));
    let offset = 'NULL';
    if (c.word !== 'AT') {
      c.tafcRejects('OSBREAD without AT');
    }
    if (c.word === 'AT') {
      c.advance();
      offset = c.temporary(expression(c, 1, [], false, ['LENGTH']));
    }
    c.expect('LENGTH');
    const length = expression(c);
    if (target !== null && target !== undefined) {
      c.assigned.add(target);
    }
    call = `jbc_osbread(${handle}, ${offset}, ${length}, &${slot})`;
  } else if (op === 'OSBWRITE') {
    const value = c.temporary(expression(c));
    if (c.word !== 'ON' && c.word !== 'TO') {
      c.error('expected ON or TO after OSBWRITE value');
    }
    c.advance();
    const handle = c.temporary(expression(c, 1, [], false, ['AT', 'NODELAY']));
    let offset: Expr = 'NULL';
    if ((c.word as string) !== 'AT') {
      c.tafcRejects('OSBWRITE without AT');
    }
    if ((c.word as string) === 'AT') {
      c.advance();
      offset = expression(c, 1, [], false, ['NODELAY']);
    }
    const nodelay = (c.word as string) === 'NODELAY';
    if (nodelay) {
      c.advance();
    }
    call = `jbc_osbwrite(${handle}, ${offset}, ${value}, ${Number(nodelay)})`;
  } else if (op === 'OSWRITE') {
    const value = c.temporary(expression(c));
    const append = c.word === 'APPEND';
    if (append) {
      c.advance();
    }
    if (c.word !== 'ON' && c.word !== 'TO') {
      c.error('expected ON or TO after OSWRITE value');
    }
    c.advance();
    const path = expression(c);
    call = `jbc_oswrite(${path}, ${value}, ${Number(append)})`;
  } else if (op === 'OSDELETE') {
    const path = expression(c);
    call = `jbc_osdelete(${path})`;
  } else if (op === 'DELETESEQ') {
    let path: Expr = expression(c);
    let name: Expr = 'NULL';
    if (c.word === ',') {
      c.advance();
      path = c.temporary(path);
      name = expression(c);
    }
    call = `jbc_deleteseq(${path}, ${name})`;
  } else if (op === 'TTYGET') {
    const target = c.identifier();
    const slot = variableSlot(c, target);
    c.expect('FROM');
    const handle = expression(c);
    c.assigned.add(target.word);
    call = `jbc_ttyget(${handle}, &${slot})`;
  } else if (op === 'TTYSET') {
    const value = c.temporary(expression(c));
    c.expect('ON');
    const handle = expression(c);
    call = `jbc_ttyset(${handle}, ${value})`;
  } else if (op === 'OSREAD') {
    const [target, slot] = recordReadDestination(c);
    c.expect('FROM');
    const path = expression(c);
    if (target !== null && target !== undefined) {
      c.assigned.add(target);
    }
    call = `jbc_osread(${path}, &${slot})`;
  } else if (op === 'TIMEOUT') {
    const handle = c.temporary(expression(c));
    c.expect(',');
    const seconds = expression(c);
    c.emit(`jbc_timeout(${handle}, ${seconds}, ${c.location(opening)});`);
    return;
  } else if (op === 'SEEK') {
    const handle = expression(c);
    let offset: Expr = '"0"';
    let origin: Expr = '"0"';
    if (c.word === ',') {
      c.advance();
      offset = expression(c);
      if (c.word === ',') {
        c.advance();
        origin = expression(c);
      }
    }
    call = `jbc_seek(${handle}, ${offset}, ${origin}, ${c.location(opening)})`;
  } else if (op === 'CREATE') {
    call = `jbc_createseq(${expression(c)}, ${c.location(opening)})`;
  } else if (op === 'FLUSH') {
    call = `jbc_flushseq(${expression(c)}, ${c.location(opening)})`;
  } else if (op === 'NOBUF') {
    call = `jbc_nobuf(${expression(c)})`;
  } else if (op === 'WEOFSEQ') {
    const target = c.identifier();
    let handle: Expr;
    if (c.matrices.has(target.word)) {
      handle = c.checkedRead(matrixSlot(c, target, true), target);
    } else {
      handle = c.readVariable(target);
    }
    call = `jbc_weofseq(${handle})`;
  } else if (op === 'CLOSESEQ' || op === 'OSCLOSE') {
    const target = c.identifier();
    const slot = variableSlot(c, target);
    call = `jbc_closeseq(&${slot})`;
    if (c.word === 'ON') {
      c.advance();
      c.expect('ERROR');
      const before = new Set(c.assigned);
      c.emit(`if (!${call}) {`);
      clause(c, opening);
      retainAll(c.assigned, before);
      c.emit('}');
    } else if (c.tafcArm(op)) {
      conditionalArms(c, opening, call);
    } else if (c.atProgramEnd()) {
      // TAFC PB201214 reports a failed CLOSESEQ when the next
      // statement starts, so one that ends the program is silent
      // (tests/tafc/closeseq-last.b).
      c.emit(`${call};`);
    } else {
      c.emit(`if (!${call}) ${fileFailed(c, opening)}`);
    }
    return;
  } else {
    const value = expression(c);
    const append = op !== 'WRITEBLK' && c.word === 'APPEND';
    if (append) {
      c.advance();
    }
    if (c.word !== 'ON' && c.word !== 'TO') {
      c.error(`expected ON or TO after ${op} value`);
    }
    c.advance();
    const handle = expression(c);
    if (op === 'WRITEBLK') {
      call = `jbc_writeblk(${handle}, ${value}, ${c.location(opening)})`;
    } else {
      call = `jbc_writeseq(${handle}, ${value}, ${Number(append)}, ${Number(op === 'WRITESEQF')})`;
    }
  }
  const setting = fileSetting(c);
  const status = `seq_status_${c.temporaries}`;
  c.temporaries += 1;
  c.emit(`int ${status} = ${call};`);
  if (setting !== 'NULL') {
    c.emit(`jbc_seq_setting(${setting}, ${status});`);
  }
  if (op === 'OSDELETE' && c.word !== 'ON') {
    // A failed OSDELETE without ON ERROR runs on (TAFC PB201214,
    // tests/tafc/os-file-status.b).
    c.emit(`(void)${status};`);
  } else if (['OSBREAD', 'OSBWRITE', 'OSWRITE', 'OSDELETE'].includes(op)) {
    fileErrorArm(c, opening, `!${status}`, 'NULL');
  } else if (op === 'CREATE' || op === 'SEEK') {
    if (op === 'SEEK') {
      // SEEK of a handle that holds no open file stops (TAFC
      // PB201214, tests/tafc/seek-pending.b).
      const arguments_ = fileFailureArguments(c, opening);
      c.emit(`if (${status} > 128) jbc_check_file(${arguments_});`);
    }
    conditionalArms(c, opening, `!${status}`);
  } else {
    recordReadArms(c, opening, status, setting);
  }
}

export function tapeUnit(c: Compiler): Expr | null {
  if (c.word !== 'UNIT') {
    return null;
  }
  c.advance();
  c.expect('(');
  const unit = expression(c);
  c.expect(')');
  return unit;
}

export function tapeChannel(c: Compiler, unit: Expr | null, keywords: readonly string[] = ['ON', 'FROM']): Expr {
  if (!keywords.includes(c.word)) {
    return unit !== null && unit !== undefined ? unit : '"0"';
  }
  c.advance();
  if (unit === null || unit === undefined) {
    return expression(c);
  }
  // The reference generator uses UNIT in preference to a trailing channel.
  ignoredExpression(c);
  return unit;
}

export function tapeStatement(c: Compiler): void {
  const opening = c.current;
  c.advance();
  const unit = tapeUnit(c);
  let call: string;
  if (opening.word === 'READT') {
    const target = c.identifier();
    const slot = variableSlot(c, target);
    const channel = tapeChannel(c, unit);
    c.assigned.add(target.word);
    call = `jbc_readt(&${slot}, ${channel}, ${c.location(opening)})`;
  } else if (opening.word === 'WRITET') {
    const record = c.temporary(expression(c));
    // jbccom's tape channel is ON or FROM (on_from); the guide's TO
    // is TAFJ syntax.
    const channel = tapeChannel(c, unit, c.tafjSyntax ? ['ON', 'TO', 'FROM'] : ['ON', 'FROM']);
    call = `jbc_writet(${record}, ${channel}, ${c.location(opening)})`;
  } else {
    const channel = tapeChannel(c, unit);
    call = `jbc_${opening.word.toLowerCase()}(${channel}, ${c.location(opening)})`;
  }
  conditionalArms(c, opening, call);
}
