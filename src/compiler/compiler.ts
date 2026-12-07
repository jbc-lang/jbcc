// compiler.py lines 1847-2895: class Compiler, its fields, its constructor
// (__init__) and its methods from word to reuse_scalar. The other parts
// (part-c.ts ... part-f.ts) add the remaining methods by module
// augmentation; import Compiler from ./index.ts to get all of them.

import { Diagnostic, type Expr, NumericConstant, Token } from '../core.ts';
import { Rational } from '../rational.ts';
import {
  ASSIGNMENT_PREFIXES,
  BUILTINS,
  EMULATIONS,
  PRECEDENCE,
  RECORD_VARIABLES,
  RESERVED_WORDS,
  REUSE_OPERATORS,
  REUSE_POSITIONS,
  SESSION_VARIABLES,
  STEP_OPERATORS,
  SYSTEM_CONSTANTS,
  TAFC_MISSING_FUNCTIONS,
  TAFJ_SYSTEM_NAMES,
  XML_TRANSFORMS,
} from '../tables.ts';
import { directiveError } from '../lexer.ts';
import { routineSignature, routineSymbol } from '../render.ts';
import { cString, longString } from '../text.ts';
import type { CommonBlock, ForAssignments, Matrix } from '../matrix.ts';
import { checkedMatrix, matrixName, matrixSlot } from './matrices.ts';
import {
  cFunctionCall,
  checkComponentAccess,
  componentCall,
  componentCallMember,
  componentConstant,
  functionCall,
  isUtfCall,
  subroutineExistsCall,
  utfCall,
} from './calls.ts';
import { readnextCall } from './select-lists.ts';
import { arrayUpdateFunction, removeExpression } from './dynamic-arrays.ts';

/** api_call(token, arity, kind, form): the --api-scan hook. */
export type ApiCall = (token: Token, arity: number, kind: string, form: string | null) => void;

/** A component_members value: (access, kind, literal or signature, owner). */
// any: the third element is a constant's literal or a member's signature,
// whose shape the component export tooling decides.
/** The key of assignmentFacts for an expression and a truth value. */
export function factKey(value: Expr | null, truth: boolean): string {
  return `${value}\0${truth}`;
}

/** A call argument kind: true for MAT, false for a scalar, null for an
 * omitted ("") argument. */
export type ArgumentKind = boolean | null;

export type ComponentMember = readonly [string, string, any, string];

/** Words that end a construct, only tested for membership. */
export type Stops = ReadonlySet<string> | readonly string[];

export function isStop(stops: Stops, word: string): boolean {
  return 'has' in stops ? stops.has(word) : stops.includes(word);
}

