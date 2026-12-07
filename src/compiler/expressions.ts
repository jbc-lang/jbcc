// Expressions: operators by precedence, the primary forms (literals,
// variables, elements, built-in functions and calls), postfix
// selectors, and the argument forms that built-in functions share.

import { type Compiler, type Stops, factKey, isStop } from './compiler.ts';
import { type Expr, NumericConstant, Token } from '../core.ts';
import {
  BUILTINS,
  COMPARISONS,
  CONCATENATION,
  FORMAT_BOUNDARIES,
  FORMAT_PRECEDENCE,
  LOGICAL,
  PRECEDENCE,
  RECORD_VARIABLES,
  RESERVED_WORDS,
  REUSE_OPERATORS,
  REUSE_POSITIONS,
  SESSION_VARIABLES,
  STEP_OPERATORS,
  SYSTEM_CONSTANTS,
  TAFC_MISSING_FUNCTIONS,
  XML_TRANSFORMS,
  foldConstants,
} from '../tables.ts';
import { addAll, difference, intersection, union } from './sets.ts';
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
import { cString, longString } from '../text.ts';
import { arrayIndices, prefixStep, stepValue, variableSlot } from './assignment.ts';
import { Rational } from '../rational.ts';
import { readnextCall } from './select-lists.ts';
import { arrayUpdateFunction, removeExpression } from './dynamic-arrays.ts';

/** map.get(key) for a key that must be there. */
function item<V>(map: ReadonlyMap<string, V>, key: string): V {
  if (!map.has(key)) throw new Error(`no entry for '${key}'`);
  return map.get(key) as V;
}

export function expression(
  c: Compiler,
  minimum: number = 1,
  colonStops: Stops = [],
  locateSource: boolean = false,
  formatStops: Stops = [],
): Expr {
  let reuseLeft = isReuseCall(c);
  let left: Expr;
  if (reuseLeft) {
    left = reuseScalar(c);
    if (!REUSE_OPERATORS.has(c.word) || minimum > item(PRECEDENCE, c.word)) {
      // Elsewhere REUSE of a value is the value, as TAFC PB201214
      // gives REUSE(2) + 3 as 5 (tests/tafc/reuse-scalars.b).
      reuseLeft = false;
    }
  } else {
    left = primary(c, locateSource);
  }
  return expressionTail(c, left, minimum, colonStops, locateSource, reuseLeft, formatStops);
}

export function expressionTail(
  c: Compiler,
  left: Expr,
  minimum: number = 1,
  colonStops: Stops = [],
  locateSource: boolean = false,
  reuseLeft: boolean = false,
  formatStops: Stops = [],
): Expr {
  while (c.current.kind !== 'array_open' && c.current.kind !== 'array_close') {
    const operator = c.word;
    const token = c.current;
    const precedence = PRECEDENCE.get(operator);
    if (precedence === undefined) {
      if (minimum > FORMAT_PRECEDENCE || isStop(formatStops, operator) || !isFormatMask(c)) {
        break;
      }
      const mask = primary(c);
      left = c.temporary(`jbc_fmt(${left}, ${mask}, ${c.location(token)})`);
      continue;
    }
    const concatenating = CONCATENATION.has(operator);
    if (precedence < minimum || (concatenating && isStop(colonStops, c.following!.word))) {
      break;
    }
    c.advance();
    if (concatenating && missingConcatOperand(c)) {
      c.omittedConcatenations += 1;
      continue;
    }
    if (LOGICAL.has(operator)) {
      left = logicalExpression(c, left, operator, colonStops, locateSource, formatStops);
      continue;
    }
    const reuseOperator = REUSE_OPERATORS.get(operator);
    // Python: reuse_operator and self.is_reuse_call() (None, False or True).
    let reuseRight = reuseOperator !== undefined && isReuseCall(c);
    let right: Expr;
    if (reuseRight) {
      const [context] = reuseOperator!;
      right = reuseScalar(c, context);
      if ((PRECEDENCE.get(c.word) ?? 0) > precedence) {
        // A tighter operator after it takes the value: TAFC
        // gives 2 * REUSE(3) ^ 4 as 162.
        right = expressionTail(c, right, precedence + 1, colonStops, locateSource, false, formatStops);
        reuseRight = false;
      }
    } else {
      right = expression(c, precedence + 1, colonStops, locateSource, formatStops);
    }
    if (reuseLeft || reuseRight) {
      const [, fn] = reuseOperator!;
      left = c.temporary(
        `${fn}${left}, ${right}, ${Number(reuseLeft)}, ` + `${Number(reuseRight)}, ${c.location(token)})`,
      );
      reuseLeft = false;
      continue;
    }
    let call: string;
    if (COMPARISONS.has(operator)) {
      call = `(jbc_compare(${left}, ${right}, jbc_precision) ${COMPARISONS.get(operator)} 0 ? "1" : "0")`;
    } else if (operator === 'MATCH' || operator === 'MATCHES') {
      call = `jbc_matches(${left}, ${right})`;
    } else if (operator === '^' || operator === '**') {
      c.features.math = true;
      call = `jbc_pwr(${left}, ${right}, ${c.location(token)})`;
      const folded = foldConstants(operator, left, right);
      if (folded !== null && folded !== undefined) {
        left = new NumericConstant(c.temporary(call), folded);
        continue;
      }
    } else if (concatenating) {
      call = `jbc_concat(${left}, ${right})`;
    } else {
      if (
        operator === '/' &&
        left instanceof NumericConstant &&
        right instanceof NumericConstant &&
        right.value.isZero()
      ) {
        c.error('constant expression divides by 0', token);
      }
      const folded = foldConstants(operator, left, right);
      left = arithmetic(c, token, left, right, operator);
      if (folded !== null && folded !== undefined) {
        left = new NumericConstant(left, folded);
      }
      continue;
    }
    left = c.temporary(call);
  }
  return left;
}

