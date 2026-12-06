// compiler.py lines 1847-2895: class Compiler, its fields, its constructor
// (__init__) and its methods from word to reuse_scalar. The other parts
// (part-c.ts ... part-f.ts) add the remaining methods by module
// augmentation; import Compiler from ./index.ts to get all of them.

import { Diagnostic, NumericConstant, Token } from '../core.ts';
import type { Expr } from '../core.ts';
import type { PyPath } from '../path.ts';
import { PyError, at, casefold, contains, lstrip, partition, rstrip, slice, times, truthy, tupleKey } from '../py.ts';
import { Rational } from '../py.ts';
import {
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
import { directive_error } from '../lexer.ts';
import { c_string, long_string } from '../text.ts';
import type { CommonBlock, ForAssignments, Matrix } from '../matrix.ts';

/** api_call(token, arity, kind, form): the --api-scan hook. */
export type ApiCall = (token: Token, arity: number, kind: string, form: string | null) => void;

/** A component_members value: (access, kind, literal or signature, owner). */
// any: the third element is a constant's literal or a member's signature,
// whose shape the component export tooling decides.
export type ComponentMember = readonly [string, string, any, string];

/** Compiler(path, unit, encoding, *, ...): the keyword-only arguments. */
export interface CompilerOptions {
  separate_external_arities?: boolean;
  defer_unassigned_reads?: boolean;
  next_warning?: ((message: string) => void) | null;
  api_call?: ApiCall | null;
  component_members?: Map<string, ComponentMember> | null;
  browser?: boolean;
  stub_void_results?: boolean;
  relax_access?: boolean;
  emulation?: string;
  stub_c_functions?: boolean;
  tafj_literals?: boolean;
  tafj_syntax?: boolean;
  tafc_strict?: boolean;
}

export class Compiler {
  // ------------------------------------------------- fields set in __init__
  tafc_strict: boolean;
  argument_positions: number[];
  emulation: string;
  prime: boolean;
  relax_access: boolean;
  browser: boolean;
  stub_void_results: boolean;
  stub_c_functions: boolean;
  tafj_literals: boolean;
  tafj_syntax: boolean;
  path: PyPath;
  unit: number;
  encoding: string;
  separate_external_arities: boolean;
  defer_unassigned_reads: boolean;
  next_warning: ((message: string) => void) | null;
  api_call: ApiCall | null;
  component_members: Map<string, ComponentMember>;
  undeclared_tables: Set<string>;
  undeclared_accessors: Set<string>;
  warned_tables: Set<string>;
  package: string;
  /** Set by compile_unit after parsing (Python: unit.package_directives = tuple(...)). */
  package_directives: readonly Token[] = [];
  warnings: string[];
  routine: Token | null;
  is_function: boolean;
  /** DEFFUN name to tuple(kinds): each parameter's is_matrix. */
  functions: Map<string, readonly boolean[]>;
  /** DEFC name to its argument types. */
  c_functions: Map<string, string[]>;
  /** Parameter name to matrix/scalar kind, in declaration order. */
  formals: Map<string, boolean>;
  /** Label to tuple(self.for_stack) where it is defined. */
  labels: Map<string, readonly number[]>;
  targets: Map<string, number>;
  // any: (target, kinds, is_function); kinds come from call_arguments.
  calls: Array<[Token, any, boolean]>;
  references: Token[];
  /** len(self.body) to (target word, tuple(self.for_stack)). */
  goto_sites: Map<number, readonly [string, readonly number[]]>;
  return_targets: Map<string, Token>;
  /** len(self.body) to tuple(self.for_stack). */
  gosub_sites: Map<number, readonly number[]>;
  has_unstructured_jumps: boolean;
  has_indirect_call: boolean;
  uses_utf: boolean;
  uses_callonexit: boolean;
  uses_subroutine_exists: boolean;
  opens_local_files: boolean;
  for_stack: number[];
  for_assignments: ForAssignments[];
  saved_steps: Map<number, string>;
  for_candidates: string[];
  recording: Token[] | null;
  names: Map<string, string>;
  scalar_fields: number;
  matrices: Map<string, Matrix>;
  pending_matrices: Map<string, Token>;
  // any: None, or (bounds, location) for a local array (compiler.py 5594).
  local_arrays: Map<string, any>;
  mat_parameter_storage: Set<string>;
  commons: Map<string, CommonBlock>;
  common_scalars: Map<string, string>;
  body: string[];
  temporaries: number;
  loop_stack: number[];
  continued_loops: Set<number>;
  loop_exit_assignments: Map<number, Set<string>>;
  loops: number;
  needs_arguments: boolean;
  uses_session: boolean;
  uses_userstats: boolean;
  uses_startup_clock: boolean;
  uses_math: boolean;
  terminal: boolean;
  uses_sequential: boolean;
  uses_saved_lists: boolean;
  uses_hashed_files: boolean;
  uses_report: boolean;
  uses_hush: boolean;
  uses_sleep: boolean;
  uses_timestamp: boolean;
  uses_execute: boolean;
  uses_putenv: boolean;
  uses_regexp: boolean;
  uses_xml: boolean;
  uses_host_info: boolean;
  uses_cache: boolean;
  uses_chdir: boolean;
  has_goto: boolean;
  sets_precision: boolean;
  default_precision: number | null;
  clear_assignments: Set<string> | null;
  depth: number;
  assigned: Set<string>;
  maybe_assigned: Set<string>;
  /** Python's dict keyed by (expression value, truth): the key here is
   * tupleKey(value, truth), with truth a boolean. */
  assignment_facts: Map<string, Set<string>>;
  statement_stops: Set<string>;
  omitted_concatenations: number;

  // ------------------------------------ fields first set outside __init__
  /** advance() (compiler.py 1986) */
  current!: Token;
  /** advance() (compiler.py 1985) */
  previous!: Token | null;
  /** file_handle_expression (compiler.py 3583) */
  file_handle_name!: string;
  /** parse() (compiler.py 6774) */
  has_expression_writes!: boolean;
  /** parse() (compiler.py 6807) */
  pending_assignment_error!: readonly [string, Token] | null;
  /** parse() (compiler.py 6802) */
  possible_go!: boolean;
  /** parse() (compiler.py 6808): Python's deque. */
  tokens!: Token[];

  constructor(
    path: PyPath,
    unit = 0,
    encoding = 'utf-8',
    {
      separate_external_arities = false,
      defer_unassigned_reads = false,
      next_warning = null,
      api_call = null,
      component_members = null,
      browser = false,
      stub_void_results = false,
      relax_access = false,
      emulation = 'prime',
      stub_c_functions = false,
      tafj_literals = false,
      tafj_syntax = false,
      tafc_strict = false,
    }: CompilerOptions = {},
  ) {
    // --tafc-strict: refuse what TAFC PB201214's jcompile refuses and
    // jbcc otherwise takes (UT-TAFC-COMPILE-CHECK.md).
    this.tafc_strict = tafc_strict;
    // The argument position in each enclosing built-in function call.
    this.argument_positions = [];
    if (!contains(EMULATIONS, emulation)) {
      throw new Diagnostic(`unknown emulation '${emulation}'`);
    }
    this.emulation = emulation;
    this.prime = emulation === 'prime';
    this.relax_access = relax_access;
    this.browser = browser;
    this.stub_void_results = stub_void_results;
    // Unit test builds only (tools/run_tuts.py): a DEFC function the
    // runtime lacks answers from the UTF stubs.
    this.stub_c_functions = stub_c_functions;
    // Unit test builds only: T24 R19's tests were written for TAFJ,
    // which writes a number literal as its value (1.0 is 1), where TAFC
    // keeps it as written.
    this.tafj_literals = tafj_literals;
    // R19 scans and unit tests only: TAFJ, for which R19 was written,
    // takes some syntax jbccom refuses (--tafj-syntax).
    this.tafj_syntax = tafj_syntax;
    this.path = path;
    this.unit = unit;
    this.encoding = encoding;
    this.separate_external_arities = separate_external_arities;
    this.defer_unassigned_reads = defer_unassigned_reads;
    this.next_warning = next_warning;
    this.api_call = api_call;
    this.component_members = truthy(component_members) ? component_members! : new Map();
    this.undeclared_tables = new Set();
    this.undeclared_accessors = new Set();
    this.warned_tables = new Set();
    this.package = '';
    this.warnings = [];
    this.routine = null;
    this.is_function = false;
    this.functions = new Map();
    this.c_functions = new Map();
    this.formals = new Map(); // Parameter name to matrix/scalar kind, in declaration order.
    this.labels = new Map();
    this.targets = new Map();
    this.calls = [];
    this.has_indirect_call = false;
    this.uses_utf = false;
    this.uses_callonexit = false;
    this.uses_subroutine_exists = false;
    this.opens_local_files = false;
    this.references = [];
    this.goto_sites = new Map();
    this.return_targets = new Map();
    this.gosub_sites = new Map();
    this.has_unstructured_jumps = false;
    this.for_stack = [];
    this.for_assignments = [];
    this.saved_steps = new Map();
    this.for_candidates = [];
    this.recording = null;
    this.names = new Map();
    this.scalar_fields = 0;
    this.matrices = new Map();
    this.pending_matrices = new Map();
    this.local_arrays = new Map();
    this.mat_parameter_storage = new Set();
    this.commons = new Map();
    this.common_scalars = new Map();
    this.body = [];
    this.temporaries = 0;
    this.loop_stack = [];
    this.continued_loops = new Set();
    this.loop_exit_assignments = new Map();
    this.loops = 0;
    this.needs_arguments = false;
    this.uses_session = false;
    this.uses_userstats = false;
    this.uses_startup_clock = false;
    this.uses_math = false;
    this.terminal = false;
    this.uses_sequential = false;
    this.uses_saved_lists = false;
    this.uses_hashed_files = false;
    this.uses_report = false;
    this.uses_hush = false;
    this.uses_sleep = false;
    this.uses_timestamp = false;
    this.uses_execute = false;
    this.uses_putenv = false;
    this.uses_regexp = false;
    this.uses_xml = false;
    this.uses_host_info = false;
    this.uses_cache = false;
    this.uses_chdir = false;
    this.has_goto = false;
    this.sets_precision = false;
    // The first PRECISION in a unit is its default from the start, as
    // TAFC compiles it into the unit's static data; later ones run.
    this.default_precision = null;
    this.clear_assignments = null;

    this.depth = 0;
    this.assigned = new Set();
    this.maybe_assigned = new Set();
    this.assignment_facts = new Map();
    this.statement_stops = new Set();
    this.omitted_concatenations = 0;
  }

  get word(): string {
    return this.current.word;
  }

  get following(): Token | null {
    return truthy(this.tokens) ? this.tokens[0]! : null;
  }

  advance(): void {
    if (this.recording !== null) {
      this.recording.push(this.current);
    }
    this.previous = this.current ?? null;
    // deque.popleft() raises IndexError on an empty deque.
    if (this.tokens.length === 0) throw new PyError('IndexError', 'pop from an empty deque');
    this.current = this.tokens.shift()!;
  }

  /** Parse an expression and return its C text and its tokens. */
  recorded_expression(): [Expr, Token[]] {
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
  replayed_expression(tokens: readonly Token[]): Expr {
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
    directive_error(token, message);
    throw new Error('unreachable: directive_error returned');
  }

  /** Whether THEN or ELSE here is an arm of a statement that takes
   * one in jbcc and none in TAFC PB201214. An ELSE that an enclosing
   * one-line arm is waiting for belongs to that arm's statement, as in
   * TAFC, where it goes to the IF on either line of:
   *     IF A THEN WRITE R ON F, K
   *     ELSE WRITE R ON G, K
   * Any other is the statement's own, and an error with --tafc-strict. */
  tafc_arm(statement: string): boolean {
    if (this.word !== 'THEN' && this.word !== 'ELSE') {
      return false;
    }
    if (this.word === 'ELSE' && this.statement_stops.has('ELSE')) {
      return false;
    }
    this.tafc_rejects(`${this.word} after ${statement}`);
    return true;
  }

  /** With --tafc-strict, the error for a construct that TAFC
   * PB201214's jcompile refuses and jbcc takes. */
  tafc_rejects(what: string, token: Token | null = null): void {
    if (this.tafc_strict) {
      this.error(`TAFC rejects ${what} (--tafc-strict)`, token);
    }
  }

  host_only(token: Token, operation: string | null = null): void {
    if (this.browser) {
      this.error(`${truthy(operation) ? operation : token.word} is unavailable in the browser`, token);
    }
  }

  emit(line: string): void {
    this.body.push(times('    ', this.depth) + line);
  }

  uses_matrix(name: string, next_word: string | null = null): boolean {
    const matrix = this.matrices.get(name);
    return (
      matrix !== undefined &&
      (next_word === '(' || !this.pending_matrices.has(name) || (matrix.common_block !== null && matrix.common_block !== undefined))
    );
  }

  /** Reject an @ name TAFC PB201214 does not know, as jbccom does. */
  known_system_name(): void {
    if (!this.tafj_syntax && TAFJ_SYSTEM_NAMES.has(this.word)) {
      this.error(`unknown @ system constant '@${this.word}'`);
    }
  }

  /** Reject a word jbccom reserves as a variable, matrix or parameter
   * name, as TAFC PB201214 does (RESERVED_WORDS). */
  reserved_name(name: string, token: Token | null = null): void {
    if (!this.tafj_syntax && RESERVED_WORDS.has(name)) {
      this.error(`'${name}' is a reserved word and cannot be a name`, token);
    }
  }

  variable(name: string): string {
    if (this.uses_matrix(name)) {
      this.error(`array '${name}' requires subscripts`);
    }
    if (!this.names.has(name)) {
      this.reserved_name(name);
      this.names.set(name, `frame->v${this.scalar_fields}`);
      this.scalar_fields += 1;
    }
    return this.names.get(name)!;
  }

  assignment_error(message: string, token: Token, { warn = false }: { warn?: boolean } = {}): void {
    if (truthy(this.for_assignments)) {
      at(this.for_assignments, -1).reads.push([message, token, warn]);
      return;
    }
    if (warn) {
      this.warnings.push(`${token.path}:${token.line}:${token.column}: warning: ${message}`);
      return;
    }
    if (!this.possible_go) {
      this.error(message, token);
    }
    if (this.pending_assignment_error === null || this.pending_assignment_error === undefined) {
      this.pending_assignment_error = [message, token];
    }
  }

  unassigned_read(
    token: Token,
    message: string,
    { possible_function = false }: { possible_function?: boolean } = {},
  ): void {
    if (this.defer_unassigned_reads && !possible_function) {
      this.assignment_error(`read of '${token.word}' before assignment is deferred to runtime`, token, {
        warn: true,
      });
    } else {
      this.assignment_error(message, token);
    }
  }

  read_variable(token: Token, { possible_function = false }: { possible_function?: boolean } = {}): Expr {
    if (
      !this.assigned.has(token.word) &&
      !this.maybe_assigned.has(token.word) &&
      !this.has_unstructured_jumps
    ) {
      this.unassigned_read(token, `unknown variable or unsupported function '${token.word}'`, {
        possible_function: possible_function,
      });
    }
    const v = this.variable(token.word);
    return this.checked_read(v, token);
  }

  checked_read(v: Expr, token: Token): Expr {
    const read = `jbc_read(&(${v}), ${c_string(token.word)}, ${this.location(token)})`;
    // Capture the value before a later operand can overwrite this slot.
    return truthy(this.functions) || this.has_expression_writes ? this.temporary(read) : read;
  }

  location(token: Token): string {
    return `${c_string(token.path.toString())}, ${token.line}, ${token.column}`;
  }

  record_api_call(token: Token, arity: number, kind = 'expression', form: string | null = null): void {
    if (this.api_call !== null && this.api_call !== undefined) {
      this.api_call(token, arity, kind, form);
    }
  }

  cursor_expression(opening: Token): Expr {
    this.terminal = true;
    this.expect('(');
    const col = this.expression();
    let row: Expr = 'NULL';
    if (this.word === ',') {
      this.advance();
      row = this.expression();
    }
    this.expect(')');
    this.record_api_call(opening, String(row) === 'NULL' ? 1 : 2);
    return this.temporary(`jbc_cursor(${col}, ${row}, ${this.location(opening)})`);
  }

  primary(locate_source = false): Expr {
    let word = this.word;
    if (STEP_OPERATORS.has(word)) {
      return this.postfix(this.prefix_step(), locate_source);
    }
    if (word === '-' || word === '+') {
      const operator = this.current;
      this.advance();
      const operand = this.expression(PRECEDENCE.get('*')!, undefined, locate_source);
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
      this.known_system_name();
      if (this.word === '(') {
        return this.postfix(this.cursor_expression(target), locate_source);
      }
      if (this.word === 'SYSTEM.RETURN.CODE') {
        this.advance();
        return this.postfix(this.temporary('jbc_system_return_code()'), locate_source);
      }
      if (this.word === 'SELECTED') {
        this.advance();
        return this.postfix(this.temporary('jbc_selected()'), locate_source);
      }
      if (RECORD_VARIABLES.has(this.word) || SESSION_VARIABLES.has(this.word)) {
        const record = RECORD_VARIABLES.get(this.word);
        const slot = truthy(record) ? record! : SESSION_VARIABLES.get(this.word)!;
        this.advance();
        return this.postfix(this.temporary(`${slot}.value`), locate_source);
      }
      if (this.word === 'DAY' || this.word === 'MONTH' || this.word === 'YEAR') {
        // The day of the month, the month and the two-digit year of
        // @DATE, as TAFC PB201214 gives them.
        this.uses_startup_clock = true;
        const part = this.word[0]!;
        this.advance();
        const value = this.temporary(`jbc_startup_date_part('${part}', ${this.location(target)})`);
        return this.postfix(value, locate_source);
      }
      if (this.word === 'UID') {
        this.uses_session = true;
        this.advance();
        return this.postfix(this.temporary('jbc_uid()'), locate_source);
      }
      if (this.word === 'DATE' || this.word === 'TIME') {
        this.uses_startup_clock = true;
        // DATE and TIME are ASCII, so toLowerCase is Python's lower().
        const fn = `jbc_startup_${this.word.toLowerCase()}`;
        this.advance();
        const value = this.temporary(`${fn}(${this.location(target)})`);
        return this.postfix(value, locate_source);
      }
      if (this.word === 'WHO') {
        this.uses_session = true;
        this.advance();
        return this.postfix(this.temporary('jbc_login_name()'), locate_source);
      }
      if (this.word === 'LOGNAME' || this.word === 'ACCOUNT') {
        this.uses_session = true;
        this.advance();
        return this.postfix(this.temporary('jbc_account_name()'), locate_source);
      }
      if (this.word === 'TERM.TYPE' || this.word === 'TERM_TYPE' || this.word === 'TERMTYPE') {
        if (this.word !== 'TERM.TYPE') {
          this.tafc_rejects(`@${this.word}`);
        }
        this.uses_session = true;
        this.advance();
        return this.postfix(this.temporary('jbc_terminal_type()'), locate_source);
      }
      if (this.word === 'TTY' || this.word === 'USER.TYPE') {
        this.uses_session = true;
        this.advance();
        return this.postfix(this.temporary('jbc_terminal_name()'), locate_source);
      }
      if (this.word === 'LPTRHIGH') {
        this.host_only(this.current, '@LPTRHIGH');
        this.uses_report = true;
        this.advance();
        return this.postfix(this.temporary('jbc_lptrhigh()'), locate_source);
      }
      if (this.word === 'PATH') {
        this.uses_session = true;
        this.advance();
        return this.postfix(this.temporary(`jbc_account_path(${this.location(target)})`), locate_source);
      }
      if (this.word === 'PID') {
        this.uses_session = true;
        this.advance();
        return this.postfix(this.temporary('jbc_process_id()'), locate_source);
      }
      if (this.word === 'USER.ROOT') {
        this.uses_session = true;
        this.advance();
        return this.postfix(this.temporary('jbc_user_root()'), locate_source);
      }
      if (this.word === 'USERSTATS') {
        this.host_only(this.current, '@USERSTATS');
        this.uses_session = true;
        this.uses_userstats = true;
        this.needs_arguments = true;
        this.advance();
        const call = `jbc_userstats(${this.location(target)})`;
        return this.postfix(this.temporary(call), locate_source);
      }
      if (this.word === 'USERNO' || this.word === 'USER.NO' || this.word === 'USER_NO' || this.word === 'UDTNO') {
        this.uses_session = true;
        this.advance();
        const value = this.temporary(`jbc_port_number(${this.location(target)})`);
        return this.postfix(value, locate_source);
      }
      if (this.word === 'SENTENCE' || this.word === 'COMMAND') {
        this.needs_arguments = true;
        this.advance();
        return this.postfix('jbc_command_line', locate_source);
      }
      if (this.word === 'TIMEZONE') {
        this.advance();
        return this.postfix(this.temporary('jbc_timezone()'), locate_source);
      }
      if (this.word === 'PARASENTENCE') {
        this.uses_session = true;
        this.needs_arguments = true;
        this.advance();
        return this.postfix('jbc_para_sentence()', locate_source);
      }
      if (this.word === 'DATA') {
        // @DATA takes what DATA queued, a newline after each item,
        // and empties the queue (TAFC PB201214, tests/tafc/data-stack.b).
        this.advance();
        return this.postfix(this.temporary('jbc_take_data()'), locate_source);
      }
      if (!SYSTEM_CONSTANTS.has(this.word)) {
        if (this.current.kind === 'name' || this.current.kind === 'system_name') {
          this.error(`unsupported system variable '@${this.word}'`);
        }
        this.error('expected a system variable name');
      }
      value = SYSTEM_CONSTANTS.get(this.word)!;
    } else if (this.uses_matrix(word, this.following!.word)) {
      const target = this.current;
      this.advance();
      const slot = this.matrix_slot(target, true);
      return this.variable_expression(target, slot, locate_source);
    } else if (this.functions.has(word) && this.following!.word === '(') {
      return this.postfix(this.function_call()!, locate_source);
    } else if (this.tafc_strict && this.functions.has(word) && !this.names.has(word)) {
      this.tafc_rejects(`the function '${word}' without parentheses`);
    } else if (truthy(this.is_utf_call(word))) {
      return this.postfix(this.utf_call(), locate_source);
    } else if (this.following!.word === '(' && truthy(this.component_call_member(word))) {
      return this.postfix(this.component_call(this.identifier(), { expression: true })!, locate_source);
    } else if (this.c_functions.has(word) && this.following!.word === '(') {
      return this.postfix(this.temporary(this.c_function_call()), locate_source);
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
        output = '&' + this.variable_slot(target);
      }
      this.expect(')');
      this.record_api_call(opening, target ? 2 : 1);
      const value = this.temporary(`jbc_getenv(${name}, ${output})`);
      if (target && !this.matrices.has(target.word)) {
        this.assigned.add(target.word);
        for (const truth of [true, false]) {
          this.assignment_facts.set(tupleKey(value, truth), new Set([target.word]));
        }
      }
      return this.postfix(value, locate_source);
    } else if (word === 'GETCWD' && this.following!.word === '(') {
      const opening = this.current;
      this.host_only(opening);
      this.uses_chdir = true;
      this.advance();
      this.advance();
      const target = this.identifier();
      const output = '&' + this.variable_slot(target);
      this.expect(')');
      this.record_api_call(opening, 1);
      const value = this.temporary(`jbc_getcwd(${output})`);
      if (!this.matrices.has(target.word)) {
        this.assignment_facts.set(tupleKey(value, true), new Set([target.word]));
      }
      return this.postfix(value, locate_source);
    } else if (word === 'IOCTL' && this.following!.word === '(') {
      return this.postfix(this.ioctl_expression(), locate_source);
    } else if (word === 'CALLC' && this.following!.word === 'JBASESubroutineExist') {
      return this.postfix(this.temporary(this.subroutine_exists_call()), locate_source);
    } else if (XML_TRANSFORMS.has(word) && this.following!.word === '(') {
      return this.postfix(this.xml_transform_expression(), locate_source);
    } else if (word === 'REMOVE' && this.following!.word === '(') {
      return this.postfix(this.remove_expression(), locate_source);
    } else if (word === 'INDICES' && this.following!.word === '(') {
      const opening = this.current;
      this.advance();
      this.expect('(');
      const target = this.identifier();
      let handle: Expr;
      if (this.matrices.has(target.word)) {
        handle = this.checked_read(this.matrix_slot(target, true), target);
      } else {
        handle = this.read_variable(target);
      }
      let index: Expr = 'NULL';
      if (this.word === ',') {
        this.advance();
        index = this.expression();
      }
      this.expect(')');
      this.record_api_call(opening, String(index) === 'NULL' ? 1 : 2);
      const call = `jbc_indices(${handle}, ${index}, ${this.location(opening)})`;
      return this.postfix(this.temporary(call), locate_source);
    } else if (word === 'INMAT' && this.following!.word === '(') {
      const opening = this.current;
      if (truthy(this.argument_positions) && truthy(at(this.argument_positions, -1))) {
        this.tafc_rejects('INMAT() in a later argument of a function');
      }
      this.advance();
      this.expect('(');
      let args = '0, NULL';
      if (this.word !== ')') {
        const matrix = this.checked_matrix(this.matrix_name());
        args = `${matrix.rank}, ${matrix.limits}`;
      }
      this.expect(')');
      this.record_api_call(opening, args === '0, NULL' ? 0 : 1);
      return this.postfix(this.temporary(`jbc_inmat(${args})`), locate_source);
    } else if (word === 'READNEXT' && (this.following!.kind === 'name' || this.following!.word === '@')) {
      const call = this.readnext_call();
      return this.postfix(this.temporary(`${call} ? "1" : "0"`), locate_source);
    } else if ((word === 'ASSIGNED' || word === 'UNASSIGNED') && this.following!.word === '(') {
      const opening = this.current;
      this.advance();
      this.expect('(');
      // `as string`: TypeScript keeps the narrowing of the elif test above
      // across this.advance(), which changes the token.
      const following_word = this.following!.word as string;
      if (
        this.current.kind !== 'name' ||
        !(following_word === ')' || following_word === '(' || following_word === '<') ||
        (following_word === '<' && !this.matrices.has(this.word)) ||
        (following_word === '(' && truthy(this.component_call_member(this.word)))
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
        this.record_api_call(opening, 1);
        const result = word === 'ASSIGNED' ? '"1"' : '"0"';
        return this.postfix(this.temporary(`((void)${value}, ${result})`), locate_source);
      }
      const target = this.identifier();
      const slot = this.variable_slot(target);
      this.expect(')');
      this.record_api_call(opening, 1);
      const assigned = word === 'ASSIGNED';
      const value = this.temporary(
        `jbc_unassigned_value(${slot}.value) ? ` +
          `${'"' + (assigned ? '0' : '1') + '"'} : ` +
          `${'"' + (assigned ? '1' : '0') + '"'}`,
      );
      if (!this.matrices.has(target.word)) {
        this.assignment_facts.set(tupleKey(value, assigned), new Set([target.word]));
      }
      return this.postfix(value, locate_source);
    } else if ((word === 'INSERT' || word === 'REPLACE') && this.following!.word === '(') {
      const value = this.array_update_function();
      return this.postfix(value, locate_source);
    } else if (BUILTINS.has(word) && this.following!.word === '(') {
      const target = this.current;
      if (TAFC_MISSING_FUNCTIONS.has(word)) {
        this.tafc_rejects(`the function ${word}`);
      }
      this.advance();
      this.advance();
      let args: Expr[] = [];
      const reuse_positions: readonly number[] = REUSE_POSITIONS.get(word) ?? [];
      const reuse = [0, 0, 0];
      if (this.word !== ')') {
        while (true) {
          const index = args.length;
          if (word === 'FILEINFO') {
            this.uses_session = true; // field 30 is the user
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
          } else if (reuse_positions.includes(index) && this.is_reuse_call()) {
            args.push(this.reuse_scalar(word));
            reuse[index] = 1;
          } else {
            this.argument_positions.push(index);
            args.push(this.expression());
            this.argument_positions.pop();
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
      if (this.api_call !== null && this.api_call !== undefined) {
        let form: string | null = null;
        if (word === 'ENCRYPT' || word === 'DECRYPT') {
          // re.fullmatch(r'"([0-9]{1,4})"', args[2])
          const method = /^"([0-9]{1,4})"$/.exec(String(args[2]!));
          form = method ? `method ${method[1]}` : 'computed method';
        }
        this.record_api_call(target, args.length, 'expression', form);
      }
      for (const i of reuse_positions) args.push(String(reuse[i]));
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
        args.push(c_string(`${word} requires integer occurrence arguments`));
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
      if (word === 'BITLOAD' && !truthy(args)) {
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
        args.push(c_string(`${word} requires numeric operands`));
        word = 'MOD';
      }
      if ((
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
      ).includes(word)) {
        this.uses_math = true;
      }
      if (word === 'REGEXP') {
        this.uses_regexp = true;
      }
      if (word === 'DELENV') {
        this.host_only(target);
        this.uses_putenv = true;
      }
      if (word === 'DIR' || word === 'GETUSERNAME' || word === 'GETUSERGROUP') {
        this.host_only(target);
        this.uses_host_info = true;
      }
      if (word === 'CALLONEXIT') {
        this.uses_callonexit = true;
      }
      if (word === 'PUTENV') {
        this.host_only(target);
        this.uses_putenv = true;
      }
      if (word === 'CHDIR') {
        this.host_only(target);
        this.uses_chdir = true;
      }
      if (word === 'SENTENCE') {
        this.needs_arguments = true;
        if (!truthy(args)) {
          args.push('NULL');
        }
        args.push(this.location(target));
      }
      if (word === 'KEYIN' || word === 'IN') {
        this.host_only(target);
        this.terminal = true;
        word = 'KEYIN';
        args.push(this.location(target));
      }
      if ((
        [
          'TIMESTAMP',
          'MAKETIMESTAMP',
          'LOCALDATE',
          'LOCALTIME',
          'TIMEDIFF',
          'CHANGETIMESTAMP',
        ] as string[]
      ).includes(word)) {
        this.uses_timestamp = true;
      }
      if (word === 'SYSTEM') {
        this.terminal = true;
        this.uses_session = true;
        this.needs_arguments = true;
      }
      if ((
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
      ).includes(word)) {
        args.push(this.location(target));
      }
      if (word === 'ENCRYPT' || word === 'DECRYPT') {
        args.push(word === 'DECRYPT' ? '1' : '0', this.location(target));
        word = 'CRYPT';
      }
      if (word === 'TRANS' || word === 'XLATE') {
        this.uses_hashed_files = true;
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
          if (this.assignment_facts.has(tupleKey(args[0]!, truth))) {
            this.assignment_facts.set(tupleKey(value, !truth), this.assignment_facts.get(tupleKey(args[0]!, truth))!);
          }
        }
      }
    } else if (word === 'IF' && !this.assigned.has(word)) {
      return this.postfix(this.conditional_expression(), locate_source);
    } else if (this.current.kind === 'name' && STEP_OPERATORS.has(this.following!.word)) {
      const target = this.identifier();
      return this.variable_expression(target, this.variable(target.word), locate_source);
    } else if (truthy(this.component_constant(word))) {
      const [access, , literal, owner] = this.component_members.get(casefold(word))!;
      this.check_component_access(this.current, access, owner);
      value = c_string(literal);
    } else if (this.current.kind === 'name') {
      value = this.read_variable(this.current, { possible_function: this.following!.word === '(' });
    } else if (this.current.kind === 'number') {
      let [whole, dot, fraction] = partition(word, '.');
      // TAFC PB201214 keeps a literal with a point as written (.5,
      // 1.50) and writes an integer without leading zeros (007 is 7)
      // (tests/tafc/literals-and-trim.b).
      if (truthy(dot) && this.tafj_literals) {
        fraction = rstrip(fraction, '0');
        word = (lstrip(whole, '0') || '0') + (truthy(fraction) ? dot + fraction : '');
      }
      value = new NumericConstant(
        c_string(truthy(dot) ? word : lstrip(whole, '0') || '0'),
        Rational.parse(word[0] !== '.' ? word : '0' + word),
      );
    } else if (this.current.kind === 'string') {
      value = long_string(slice(word, 1, -1), this.encoding);
    } else {
      this.error('expected a variable, integer, string or parenthesized expression');
    }
    this.advance();
    return this.postfix(value, locate_source);
  }

  variable_expression(target: Token, slot: string, locate_source = false): Expr {
    let value: Expr;
    if (STEP_OPERATORS.has(this.word)) {
      const operator = this.current;
      this.advance();
      value = this.step_value(target, operator, slot, true);
    } else {
      value = this.checked_read(slot, target);
    }
    return this.postfix(value, locate_source);
  }

  postfix(value: Expr, locate_source = false): Expr {
    while (this.current.kind === 'array_open' || this.word === '[') {
      if (this.word === '[') {
        const location = this.location(this.current);
        const args = this.bracket_arguments(1, 3);
        const operands = args.join(', ');
        if (args.length === 1) {
          value = this.temporary(`jbc_right(${value}, ${operands}, ${location})`);
        } else if (args.length === 2) {
          value = this.temporary(`jbc_substring(${value}, ${operands}, ${location}, NULL)`);
        } else {
          value = this.temporary(`jbc_field(${value}, ${operands}, ${location})`);
        }
      } else {
        if (locate_source) {
          break;
        }
        const indices = this.array_indices();
        value = this.temporary(`jbc_array(${value}, ${indices}, NULL)`);
      }
    }
    return value;
  }

  bracket_arguments(minimum: number, maximum: number): Expr[] {
    this.expect('[');
    const args = [this.expression()];
    while (args.length < minimum || (args.length < maximum && this.word === ',')) {
      this.expect(',');
      args.push(this.expression());
    }
    this.expect(']');
    return args;
  }

  index_expressions(): Expr[] {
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

  assignment_indices(): string | null {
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
    return this.array_indices();
  }

  array_indices(): string {
    const indices = this.index_expressions();
    return `(const char *[]){${indices.join(', ')}}, ${indices.length}`;
  }

  is_reuse_call(): boolean {
    return (
      this.word === 'REUSE' &&
      this.following!.word === '(' &&
      !this.functions.has('REUSE') &&
      !this.matrices.has('REUSE')
    );
  }

  reuse_scalar(context: string | null = null): Expr {
    const wrapper = this.current;
    this.advance();
    this.expect('(');
    const scalar = this.expression();
    this.expect(')');
    this.record_api_call(wrapper, 1);
    if (context === null || context === undefined) {
      context = (REUSE_OPERATORS.get(this.word) ?? ['an infix expression', null])[0];
    }
    const message = c_string(`REUSE in ${context} requires a scalar`);
    return this.temporary(`jbc_reuse_scalar(${scalar}, ${message}, ${this.location(wrapper)})`);
  }
}
