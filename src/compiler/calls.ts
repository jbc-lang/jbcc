// Calls: CALL and CALLJ statements, DEFFUN functions, routine and
// component calls with their arguments, the UTF stubs, and DEFC C
// functions.

import type { ArgumentKind, Compiler, ComponentMember } from './compiler.ts';
import { type Expr, Token, sameItems } from '../core.ts';
import { C_FUNCTION_TYPES, RUNTIME_C_FUNCTIONS } from '../tables.ts';
import { cString } from '../text.ts';
import {
  type CallKinds,
  EMPTY_SCALAR_ARGUMENT,
  argumentFields,
  compatibleCallKinds,
  directArguments,
  kindString,
} from '../render.ts';
import { checkedMatrix, matrixName, matrixSlot } from './matrices.ts';
import { fileErrorArm } from './files.ts';
import { variableSlot } from './assignment.ts';
import { expression, scalarArgument, valueArgument } from './expressions.ts';

export function parameter(c: Compiler): [Token, boolean] {
  const isMatrix = c.word === 'MAT';
  if (isMatrix) {
    c.advance();
  }
  return [c.identifier(), isMatrix];
}

export function subroutineName(c: Compiler): Token {
  if (c.current.kind === 'routine_name') {
    const target = c.current;
    c.advance();
    return target;
  }
  if (c.word !== '!') {
    return c.identifier();
  }
  const prefix = c.current;
  c.advance();
  if (prefix.kind !== 'bang_prefix' || c.current.kind !== 'name') {
    c.error("expected a routine name immediately after '!'", prefix);
  }
  return prefix.replace({ word: '!' + c.identifier().word, kind: 'name' });
}

export function callArguments(c: Compiler, statement: boolean = false): [string[], ArgumentKind[]] {
  const args: string[] = [];
  const kinds: ArgumentKind[] = [];
  if (c.word === '(') {
    c.advance();
    if (statement && (c.word as string) === ')') {
      c.tafcRejects('empty parentheses after CALL name');
    }
    while ((c.word as string) !== ')') {
      const matrixArgument = (c.word as string) === 'MAT';
      if (matrixArgument) {
        kinds.push(true);
        c.advance();
        const matrix = checkedMatrix(c, matrixName(c));
        args.push(matrix.argument());
      } else if (
        c.current.kind === 'string' &&
        c.word.length === 2 &&
        (c.following!.word === ',' || c.following!.word === ')')
      ) {
        kinds.push(null);
        c.advance();
        args.push(EMPTY_SCALAR_ARGUMENT);
      } else {
        kinds.push(false);
        const [argument, name] = scalarArgument(c);
        args.push(argument);
        if (name != null) {
          c.assigned.add(name);
        }
      }
      if ((c.word as string) !== ',') {
        break;
      }
      c.advance();
      if ((c.word as string) === ')') {
        c.error('expected call argument');
      }
    }
    c.expect(')');
  }
  return [args, [...kinds]];
}

export function callStatement(c: Compiler): void {
  c.advance();
  if (c.word === '@' && c.current.kind !== 'routine_name') {
    const opening = c.current;
    c.advance();
    const target = c.current;
    if (!(target.kind === 'name' || target.kind === 'system_name')) {
      c.error('expected a variable after CALL @');
    }
    c.advance();
    let value: Expr;
    if (c.usesMatrix(target.word, c.word)) {
      value = c.checkedRead(matrixSlot(c, target, true), target);
    } else {
      value = c.readVariable(target);
    }
    const name = c.temporary(value);
    const [args, kinds] = callArguments(c, true);
    const fields = argumentFields(kinds);
    const values: string[] = [];
    for (let i = 0; i < fields.length && i < args.length; i++) {
      values.push(`{.${fields[i]} = ${args[i]}}`);
    }
    const packed = values.length > 0 ? '(jbc_argument[]){' + values.join(', ') + '}' : 'NULL';
    c.hasIndirectCall = true;
    c.emit(`jbc_call_indirect(${name}, ${kindString(kinds)}, ${packed}, ${c.location(opening)});`);
    return;
  }
  const target = subroutineName(c);
  if (c.word === '(' && componentCallMember(c, target.word) !== null) {
    componentCall(c, target);
    return;
  }
  const [args, kinds] = callArguments(c, true);
  emitDirectCall(c, target, args, kinds);
}

