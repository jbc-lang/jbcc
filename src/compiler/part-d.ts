// Compiler methods record_read_destination … component_call
// (src/jbcc/compiler.py lines 4050–5195).

import { Compiler, isStop } from './core.ts';
import { type Expr, type Token, printStderr } from '../core.ts';
import { PyError, at, casefold, count, isascii, isdigit, pyEquals, pyInt, repr, tupleKey, upper } from '../py.ts';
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
import { type CallKinds, compatibleCallKinds, directArguments } from '../render.ts';
import { cString } from '../text.ts';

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
    recordReadDestination(): [string | null, string];
    readvStatement(): void;
    matrixFileStatement(): void;
    fileKey(opening?: Token | null): [Expr, Expr];
    fieldFileKey(): [Expr, Expr, Expr];
    readRecordStatement(): void;
    recordReadArms(opening: Token, status: string, setting?: Expr): void;
    selectList(keyword: string, options?: { quotedNumber?: boolean }): string;
    listOperand(assigning?: boolean, maximum?: number, options?: { quotedNumber?: boolean }): string;
    clearselectStatement(): void;
    savedListStatement(): void;
    selectStatement(): void;
    readnextCall(): string;
    closeStatement(): void;
    statusStatement(): void;
    openStatement(): void;
    writeStatement(): void;
    caseStatement(): void;
    reportStatement(): void;
    printerStatement(): void;
    printStatement(): void;
    beginLoop(): void;
    endLoopBody(): void;
    continueStatement(): void;
    exitStatement(): void;
    clearStatement(): void;
    terminationStatement(stops: ReadonlySet<string> | readonly string[]): void;
    endLoop(): Set<string> | null;
    guard(): Set<string>;
    forStatement(): void;
    guardedBody(opening: Token, terminator: string): Set<string> | null;
    loopStatement(): void;
    identifier(): Token;
    valueArgument(expression: Expr): string;
    scalarArgument(): [string, string | null];
    ioctlExpression(): string;
    subroutineExistsCall(): string;
    functionCall(): string | null;
    emitDirectCall(target: Token, args: string[], kinds: CallKinds, options?: { isFunction?: boolean }): string | null;
    componentCallMember(word: string): ComponentMember | null;
    componentConstant(word: string): ComponentMember | null;
    checkComponentAccess(target: Token, access: string, owner: string | null): void;
    isUtfCall(word: string): boolean;
    utfCall(options?: { statement?: boolean }): string;
    utfArguments(): string[];
    componentCall(target: Token, options?: { expression?: boolean }): string | null;
  }
}

Compiler.prototype.recordReadDestination = function (this: Compiler): [string | null, string] {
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
  return [target.word, this.variableSlot(target)];
};

Compiler.prototype.readvStatement = function (this: Compiler): void {
  const opening = this.current;
  this.advance();
  const [target, out] = this.recordReadDestination();
  this.expect('FROM');
  const [handle, key, field] = this.fieldFileKey();
  const setting = this.fileSetting();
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
  this.recordReadArms(opening, status);
};

Compiler.prototype.matrixFileStatement = function (this: Compiler): void {
  const opening = this.current;
  this.advance();
  const target = this.matrixName();
  const matrix = this.checkedMatrix(target);
  const writing = opening.word === 'MATWRITE' || opening.word === 'MATWRITEU';
  if (writing) {
    if (this.word !== 'TO' && this.word !== 'ON') {
      this.error('expected TO or ON after MATWRITE matrix');
    }
    this.advance();
  } else {
    this.expect('FROM');
  }
  const [handle, key] = this.fileKey(opening);
  const setting = this.fileSetting();
  const args = `${handle}, ${key}, ${matrix.base}, ${matrix.rank}, ${matrix.limits}`;
  if (!writing) {
    const status = `matread_status_${this.temporaries}`;
    this.temporaries += 1;
    const update = opening.word === 'MATREADU' ? 1 : 0;
    this.emit(`int ${status} = jbc_matread(${args}, ${matrix.count}, ${setting}, ${update});`);
    this.recordReadArms(opening, status);
    return;
  }
  const keepLock = opening.word === 'MATWRITEU' ? 1 : 0;
  const call = `jbc_matwrite(${args}, ${setting}, ${keepLock}, ${cString(target.word)}, ${this.location(opening)})`;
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
    this.emit(`if (${call}) ${this.fileFailed(opening)}`);
  } else {
    this.emit(`${call};`);
  }
};

Compiler.prototype.fileKey = function (this: Compiler, opening: Token | null = null): [Expr, Expr] {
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
      this.tafcRejects(`a file after ${opening.word} that is not a variable`, start);
    }
    this.handleName(start);
    this.advance();
    return [key, this.expression()];
  }
  this.handleName();
  return ['jbc_default_file.value', key];
};

