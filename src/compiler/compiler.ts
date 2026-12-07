// class Compiler: the state of one unit while it compiles (its names,
// matrices, labels, assignment facts, the runtime features it uses and
// the C body it emits), the token cursor, and the small helpers every
// construct shares. The constructs themselves are functions of the
// Compiler in the modules beside this one (index.ts lists them).

import { Diagnostic, type Expr, Token } from '../core.ts';
import { ASSIGNMENT_PREFIXES, EMULATIONS, RESERVED_WORDS, TAFJ_SYSTEM_NAMES } from '../tables.ts';
import { directiveError } from '../lexer.ts';
import { type CallKinds, routineSignature, routineSymbol } from '../render.ts';
import { cString } from '../text.ts';
import type { CommonBlock, ForAssignments, Matrix } from '../matrix.ts';
import type { Bound } from './matrices.ts';
import { RuntimeFeatures } from './features.ts';
import { parseUnit, renderUnit } from './unit.ts';

/** The --api-scan hook: called for each built-in call with its arity. */
export type ApiCall = (token: Token, arity: number, kind: string, form: string | null) => void;

/** The key of assignmentFacts for an expression and a truth value. */
export function factKey(value: Expr | null, truth: boolean): string {
  return `${value}\0${truth}`;
}

/** A call argument kind: true for MAT, false for a scalar, null for an
 * omitted ("") argument. */
export type ArgumentKind = boolean | null;

/** A component member (componentMembers, from the T24 component export):
 * its access, its kind ('constant', 'function', 'subroutine', ...), a
 * constant's literal or a method's signature (each parameter's isMatrix;
 * null when the export does not say), and its owner. */
export type ComponentMember = readonly [
  access: string,
  kind: string,
  value: string | readonly boolean[] | null,
  owner: string,
];

/** Words that end a construct, only tested for membership. */
export type Stops = ReadonlySet<string> | readonly string[];

export function isStop(stops: Stops, word: string): boolean {
  return 'has' in stops ? stops.has(word) : stops.includes(word);
}

/** The Compiler's options after its path, unit index and encoding. */
export interface CompilerOptions {
  separateExternalArities?: boolean;
  deferUnassignedReads?: boolean;
  nextWarning?: ((message: string) => void) | null;
  apiCall?: ApiCall | null;
  componentMembers?: Map<string, ComponentMember> | null;
  browser?: boolean;
  stubVoidResults?: boolean;
  relaxAccess?: boolean;
  emulation?: string;
  stubCFunctions?: boolean;
  tafjLiterals?: boolean;
  tafjSyntax?: boolean;
  tafcStrict?: boolean;
}

export class Compiler {
  // ------------------------------------------- set by the constructor
  tafcStrict: boolean;
  argumentPositions: number[];
  emulation: string;
  prime: boolean;
  relaxAccess: boolean;
  browser: boolean;
  stubVoidResults: boolean;
  stubCFunctions: boolean;
  tafjLiterals: boolean;
  tafjSyntax: boolean;
  path: string;
  unit: number;
  encoding: string;
  separateExternalArities: boolean;
  deferUnassignedReads: boolean;
  nextWarning: ((message: string) => void) | null;
  apiCall: ApiCall | null;
  componentMembers: Map<string, ComponentMember>;
  undeclaredTables: Set<string>;
  undeclaredAccessors: Set<string>;
  warnedTables: Set<string>;
  package: string;
  /** The unit's $PACKAGE directives, set by compileUnit after parsing. */
  packageDirectives: readonly Token[] = [];
  warnings: string[];
  routine: Token | null;
  isFunction: boolean;
  /** DEFFUN name to whether each parameter is a matrix. */
  functions: Map<string, readonly boolean[]>;
  /** DEFC name to its argument types. */
  cFunctions: Map<string, string[]>;
  /** Parameter name to matrix/scalar kind, in declaration order. */
  formals: Map<string, boolean>;
  /** Label to the FOR loops (forStack) where it is defined. */
  labels: Map<string, readonly number[]>;
  targets: Map<string, number>;
  /** Each call to another routine: its target, its argument kinds and
   * whether it is a function. */
  calls: Array<[target: Token, kinds: CallKinds, isFunction: boolean]>;
  references: Token[];
  /** A GOTO's line in body to its target and the FOR loops it is in. */
  gotoSites: Map<number, readonly [string, readonly number[]]>;
  returnTargets: Map<string, Token>;
  /** A GOSUB's line in body to the FOR loops it is in. */
  gosubSites: Map<number, readonly number[]>;
  hasUnstructuredJumps: boolean;
  hasIndirectCall: boolean;
  /** The parts of the C runtime the unit uses. */
  readonly features = new RuntimeFeatures();
  opensLocalFiles: boolean;
  forStack: number[];
  forAssignments: ForAssignments[];
  savedSteps: Map<number, string>;
  forCandidates: string[];
  recording: Token[] | null;
  names: Map<string, string>;
  scalarFields: number;
  matrices: Map<string, Matrix>;
  pendingMatrices: Map<string, Token>;
  /** A local array's field to its constant bounds and their C source
   * location, or null when a bound is computed at run time. */
  localArrays: Map<string, readonly [bounds: readonly Bound[], location: string] | null>;
  matParameterStorage: Set<string>;
  commons: Map<string, CommonBlock>;
  commonScalars: Map<string, string>;
  body: string[];
  temporaries: number;
  loopStack: number[];
  continuedLoops: Set<number>;
  loopExitAssignments: Map<number, Set<string>>;
  loops: number;
  needsArguments: boolean;
  hasGoto: boolean;
  setsPrecision: boolean;
  defaultPrecision: number | null;
  clearAssignments: Set<string> | null;
  depth: number;
  assigned: Set<string>;
  maybeAssigned: Set<string>;
  /** The variables an expression assigns when it has a truth value, by
   * factKey(value, truth). */
  assignmentFacts: Map<string, Set<string>>;
  statementStops: Set<string>;
  omittedConcatenations: number;