export function calljStatement(c: Compiler): void {
  const opening = c.current;
  c.advance();
  const className = c.temporary(expression(c));
  c.expect(',');
  const method = c.temporary(expression(c));
  c.expect(',');
  const argument = c.temporary(expression(c));
  c.expect('SETTING');
  const target = c.identifier();
  const result = '&' + variableSlot(c, target);
  c.assigned.add(target.word);
  const call = `jbc_callj(${className}, ${method}, ${argument}, ${result}, ${c.location(opening)})`;
  fileErrorArm(c, opening, call, result);
}

export function functionCall(c: Compiler): string | null {
  const target = c.identifier();
  const [args, kinds] = callArguments(c);
  if (!c.functions.has(target.word)) {
    throw new Error(`no DEFFUN for '${target.word}'`);
  }
  const declared = c.functions.get(target.word)!;
  if (
    declared.length > 0 &&
    (declared.some((kind) => kind) || kinds.some((kind) => kind === true)) &&
    !compatibleCallKinds(kinds, declared)
  ) {
    c.error(`arguments disagree with DEFFUN for '${target.word}'`, target);
  }
  return emitDirectCall(c, target, args, kinds, { isFunction: true });
}

export function emitDirectCall(
  c: Compiler,
  target: Token,
  args: string[],
  kinds: CallKinds,
  { isFunction = false }: { isFunction?: boolean } = {},
): string | null {
  c.calls.push([target, kinds, isFunction]);
  const symbol = c.callSymbol(target.word, kinds);
  const direct = directArguments(symbol, args, kinds);
  let result: string | null = null;
  if (isFunction) {
    result = c.temporary('NULL');
    direct.unshift('&' + result);
  }
  c.emit(`${symbol}(${direct.join(', ')});`);
  return result;
}

export function subroutineExistsCall(c: Compiler): string {
  const opening = c.current;
  c.advance();
  const fn = c.current;
  c.expect('JBASESubroutineExist');
  c.expect('(');
  const name = expression(c);
  c.expect(',');
  const [info, target] = scalarArgument(c);
  c.expect(')');
  // record_api_call(opening, 2, form=function.word)
  c.recordApiCall(opening, 2, 'expression', fn.word);
  c.recordApiCall(fn, 2);
  if (target !== null) {
    c.assigned.add(target);
  }
  c.features.subroutineExists = true;
  return `jbc_subroutine_exists(${name}, ${info})`;
}