export function logicalExpression(
  c: Compiler,
  left: Expr,
  operator: string,
  colonStops: Stops,
  locateSource: boolean,
  formatStops: Stops,
): string {
  const result = c.temporary(`jbc_truth(${left}) ? "1" : "0"`);
  const evaluateAt = operator === 'OR' || operator === '!' ? '0' : '1';
  c.emit(`if (*${result} == '${evaluateAt}') {`);
  c.depth += 1;
  // A call on the skipped path cannot definitely initialize an argument.
  const before = new Set(c.assigned);
  const both = evaluateAt === '1'; // AND needs both true, OR needs both false.
  const leftFacts = c.assignmentFacts.get(factKey(left, both)) ?? new Set<string>();
  addAll(c.assigned, leftFacts);
  const right = expression(c, item(PRECEDENCE, operator) + 1, colonStops, locateSource, formatStops);
  const facts = union(leftFacts, c.assignmentFacts.get(factKey(right, both)) ?? new Set<string>());
  if (facts.size > 0) {
    c.assignmentFacts.set(factKey(result, both), facts);
  }
  c.assigned = before;
  c.emit(`${result} = jbc_truth(${right}) ? "1" : "0";`);
  c.depth -= 1;
  c.emit('}');
  return result;
}

export function conditionalExpression(c: Compiler): string {
  c.advance();
  const condition = expression(c);
  c.expect('THEN');
  const result = c.temporary('NULL');
  const before = new Set(c.assigned);
  c.emit(`if (jbc_truth(${condition})) {`);
  c.depth += 1;
  addAll(c.assigned, c.assignmentFacts.get(factKey(condition, true)) ?? []);
  const yes = expression(c);
  c.expect('ELSE');
  c.emit(`${result} = ${yes};`);
  const yesAssigned = c.assigned;
  c.depth -= 1;
  c.emit('} else {');
  c.depth += 1;
  c.assigned = union(before, c.assignmentFacts.get(factKey(condition, false)) ?? []);
  // The reference grammar gives ELSE the left-associative precedence of ^.
  const no = expression(c, item(PRECEDENCE, '^') + 1);
  c.emit(`${result} = ${no};`);
  c.depth -= 1;
  c.emit('}');
  const noAssigned = c.assigned;
  c.assigned = intersection(yesAssigned, noAssigned);
  for (const truth of [true, false]) {
    const yesFacts = union(yesAssigned, c.assignmentFacts.get(factKey(yes, truth)) ?? []);
    const noFacts = union(noAssigned, c.assignmentFacts.get(factKey(no, truth)) ?? []);
    const facts = difference(intersection(yesFacts, noFacts), c.assigned);
    if (facts.size > 0) {
      c.assignmentFacts.set(factKey(result, truth), facts);
    }
  }
  return result;
}

export function isFormatMask(c: Compiler): boolean {
  if (c.current.kind === 'string' || c.current.kind === 'number') {
    return true;
  }
  if (c.current.kind !== 'name' || FORMAT_BOUNDARIES.has(c.word)) {
    return false;
  }
  if (c.following!.word === '(') {
    return c.matrices.has(c.word);
  }
  return c.names.has(c.word) || c.hasUnstructuredJumps;
}

