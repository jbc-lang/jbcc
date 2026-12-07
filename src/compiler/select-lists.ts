// Select lists: SELECT, READNEXT, CLEARSELECT and the saved list
// statements (READLIST, WRITELIST, GETLIST, DELETELIST, FORMLIST).

import type { Compiler } from './compiler.ts';
import type { Expr, Token } from '../core.ts';
import { OUTPUT_END } from '../tables.ts';
import { fileErrorArm, fileSetting } from './files.ts';
import { conditionalArms } from './control-flow.ts';
import { variableSlot } from './assignment.ts';
import { expression } from './expressions.ts';

export function selectStatement(c: Compiler): void {
  const opening = c.current;
  c.advance();
  let source: Expr = 'NULL';
  const sortedSelection = opening.word.startsWith('SS');
  if (!OUTPUT_END.has(c.word) && !['', 'TO', 'SETTING'].includes(c.word)) {
    if (c.word !== 'ON' || c.following!.word !== 'ERROR') {
      // jbccom's SELECT takes a variable (ident_options), not an
      // expression: SELECT '10' TO L is a syntax error in TAFC.
      if (!c.tafjSyntax && c.current.kind !== 'name') {
        c.error(`${opening.word} takes a variable, not '${c.word}'`);
      }
      source = expression(c);
    }
  }
  const dest = selectList(c, 'TO');
  const setting = fileSetting(c);
  if (sortedSelection) {
    fileErrorArm(c, opening, `jbc_sselect(${source}, ${dest}, ${setting})`, setting);
    return;
  }
  const call = `jbc_select(${source}, ${dest}, ${setting})`;
  if (c.word === 'ON') {
    // TAFC PB201214 takes ON ERROR after SELECT too.
    fileErrorArm(c, opening, call, setting);
  } else if (String(setting) === 'NULL') {
    c.emit(`if (!${call}) jbc_numeric_error(${c.location(opening)}, "SELECT requires an open default file");`);
  } else {
    c.emit(`${call};`);
  }
}

export function selectList(
  c: Compiler,
  keyword: string,
  { quotedNumber = false }: { quotedNumber?: boolean } = {},
): string {
  if (c.word !== keyword) {
    return '&jbc_select_lists[0]';
  }
  c.advance();
  return listOperand(c, keyword === 'TO', undefined, { quotedNumber: quotedNumber });
}

export function listOperand(
  c: Compiler,
  assigning: boolean = false,
  maximum: number = 10,
  { quotedNumber = false }: { quotedNumber?: boolean } = {},
): string {
  const quoted = quotedNumber && c.current.kind === 'string';
  if (c.current.kind === 'number' || quoted) {
    const text = quoted ? c.word.slice(1, -1) : c.word;
    const stripped = text.replace(/^0+/, '');
    const number = stripped ? stripped : '0';
    if (!text || !/^[0-9]+$/.test(number)) {
      c.error(`select list number must be between 0 and ${maximum}`);
    }
    if (assigning && (number.length > 2 || Number(number) > maximum)) {
      // TAFC PB201214 compiles a list number past 10 and, at
      // runtime, warns that it cannot change a constant and goes
      // on (AMEND_CONSTANT): the list goes nowhere.
      c.advance();
      return '&jbc_constant_list';
    }
    if (number.length > 2 || Number(number) > maximum) {
      c.error(`select list number must be between 0 and ${maximum}`);
    }
    c.advance();
    return `&jbc_select_lists[${number}]`;
  }
  const target = c.identifier();
  const slot = variableSlot(c, target);
  if (assigning) {
    c.assigned.add(target.word);
  }
  return '&' + slot;
}

export function readnextCall(c: Compiler): string {
  const opening = c.current;
  c.advance();
  let key: Token | null = null;
  let out: string;
  if (c.word === '@') {
    c.advance();
    c.expect('ID');
    out = 'jbc_record_id';
  } else {
    key = c.identifier();
    out = variableSlot(c, key);
  }
  let mv = 'NULL';
  if (c.word === ',') {
    c.advance();
    const target = c.identifier();
    mv = '&' + variableSlot(c, target);
    c.assigned.add(target.word);
  }
  const source = selectList(c, 'FROM');
  const setting = fileSetting(c);
  // A Token is a non-empty tuple, so `if key:` is a None test.
  if (key !== null) {
    c.assigned.add(key.word);
  }
  return `jbc_readnext(${source}, &${out}, ${mv}, ${setting}, ${c.location(opening)})`;
}

export function clearselectStatement(c: Compiler): void {
  const opening = c.current;
  c.advance();
  let slot = '&jbc_select_lists[0]';
  if (c.word === 'ALL' && (OUTPUT_END.has(c.following!.word) || c.following!.word === '')) {
    // CLEARSELECT ALL clears every numbered list (TAFC PB201214,
    // tests/tafc/select-lists.b).
    c.advance();
    c.emit('jbc_clearselect_all();');
    return;
  }
  if (c.word && !OUTPUT_END.has(c.word)) {
    slot = listOperand(c, false, 11);
  }
  c.emit(`jbc_clearselect(${slot}, ${c.location(opening)});`);
}

export function savedListStatement(c: Compiler): void {
  const opening = c.current;
  c.hostOnly(opening);
  c.advance();
  c.features.savedLists = true;
  if (opening.word === 'DELETELIST') {
    c.emit(`jbc_deletelist(${expression(c)}, ${c.location(opening)});`);
    return;
  }
  if (opening.word === 'GETLIST') {
    const name = c.temporary(expression(c));
    const dest = selectList(c, 'TO');
    const setting = fileSetting(c);
    conditionalArms(c, opening, `jbc_readlist(${name}, ${dest}, ${setting})`);
    return;
  }
  if (opening.word === 'WRITELIST') {
    const value = c.temporary(expression(c));
    if (c.word !== 'ON' && c.word !== 'TO') {
      c.error('expected ON or TO after WRITELIST value');
    }
    c.advance();
    const name = expression(c);
    const setting = fileSetting(c);
    fileErrorArm(c, opening, `jbc_writelist(${value}, ${name}, ${setting})`, setting);
    return;
  }
  const target = c.identifier();
  const slot = variableSlot(c, target);
  let name: Expr = '""';
  if (c.word === 'FROM') {
    c.advance();
    if ((c.word as string) === '0' && ['THEN', 'ELSE', 'SETTING'].includes(c.following!.word)) {
      c.advance();
    } else {
      name = expression(c);
    }
  }
  const setting = fileSetting(c);
  c.assigned.add(target.word);
  conditionalArms(c, opening, `jbc_readlist_from(${name}, &${slot}, ${setting})`);
}