Compiler.prototype.fieldFileKey = function (this: Compiler): [Expr, Expr, Expr] {
  const start = this.current;
  let key: Expr = this.expression();
  const previous = this.previous;
  this.expect(',');
  let field: Expr = this.expression();
  let handle: Expr = 'jbc_default_file.value';
  this.handleName();
  if (this.word === ',') {
    this.advance();
    this.fileHandleName =
      pyEquals(previous, start) && start.kind === 'name' ? cString(start.word) : cString('(UNKNOWN)');
    [handle, key, field] = [key, field, this.expression()];
  }
  return [handle, key, field];
};

Compiler.prototype.readRecordStatement = function (this: Compiler): void {
  const opening = this.current;
  this.advance();
  const [target, out] = this.recordReadDestination();
  this.expect('FROM');
  const [handle, key] = this.fileKey(opening);
  const setting = this.fileSetting();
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
    const reason = cString(`${opening.word} requires an XML backend`);
    this.emit(
      `int ${status} = jbc_readxml(${handle}, ${key}, &${out}, ${setting}, ` +
        `${reason}, ${this.location(opening)});`,
    );
    if (target !== null) {
      this.assigned.add(target);
    }
    this.recordReadArms(opening, status);
    return;
  }
  const fn = opening.word === 'READL' ? 'jbc_readl' : update ? 'jbc_readu' : 'jbc_read_record';
  this.emit(`int ${status} = ${fn}(${handle}, ${key}, &${out}, ${setting});`);
  if (target !== null) {
    this.assigned.add(target);
  }
  this.recordReadArms(opening, status);
};

Compiler.prototype.recordReadArms = function (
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
    const args = this.fileFailureArguments(opening);
    this.emit(`if (${status} > 128) jbc_check_file(${args});`);
  }
  const sequentialOpen = ['OPENSEQ', 'OPENDEV', 'OSOPEN', 'DELETESEQ'].includes(opening.word);
  if (
    sequentialOpen ||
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
    } else if (!sequentialOpen) {
      // Without LOCKED the statement waits for another process.
      // The call was emitted before the arms were seen, so the
      // flag goes around it now, on its line: the jump sites
      // count the lines of the body.
      const declaration = `int ${status} = `;
      for (let at = this.body.length - 1; at > -1; at--) {
        if (this.body[at]!.trimStart().startsWith(declaration)) {
          this.body[at] = `jbc_lock_waits = 1; ${this.body[at]!.trimStart()} ` + 'jbc_lock_waits = 0;';
          break;
        }
      }
      this.emit(
        `if (${status} == JBC_LOCKED) jbc_numeric_error(${this.location(opening)}, ` +
          `"${opening.word} cannot wait for a simulated foreign lock");`,
      );
    }
  }
  if (opening.word === 'RECORDLOCKU' && !this.tafcArm('RECORDLOCKU')) {
    if (String(setting) === 'NULL') {
      this.emit(`if (${status}) ${this.fileFailed(opening)}`);
    }
  } else if (
    ['WEOFSEQ', 'FLUSH', 'NOBUF'].includes(opening.word) &&
    this.word !== 'THEN' &&
    this.word !== 'ELSE'
  ) {
    if (String(setting) === 'NULL') {
      this.emit(`if (${status}) ${this.fileFailed(opening)}`);
    }
  } else {
    this.conditionalArms(opening, `!${status}`);
  }
  for (const branch of [...branches].reverse()) {
    this.depth -= 1;
    this.emit('}');
    intersectionUpdate(this.assigned, branch);
  }
};

Compiler.prototype.selectList = function (
  this: Compiler,
  keyword: string,
  { quotedNumber = false }: { quotedNumber?: boolean } = {},
): string {
  if (this.word !== keyword) {
    return '&jbc_select_lists[0]';
  }
  this.advance();
  return this.listOperand(keyword === 'TO', undefined, { quotedNumber: quotedNumber });
};

