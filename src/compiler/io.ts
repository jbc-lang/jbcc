// Terminal, printer and process I/O: PRINT and CRT, PRINTER, HEADING,
// FOOTING and PAGE, EXECUTE, and GET(ARG.).

import { type Compiler, type Stops, factKey, isStop } from './compiler.ts';
import type { Expr } from '../core.ts';
import { CONCATENATION, OUTPUT_END } from '../tables.ts';
import { addAll } from './sets.ts';
import { conditionalArms } from './control-flow.ts';
import { variableSlot } from './assignment.ts';
import { arithmetic, expression, primary, valueArgument } from './expressions.ts';

export function printStatement(c: Compiler): void {
  const opening = c.current;
  const location = c.location(opening);
  const omittedBefore = c.omittedConcatenations;
  c.advance();
  let destination = opening.word === 'PRINT' ? 'jbc_print_channel' : 'JBC_SCREEN';
  if (opening.word === 'PRINT' && c.word === 'ON') {
    c.hostOnly(opening, 'PRINT ON');
    c.features.report = true;
    c.advance();
    let unit: Expr = primary(c);
    while ((c.word as string) === '+' || (c.word as string) === '-') {
      const op = c.current;
      c.advance();
      unit = arithmetic(c, op, unit, primary(c), op.word);
    }
    destination = `jbc_report_channel(${unit}, ${location})`;
  }
  if (opening.word === 'PRINT') {
    const channel = `channel_${c.temporaries}`;
    c.temporaries += 1;
    c.emit(`int ${channel} = ${destination};`);
    if (c.word === ':') {
      c.emit(`(void)${channel};`);
    }
    destination = channel;
  }
  while (c.word && !OUTPUT_END.has(c.word)) {
    if (c.word !== ':' && c.word !== ',') {
      // expression(minimum=1, colon_stops=OUTPUT_END)
      const value = expression(c, 1, OUTPUT_END);
      c.emit(`jbc_output(${destination}, ${value}, ${location});`);
    }
    if (CONCATENATION.has(c.word)) {
      c.advance();
      return;
    }
    if (c.word !== ',') {
      break;
    }
    c.emit(`jbc_output(${destination}, "\\t", ${location});`);
    c.advance();
  }
  if (c.omittedConcatenations === omittedBefore) {
    c.emit(`jbc_output(${destination}, "\\n", ${location});`);
  }
}

export function printerStatement(c: Compiler): void {
  const opening = c.current;
  c.hostOnly(opening);
  c.advance();
  const mode = c.word;
  c.advance();
  let unit: Expr = 'NULL';
  if (c.word === 'ON') {
    c.advance();
    unit = primary(c);
  }
  c.features.report = true;
  c.emit(`jbc_printer(JBC_PRINTER_${mode}, ${unit}, ${c.location(opening)});`);
}

export function reportStatement(c: Compiler): void {
  const opening = c.current;
  c.hostOnly(opening);
  c.advance();
  c.features.report = true;
  let unit: Expr = 'NULL';
  if (c.word === 'ON') {
    c.advance();
    unit = c.temporary(primary(c));
  }
  const location = c.location(opening);
  if (opening.word === 'PAGE') {
    const number = !c.word || OUTPUT_END.has(c.word) ? 'NULL' : expression(c);
    c.emit(`jbc_page(${unit}, ${number}, ${location});`);
  } else if (opening.word === 'FOOTING') {
    c.emit(`jbc_footing(${unit}, ${expression(c)}, ${location});`);
  } else {
    const heading = expression(c);
    c.emit(`jbc_heading(${unit}, ${heading}, ${opening.word === 'HEADINGN' ? 1 : 0}, ${location});`);
  }
}

export function executeStatement(c: Compiler, stops: Stops): void {
  const opening = c.current;
  c.hostOnly(opening);
  c.advance();
  c.features.execute = c.features.hashedFiles = true;
  const clauses = ['CAPTURING', 'RETURNING', 'SETTING', 'RTNLIST', 'PASSLIST', 'PASSDATA', 'RTNDATA'];
  const command = expression(c, 1, [], false, clauses);
  const outputs = new Map<string, Expr>();
  const assigned: string[] = [];
  while (clauses.includes(c.word)) {
    const clause = c.word === 'SETTING' ? 'RETURNING' : c.word;
    if (outputs.has(clause)) {
      c.error(`duplicate ${clause} clause`);
    }
    c.advance();
    if (clause === 'PASSDATA') {
      outputs.set(clause, expression(c, 1, [], false, clauses));
      continue;
    }
    if (clause === 'PASSLIST') {
      // Without an expression, the default select list, which
      // the child shares anyway.
      if (c.word && !OUTPUT_END.has(c.word) && !isStop(stops, c.word) && !clauses.includes(c.word)) {
        outputs.set(clause, expression(c, 1, [], false, clauses));
      }
      continue;
    }
    if (clause === 'RTNLIST') {
      if (!c.word || OUTPUT_END.has(c.word) || isStop(stops, c.word) || clauses.includes(c.word)) {
        outputs.set(clause, '&jbc_select_lists[0]');
        continue;
      }
      if (c.current.kind === 'number' || c.current.kind === 'string') {
        outputs.set(clause, valueArgument(c, primary(c)));
        continue;
      }
    }
    const target = c.identifier();
    outputs.set(clause, '&' + variableSlot(c, target));
    assigned.push(target.word);
  }
  addAll(c.assigned, assigned);
  c.emit(
    `jbc_execute(${command}, ${outputs.get('CAPTURING') ?? 'NULL'}, ` +
      `${outputs.get('RETURNING') ?? 'NULL'}, ${outputs.get('RTNLIST') ?? 'NULL'}, ` +
      `${outputs.get('PASSLIST') ?? 'NULL'}, ` +
      `${outputs.get('PASSDATA') ?? 'NULL'}, ${outputs.get('RTNDATA') ?? 'NULL'}, ` +
      `${c.location(opening)});`,
  );
}

export function getArgumentStatement(c: Compiler): void {
  const opening = c.current;
  c.advance();
  c.expect('(');
  c.expect('ARG.');
  let position = 'NULL';
  if (c.word === ',') {
    c.advance();
    position = c.temporary(expression(c));
  }
  c.expect(')');
  const target = c.identifier();
  const slot = variableSlot(c, target);
  c.needsArguments = true;
  const value = c.temporary(`jbc_get_argument(${position}, ${c.location(opening)})`);
  const scalar = !c.matrices.has(target.word);
  if (c.word === 'THEN' || c.word === 'ELSE') {
    c.emit(`if (${value}) jbc_assign_value(&${slot}, ${value});`);
    if (scalar) {
      c.assignmentFacts.set(factKey(value, true), new Set([target.word]));
    }

    const assignEmpty = (): void => {
      c.emit(`jbc_assign_value(&${slot}, "");`);
      if (scalar) {
        c.assigned.add(target.word);
      }
    };

    conditionalArms(c, opening, value, value, assignEmpty);
  } else {
    c.emit(`jbc_assign_value(&${slot}, ${value} ? ${value} : "");`);
    if (scalar) {
      c.assigned.add(target.word);
    }
  }
}