export function missingConcatOperand(c: Compiler): boolean {
  if (c.current.kind === 'array_close' || ['', ':', ',', ')', ']', ';', '\n'].includes(c.word)) {
    return true;
  }
  if (PRECEDENCE.has(c.word)) {
    return c.word !== '+' && c.word !== '-';
  }
  // jbccom's grammar ends an expression at a colon (resultant ':'), so
  // a reserved word after one, not called, starts the next clause:
  // EXECUTE 'X': PASSLIST L passes L (T24 EB.COMPILE).
  if (!c.tafjSyntax && c.current.kind === 'name' && RESERVED_WORDS.has(c.word) && c.following!.word !== '(') {
    return true;
  }
  // IN with a parenthesized operand can also be a statement delimiter.
  if (c.word === 'IN' && c.following!.word === '(' && c.tokens[1]!.word === ')') {
    return false;
  }
  return FORMAT_BOUNDARIES.has(c.word) && !c.names.has(c.word) && !c.matrices.has(c.word) && !c.functions.has(c.word);
}

export function arithmetic(c: Compiler, token: Token, left: Expr, right: Expr, op: string): string {
  const location = c.location(token);
  return c.temporary(`jbc_operator('${op}', ${left}, ${right}, ${location})`);
}

export function primary(c: Compiler, locateSource = false): Expr {
  let word = c.word;
  if (STEP_OPERATORS.has(word)) {
    return postfix(c, prefixStep(c), locateSource);
  }
  if (word === '-' || word === '+') {
    const operator = c.current;
    c.advance();
    const operand = expression(c, PRECEDENCE.get('*')!, undefined, locateSource);
    if (word === '+') {
      return operand;
    }
    const negated = c.temporary(`jbc_negate(${operand}, ${c.location(operator)})`);
    if (operand instanceof NumericConstant) {
      return new NumericConstant(String(negated), operand.value.neg());
    }
    return negated;
  }
  // Definitely assigned on every path that reaches the end, as in the
  // Python; the tafc_strict branch below always raises.
  let value!: Expr;
  if (word === '(') {
    c.advance();
    value = expression(c);
    if (c.word !== ')') {
      c.error("expected ')'");
    }
  } else if (word === '@') {
    const target = c.current;
    c.advance();
    c.knownSystemName();
    if (c.word === '(') {
      return postfix(c, cursorExpression(c, target), locateSource);
    }
    if (c.word === 'SYSTEM.RETURN.CODE') {
      c.advance();
      return postfix(c, c.temporary('jbc_system_return_code()'), locateSource);
    }
    if (c.word === 'SELECTED') {
      c.advance();
      return postfix(c, c.temporary('jbc_selected()'), locateSource);
    }
    if (RECORD_VARIABLES.has(c.word) || SESSION_VARIABLES.has(c.word)) {
      const record = RECORD_VARIABLES.get(c.word);
      const slot = record || SESSION_VARIABLES.get(c.word)!;
      c.advance();
      return postfix(c, c.temporary(`${slot}.value`), locateSource);
    }
    if (c.word === 'DAY' || c.word === 'MONTH' || c.word === 'YEAR') {
      // The day of the month, the month and the two-digit year of
      // @DATE, as TAFC PB201214 gives them.
      c.features.startupClock = true;
      const part = c.word[0]!;
      c.advance();
      const value = c.temporary(`jbc_startup_date_part('${part}', ${c.location(target)})`);
      return postfix(c, value, locateSource);
    }
    if (c.word === 'UID') {
      c.features.session = true;
      c.advance();
      return postfix(c, c.temporary('jbc_uid()'), locateSource);
    }
    if (c.word === 'DATE' || c.word === 'TIME') {
      c.features.startupClock = true;
      // DATE and TIME are ASCII, so toLowerCase is Python's lower().
      const fn = `jbc_startup_${c.word.toLowerCase()}`;
      c.advance();
      const value = c.temporary(`${fn}(${c.location(target)})`);
      return postfix(c, value, locateSource);
    }
    if (c.word === 'WHO') {
      c.features.session = true;
      c.advance();
      return postfix(c, c.temporary('jbc_login_name()'), locateSource);
    }
    if (c.word === 'LOGNAME' || c.word === 'ACCOUNT') {
      c.features.session = true;
      c.advance();
      return postfix(c, c.temporary('jbc_account_name()'), locateSource);
    }
    if (c.word === 'TERM.TYPE' || c.word === 'TERM_TYPE' || c.word === 'TERMTYPE') {
      if (c.word !== 'TERM.TYPE') {
        c.tafcRejects(`@${c.word}`);
      }
      c.features.session = true;
      c.advance();
      return postfix(c, c.temporary('jbc_terminal_type()'), locateSource);
    }
    if (c.word === 'TTY' || c.word === 'USER.TYPE') {
      c.features.session = true;
      c.advance();
      return postfix(c, c.temporary('jbc_terminal_name()'), locateSource);
    }
    if (c.word === 'LPTRHIGH') {
      c.hostOnly(c.current, '@LPTRHIGH');
      c.features.report = true;
      c.advance();
      return postfix(c, c.temporary('jbc_lptrhigh()'), locateSource);
    }
    if (c.word === 'PATH') {
      c.features.session = true;
      c.advance();
      return postfix(c, c.temporary(`jbc_account_path(${c.location(target)})`), locateSource);
    }
    if (c.word === 'PID') {
      c.features.session = true;
      c.advance();
      return postfix(c, c.temporary('jbc_process_id()'), locateSource);
    }
    if (c.word === 'USER.ROOT') {
      c.features.session = true;
      c.advance();
      return postfix(c, c.temporary('jbc_user_root()'), locateSource);
    }
    if (c.word === 'USERSTATS') {
      c.hostOnly(c.current, '@USERSTATS');
      c.features.session = true;
      c.features.userstats = true;
      c.needsArguments = true;
      c.advance();
      const call = `jbc_userstats(${c.location(target)})`;
      return postfix(c, c.temporary(call), locateSource);
    }
    if (c.word === 'USERNO' || c.word === 'USER.NO' || c.word === 'USER_NO' || c.word === 'UDTNO') {
      c.features.session = true;
      c.advance();
      const value = c.temporary(`jbc_port_number(${c.location(target)})`);
      return postfix(c, value, locateSource);
    }
    if (c.word === 'SENTENCE' || c.word === 'COMMAND') {
      c.needsArguments = true;
      c.advance();
      return postfix(c, 'jbc_command_line', locateSource);
    }
    if (c.word === 'TIMEZONE') {
      c.advance();
      return postfix(c, c.temporary('jbc_timezone()'), locateSource);
    }
    if (c.word === 'PARASENTENCE') {
      c.features.session = true;
      c.needsArguments = true;
      c.advance();
      return postfix(c, 'jbc_para_sentence()', locateSource);
    }
    if (c.word === 'DATA') {
      // @DATA takes what DATA queued, a newline after each item,
      // and empties the queue (TAFC PB201214, tests/tafc/data-stack.b).
      c.advance();
      return postfix(c, c.temporary('jbc_take_data()'), locateSource);
    }
    if (!SYSTEM_CONSTANTS.has(c.word)) {
      if (c.current.kind === 'name' || c.current.kind === 'system_name') {
        c.error(`unsupported system variable '@${c.word}'`);
      }
      c.error('expected a system variable name');
    }
    value = SYSTEM_CONSTANTS.get(c.word)!;
  } else if (c.usesMatrix(word, c.following!.word)) {
    const target = c.current;
    c.advance();
    const slot = matrixSlot(c, target, true);
    return variableExpression(c, target, slot, locateSource);
  } else if (c.functions.has(word) && c.following!.word === '(') {
    return postfix(c, functionCall(c)!, locateSource);
  } else if (c.tafcStrict && c.functions.has(word) && !c.names.has(word)) {
    c.tafcRejects(`the function '${word}' without parentheses`);
  } else if (isUtfCall(c, word)) {
    return postfix(c, utfCall(c), locateSource);
  } else if (c.following!.word === '(' && componentCallMember(c, word) !== null) {
    return postfix(c, componentCall(c, c.identifier(), { expression: true })!, locateSource);
  } else if (c.cFunctions.has(word) && c.following!.word === '(') {
    return postfix(c, c.temporary(cFunctionCall(c)), locateSource);
  } else if (word === 'GETENV' && c.following!.word === '(') {
    const opening = c.current;
    c.advance();
    c.advance();
    const name = expression(c);
    let output = 'NULL';
    let target: Token | null = null;
    if (c.word === ',') {
      c.advance();
      target = c.identifier();
      output = '&' + variableSlot(c, target);
    }
    c.expect(')');
    c.recordApiCall(opening, target ? 2 : 1);
    const value = c.temporary(`jbc_getenv(${name}, ${output})`);
    if (target && !c.matrices.has(target.word)) {
      c.assigned.add(target.word);
      for (const truth of [true, false]) {
        c.assignmentFacts.set(factKey(value, truth), new Set([target.word]));
      }
    }
    return postfix(c, value, locateSource);
  } else if (word === 'GETCWD' && c.following!.word === '(') {
    const opening = c.current;
    c.hostOnly(opening);
    c.features.chdir = true;
    c.advance();
    c.advance();
    const target = c.identifier();
    const output = '&' + variableSlot(c, target);
    c.expect(')');
    c.recordApiCall(opening, 1);
    const value = c.temporary(`jbc_getcwd(${output})`);
    if (!c.matrices.has(target.word)) {
      c.assignmentFacts.set(factKey(value, true), new Set([target.word]));
    }
    return postfix(c, value, locateSource);
  } else if (word === 'IOCTL' && c.following!.word === '(') {
    return postfix(c, ioctlExpression(c), locateSource);
  } else if (word === 'CALLC' && c.following!.word === 'JBASESubroutineExist') {
    return postfix(c, c.temporary(subroutineExistsCall(c)), locateSource);
  } else if (XML_TRANSFORMS.has(word) && c.following!.word === '(') {
    return postfix(c, xmlTransformExpression(c), locateSource);
  } else if (word === 'REMOVE' && c.following!.word === '(') {
    return postfix(c, removeExpression(c), locateSource);
  } else if (word === 'INDICES' && c.following!.word === '(') {
    const opening = c.current;
    c.advance();
    c.expect('(');
    const target = c.identifier();
    let handle: Expr;
    if (c.matrices.has(target.word)) {
      handle = c.checkedRead(matrixSlot(c, target, true), target);
    } else {
      handle = c.readVariable(target);
    }
    let index: Expr = 'NULL';
    if (c.word === ',') {
      c.advance();
      index = expression(c);
    }
    c.expect(')');
    c.recordApiCall(opening, String(index) === 'NULL' ? 1 : 2);
    const call = `jbc_indices(${handle}, ${index}, ${c.location(opening)})`;
    return postfix(c, c.temporary(call), locateSource);
  } else if (word === 'INMAT' && c.following!.word === '(') {
    const opening = c.current;
    if (c.argumentPositions.length > 0 && c.argumentPositions.at(-1) !== 0) {
      c.tafcRejects('INMAT() in a later argument of a function');
    }
    c.advance();
    c.expect('(');
    let args = '0, NULL';
    if (c.word !== ')') {
      const matrix = checkedMatrix(c, matrixName(c));
      args = `${matrix.rank}, ${matrix.limits}`;
    }
    c.expect(')');
    c.recordApiCall(opening, args === '0, NULL' ? 0 : 1);
    return postfix(c, c.temporary(`jbc_inmat(${args})`), locateSource);
  } else if (word === 'READNEXT' && (c.following!.kind === 'name' || c.following!.word === '@')) {
    const call = readnextCall(c);
    return postfix(c, c.temporary(`${call} ? "1" : "0"`), locateSource);
  } else if ((word === 'ASSIGNED' || word === 'UNASSIGNED') && c.following!.word === '(') {
    const opening = c.current;
    c.advance();
    c.expect('(');
    // `as string`: TypeScript keeps the narrowing of the elif test above
    // across this.advance(), which changes the token.
    const followingWord = c.following!.word as string;
    if (
      c.current.kind !== 'name' ||
      !(followingWord === ')' || followingWord === '(' || followingWord === '<') ||
      (followingWord === '<' && !c.matrices.has(c.word)) ||
      (followingWord === '(' && componentCallMember(c, c.word) !== null)
    ) {
      // An expression that is not a variable is assigned, as TAFC
      // PB201214 gives ASSIGNED(2) as 1 and UNASSIGNED(X + 1) as 0.
      // The reference applies ASSIGNED_IB to the extracted value,
      // which is always assigned. jbcc accepts only extractions,
      // as in T24 R13 RAISE.PENDING.ENTRIES, and component calls
      // such as R19's UNASSIGNED(IN.Config.getBicDetails()), whose
      // generated accessor the dump does not define (provisional).
      const value = expression(c);
      c.expect(')');
      c.recordApiCall(opening, 1);
      const result = word === 'ASSIGNED' ? '"1"' : '"0"';
      return postfix(c, c.temporary(`((void)${value}, ${result})`), locateSource);
    }
    const target = c.identifier();
    const slot = variableSlot(c, target);
    c.expect(')');
    c.recordApiCall(opening, 1);
    const assigned = word === 'ASSIGNED';
    const value = c.temporary(
      `jbc_unassigned_value(${slot}.value) ? ` +
        `${'"' + (assigned ? '0' : '1') + '"'} : ` +
        `${'"' + (assigned ? '1' : '0') + '"'}`,
    );
    if (!c.matrices.has(target.word)) {
      c.assignmentFacts.set(factKey(value, assigned), new Set([target.word]));
    }
    return postfix(c, value, locateSource);
  } else if ((word === 'INSERT' || word === 'REPLACE') && c.following!.word === '(') {
    const value = arrayUpdateFunction(c);
    return postfix(c, value, locateSource);
  } else if (BUILTINS.has(word) && c.following!.word === '(') {
    const target = c.current;
    if (TAFC_MISSING_FUNCTIONS.has(word)) {
      c.tafcRejects(`the function ${word}`);
    }
    c.advance();
    c.advance();
    let args: Expr[] = [];
    const reusePositions: readonly number[] = REUSE_POSITIONS.get(word) ?? [];
    const reuse = [0, 0, 0];
    if (c.word !== ')') {
      while (true) {
        const index = args.length;
        if (word === 'FILEINFO') {
          c.features.session = true; // field 30 is the user
        }
        if (
          word === 'FILEINFO' &&
          index === 0 &&
          c.current.kind === 'name' &&
          (c.following!.word as string) === ',' && // `as string`: see ASSIGNED above
          !c.matrices.has(c.word)
        ) {
          // A bare file variable can be unassigned when probed.
          const slot = c.variable(c.identifier().word);
          args.push(c.temporary(`${slot}.value`));
        } else if (reusePositions.includes(index) && isReuseCall(c)) {
          args.push(reuseScalar(c, word));
          reuse[index] = 1;
        } else {
          c.argumentPositions.push(index);
          args.push(expression(c));
          c.argumentPositions.pop();
        }
        if (c.word !== ',') {
          break;
        }
        c.advance();
      }
    }
    if (c.word !== ')') {
      c.error("expected ')' after function arguments");
    }
    if (!BUILTINS.get(word)!.includes(args.length)) {
      c.error(`wrong argument count for '${word}'`, target);
    }
    if (c.apiCall !== null && c.apiCall !== undefined) {
      let form: string | null = null;
      if (word === 'ENCRYPT' || word === 'DECRYPT') {
        // re.fullmatch(r'"([0-9]{1,4})"', args[2])
        const method = /^"([0-9]{1,4})"$/.exec(String(args[2]!));
        form = method ? `method ${method[1]}` : 'computed method';
      }
      c.recordApiCall(target, args.length, 'expression', form);
    }
    for (const i of reusePositions) args.push(String(reuse[i]));
    if (word === 'CONVERT' && c.prime) {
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
      c.features.math = true;
    }
    if (word === 'REGEXP') {
      c.features.regexp = true;
    }
    if (word === 'DELENV') {
      c.hostOnly(target);
      c.features.putenv = true;
    }
    if (word === 'DIR' || word === 'GETUSERNAME' || word === 'GETUSERGROUP') {
      c.hostOnly(target);
      c.features.hostInfo = true;
    }
    if (word === 'CALLONEXIT') {
      c.features.callonexit = true;
    }
    if (word === 'PUTENV') {
      c.hostOnly(target);
      c.features.putenv = true;
    }
    if (word === 'CHDIR') {
      c.hostOnly(target);
      c.features.chdir = true;
    }
    if (word === 'SENTENCE') {
      c.needsArguments = true;
      if (args.length === 0) {
        args.push('NULL');
      }
      args.push(c.location(target));
    }
    if (word === 'KEYIN' || word === 'IN') {
      c.hostOnly(target);
      c.features.terminal = true;
      word = 'KEYIN';
      args.push(c.location(target));
    }
    if (
      (['TIMESTAMP', 'MAKETIMESTAMP', 'LOCALDATE', 'LOCALTIME', 'TIMEDIFF', 'CHANGETIMESTAMP'] as string[]).includes(
        word,
      )
    ) {
      c.features.timestamp = true;
    }
    if (word === 'SYSTEM') {
      c.features.terminal = true;
      c.features.session = true;
      c.needsArguments = true;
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
      args.push(c.location(target));
    }
    if (word === 'ENCRYPT' || word === 'DECRYPT') {
      args.push(word === 'DECRYPT' ? '1' : '0', c.location(target));
      word = 'CRYPT';
    }
    if (word === 'TRANS' || word === 'XLATE') {
      c.features.hashedFiles = true;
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
    value = c.temporary(`jbc_${word.toLowerCase()}(${args.join(', ')})`);
    if (word === 'NOT') {
      for (const truth of [true, false]) {
        if (c.assignmentFacts.has(factKey(args[0]!, truth))) {
          c.assignmentFacts.set(factKey(value, !truth), c.assignmentFacts.get(factKey(args[0]!, truth))!);
        }
      }
    }
  } else if (word === 'IF' && !c.assigned.has(word)) {
    return postfix(c, conditionalExpression(c), locateSource);
  } else if (c.current.kind === 'name' && STEP_OPERATORS.has(c.following!.word)) {
    const target = c.identifier();
    return variableExpression(c, target, c.variable(target.word), locateSource);
  } else if (componentConstant(c, word) !== null) {
    const [access, , literal, owner] = c.componentMembers.get(word.toLowerCase())!;
    checkComponentAccess(c, c.current, access, owner);
    value = cString(literal as string); // a constant's value is its literal
  } else if (c.current.kind === 'name') {
    value = c.readVariable(c.current, { possibleFunction: c.following!.word === '(' });
  } else if (c.current.kind === 'number') {
    // A number token has at most one point.
    const [whole, fraction] = word.split('.') as [string, string?];
    const integer = whole.replace(/^0+/, '') || '0';
    // TAFC PB201214 keeps a literal with a point as written (.5,
    // 1.50) and writes an integer without leading zeros (007 is 7)
    // (tests/tafc/literals-and-trim.b).
    if (fraction !== undefined && c.tafjLiterals) {
      const digits = fraction.replace(/0+$/, '');
      word = integer + (digits ? '.' + digits : '');
    }
    value = new NumericConstant(
      cString(fraction !== undefined ? word : integer),
      Rational.parse(word[0] !== '.' ? word : '0' + word),
    );
  } else if (c.current.kind === 'string') {
    value = longString(word.slice(1, -1), c.encoding);
  } else {
    c.error('expected a variable, integer, string or parenthesized expression');
  }
  c.advance();
  return postfix(c, value, locateSource);
}

export function postfix(c: Compiler, value: Expr, locateSource = false): Expr {
  while (c.current.kind === 'array_open' || c.word === '[') {
    if (c.word === '[') {
      const location = c.location(c.current);
      const args = bracketArguments(c, 1, 3);
      const operands = args.join(', ');
      if (args.length === 1) {
        value = c.temporary(`jbc_right(${value}, ${operands}, ${location})`);
      } else if (args.length === 2) {
        value = c.temporary(`jbc_substring(${value}, ${operands}, ${location}, NULL)`);
      } else {
        value = c.temporary(`jbc_field(${value}, ${operands}, ${location})`);
      }
    } else {
      if (locateSource) {
        break;
      }
      const indices = arrayIndices(c);
      value = c.temporary(`jbc_array(${value}, ${indices}, NULL)`);
    }
  }
  return value;
}

export function variableExpression(c: Compiler, target: Token, slot: string, locateSource = false): Expr {
  let value: Expr;
  if (STEP_OPERATORS.has(c.word)) {
    const operator = c.current;
    c.advance();
    value = stepValue(c, target, operator, slot, true);
  } else {
    value = c.checkedRead(slot, target);
  }
  return postfix(c, value, locateSource);
}

export function bracketArguments(c: Compiler, minimum: number, maximum: number): Expr[] {
  c.expect('[');
  const args = [expression(c)];
  while (args.length < minimum || (args.length < maximum && c.word === ',')) {
    c.expect(',');
    args.push(expression(c));
  }
  c.expect(']');
  return args;
}

export function indexExpressions(c: Compiler): Expr[] {
  const token = c.current;
  c.advance();
  const indices = [expression(c)];
  while (c.word === ',') {
    c.advance();
    indices.push(expression(c));
  }
  if (c.current.kind !== 'array_close' || indices.length > 3) {
    c.error('expected one to three dynamic-array indices', token);
  }
  c.advance();
  return indices;
}

export function cursorExpression(c: Compiler, opening: Token): Expr {
  c.features.terminal = true;
  c.expect('(');
  const col = expression(c);
  let row: Expr = 'NULL';
  if (c.word === ',') {
    c.advance();
    row = expression(c);
  }
  c.expect(')');
  c.recordApiCall(opening, String(row) === 'NULL' ? 1 : 2);
  return c.temporary(`jbc_cursor(${col}, ${row}, ${c.location(opening)})`);
}

export function isReuseCall(c: Compiler): boolean {
  return c.word === 'REUSE' && c.following!.word === '(' && !c.functions.has('REUSE') && !c.matrices.has('REUSE');
}

export function reuseScalar(c: Compiler, context: string | null = null): Expr {
  const wrapper = c.current;
  c.advance();
  c.expect('(');
  const scalar = expression(c);
  c.expect(')');
  c.recordApiCall(wrapper, 1);
  if (context === null || context === undefined) {
    context = (REUSE_OPERATORS.get(c.word) ?? ['an infix expression', null])[0];
  }
  const message = cString(`REUSE in ${context} requires a scalar`);
  return c.temporary(`jbc_reuse_scalar(${scalar}, ${message}, ${c.location(wrapper)})`);
}

export function valueArgument(c: Compiler, expression: Expr): string {
  // Capture the expression before a later argument can change its value.
  const value = c.temporary(expression);
  return `&(jbc_variable){${value}, 0, 0}`;
}

export function scalarArgument(c: Compiler): [string, string | null] {
  if (c.usesMatrix(c.word, c.following!.word)) {
    const target = c.identifier();
    const slot = matrixSlot(c, target);
    if (c.word === ',' || c.word === ')') {
      return ['&' + slot, null];
    }
    const value = variableExpression(c, target, slot);
    return [valueArgument(c, expressionTail(c, value)), null];
  }
  if (c.current.kind === 'name' && [',', ')'].includes(c.following!.word) && componentConstant(c, c.word) === null) {
    const name = c.identifier().word;
    return ['&' + c.variable(name), name];
  }
  return [valueArgument(c, expression(c)), null];
}

export function ioctlExpression(c: Compiler): string {
  const opening = c.identifier();
  c.expect('(');
  let handle: string;
  if (c.current.kind === 'name' && c.following!.word === ',' && !c.matrices.has(c.word)) {
    const slot = c.variable(c.identifier().word);
    handle = c.temporary(`${slot}.value`);
  } else {
    handle = c.temporary(expression(c));
  }
  c.expect(',');
  const command = c.temporary(expression(c));
  c.expect(',');
  const [output, name] = scalarArgument(c);
  c.expect(')');
  c.recordApiCall(opening, 3);
  const value = c.temporary(`jbc_ioctl(${handle}, ${command}, ${output}, ${c.location(opening)})`);
  if (name !== null) {
    c.assignmentFacts.set(factKey(value, true), new Set([name]));
  }
  return value;
}

export function xmlTransformExpression(c: Compiler): Expr {
  const opening = c.identifier();
  c.expect('(');
  const value = expression(c);
  c.expect(',');
  const stylesheet = expression(c);
  let status = 'NULL';
  if (c.word === ',') {
    c.advance();
    const target = c.identifier();
    status = '&' + variableSlot(c, target);
    if (!c.matrices.has(target.word)) {
      c.assigned.add(target.word);
    }
  } else if (opening.word !== 'DYNTOXMLEXT') {
    c.tafcRejects(`${opening.word} with two arguments`, opening);
  }
  if (opening.word === 'DYNTOXMLEXT') {
    c.tafcRejects('the function DYNTOXMLEXT', opening);
  }
  c.expect(')');
  c.recordApiCall(opening, status === 'NULL' ? 2 : 3);
  const reason = cString(`${opening.word} requires an XML backend`);
  if (opening.word !== 'DYNTOXMLEXT') {
    c.features.xml = true;
  }
  return c.temporary(`jbc_xml_transform(${value}, ${stylesheet}, ${status}, ${reason}, ${c.location(opening)})`);
}

/** Parse an expression and return its C text and its tokens. */
export function recordedExpression(c: Compiler): [Expr, Token[]] {
  c.recording = [];
  let value: Expr;
  let tokens: Token[];
  try {
    value = expression(c);
  } finally {
    [tokens, c.recording] = [c.recording!, null];
  }
  return [value, [...tokens, c.current]];
}

/** Parse again an expression recorded by recorded_expression. */
export function replayedExpression(c: Compiler, tokens: readonly Token[]): Expr {
  c.tokens.unshift(c.current);
  // extendleft(reversed(tokens[1:])) leaves tokens[1:] in their order.
  c.tokens.unshift(...tokens.slice(1));
  c.current = tokens[0]!;
  const value = expression(c);
  c.advance(); // the token that ended it in the original
  return value;
}

export function ignoredExpression(c: Compiler): void {
  const before = new Set(c.assigned);
  c.emit('if (0) {');
  c.depth += 1;
  c.emit(`(void)${expression(c)};`);
  c.depth -= 1;
  c.emit('}');
  c.assigned = before;
}