Compiler.prototype.listOperand = function (
  this: Compiler,
  assigning = false,
  maximum = 10,
  { quotedNumber = false }: { quotedNumber?: boolean } = {},
): string {
  const quoted = quotedNumber && this.current.kind === 'string';
  if (this.current.kind === 'number' || quoted) {
    const text = quoted ? this.word.slice(1, -1) : this.word;
    const stripped = text.replace(/^0+/, '');
    const number = stripped ? stripped : '0';
    if (!text || !isascii(number) || !isdigit(number)) {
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
  const slot = this.variableSlot(target);
  if (assigning) {
    this.assigned.add(target.word);
  }
  return '&' + slot;
};

Compiler.prototype.clearselectStatement = function (this: Compiler): void {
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
  if (this.word && !OUTPUT_END.has(this.word)) {
    slot = this.listOperand(false, 11);
  }
  this.emit(`jbc_clearselect(${slot}, ${this.location(opening)});`);
};

Compiler.prototype.savedListStatement = function (this: Compiler): void {
  const opening = this.current;
  this.hostOnly(opening);
  this.advance();
  this.usesSavedLists = true;
  if (opening.word === 'DELETELIST') {
    this.emit(`jbc_deletelist(${this.expression()}, ${this.location(opening)});`);
    return;
  }
  if (opening.word === 'GETLIST') {
    const name = this.temporary(this.expression());
    const dest = this.selectList('TO');
    const setting = this.fileSetting();
    this.conditionalArms(opening, `jbc_readlist(${name}, ${dest}, ${setting})`);
    return;
  }
  if (opening.word === 'WRITELIST') {
    const value = this.temporary(this.expression());
    if (this.word !== 'ON' && this.word !== 'TO') {
      this.error('expected ON or TO after WRITELIST value');
    }
    this.advance();
    const name = this.expression();
    const setting = this.fileSetting();
    this.fileErrorArm(opening, `jbc_writelist(${value}, ${name}, ${setting})`, setting);
    return;
  }
  const target = this.identifier();
  const slot = this.variableSlot(target);
  let name: Expr = '""';
  if (this.word === 'FROM') {
    this.advance();
    if ((this.word as string) === '0' && ['THEN', 'ELSE', 'SETTING'].includes(this.following!.word)) {
      this.advance();
    } else {
      name = this.expression();
    }
  }
  const setting = this.fileSetting();
  this.assigned.add(target.word);
  this.conditionalArms(opening, `jbc_readlist_from(${name}, &${slot}, ${setting})`);
};

Compiler.prototype.selectStatement = function (this: Compiler): void {
  const opening = this.current;
  this.advance();
  let source: Expr = 'NULL';
  const sortedSelection = opening.word.startsWith('SS');
  if (!OUTPUT_END.has(this.word) && !['', 'TO', 'SETTING'].includes(this.word)) {
    if (this.word !== 'ON' || this.following!.word !== 'ERROR') {
      // jbccom's SELECT takes a variable (ident_options), not an
      // expression: SELECT '10' TO L is a syntax error in TAFC.
      if (!this.tafjSyntax && this.current.kind !== 'name') {
        this.error(`${opening.word} takes a variable, not '${this.word}'`);
      }
      source = this.expression();
    }
  }
  const dest = this.selectList('TO');
  const setting = this.fileSetting();
  if (sortedSelection) {
    this.fileErrorArm(opening, `jbc_sselect(${source}, ${dest}, ${setting})`, setting);
    return;
  }
  const call = `jbc_select(${source}, ${dest}, ${setting})`;
  if (this.word === 'ON') {
    // TAFC PB201214 takes ON ERROR after SELECT too.
    this.fileErrorArm(opening, call, setting);
  } else if (String(setting) === 'NULL') {
    this.emit(
      `if (!${call}) jbc_numeric_error(${this.location(opening)}, "SELECT requires an open default file");`,
    );
  } else {
    this.emit(`${call};`);
  }
};

Compiler.prototype.readnextCall = function (this: Compiler): string {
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
    out = this.variableSlot(key);
  }
  let mv = 'NULL';
  if (this.word === ',') {
    this.advance();
    const target = this.identifier();
    mv = '&' + this.variableSlot(target);
    this.assigned.add(target.word);
  }
  const source = this.selectList('FROM');
  const setting = this.fileSetting();
  // A Token is a non-empty tuple, so `if key:` is a None test.
  if (key !== null) {
    this.assigned.add(key.word);
  }
  return `jbc_readnext(${source}, &${out}, ${mv}, ${setting}, ${this.location(opening)})`;
};

Compiler.prototype.closeStatement = function (this: Compiler): void {
  const opening = this.current;
  this.advance();
  let multiple = false;
  while (true) {
    const target = this.identifier();
    const slot = this.variableSlot(target);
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

Compiler.prototype.statusStatement = function (this: Compiler): void {
  const opening = this.current;
  this.advance();
  const target = this.identifier();
  const slot = this.variableSlot(target);
  this.expect('FROM');
  const handle = this.expression();
  const setting = this.fileSetting();
  this.assigned.add(target.word);
  this.usesSession = true; // field 30 is the user
  const call = `jbc_file_status(${handle}, &${slot}, ${setting}, ${this.location(opening)})`;
  this.conditionalArms(opening, call);
};

Compiler.prototype.openStatement = function (this: Compiler): void {
  const opening = this.current;
  this.usesHashedFiles = true;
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
    const settingClause =
      (this.word as string) === 'SETTING' &&
      this.following!.kind === 'name' &&
      !['THEN', 'ELSE', 'SETTING', 'ON'].includes(this.following!.word);
    const errorClause = (this.word as string) === 'ON' && this.following!.word === 'ERROR';
    if ((this.word as string) !== 'THEN' && (this.word as string) !== 'ELSE' && !settingClause && !errorClause) {
      const target = this.identifier();
      slot = this.variableSlot(target);
      this.assigned.add(target.word);
      const matrix = this.matrices.get(target.word);
      if (
        this.routine &&
        !this.formals.has(target.word) &&
        !this.commonScalars.has(target.word) &&
        !(matrix && matrix!.commonBlock !== null && matrix!.commonBlock !== undefined)
      ) {
        this.opensLocalFiles = true;
        scope = 'frame';
      }
    }
  }
  const setting = this.fileSetting();
  const status = `open_status_${this.temporaries}`;
  this.temporaries += 1;
  this.emit(`int ${status} = jbc_open_file(${section}, ${name}, &${slot}, ${scope}, ${setting});`);
  this.recordReadArms(opening, status);
};

Compiler.prototype.writeStatement = function (this: Compiler): void {
  const opening = this.current;
  this.advance();
  const op = opening.word;
  const value = this.expression();
  if (this.word !== 'ON' && this.word !== 'TO') {
    this.error(`expected ON or TO after ${op} value`);
  }
  this.advance();
  if (op === 'WRITEV' || op === 'WRITEVU') {
    const [handle, key, field] = this.fieldFileKey();
    const setting = this.fileSetting();
    const keepLock = op === 'WRITEVU' ? 1 : 0;
    const call =
      `jbc_write_field(${handle}, ${key}, ${field}, ${value}, ${setting}, ` +
      `${keepLock}, ${this.location(opening)})`;
    this.fileErrorArm(opening, call, setting);
    return;
  }
  const [handle, key] = this.fileKey(opening);
  const setting = this.fileSetting();
  const keepLock = op === 'WRITEU' ? 1 : 0;
  const call = `jbc_write_record(${handle}, ${key}, ${value}, ${setting}, ${keepLock})`;
  if (op === 'WRITE' && this.tafcArm('WRITE')) {
    this.conditionalArms(opening, call);
  } else {
    this.fileErrorArm(opening, call, setting);
  }
};

Compiler.prototype.caseStatement = function (this: Compiler): void {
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
  const beforeMaybe = new Set<string>(this.maybeAssigned);
  const outcomes: Set<string>[] = [];
  const possible = new Set<string>(beforeMaybe);
  let exhaustive = false;
  this.emit('do {');
  this.depth += 1;
  while (this.word === 'CASE') {
    this.advance();
    this.assigned = new Set<string>(before);
    this.maybeAssigned = new Set<string>(beforeMaybe);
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
      this.tafcRejects("a statement other than an assignment after a CASE condition without ';'");
    }
    this.emit(`if (jbc_truth(${condition})) {`);
    this.depth += 1;
    update(this.assigned, this.assignmentFacts.get(tupleKey(condition, true)) ?? []);
    this.sequence(new Set(['CASE', 'END']), opening);
    if (!exhaustive && String(condition) !== '""' && String(condition) !== '"0"') {
      outcomes.push(this.assigned);
      update(possible, this.assigned);
      update(possible, this.maybeAssigned);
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
  this.maybeAssigned = intersection(difference(possible, this.assigned), this.names);
};

Compiler.prototype.reportStatement = function (this: Compiler): void {
  const opening = this.current;
  this.hostOnly(opening);
  this.advance();
  this.usesReport = true;
  let unit: Expr = 'NULL';
  if (this.word === 'ON') {
    this.advance();
    unit = this.temporary(this.primary());
  }
  const location = this.location(opening);
  if (opening.word === 'PAGE') {
    const number = !this.word || OUTPUT_END.has(this.word) ? 'NULL' : this.expression();
    this.emit(`jbc_page(${unit}, ${number}, ${location});`);
  } else if (opening.word === 'FOOTING') {
    this.emit(`jbc_footing(${unit}, ${this.expression()}, ${location});`);
  } else {
    const heading = this.expression();
    this.emit(`jbc_heading(${unit}, ${heading}, ${opening.word === 'HEADINGN' ? 1 : 0}, ${location});`);
  }
};

Compiler.prototype.printerStatement = function (this: Compiler): void {
  const opening = this.current;
  this.hostOnly(opening);
  this.advance();
  const mode = this.word;
  this.advance();
  let unit: Expr = 'NULL';
  if (this.word === 'ON') {
    this.advance();
    unit = this.primary();
  }
  this.usesReport = true;
  this.emit(`jbc_printer(JBC_PRINTER_${mode}, ${unit}, ${this.location(opening)});`);
};

Compiler.prototype.printStatement = function (this: Compiler): void {
  const opening = this.current;
  const location = this.location(opening);
  const omittedBefore = this.omittedConcatenations;
  this.advance();
  let destination = opening.word === 'PRINT' ? 'jbc_print_channel' : 'JBC_SCREEN';
  if (opening.word === 'PRINT' && this.word === 'ON') {
    this.hostOnly(opening, 'PRINT ON');
    this.usesReport = true;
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
  while (this.word && !OUTPUT_END.has(this.word)) {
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
  if (this.omittedConcatenations === omittedBefore) {
    this.emit(`jbc_output(${destination}, "\\n", ${location});`);
  }
};

Compiler.prototype.beginLoop = function (this: Compiler): void {
  this.loops += 1;
  this.loopStack.push(this.loops);
  this.emit('for (;;) {');
  this.depth += 1;
};

Compiler.prototype.endLoopBody = function (this: Compiler): void {
  const loop = this.loopStack.at(-1)!;
  if (this.continuedLoops.has(loop)) {
    this.emit(`continue_${loop}: ;`);
  }
};

Compiler.prototype.continueStatement = function (this: Compiler): void {
  const token = this.current;
  this.advance();
  if (this.loopStack.length > 0) {
    const loop = this.loopStack.at(-1)!;
    this.continuedLoops.add(loop);
    this.emit(`goto continue_${loop};`);
  } else {
    printStderr(`${token.path}:${token.line}:${token.column}: warning: CONTINUE outside a loop ignored`);
  }
};

Compiler.prototype.exitStatement = function (this: Compiler): void {
  const token = this.current;
  this.advance();
  if (this.word === '(') {
    this.advance();
    const status = this.expression();
    this.expect(')');
    this.emit(`jbc_exit(${status}, ${this.location(token)});`);
  } else if (this.loopStack.length > 0) {
    const loop = this.loopStack.at(-1)!;
    if (this.loopExitAssignments.has(loop)) {
      intersectionUpdate(this.loopExitAssignments.get(loop)!, this.assigned);
    } else {
      this.loopExitAssignments.set(loop, new Set<string>(this.assigned));
    }
    this.emit(`goto exit_loop_${loop};`);
  } else {
    printStderr(`${token.path}:${token.line}:${token.column}: warning: ${token.word} outside a loop ignored`);
  }
};

Compiler.prototype.clearStatement = function (this: Compiler): void {
  this.advance();
  if (this.clearAssignments === null || this.clearAssignments === undefined) {
    // Locals first mentioned after CLEAR also get a slot at routine entry.
    this.clearAssignments = new Set(this.names.keys());
    for (const token of this.tokens) {
      if (token.kind === 'name' && token.word !== 'IF') this.clearAssignments.add(token.word);
    }
  }
  update(this.assigned, this.clearAssignments);
  this.emit(`clear_locals_${this.unit}(frame);`);
};

Compiler.prototype.terminationStatement = function (
  this: Compiler,
  stops: ReadonlySet<string> | readonly string[],
): void {
  const aborting = this.word === 'ABORT' ? 1 : 0;
  this.advance();
  if (!this.word || OUTPUT_END.has(this.word) || isStop(stops, this.word)) {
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

Compiler.prototype.endLoop = function (this: Compiler): Set<string> | null {
  this.emit('jbc_collect(entry_mark, live);');
  this.depth -= 1;
  this.emit('}');
  const loop = this.loopStack.pop()!;
  const exitAssigned = this.loopExitAssignments.get(loop) ?? null;
  this.loopExitAssignments.delete(loop);
  if (exitAssigned !== null) {
    this.emit(`exit_loop_${loop}: ;`);
  }
  this.emit('jbc_collect(entry_mark, live);');
  return exitAssigned;
};

Compiler.prototype.guard = function (this: Compiler): Set<string> {
  const until = this.word === 'UNTIL';
  this.advance();
  const condition = this.expression();
  this.emit(`if (${until ? '' : '!'}jbc_truth(${condition})) break;`);
  const exitAssigned = union(this.assigned, this.assignmentFacts.get(tupleKey(condition, until)) ?? []);
  update(this.assigned, this.assignmentFacts.get(tupleKey(condition, !until)) ?? []);
  return exitAssigned;
};

Compiler.prototype.forStatement = function (this: Compiler): void {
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
  this.forCandidates.push(candidate);
  this.emit(
    `${candidate} = jbc_for_start(${initial}); ` +
      `if (!jbc_emulation_prime) jbc_assign_value(&${symbol}, ${candidate});`,
  );
  const wasAssigned = this.assigned.has(counter.word);
  this.assigned.add(counter.word);
  this.expect('TO');
  this.beginLoop();
  this.forAssignments.push(new ForAssignments(new Set(), []));
  const limit = this.expression();
  this.forStack.push(this.loops);
  let step = '"1"';
  let stepTokens: Token[] | null = null;
  if (this.word === 'STEP') {
    this.advance();
    // Capture even a plain variable before the loop body can change it.
    step = `step_${this.loops}`;
    this.savedSteps.set(this.loops, step);
    let expression: Expr;
    [expression, stepTokens] = this.recordedExpression();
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
  this.guardedBody(opening, 'NEXT');
  const terminator = this.current;
  this.advance();
  if (this.current.kind === 'name' && !OUTPUT_END.has(this.word)) {
    if (this.word !== counter.word) {
      const name = this.current;
      const message =
        `${name.path}:${name.line}:${name.column}: warning: NEXT ${name.word} ` + `closes FOR ${counter.word}`;
      if (this.nextWarning === null || this.nextWarning === undefined) {
        printStderr(message);
      } else {
        this.nextWarning(message);
      }
    }
    this.advance();
  }
  this.endLoopBody();
  if (this.savedSteps.has(this.forStack.at(-1)!)) {
    this.emit(
      `if (!${step}) jbc_numeric_error(${this.location(terminator)}, ` +
        '"NEXT requires the STEP expression from the FOR header");',
    );
  }
  if (stepTokens !== null) {
    // NEXT adds the STEP as it is now: TAFC PB201214 reads it again,
    // as it reads the TO limit on each pass (tests/tafc/for-step.b).
    this.emit(`${step} = ${this.replayedExpression(stepTokens)};`);
  }
  const value = this.checkedRead(symbol, counter);
  const increment = this.arithmetic(opening, value, step, '+');
  this.emit(
    `${candidate} = ${increment}; ` + `if (!jbc_emulation_prime) jbc_assign_value(&${symbol}, ${candidate});`,
  );
  this.forStack.pop();
  this.endLoop();
  // A plain assignment in the loop can supply a read on a later iteration.
  const assignments = this.forAssignments.pop()!;
  if (this.forAssignments.length > 0) {
    update(this.forAssignments.at(-1)!.initializers, assignments.initializers);
  }
  for (const [message, token, warn] of assignments.reads) {
    if (!assignments.initializers.has(token.word)) {
      this.assignmentError(message, token, { warn: warn });
    }
  }
  // The first bounds check can skip the body, so check its new scalars on read.
  update(this.maybeAssigned, intersection(difference(this.assigned, before), this.names));
  this.assigned = before;
  if (!wasAssigned) {
    // Under prime a loop that does not run leaves it unassigned.
    this.assigned.delete(counter.word);
    this.maybeAssigned.add(counter.word);
  }
};

Compiler.prototype.guardedBody = function (this: Compiler, opening: Token, terminator: string): Set<string> | null {
  let exits: Set<string> | null = null;
  while (true) {
    this.sequence(new Set(['WHILE', 'UNTIL', terminator]), opening);
    if (this.word === terminator) {
      return exits;
    }
    const exitAssigned = this.guard();
    exits = exits === null ? exitAssigned : intersection(exits, exitAssigned);
    if (this.word === 'DO') {
      this.advance();
    }
  }
};

Compiler.prototype.loopStatement = function (this: Compiler): void {
  const opening = this.current;
  this.advance();
  this.beginLoop();
  let exits = this.guardedBody(opening, 'REPEAT');
  this.advance();
  this.endLoopBody();
  const bareExits = this.endLoop();
  if (bareExits !== null) {
    exits = exits === null ? bareExits : intersection(exits, bareExits);
  }
  if (exits !== null) {
    // A later iteration can exit before revisiting an assignment.
    update(this.maybeAssigned, intersection(difference(this.assigned, exits), this.names));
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

Compiler.prototype.valueArgument = function (this: Compiler, expression: Expr): string {
  // Capture the expression before a later argument can change its value.
  const value = this.temporary(expression);
  return `&(jbc_variable){${value}, 0, 0}`;
};

Compiler.prototype.scalarArgument = function (this: Compiler): [string, string | null] {
  if (this.usesMatrix(this.word, this.following!.word)) {
    const target = this.identifier();
    const slot = this.matrixSlot(target);
    if (this.word === ',' || this.word === ')') {
      return ['&' + slot, null];
    }
    const value = this.variableExpression(target, slot);
    return [this.valueArgument(this.expressionTail(value)), null];
  }
  if (
    this.current.kind === 'name' &&
    [',', ')'].includes(this.following!.word) &&
    this.componentConstant(this.word) === null
  ) {
    const name = this.identifier().word;
    return ['&' + this.variable(name), name];
  }
  return [this.valueArgument(this.expression()), null];
};

Compiler.prototype.ioctlExpression = function (this: Compiler): string {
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
  const [output, name] = this.scalarArgument();
  this.expect(')');
  this.recordApiCall(opening, 3);
  const value = this.temporary(`jbc_ioctl(${handle}, ${command}, ${output}, ${this.location(opening)})`);
  if (name !== null) {
    this.assignmentFacts.set(tupleKey(value, true), new Set([name]));
  }
  return value;
};

Compiler.prototype.subroutineExistsCall = function (this: Compiler): string {
  const opening = this.current;
  this.advance();
  const fn = this.current;
  this.expect('JBASESubroutineExist');
  this.expect('(');
  const name = this.expression();
  this.expect(',');
  const [info, target] = this.scalarArgument();
  this.expect(')');
  // record_api_call(opening, 2, form=function.word)
  this.recordApiCall(opening, 2, 'expression', fn.word);
  this.recordApiCall(fn, 2);
  if (target !== null) {
    this.assigned.add(target);
  }
  this.usesSubroutineExists = true;
  return `jbc_subroutine_exists(${name}, ${info})`;
};

Compiler.prototype.functionCall = function (this: Compiler): string | null {
  const target = this.identifier();
  const [args, kinds] = this.callArguments();
  // self.functions[target.word]: a KeyError if missing.
  if (!this.functions.has(target.word)) {
    throw new PyError('KeyError', repr(target.word));
  }
  const declared = this.functions.get(target.word)!;
  if (
    declared.length > 0 &&
    (declared.some((kind) => kind) || kinds.some((kind) => kind === true)) &&
    !compatibleCallKinds(kinds, declared)
  ) {
    this.error(`arguments disagree with DEFFUN for '${target.word}'`, target);
  }
  return this.emitDirectCall(target, args, kinds, { isFunction: true });
};

Compiler.prototype.emitDirectCall = function (
  this: Compiler,
  target: Token,
  args: string[],
  kinds: CallKinds,
  { isFunction = false }: { isFunction?: boolean } = {},
): string | null {
  this.calls.push([target, kinds, isFunction]);
  const symbol = this.callSymbol(target.word, kinds);
  const direct = directArguments(symbol, args, kinds);
  let result: string | null = null;
  if (isFunction) {
    result = this.temporary('NULL');
    direct.unshift('&' + result);
  }
  this.emit(`${symbol}(${direct.join(', ')});`);
  return result;
};

Compiler.prototype.componentCallMember = function (this: Compiler, word: string): ComponentMember | null {
  if (this.componentMembers.size === 0) {
    return null;
  }
  let member: ComponentMember | null = this.componentMembers.get(casefold(word)) ?? null;
  const parts = word.split('.');
  if (member === null && parts.length >= 4) {
    // A standard operation on a table the export does not declare,
    // with a known component: see read_component_members. Generated
    // names are mixed case (PptSodeodjoblist.Read); an upper-case
    // routine name such as EB.CONVERSION.LOG.WRITE never matches.
    const [table, operation] = parts.slice(-2) as [string, string];
    const component = parts.slice(0, -2).join('.');
    if (table !== upper(table) && operation !== upper(operation)) {
      member = this.componentMembers.get(`${casefold(component)}.*.${casefold(operation)}`) ?? null;
    }
    if (member !== null) {
      this.undeclaredTables.add(parts.slice(0, -1).join('.'));
    }
  }
  if (member === null && parts.length >= 3) {
    // A get/set/clear accessor of a property the export does not
    // declare, on a catalogued component (one with table entries),
    // as in R19 LC.Foundation.getFDrawings(): accept its arguments
    // as given and report it.
    const accessor = parts.at(-1)!;
    const component = parts.slice(0, -1).join('.');
    // re.match(r'(get|set|clear)(?=[A-Z])', accessor)
    const prefix = /^(get|set|clear)(?=[A-Z])/.exec(accessor);
    const owner = casefold(component);
    if (
      prefix !== null &&
      this.componentMembers.has(`${owner}.*.read`) &&
      !this.componentMembers.has(`${owner}.!${casefold(accessor)}`)
    ) {
      member = ['public', prefix[1] === 'get' ? 'function' : 'subroutine', null, owner];
      this.undeclaredAccessors.add(word);
    }
  }
  return member && member[1] !== 'constant' ? member : null;
};

Compiler.prototype.componentConstant = function (this: Compiler, word: string): ComponentMember | null {
  const member = this.componentMembers.size > 0 ? (this.componentMembers.get(casefold(word)) ?? null) : null;
  return member !== null && member![1] === 'constant' ? member : null;
};

Compiler.prototype.checkComponentAccess = function (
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
  if (this.relaxAccess) {
    // Corpus testing only (--t24-relax-access).
    this.warnings.push(`${target.path}:${target.line}:${target.column}: warning: ` + `${message}; allowed for testing`);
    return;
  }
  this.error(message, target);
};

/** UTF.method(...): a call into the T24 unit-test framework that
 * .tut files drive (TUT.md). */
Compiler.prototype.isUtfCall = function (this: Compiler, word: string): boolean {
  return (
    word.startsWith('UTF.') &&
    word.length > 4 &&
    this.following!.word === '(' &&
    !this.usesMatrix(word, '(')
  );
};

/** Each argument is passed by reference when it is a variable, as
 * UTF.addParam(X) needs: the test reads X back after UTF.runTest(). */
Compiler.prototype.utfCall = function (
  this: Compiler,
  { statement = false }: { statement?: boolean } = {},
): string {
  const target = this.identifier();
  this.usesUtf = true;
  const args = this.utfArguments();
  const vector = args.length > 0 ? `(jbc_utf_argument[]){${args.join(', ')}}` : 'NULL';
  const call = `jbc_utf(${cString(target.word.slice(4))}, ${args.length}, ${vector}, ` + `${this.location(target)})`;
  return statement ? call : this.temporary(call);
};

/** UTF arguments: a scalar by reference, or a whole matrix, written
 * MAT X or, as the tests often do, just X when X is dimensioned. */
Compiler.prototype.utfArguments = function (this: Compiler): string[] {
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
      const matrix = this.checkedMatrix(this.matrixName());
      args.push(`{NULL, ${matrix.argument()}, 0}`);
    } else {
      const [argument, name] = this.scalarArgument();
      if (name !== null) {
        this.assigned.add(name);
      }
      // An expression's temporary lives only for this statement,
      // so the runtime copies it before keeping it.
      const byValue = argument.startsWith('&(jbc_variable)') ? 1 : 0;
      args.push(`{${argument}, {0}, ${byValue}}`);
    }
    if (this.word !== ',') {
      break;
    }
    this.advance();
  }
  this.expect(')');
  return args;
};

Compiler.prototype.componentCall = function (
  this: Compiler,
  target: Token,
  { expression = false }: { expression?: boolean } = {},
): string | null {
  // A TypeError in Python if the member is None.
  const [access, kind, signature0, owner] = this.componentCallMember(target.word)!;
  let signature = signature0;
  // The member's table: the word up to its last point.
  const point = target.word.lastIndexOf('.');
  const table = point < 0 ? target.word : target.word.slice(0, point);
  if (this.undeclaredTables.has(table) && !this.warnedTables.has(table)) {
    this.warnedTables.add(table);
    this.warnings.push(
      `${target.path}:${target.line}:${target.column}: warning: table ` +
        `'${table}' is not declared by its component; ` +
        'using the standard table operations',
    );
  }
  this.checkComponentAccess(target, access, owner);
  const isFunction = kind === 'function';
  let stubResult = false;
  if (expression && !isFunction) {
    if (!this.stubVoidResults) {
      this.error(`component method '${target.word}' has no return value`, target);
    }
    // Corpus testing only: R19 uses a few methods without a result
    // as values, as in AF = EB.SystemTables.setAf(X). Call the method
    // and use 0, and report it.
    stubResult = true;
    this.warnings.push(
      `${target.path}:${target.line}:${target.column}: warning: ` +
        `component method '${target.word}' has no return value; ` +
        'using 0 for testing',
    );
  }
  const [args, kinds] = this.callArguments();
  if (signature === null || signature === undefined) {
    // An undeclared accessor, or a member stubbed for corpus testing
    // (--t24-stub-members): accept the arguments as given and report.
    signature = kinds.map((kind) => kind === true);
    const detail = this.undeclaredAccessors.has(target.word)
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
    actual === false && i < signature.length && signature[i] ? null : actual,
  );
  if (!compatibleCallKinds(placeholders, signature)) {
    this.error(`arguments disagree with component declaration for '${target.word}'`, target);
  }
  for (let i = 0; i < Math.min(placeholders.length, signature.length); i++) {
    const actual = placeholders[i];
    const matrix = signature[i];
    if (actual === null && matrix) {
      args[i] = '((jbc_matrix){0})';
    }
  }
  const result = this.emitDirectCall(target.replace({ word: casefold(target.word) }), args, signature, {
    isFunction: isFunction,
  });
  return stubResult ? '"0"' : result;
};