export function componentCallMember(c: Compiler, word: string): ComponentMember | null {
  if (c.componentMembers.size === 0) {
    return null;
  }
  let member: ComponentMember | null = c.componentMembers.get(word.toLowerCase()) ?? null;
  const parts = word.split('.');
  if (member === null && parts.length >= 4) {
    // A standard operation on a table the export does not declare,
    // with a known component: see read_component_members. Generated
    // names are mixed case (PptSodeodjoblist.Read); an upper-case
    // routine name such as EB.CONVERSION.LOG.WRITE never matches.
    const [table, operation] = parts.slice(-2) as [string, string];
    const component = parts.slice(0, -2).join('.');
    if (table !== table.toUpperCase() && operation !== operation.toUpperCase()) {
      member = c.componentMembers.get(`${component.toLowerCase()}.*.${operation.toLowerCase()}`) ?? null;
    }
    if (member !== null) {
      c.undeclaredTables.add(parts.slice(0, -1).join('.'));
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
    const owner = component.toLowerCase();
    if (
      prefix !== null &&
      c.componentMembers.has(`${owner}.*.read`) &&
      !c.componentMembers.has(`${owner}.!${accessor.toLowerCase()}`)
    ) {
      member = ['public', prefix[1] === 'get' ? 'function' : 'subroutine', null, owner];
      c.undeclaredAccessors.add(word);
    }
  }
  return member && member[1] !== 'constant' ? member : null;
}

export function componentConstant(c: Compiler, word: string): ComponentMember | null {
  const member = c.componentMembers.size > 0 ? (c.componentMembers.get(word.toLowerCase()) ?? null) : null;
  return member !== null && member![1] === 'constant' ? member : null;
}

export function checkComponentAccess(c: Compiler, target: Token, access: string, owner: string | null): void {
  if (
    access === 'public' ||
    owner === c.package ||
    (access === 'module' && owner!.split('.')[0] === c.package!.split('.')[0])
  ) {
    return;
  }
  const message = `component member '${target.word}' has ${access} access`;
  if (c.relaxAccess) {
    // Corpus testing only (--t24-relax-access).
    c.warnings.push(`${target.path}:${target.line}:${target.column}: warning: ` + `${message}; allowed for testing`);
    return;
  }
  c.error(message, target);
}

export function componentCall(
  c: Compiler,
  target: Token,
  { expression = false }: { expression?: boolean } = {},
): string | null {
  // A TypeError in Python if the member is None.
  const [access, kind, value, owner] = componentCallMember(c, target.word)!;
  // A method's value is its signature; only a constant's is a literal.
  let signature = value as readonly boolean[] | null;
  // The member's table: the word up to its last point.
  const point = target.word.lastIndexOf('.');
  const table = point < 0 ? target.word : target.word.slice(0, point);
  if (c.undeclaredTables.has(table) && !c.warnedTables.has(table)) {
    c.warnedTables.add(table);
    c.warnings.push(
      `${target.path}:${target.line}:${target.column}: warning: table ` +
        `'${table}' is not declared by its component; ` +
        'using the standard table operations',
    );
  }
  checkComponentAccess(c, target, access, owner);
  const isFunction = kind === 'function';
  let stubResult = false;
  if (expression && !isFunction) {
    if (!c.stubVoidResults) {
      c.error(`component method '${target.word}' has no return value`, target);
    }
    // Corpus testing only: R19 uses a few methods without a result
    // as values, as in AF = EB.SystemTables.setAf(X). Call the method
    // and use 0, and report it.
    stubResult = true;
    c.warnings.push(
      `${target.path}:${target.line}:${target.column}: warning: ` +
        `component method '${target.word}' has no return value; ` +
        'using 0 for testing',
    );
  }
  const [args, kinds] = callArguments(c);
  if (signature === null || signature === undefined) {
    // An undeclared accessor, or a member stubbed for corpus testing
    // (--t24-stub-members): accept the arguments as given and report.
    signature = kinds.map((kind) => kind === true);
    const detail = c.undeclaredAccessors.has(target.word)
      ? 'is not declared by its component; accepting its arguments'
      : 'is stubbed for testing';
    c.warnings.push(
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
    c.error(`arguments disagree with component declaration for '${target.word}'`, target);
  }
  for (let i = 0; i < Math.min(placeholders.length, signature.length); i++) {
    const actual = placeholders[i];
    const matrix = signature[i];
    if (actual === null && matrix) {
      args[i] = '((jbc_matrix){0})';
    }
  }
  const result = emitDirectCall(c, target.replace({ word: target.word.toLowerCase() }), args, signature, {
    isFunction: isFunction,
  });
  return stubResult ? '"0"' : result;
}

/** UTF.method(...): a call into the T24 unit-test framework that
 * .tut files drive (TUT.md). */
export function isUtfCall(c: Compiler, word: string): boolean {
  return word.startsWith('UTF.') && word.length > 4 && c.following!.word === '(' && !c.usesMatrix(word, '(');
}

/** Each argument is passed by reference when it is a variable, as
 * UTF.addParam(X) needs: the test reads X back after UTF.runTest(). */
export function utfCall(c: Compiler, { statement = false }: { statement?: boolean } = {}): string {
  const target = c.identifier();
  c.features.utf = true;
  const args = utfArguments(c);
  const vector = args.length > 0 ? `(jbc_utf_argument[]){${args.join(', ')}}` : 'NULL';
  const call = `jbc_utf(${cString(target.word.slice(4))}, ${args.length}, ${vector}, ` + `${c.location(target)})`;
  return statement ? call : c.temporary(call);
}

/** UTF arguments: a scalar by reference, or a whole matrix, written
 * MAT X or, as the tests often do, just X when X is dimensioned. */
export function utfArguments(c: Compiler): string[] {
  const args: string[] = [];
  c.expect('(');
  while (c.word !== ')') {
    if (
      c.word === 'MAT' ||
      (c.current.kind === 'name' && c.matrices.has(c.word) && [',', ')'].includes(c.following!.word))
    ) {
      if (c.word === 'MAT') {
        c.advance();
      }
      const matrix = checkedMatrix(c, matrixName(c));
      args.push(`{NULL, ${matrix.argument()}, 0}`);
    } else {
      const [argument, name] = scalarArgument(c);
      if (name !== null) {
        c.assigned.add(name);
      }
      // An expression's temporary lives only for this statement,
      // so the runtime copies it before keeping it.
      const byValue = argument.startsWith('&(jbc_variable)') ? 1 : 0;
      args.push(`{${argument}, {0}, ${byValue}}`);
    }
    if (c.word !== ',') {
      break;
    }
    c.advance();
  }
  c.expect(')');
  return args;
}

export function cFunctionDeclaration(c: Compiler): void {
  const keyword = c.current;
  c.expect('DEFC');
  if (C_FUNCTION_TYPES.has(c.word)) {
    c.advance();
  }
  const fn = c.identifier(); // Python: function
  c.expect('(');
  const argumentTypes: string[] = [];
  if (c.word !== ')') {
    while (true) {
      if (!C_FUNCTION_TYPES.has(c.word)) {
        c.error('expected a DEFC argument type');
      }
      argumentTypes.push(c.word);
      c.advance();
      if (c.word !== ',') {
        break;
      }
      c.advance();
    }
  }
  c.expect(')');
  if (!sameItems(RUNTIME_C_FUNCTIONS.get(fn.word), argumentTypes)) {
    c.hostOnly(keyword);
  }
  // The reference retains the original declaration when it sees a duplicate.
  if (!c.cFunctions.has(fn.word)) {
    c.cFunctions.set(fn.word, argumentTypes);
  }
}

export function cFunctionCall(c: Compiler): Expr {
  const target = c.identifier();
  const types = c.cFunctions.get(target.word)!;
  if (sameItems(RUNTIME_C_FUNCTIONS.get(target.word), types)) {
    return runtimeCFunctionCall(c, target, types.length);
  }
  c.expect('(');
  let index = 0;
  const stubArgs: string[] = [];
  if (c.word !== ')') {
    while (true) {
      if (index >= types.length) {
        c.error(`too many arguments for DEFC '${target.word}'`, target);
      }
      let argument: Expr;
      if (types[index] === 'VAR') {
        let name: string | null;
        [argument, name] = scalarArgument(c);
        if (name != null) {
          c.assigned.add(name);
        }
        stubArgs.push(`{${argument}, {0}, 0}`);
      } else {
        argument = expression(c);
        if (c.stubCFunctions) {
          stubArgs.push(`{${valueArgument(c, argument)}, {0}, 1}`);
        }
      }
      c.emit(`(void)(${argument});`);
      index += 1;
      if (c.word !== ',') {
        break;
      }
      c.advance();
      if ((c.word as string) === ')') {
        c.error('expected call argument');
      }
    }
  }
  c.expect(')');
  if (index !== types.length) {
    c.error(`too few arguments for DEFC '${target.word}'`, target);
  }
  c.recordApiCall(target, index, 'defc');
  if (c.stubCFunctions) {
    const vector = stubArgs.length > 0 ? `(jbc_utf_argument[]){${stubArgs.join(', ')}}` : 'NULL';
    return c.temporary(`jbc_utf_c_function(${cString(target.word)}, ${stubArgs.length}, ${vector})`);
  }
  const reason = cString(`C function '${target.word}' requires the jBASE C runtime`);
  return `(jbc_numeric_error(${c.location(target)}, ${reason}), (const char *)NULL)`;
}

export function runtimeCFunctionCall(c: Compiler, target: Token, count: number): Expr {
  c.expect('(');
  const args: Expr[] = [];
  while (c.word !== ')') {
    if (args.length > 0) {
      c.expect(',');
    }
    args.push(expression(c));
  }
  c.expect(')');
  if (args.length !== count) {
    const many = args.length > count ? 'many' : 'few';
    c.error(`too ${many} arguments for DEFC '${target.word}'`, target);
  }
  c.recordApiCall(target, count, 'defc');
  c.features.cache = true;
  // re.sub(r'(?<!^)(?=[A-Z])', '_', target.word[5:]).lower()
  const name = target.word
    .slice(5)
    .replace(/(?<!^)(?=[A-Z])/g, '_')
    .toLowerCase();
  return c.temporary(`jbc_cache_${name}(${args.join(', ')})`);
}