  // ------------------------------------ set when parsing starts or later
  /** The token being parsed (advance). */
  current!: Token;
  /** The token before it (advance). */
  previous!: Token | null;
  /** The C string of the last file handle's name (fileHandleExpression). */
  fileHandleName!: string;
  /** Whether an expression in the unit can write a variable (parseUnit). */
  hasExpressionWrites!: boolean;
  /** The first unassigned-read error, held until the unit is known to
   * have no GO jump (parseUnit). */
  pendingAssignmentError!: readonly [string, Token] | null;
  /** Whether the unit may use GO as a jump (parseUnit). */
  possibleGo!: boolean;
  /** The tokens after current, consumed from the front (parseUnit). */
  tokens!: Token[];

  constructor(
    path: string,
    unit = 0,
    encoding = 'utf-8',
    {
      separateExternalArities = false,
      deferUnassignedReads = false,
      nextWarning = null,
      apiCall = null,
      componentMembers = null,
      browser = false,
      stubVoidResults = false,
      relaxAccess = false,
      emulation = 'prime',
      stubCFunctions = false,
      tafjLiterals = false,
      tafjSyntax = false,
      tafcStrict = false,
    }: CompilerOptions = {},
  ) {
    // --tafc-strict: refuse what TAFC PB201214's jcompile refuses and
    // jbcc otherwise takes (UT-TAFC-COMPILE-CHECK.md).
    this.tafcStrict = tafcStrict;
    // The argument position in each enclosing built-in function call.
    this.argumentPositions = [];
    if (!(EMULATIONS as readonly string[]).includes(emulation)) {
      throw new Diagnostic(`unknown emulation '${emulation}'`);
    }
    this.emulation = emulation;
    this.prime = emulation === 'prime';
    this.relaxAccess = relaxAccess;
    this.browser = browser;
    this.stubVoidResults = stubVoidResults;
    // Unit test builds only (tools/run_tuts.ts): a DEFC function the
    // runtime lacks answers from the UTF stubs.
    this.stubCFunctions = stubCFunctions;
    // Unit test builds only: T24 R19's tests were written for TAFJ,
    // which writes a number literal as its value (1.0 is 1), where TAFC
    // keeps it as written.
    this.tafjLiterals = tafjLiterals;
    // R19 scans and unit tests only: TAFJ, for which R19 was written,
    // takes some syntax jbccom refuses (--tafj-syntax).
    this.tafjSyntax = tafjSyntax;
    this.path = path;
    this.unit = unit;
    this.encoding = encoding;
    this.separateExternalArities = separateExternalArities;
    this.deferUnassignedReads = deferUnassignedReads;
    this.nextWarning = nextWarning;
    this.apiCall = apiCall;
    this.componentMembers = componentMembers ?? new Map();
    this.undeclaredTables = new Set();
    this.undeclaredAccessors = new Set();
    this.warnedTables = new Set();
    this.package = '';
    this.warnings = [];
    this.routine = null;
    this.isFunction = false;
    this.functions = new Map();
    this.cFunctions = new Map();
    this.formals = new Map(); // Parameter name to matrix/scalar kind, in declaration order.
    this.labels = new Map();
    this.targets = new Map();
    this.calls = [];
    this.hasIndirectCall = false;
    this.opensLocalFiles = false;
    this.references = [];
    this.gotoSites = new Map();
    this.returnTargets = new Map();
    this.gosubSites = new Map();
    this.hasUnstructuredJumps = false;
    this.forStack = [];
    this.forAssignments = [];
    this.savedSteps = new Map();
    this.forCandidates = [];
    this.recording = null;
    this.names = new Map();
    this.scalarFields = 0;
    this.matrices = new Map();
    this.pendingMatrices = new Map();
    this.localArrays = new Map();
    this.matParameterStorage = new Set();
    this.commons = new Map();
    this.commonScalars = new Map();
    this.body = [];
    this.temporaries = 0;
    this.loopStack = [];
    this.continuedLoops = new Set();
    this.loopExitAssignments = new Map();
    this.loops = 0;
    this.needsArguments = false;
    this.hasGoto = false;
    this.setsPrecision = false;
    // The first PRECISION in a unit is its default from the start, as
    // TAFC compiles it into the unit's static data; later ones run.
    this.defaultPrecision = null;
    this.clearAssignments = null;

    this.depth = 0;
    this.assigned = new Set();
    this.maybeAssigned = new Set();
    this.assignmentFacts = new Map();
    this.statementStops = new Set();
    this.omittedConcatenations = 0;
  }