/** Compiler(path, unit, encoding, *, ...): the keyword-only arguments. */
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
  // ------------------------------------------------- fields set in __init__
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
  /** Set by compile_unit after parsing (Python: unit.package_directives = tuple(...)). */
  packageDirectives: readonly Token[] = [];
  warnings: string[];
  routine: Token | null;
  isFunction: boolean;
  /** DEFFUN name to tuple(kinds): each parameter's is_matrix. */
  functions: Map<string, readonly boolean[]>;
  /** DEFC name to its argument types. */
  cFunctions: Map<string, string[]>;
  /** Parameter name to matrix/scalar kind, in declaration order. */
  formals: Map<string, boolean>;
  /** Label to tuple(self.for_stack) where it is defined. */
  labels: Map<string, readonly number[]>;
  targets: Map<string, number>;
  // any: (target, kinds, is_function); kinds come from call_arguments.
  calls: Array<[Token, any, boolean]>;
  references: Token[];
  /** len(self.body) to (target word, tuple(self.for_stack)). */
  gotoSites: Map<number, readonly [string, readonly number[]]>;
  returnTargets: Map<string, Token>;
  /** len(self.body) to tuple(self.for_stack). */
  gosubSites: Map<number, readonly number[]>;
  hasUnstructuredJumps: boolean;
  hasIndirectCall: boolean;
  usesUtf: boolean;
  usesCallonexit: boolean;
  usesSubroutineExists: boolean;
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
  // any: None, or (bounds, location) for a local array (compiler.py 5594).
  localArrays: Map<string, any>;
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
  usesSession: boolean;
  usesUserstats: boolean;
  usesStartupClock: boolean;
  usesMath: boolean;
  terminal: boolean;
  usesSequential: boolean;
  usesSavedLists: boolean;
  usesHashedFiles: boolean;
  usesReport: boolean;
  usesHush: boolean;
  usesSleep: boolean;
  usesTimestamp: boolean;
  usesExecute: boolean;
  usesPutenv: boolean;
  usesRegexp: boolean;
  usesXml: boolean;
  usesHostInfo: boolean;
  usesCache: boolean;
  usesChdir: boolean;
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

  // ------------------------------------ fields first set outside __init__
  /** advance() (compiler.py 1986) */
  current!: Token;
  /** advance() (compiler.py 1985) */
  previous!: Token | null;
  /** file_handle_expression (compiler.py 3583) */
  fileHandleName!: string;
  /** parse() (compiler.py 6774) */
  hasExpressionWrites!: boolean;
  /** parse() (compiler.py 6807) */
  pendingAssignmentError!: readonly [string, Token] | null;
  /** parse() (compiler.py 6802) */
  possibleGo!: boolean;
  /** parse() (compiler.py 6808): Python's deque. */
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
    // Unit test builds only (tools/run_tuts.py): a DEFC function the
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
    this.usesUtf = false;
    this.usesCallonexit = false;
    this.usesSubroutineExists = false;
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
    this.usesSession = false;
    this.usesUserstats = false;
    this.usesStartupClock = false;
    this.usesMath = false;
    this.terminal = false;
    this.usesSequential = false;
    this.usesSavedLists = false;
    this.usesHashedFiles = false;
    this.usesReport = false;
    this.usesHush = false;
    this.usesSleep = false;
    this.usesTimestamp = false;
    this.usesExecute = false;
    this.usesPutenv = false;
    this.usesRegexp = false;
    this.usesXml = false;
    this.usesHostInfo = false;
    this.usesCache = false;
    this.usesChdir = false;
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

  /** Parse an expression and return its C text and its tokens. */
  recordedExpression(): [Expr, Token[]] {
    this.recording = [];
    let expression: Expr;
    let tokens: Token[];
    try {
      expression = this.expression();
    } finally {
      [tokens, this.recording] = [this.recording!, null];
    }
    return [expression, [...tokens, this.current]];
  }

  /** Parse again an expression recorded by recorded_expression. */
  replayedExpression(tokens: readonly Token[]): Expr {
    this.tokens.unshift(this.current);
    // extendleft(reversed(tokens[1:])) leaves tokens[1:] in their order.
    this.tokens.unshift(...tokens.slice(1));
    this.current = tokens[0]!;
    const expression = this.expression();
    this.advance(); // the token that ended it in the original
    return expression;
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

  cursorExpression(opening: Token): Expr {
    this.terminal = true;
    this.expect('(');
    const col = this.expression();
    let row: Expr = 'NULL';
    if (this.word === ',') {
      this.advance();
      row = this.expression();
    }
    this.expect(')');
    this.recordApiCall(opening, String(row) === 'NULL' ? 1 : 2);
    return this.temporary(`jbc_cursor(${col}, ${row}, ${this.location(opening)})`);
  }

  primary(locateSource = false): Expr {
    let word = this.word;
    if (STEP_OPERATORS.has(word)) {
      return this.postfix(this.prefixStep(), locateSource);
    }
    if (word === '-' || word === '+') {
      const operator = this.current;
      this.advance();
      const operand = this.expression(PRECEDENCE.get('*')!, undefined, locateSource);
      if (word === '+') {
        return operand;
      }
      const negated = this.temporary(`jbc_negate(${operand}, ${this.location(operator)})`);
      if (operand instanceof NumericConstant) {
        return new NumericConstant(String(negated), operand.value.neg());
      }
      return negated;
    }
    // Definitely assigned on every path that reaches the end, as in the
    // Python; the tafc_strict branch below always raises.
    let value!: Expr;
    if (word === '(') {
      this.advance();
      value = this.expression();
      if (this.word !== ')') {
        this.error("expected ')'");
      }
    } else if (word === '@') {
      const target = this.current;
      this.advance();
      this.knownSystemName();
      if (this.word === '(') {
        return this.postfix(this.cursorExpression(target), locateSource);
      }
      if (this.word === 'SYSTEM.RETURN.CODE') {
        this.advance();
        return this.postfix(this.temporary('jbc_system_return_code()'), locateSource);
      }
      if (this.word === 'SELECTED') {
        this.advance();
        return this.postfix(this.temporary('jbc_selected()'), locateSource);
      }
      if (RECORD_VARIABLES.has(this.word) || SESSION_VARIABLES.has(this.word)) {
        const record = RECORD_VARIABLES.get(this.word);
        const slot = record || SESSION_VARIABLES.get(this.word)!;
        this.advance();
        return this.postfix(this.temporary(`${slot}.value`), locateSource);
      }
      if (this.word === 'DAY' || this.word === 'MONTH' || this.word === 'YEAR') {
        // The day of the month, the month and the two-digit year of
        // @DATE, as TAFC PB201214 gives them.
        this.usesStartupClock = true;
        const part = this.word[0]!;
        this.advance();
        const value = this.temporary(`jbc_startup_date_part('${part}', ${this.location(target)})`);
        return this.postfix(value, locateSource);
      }
      if (this.word === 'UID') {
        this.usesSession = true;
        this.advance();
        return this.postfix(this.temporary('jbc_uid()'), locateSource);
      }
      if (this.word === 'DATE' || this.word === 'TIME') {
        this.usesStartupClock = true;
        // DATE and TIME are ASCII, so toLowerCase is Python's lower().
        const fn = `jbc_startup_${this.word.toLowerCase()}`;
        this.advance();
        const value = this.temporary(`${fn}(${this.location(target)})`);
        return this.postfix(value, locateSource);
      }
      if (this.word === 'WHO') {
        this.usesSession = true;
        this.advance();
        return this.postfix(this.temporary('jbc_login_name()'), locateSource);
      }
      if (this.word === 'LOGNAME' || this.word === 'ACCOUNT') {
        this.usesSession = true;
        this.advance();
        return this.postfix(this.temporary('jbc_account_name()'), locateSource);
      }
      if (this.word === 'TERM.TYPE' || this.word === 'TERM_TYPE' || this.word === 'TERMTYPE') {
        if (this.word !== 'TERM.TYPE') {
          this.tafcRejects(`@${this.word}`);
        }
        this.usesSession = true;
        this.advance();
        return this.postfix(this.temporary('jbc_terminal_type()'), locateSource);
      }
      if (this.word === 'TTY' || this.word === 'USER.TYPE') {
        this.usesSession = true;
        this.advance();
        return this.postfix(this.temporary('jbc_terminal_name()'), locateSource);
      }
      if (this.word === 'LPTRHIGH') {
        this.hostOnly(this.current, '@LPTRHIGH');
        this.usesReport = true;
        this.advance();
        return this.postfix(this.temporary('jbc_lptrhigh()'), locateSource);
      }
      if (this.word === 'PATH') {
        this.usesSession = true;
        this.advance();
        return this.postfix(this.temporary(`jbc_account_path(${this.location(target)})`), locateSource);
      }
      if (this.word === 'PID') {
        this.usesSession = true;
        this.advance();
        return this.postfix(this.temporary('jbc_process_id()'), locateSource);
      }
      if (this.word === 'USER.ROOT') {
        this.usesSession = true;
        this.advance();
        return this.postfix(this.temporary('jbc_user_root()'), locateSource);
      }
      if (this.word === 'USERSTATS') {
        this.hostOnly(this.current, '@USERSTATS');
        this.usesSession = true;
        this.usesUserstats = true;
        this.needsArguments = true;
        this.advance();
        const call = `jbc_userstats(${this.location(target)})`;
        return this.postfix(this.temporary(call), locateSource);
      }
      if (this.word === 'USERNO' || this.word === 'USER.NO' || this.word === 'USER_NO' || this.word === 'UDTNO') {
        this.usesSession = true;
        this.advance();
        const value = this.temporary(`jbc_port_number(${this.location(target)})`);
        return this.postfix(value, locateSource);
      }
      if (this.word === 'SENTENCE' || this.word === 'COMMAND') {
        this.needsArguments = true;
        this.advance();
        return this.postfix('jbc_command_line', locateSource);
      }
      if (this.word === 'TIMEZONE') {
        this.advance();
        return this.postfix(this.temporary('jbc_timezone()'), locateSource);
      }
      if (this.word === 'PARASENTENCE') {
        this.usesSession = true;
        this.needsArguments = true;
        this.advance();
        return this.postfix('jbc_para_sentence()', locateSource);
      }
      if (this.word === 'DATA') {
        // @DATA takes what DATA queued, a newline after each item,
        // and empties the queue (TAFC PB201214, tests/tafc/data-stack.b).
        this.advance();
        return this.postfix(this.temporary('jbc_take_data()'), locateSource);
      }
      if (!SYSTEM_CONSTANTS.has(this.word)) {
        if (this.current.kind === 'name' || this.current.kind === 'system_name') {
          this.error(`unsupported system variable '@${this.word}'`);
        }
        this.error('expected a system variable name');
      }
      value = SYSTEM_CONSTANTS.get(this.word)!;
    } else if (this.usesMatrix(word, this.following!.word)) {
      const target = this.current;
      this.advance();
      const slot = matrixSlot(this, target, true);
      return this.variableExpression(target, slot, locateSource);
    } else if (this.functions.has(word) && this.following!.word === '(') {
      return this.postfix(functionCall(this)!, locateSource);
    } else if (this.tafcStrict && this.functions.has(word) && !this.names.has(word)) {
      this.tafcRejects(`the function '${word}' without parentheses`);
    } else if (isUtfCall(this, word)) {
      return this.postfix(utfCall(this), locateSource);
    } else if (this.following!.word === '(' && componentCallMember(this, word) !== null) {
      return this.postfix(componentCall(this, this.identifier(), { expression: true })!, locateSource);
    } else if (this.cFunctions.has(word) && this.following!.word === '(') {
      return this.postfix(this.temporary(cFunctionCall(this)), locateSource);
    } else if (word === 'GETENV' && this.following!.word === '(') {
      const opening = this.current;
      this.advance();
      this.advance();
      const name = this.expression();
      let output = 'NULL';
      let target: Token | null = null;
      if (this.word === ',') {
        this.advance();
        target = this.identifier();
        output = '&' + this.variableSlot(target);
      }
      this.expect(')');
      this.recordApiCall(opening, target ? 2 : 1);
      const value = this.temporary(`jbc_getenv(${name}, ${output})`);
      if (target && !this.matrices.has(target.word)) {
        this.assigned.add(target.word);
        for (const truth of [true, false]) {
          this.assignmentFacts.set(factKey(value, truth), new Set([target.word]));
        }
      }
      return this.postfix(value, locateSource);
    } else if (word === 'GETCWD' && this.following!.word === '(') {
      const opening = this.current;
      this.hostOnly(opening);
      this.usesChdir = true;
      this.advance();
      this.advance();
      const target = this.identifier();
      const output = '&' + this.variableSlot(target);
      this.expect(')');
      this.recordApiCall(opening, 1);
      const value = this.temporary(`jbc_getcwd(${output})`);
      if (!this.matrices.has(target.word)) {
        this.assignmentFacts.set(factKey(value, true), new Set([target.word]));
      }
      return this.postfix(value, locateSource);
    } else if (word === 'IOCTL' && this.following!.word === '(') {
      return this.postfix(this.ioctlExpression(), locateSource);
    } else if (word === 'CALLC' && this.following!.word === 'JBASESubroutineExist') {
      return this.postfix(this.temporary(subroutineExistsCall(this)), locateSource);
    } else if (XML_TRANSFORMS.has(word) && this.following!.word === '(') {
      return this.postfix(this.xmlTransformExpression(), locateSource);
    } else if (word === 'REMOVE' && this.following!.word === '(') {
      return this.postfix(removeExpression(this), locateSource);
    } else if (word === 'INDICES' && this.following!.word === '(') {
      const opening = this.current;
      this.advance();
      this.expect('(');
      const target = this.identifier();
      let handle: Expr;
      if (this.matrices.has(target.word)) {
        handle = this.checkedRead(matrixSlot(this, target, true), target);
      } else {
        handle = this.readVariable(target);
      }
      let index: Expr = 'NULL';
      if (this.word === ',') {
        this.advance();
        index = this.expression();
      }
      this.expect(')');
      this.recordApiCall(opening, String(index) === 'NULL' ? 1 : 2);
      const call = `jbc_indices(${handle}, ${index}, ${this.location(opening)})`;
      return this.postfix(this.temporary(call), locateSource);
    } else if (word === 'INMAT' && this.following!.word === '(') {
      const opening = this.current;
      if (this.argumentPositions.length > 0 && this.argumentPositions.at(-1) !== 0) {
        this.tafcRejects('INMAT() in a later argument of a function');
      }
      this.advance();
      this.expect('(');
      let args = '0, NULL';
      if (this.word !== ')') {
        const matrix = checkedMatrix(this, matrixName(this));
        args = `${matrix.rank}, ${matrix.limits}`;
      }
      this.expect(')');
      this.recordApiCall(opening, args === '0, NULL' ? 0 : 1);
      return this.postfix(this.temporary(`jbc_inmat(${args})`), locateSource);
    } else if (word === 'READNEXT' && (this.following!.kind === 'name' || this.following!.word === '@')) {
      const call = readnextCall(this);
      return this.postfix(this.temporary(`${call} ? "1" : "0"`), locateSource);
    } else if ((word === 'ASSIGNED' || word === 'UNASSIGNED') && this.following!.word === '(') {
      const opening = this.current;
      this.advance();
      this.expect('(');
      // `as string`: TypeScript keeps the narrowing of the elif test above
      // across this.advance(), which changes the token.
      const followingWord = this.following!.word as string;
      if (
        this.current.kind !== 'name' ||
        !(followingWord === ')' || followingWord === '(' || followingWord === '<') ||
        (followingWord === '<' && !this.matrices.has(this.word)) ||
        (followingWord === '(' && componentCallMember(this, this.word) !== null)
      ) {
        // An expression that is not a variable is assigned, as TAFC
        // PB201214 gives ASSIGNED(2) as 1 and UNASSIGNED(X + 1) as 0.
        // The reference applies ASSIGNED_IB to the extracted value,
        // which is always assigned. jbcc accepts only extractions,
        // as in T24 R13 RAISE.PENDING.ENTRIES, and component calls
        // such as R19's UNASSIGNED(IN.Config.getBicDetails()), whose
        // generated accessor the dump does not define (provisional).
        const value = this.expression();
        this.expect(')');
        this.recordApiCall(opening, 1);
        const result = word === 'ASSIGNED' ? '"1"' : '"0"';
        return this.postfix(this.temporary(`((void)${value}, ${result})`), locateSource);
      }
      const target = this.identifier();
      const slot = this.variableSlot(target);
      this.expect(')');
      this.recordApiCall(opening, 1);
      const assigned = word === 'ASSIGNED';
      const value = this.temporary(
        `jbc_unassigned_value(${slot}.value) ? ` +
          `${'"' + (assigned ? '0' : '1') + '"'} : ` +
          `${'"' + (assigned ? '1' : '0') + '"'}`,
      );
      if (!this.matrices.has(target.word)) {
        this.assignmentFacts.set(factKey(value, assigned), new Set([target.word]));
      }
      return this.postfix(value, locateSource);
    } else if ((word === 'INSERT' || word === 'REPLACE') && this.following!.word === '(') {
      const value = arrayUpdateFunction(this);
      return this.postfix(value, locateSource);
    } else if (BUILTINS.has(word) && this.following!.word === '(') {
      const target = this.current;
      if (TAFC_MISSING_FUNCTIONS.has(word)) {
        this.tafcRejects(`the function ${word}`);
      }
      this.advance();
      this.advance();
      let args: Expr[] = [];
      const reusePositions: readonly number[] = REUSE_POSITIONS.get(word) ?? [];
      const reuse = [0, 0, 0];
      if (this.word !== ')') {
        while (true) {
          const index = args.length;
          if (word === 'FILEINFO') {
            this.usesSession = true; // field 30 is the user
          }
          if (
            word === 'FILEINFO' &&
            index === 0 &&
            this.current.kind === 'name' &&
            (this.following!.word as string) === ',' && // `as string`: see ASSIGNED above
            !this.matrices.has(this.word)
          ) {
            // A bare file variable can be unassigned when probed.
            const slot = this.variable(this.identifier().word);
            args.push(this.temporary(`${slot}.value`));
          } else if (reusePositions.includes(index) && this.isReuseCall()) {
            args.push(this.reuseScalar(word));
            reuse[index] = 1;
          } else {
            this.argumentPositions.push(index);
            args.push(this.expression());
            this.argumentPositions.pop();
          }
          if (this.word !== ',') {
            break;
          }
          this.advance();
        }
      }
      if (this.word !== ')') {
        this.error("expected ')' after function arguments");
      }
      if (!BUILTINS.get(word)!.includes(args.length)) {
        this.error(`wrong argument count for '${word}'`, target);
      }
      if (this.apiCall !== null && this.apiCall !== undefined) {
        let form: string | null = null;
        if (word === 'ENCRYPT' || word === 'DECRYPT') {
          // re.fullmatch(r'"([0-9]{1,4})"', args[2])
          const method = /^"([0-9]{1,4})"$/.exec(String(args[2]!));
          form = method ? `method ${method[1]}` : 'computed method';
        }
        this.recordApiCall(target, args.length, 'expression', form);
      }
      for (const i of reusePositions) args.push(String(reuse[i]));
      if (word === 'CONVERT' && this.prime) {
        // Prime emulation reads CONVERT(from, to, text); TAFC fixes
        // the order at compile time. Arguments are already
        // evaluated left to right into temporaries.
        args = [args[2]!, args[0]!, args[1]!];
      }
      if (word === 'DELETE' || word === 'EXTRACT') {
        const indices = args.slice(1);
        args = [args[0]!, `(const char *[]){${indices.join(', ')}}`, String(indices.length)];
      }
      if (word === 'CHANGE' || word === 'EREPLACE' || word === 'SWAP') {
        if (args.length === 3) {
          args.push('"-1"');
        }
        if (args.length === 4) {
          args.push('"1"');
        }
        args.push(cString(`${word} requires integer occurrence arguments`));
        word = 'CHANGE';
      }
      if ((word === 'FIELD' || word === 'FIELDS' || word === 'GROUP') && args.length === 3) {
        args.push('"1"');
      }
      if (word === 'GROUP') {
        word = 'FIELD';
      }
      if (
        (word === 'DROUND' && args.length === 1) ||
        (word === 'SMUL' && args.length === 2) ||
        (word === 'SDIV' && args.length === 2) ||
        (word === 'SADD' && args.length === 2) ||
        (word === 'SSUB' && args.length === 2)
      ) {
        args.push('NULL');
      }
      if (word === 'BITLOAD' && args.length === 0) {
        args.push('NULL');
      }
      if (word === 'COMPARE' && args.length === 2) {
        args.push('"L"');
      }
      if (word === 'TRIMS' || word === 'TRIMBS' || word === 'TRIMFS') {
        args.push(({ TRIMS: "'R'", TRIMBS: "'E'", TRIMFS: "'F'" } as const)[word]);
        word = 'TRIM_ARRAY';
      }
      if (word === 'TRIMF' || word === 'TRIMB') {
        args.push('" "', word === 'TRIMF' ? '"L"' : '"T"');
        word = 'TRIM';
      } else if (word === 'TRIM') {
        if (args.length === 1) {
          args.push('" "');
        }
        if (args.length === 2) {
          args.push('"R"');
        }
      }
      if (word === 'MOD' || word === 'REM') {
        args.push(cString(`${word} requires numeric operands`));
        word = 'MOD';
      }
      if (
        (
          [
            'SIN',
            'COS',
            'TAN',
            'ASIN',
            'ACOS',
            'ATAN',
            'PWR',
            'SQRT',
            'EXP',
            'LN',
            'FSUB',
            'FADD',
            'FMUL',
            'FDIV',
            'FCMP',
          ] as string[]
        ).includes(word)
      ) {
        this.usesMath = true;
      }
      if (word === 'REGEXP') {
        this.usesRegexp = true;
      }
      if (word === 'DELENV') {
        this.hostOnly(target);
        this.usesPutenv = true;
      }
      if (word === 'DIR' || word === 'GETUSERNAME' || word === 'GETUSERGROUP') {
        this.hostOnly(target);
        this.usesHostInfo = true;
      }
      if (word === 'CALLONEXIT') {
        this.usesCallonexit = true;
      }
      if (word === 'PUTENV') {
        this.hostOnly(target);
        this.usesPutenv = true;
      }
      if (word === 'CHDIR') {
        this.hostOnly(target);
        this.usesChdir = true;
      }
      if (word === 'SENTENCE') {
        this.needsArguments = true;
        if (args.length === 0) {
          args.push('NULL');
        }
        args.push(this.location(target));
      }
      if (word === 'KEYIN' || word === 'IN') {
        this.hostOnly(target);
        this.terminal = true;
        word = 'KEYIN';
        args.push(this.location(target));
      }
      if (
        (['TIMESTAMP', 'MAKETIMESTAMP', 'LOCALDATE', 'LOCALTIME', 'TIMEDIFF', 'CHANGETIMESTAMP'] as string[]).includes(
          word,
        )
      ) {
        this.usesTimestamp = true;
      }
      if (word === 'SYSTEM') {
        this.terminal = true;
        this.usesSession = true;
        this.needsArguments = true;
      }
      if (
        (
          [
            'JBASECOREDUMP',
            'VALIDATE_PRODUCT_LICENSE',
            'DATELOCALETOGREGORIAN',
            'DATEGREGORIANTOLOCALE',
            'CHECKSUM',
            'LN',
            'EXP',
            'SQRT',
            'PWR',
            'RND',
            'BITOR',
            'BITAND',
            'BITNOT',
            'BITXOR',
            'DTX',
            'LATIN1',
            'DROUND',
            'MATCHFIELD',
            'COMPARE',
            'FILEINFO',
            'CHANGE',
            'DELETE',
            'EXTRACT',
            'TIMEDATE',
            'TIMESTAMP',
            'MAKETIMESTAMP',
            'LOCALDATE',
            'LOCALTIME',
            'TIMEDIFF',
            'UNIQUEKEY',
            'TIME',
            'DATE',
            'ITYPE',
            'ICONV',
            'ICONVS',
            'OCONV',
            'OCONVS',
            'TRIM',
            'ABS',
            'ABSS',
            'FSUB',
            'NEG',
            'NEGS',
            'ADDS',
            'SUBS',
            'MULS',
            'SMUL',
            'SDIV',
            'DIVS',
            'DIV',
            'MOD',
            'SUM',
            'SUMMATION',
            'LEFT',
            'RIGHT',
            'FOLD',
            'SUBSTRINGS',
            'CHAR',
            'FIELD',
            'FIELDS',
            'FMT',
            'FMTS',
            'INDEX',
            'SPACE',
            'SPACES',
            'STR',
            'INT',
            'SIN',
            'COS',
            'SYSTEM',
            'TAN',
            'ASIN',
            'ACOS',
            'ATAN',
            'FADD',
            'FMUL',
            'FDIV',
            'FCMP',
            'SADD',
            'SSUB',
            'SCMP',
            'BITSET',
            'BITRESET',
            'BITCHANGE',
            'BITCHECK',
            'MODS',
            'CHARS',
            'STRS',
            'CHANGETIMESTAMP',
            'TRANS',
            'XLATE',
          ] as string[]
        ).includes(word)
      ) {
        args.push(this.location(target));
      }
      if (word === 'ENCRYPT' || word === 'DECRYPT') {
        args.push(word === 'DECRYPT' ? '1' : '0', this.location(target));
        word = 'CRYPT';
      }
      if (word === 'TRANS' || word === 'XLATE') {
        this.usesHashedFiles = true;
      }
      if (word === 'XLATE') {
        word = 'TRANS';
      }
      if (word === 'LOWCASE') {
        word = 'DOWNCASE';
      } else if (word === 'DQUOTE') {
        word = 'QUOTE';
      } else if (word === 'BYTELEN' || word === 'LENDP') {
        word = 'LEN';
      } else if (word === 'LENSDP') {
        word = 'LENS';
      } else if (word === 'ISALPHA') {
        word = 'ALPHA';
      } else if (word === 'COMPARE') {
        word = 'COMPARE_STRINGS';
      }
      // Built-in names are ASCII, so toLowerCase is Python's lower().
      value = this.temporary(`jbc_${word.toLowerCase()}(${args.join(', ')})`);
      if (word === 'NOT') {
        for (const truth of [true, false]) {
          if (this.assignmentFacts.has(factKey(args[0]!, truth))) {
            this.assignmentFacts.set(factKey(value, !truth), this.assignmentFacts.get(factKey(args[0]!, truth))!);
          }
        }
      }
    } else if (word === 'IF' && !this.assigned.has(word)) {
      return this.postfix(this.conditionalExpression(), locateSource);
    } else if (this.current.kind === 'name' && STEP_OPERATORS.has(this.following!.word)) {
      const target = this.identifier();
      return this.variableExpression(target, this.variable(target.word), locateSource);
    } else if (componentConstant(this, word) !== null) {
      const [access, , literal, owner] = this.componentMembers.get(word.toLowerCase())!;
      checkComponentAccess(this, this.current, access, owner);
      value = cString(literal);
    } else if (this.current.kind === 'name') {
      value = this.readVariable(this.current, { possibleFunction: this.following!.word === '(' });
    } else if (this.current.kind === 'number') {
      // A number token has at most one point.
      const [whole, fraction] = word.split('.') as [string, string?];
      const integer = whole.replace(/^0+/, '') || '0';
      // TAFC PB201214 keeps a literal with a point as written (.5,
      // 1.50) and writes an integer without leading zeros (007 is 7)
      // (tests/tafc/literals-and-trim.b).
      if (fraction !== undefined && this.tafjLiterals) {
        const digits = fraction.replace(/0+$/, '');
        word = integer + (digits ? '.' + digits : '');
      }
      value = new NumericConstant(
        cString(fraction !== undefined ? word : integer),
        Rational.parse(word[0] !== '.' ? word : '0' + word),
      );
    } else if (this.current.kind === 'string') {
      value = longString(word.slice(1, -1), this.encoding);
    } else {
      this.error('expected a variable, integer, string or parenthesized expression');
    }
    this.advance();
    return this.postfix(value, locateSource);
  }

  variableExpression(target: Token, slot: string, locateSource = false): Expr {
    let value: Expr;
    if (STEP_OPERATORS.has(this.word)) {
      const operator = this.current;
      this.advance();
      value = this.stepValue(target, operator, slot, true);
    } else {
      value = this.checkedRead(slot, target);
    }
    return this.postfix(value, locateSource);
  }

  postfix(value: Expr, locateSource = false): Expr {
    while (this.current.kind === 'array_open' || this.word === '[') {
      if (this.word === '[') {
        const location = this.location(this.current);
        const args = this.bracketArguments(1, 3);
        const operands = args.join(', ');
        if (args.length === 1) {
          value = this.temporary(`jbc_right(${value}, ${operands}, ${location})`);
        } else if (args.length === 2) {
          value = this.temporary(`jbc_substring(${value}, ${operands}, ${location}, NULL)`);
        } else {
          value = this.temporary(`jbc_field(${value}, ${operands}, ${location})`);
        }
      } else {
        if (locateSource) {
          break;
        }
        const indices = this.arrayIndices();
        value = this.temporary(`jbc_array(${value}, ${indices}, NULL)`);
      }
    }
    return value;
  }

  bracketArguments(minimum: number, maximum: number): Expr[] {
    this.expect('[');
    const args = [this.expression()];
    while (args.length < minimum || (args.length < maximum && this.word === ',')) {
      this.expect(',');
      args.push(this.expression());
    }
    this.expect(']');
    return args;
  }

  indexExpressions(): Expr[] {
    const token = this.current;
    this.advance();
    const indices = [this.expression()];
    while (this.word === ',') {
      this.advance();
      indices.push(this.expression());
    }
    if (this.current.kind !== 'array_close' || indices.length > 3) {
      this.error('expected one to three dynamic-array indices', token);
    }
    this.advance();
    return indices;
  }

  assignmentIndices(): string | null {
    if (this.word !== '<') {
      return null;
    }
    if (this.current.kind !== 'array_open') {
      // A spaced < on an assignment target opens a selector. Mark its
      // terminator before parsing the indices with expression precedence.
      let depth = 0;
      for (let i = 0; i < this.tokens.length; i++) {
        const token = this.tokens[i]!;
        if (
          token.word === '\n' ||
          token.word === '' ||
          (depth === 0 && (token.word === 'THEN' || token.word === 'ELSE')) ||
          (token.word === ';' && token.kind === 'symbol')
        ) {
          this.error("expected closing '>' for dynamic-array assignment");
        }
        if (token.kind === 'array_open' || token.word === '(' || token.word === '[') {
          depth += 1;
        } else if (token.kind === 'array_close' || token.word === ')' || token.word === ']') {
          depth -= 1;
        } else if (depth === 0 && (token.word === '>' || token.word === '>=')) {
          this.tokens[i] = token.replace({ kind: 'array_close', word: '>' });
          if (token.word === '>=') {
            this.tokens.splice(i + 1, 0, token.replace({ word: '=', column: token.column + 1 }));
          }
          break;
        }
      }
    }
    return this.arrayIndices();
  }

  arrayIndices(): string {
    const indices = this.indexExpressions();
    return `(const char *[]){${indices.join(', ')}}, ${indices.length}`;
  }

  isReuseCall(): boolean {
    return (
      this.word === 'REUSE' &&
      this.following!.word === '(' &&
      !this.functions.has('REUSE') &&
      !this.matrices.has('REUSE')
    );
  }

  reuseScalar(context: string | null = null): Expr {
    const wrapper = this.current;
    this.advance();
    this.expect('(');
    const scalar = this.expression();
    this.expect(')');
    this.recordApiCall(wrapper, 1);
    if (context === null || context === undefined) {
      context = (REUSE_OPERATORS.get(this.word) ?? ['an infix expression', null])[0];
    }
    const message = cString(`REUSE in ${context} requires a scalar`);
    return this.temporary(`jbc_reuse_scalar(${scalar}, ${message}, ${this.location(wrapper)})`);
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
    this.parseUnit(tokens);
  }

  /** The unit's C: its frame, its body function and its entry point. */
  render(
    memoryFiles: Iterable<string> = [],
    memoryDicts: Iterable<string> = [],
    memoryLocks: Iterable<readonly [string, string]> = [],
  ): string {
    return this.renderUnit(memoryFiles, memoryDicts, memoryLocks);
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