  get word(): string {
    return this.current.word;
  }

  get following(): Token | null {
    return this.tokens.length > 0 ? this.tokens[0]! : null;
  }

  advance(): void {
    if (this.recording !== null) {
      this.recording.push(this.current);
    }
    this.previous = this.current ?? null;
    if (this.tokens.length === 0) throw new Error('read past the end of the tokens');
    this.current = this.tokens.shift()!;
  }

  expect(word: string): void {
    if (this.word !== word) {
      this.error(`expected '${word}'`);
    }
    this.advance();
  }

  error(message: string, token: Token | null = null): never {
    token = token ?? this.current;
    directiveError(token, message);
    throw new Error('unreachable: directive_error returned');
  }

  /** Whether THEN or ELSE here is an arm of a statement that takes
   * one in jbcc and none in TAFC PB201214. An ELSE that an enclosing
   * one-line arm is waiting for belongs to that arm's statement, as in
   * TAFC, where it goes to the IF on either line of:
   *     IF A THEN WRITE R ON F, K
   *     ELSE WRITE R ON G, K
   * Any other is the statement's own, and an error with --tafc-strict. */
  tafcArm(statement: string): boolean {
    if (this.word !== 'THEN' && this.word !== 'ELSE') {
      return false;
    }
    if (this.word === 'ELSE' && this.statementStops.has('ELSE')) {
      return false;
    }
    this.tafcRejects(`${this.word} after ${statement}`);
    return true;
  }

  /** With --tafc-strict, the error for a construct that TAFC
   * PB201214's jcompile refuses and jbcc takes. */
  tafcRejects(what: string, token: Token | null = null): void {
    if (this.tafcStrict) {
      this.error(`TAFC rejects ${what} (--tafc-strict)`, token);
    }
  }

  hostOnly(token: Token, operation: string | null = null): void {
    if (this.browser) {
      this.error(`${operation || token.word} is unavailable in the browser`, token);
    }
  }

  emit(line: string): void {
    this.body.push('    '.repeat(this.depth) + line);
  }

  usesMatrix(name: string, nextWord: string | null = null): boolean {
    const matrix = this.matrices.get(name);
    return (
      matrix !== undefined &&
      (nextWord === '(' ||
        !this.pendingMatrices.has(name) ||
        (matrix.commonBlock !== null && matrix.commonBlock !== undefined))
    );
  }

  /** Reject an @ name TAFC PB201214 does not know, as jbccom does. */
  knownSystemName(): void {
    if (!this.tafjSyntax && TAFJ_SYSTEM_NAMES.has(this.word)) {
      this.error(`unknown @ system constant '@${this.word}'`);
    }
  }

  /** Reject a word jbccom reserves as a variable, matrix or parameter
   * name, as TAFC PB201214 does (RESERVED_WORDS). */
  reservedName(name: string, token: Token | null = null): void {
    if (!this.tafjSyntax && RESERVED_WORDS.has(name)) {
      this.error(`'${name}' is a reserved word and cannot be a name`, token);
    }
  }

  variable(name: string): string {
    if (this.usesMatrix(name)) {
      this.error(`array '${name}' requires subscripts`);
    }
    if (!this.names.has(name)) {
      this.reservedName(name);
      this.names.set(name, `frame->v${this.scalarFields}`);
      this.scalarFields += 1;
    }
    return this.names.get(name)!;
  }

  assignmentError(message: string, token: Token, { warn = false }: { warn?: boolean } = {}): void {
    if (this.forAssignments.length > 0) {
      this.forAssignments.at(-1)!.reads.push([message, token, warn]);
      return;
    }
    if (warn) {
      this.warnings.push(`${token.path}:${token.line}:${token.column}: warning: ${message}`);
      return;
    }
    if (!this.possibleGo) {
      this.error(message, token);
    }
    if (this.pendingAssignmentError === null || this.pendingAssignmentError === undefined) {
      this.pendingAssignmentError = [message, token];
    }
  }

  unassignedRead(
    token: Token,
    message: string,
    { possibleFunction = false }: { possibleFunction?: boolean } = {},
  ): void {
    if (this.deferUnassignedReads && !possibleFunction) {
      this.assignmentError(`read of '${token.word}' before assignment is deferred to runtime`, token, {
        warn: true,
      });
    } else {
      this.assignmentError(message, token);
    }
  }

  readVariable(token: Token, { possibleFunction = false }: { possibleFunction?: boolean } = {}): Expr {
    if (!this.assigned.has(token.word) && !this.maybeAssigned.has(token.word) && !this.hasUnstructuredJumps) {
      this.unassignedRead(token, `unknown variable or unsupported function '${token.word}'`, {
        possibleFunction: possibleFunction,
      });
    }
    const v = this.variable(token.word);
    return this.checkedRead(v, token);
  }

  checkedRead(v: Expr, token: Token): Expr {
    const read = `jbc_read(&(${v}), ${cString(token.word)}, ${this.location(token)})`;
    // Capture the value before a later operand can overwrite this slot.
    return this.functions.size > 0 || this.hasExpressionWrites ? this.temporary(read) : read;
  }

  location(token: Token): string {
    return `${cString(token.path)}, ${token.line}, ${token.column}`;
  }

  recordApiCall(token: Token, arity: number, kind = 'expression', form: string | null = null): void {
    if (this.apiCall !== null && this.apiCall !== undefined) {
      this.apiCall(token, arity, kind, form);
    }
  }

  /** The current token, which must be a name; advances past it. */
  identifier(): Token {
    const token = this.current;
    if (token.kind !== 'name') {
      this.error('expected a name');
    }
    this.advance();
    return token;
  }

  /** The current word starts statement word, not an assignment to a
   * variable or matrix of that name. */
  statementWord(word: string): boolean {
    return (
      this.word === word &&
      this.current.kind === 'name' &&
      (this.following === null || this.following === undefined || !ASSIGNMENT_PREFIXES.has(this.following.word)) &&
      !(this.matrices.has(this.word) && this.following!.word === '(')
    );
  }

  /** Whether only END and line ends are left in the source. */
  atProgramEnd(): boolean {
    for (const token of [this.current, ...this.tokens]) {
      if (token.kind === 'eof') {
        return true;
      }
      if (token.kind !== 'newline' && token.word !== 'END') {
        return false;
      }
    }
    return true;
  }

  /** Emit call into a new temporary and return the temporary's name. */
  temporary(call: Expr): string {
    const name = `expr_${this.temporaries}`;
    this.temporaries += 1;
    this.emit(`const char *${name} = ${call};`);
    return name;
  }

  /** Compile the unit's tokens: its header, declarations and statements. */
  parse(tokens: Token[]): void {
    parseUnit(this, tokens);
  }

  /** The unit's C: its frame, its body function and its entry point. */
  render(
    memoryFiles: Iterable<string> = [],
    memoryDicts: Iterable<string> = [],
    memoryLocks: Iterable<readonly [string, string]> = [],
  ): string {
    return renderUnit(this, memoryFiles, memoryDicts, memoryLocks);
  }

  /** The C symbol of a call to the routine name with arguments of kinds. */
  callSymbol(name: string, kinds: readonly ArgumentKind[]): string {
    const symbol = routineSymbol(name);
    if (this.separateExternalArities && (!this.routine || this.routine.word !== name)) {
      return `${symbol}_arity_${kinds.length}`;
    }
    return symbol;
  }

  /** The C signature of the unit's entry point: main, or the routine's. */
  signature(): string {
    if (!this.routine) {
      return this.needsArguments ? 'int main(int argc, char **argv)' : 'int main(void)';
    }
    return routineSignature(routineSymbol(this.routine!.word), [...this.formals.values()], this.isFunction);
  }
}
