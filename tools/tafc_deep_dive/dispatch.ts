// Which values a TAFC runtime function tells apart (TAFC-DEEP-DIVE.md).
//
// Many jBC functions start by comparing one integer, such as SYSTEM's
// argument, against constants, in a tree of cmp and conditional jumps. This
// walks that tree in a disassembled function of ../jbc-internals for every
// value in a range and prints the values by the code they reach, so the
// values a function treats specially can be read off without reading the
// function.
//
//     bun tools/tafc_deep_dive/dispatch.ts LISTING REGISTER START [--range A B]
//
// LISTING is a file of asm/<library>/asm/functions; REGISTER the register
// compared, as edx; START the address of the first cmp, in hex.

import { readFileSync } from 'node:fs';

import { type Command, parseCommandLine, parseInteger, usageError } from '../../src/command-line.ts';
import { fail, runTool } from '../tafc_crosscheck/tool.ts';
import { parseHex, parseLiteral } from './numbers.ts';

// One line of a listing: address, mnemonic and operands.
const INSTRUCTION = /^\s*([0-9a-f]+):\s+(\S+)(?:\t(.*))?$/;
const CONDITIONS = new Map<string, (a: number, b: number) => boolean>([
  ['je', (a, b) => a === b],
  ['jne', (a, b) => a !== b],
  ['jl', (a, b) => a < b],
  ['jle', (a, b) => a <= b],
  ['jg', (a, b) => a > b],
  ['jge', (a, b) => a >= b],
  // Unsigned forms, right for the non-negative values walked.
  ['jb', (a, b) => a < b],
  ['jbe', (a, b) => a <= b],
  ['ja', (a, b) => a > b],
  ['jae', (a, b) => a >= b],
]);

type Code = Map<number, [mnemonic: string, operands: string]>;

/** The instructions by address, and the addresses in order. */
export function read(listing: string): [Code, number[]] {
  const code: Code = new Map();
  for (const line of readFileSync(listing, 'utf8').split(/\r?\n/)) {
    const found = INSTRUCTION.exec(line);
    if (found) code.set(parseHex(found[1]!)!, [found[2]!, (found[3] ?? '').split('#')[0]!.trim()]);
  }
  return [code, [...code.keys()].sort((a, b) => a - b)];
}

/** The position of an address in the listing. */
function positionOf(order: readonly number[], address: number): number {
  const position = order.indexOf(address);
  if (position < 0) throw new Error(`address ${address.toString(16)} is not in the listing`);
  return position;
}

function instruction(code: Code, address: number): [string, string] {
  const entry = code.get(address);
  if (entry === undefined) throw new Error(`no instruction at ${address.toString(16)}`);
  return entry;
}

/** The address a jump's first operand names. */
function jumpTarget(operands: string): number {
  const target = parseHex(operands.trim().split(/\s+/)[0] ?? '');
  if (target === null) throw new Error(`not a jump target: ${operands}`);
  return target;
}

/** The first address value reaches that is not part of the tree. */
export function leaf(code: Code, order: readonly number[], register: string, start: number, value: number): number {
  let position = positionOf(order, start);
  let compared: number | null = null;
  for (let i = 0; i < 10_000; i++) {
    const address = order[position];
    if (address === undefined) throw new Error('ran past the end of the listing');
    const [mnemonic, operands] = instruction(code, address);
    if (mnemonic === 'cmp' && operands.startsWith(register + ', ')) {
      const operand = operands.split(', ')[1]!;
      compared = parseLiteral(operand);
      // A comparison with something other than a constant ends the tree.
      if (compared === null) return address;
    } else if (CONDITIONS.has(mnemonic) && compared !== null) {
      if (CONDITIONS.get(mnemonic)!(value, compared)) {
        position = positionOf(order, jumpTarget(operands));
        continue;
      }
    } else if (mnemonic === 'jmp' && operands.startsWith('0x')) {
      const target = jumpTarget(operands);
      if (instruction(code, target)[0] !== 'cmp') return target;
      position = positionOf(order, target);
      continue;
    } else if (!(mnemonic === 'nop' || (mnemonic === 'mov' && operands.split(',')[0]!.includes('ptr [')))) {
      return address;
    }
    position += 1;
  }
  throw new Error('no leaf within 10,000 instructions');
}

/** Values as runs: 1-3, 5, 7-9. */
export function ranges(values: readonly number[]): string {
  const spans: [number, number][] = [];
  let first: number | null = null;
  let last = 0;
  for (const value of values) {
    if (first === null) {
      first = last = value;
    } else if (value === last + 1) {
      last = value;
    } else {
      spans.push([first, last]);
      first = last = value;
    }
  }
  if (first !== null) spans.push([first, last]);
  return spans.map(([a, b]) => (a === b ? String(a) : `${a}-${b}`)).join(', ');
}

const COMMAND = {
  name: 'dispatch.ts',
  usage: 'LISTING REGISTER START [--range A B]',
  description: 'Which values a TAFC runtime function tells apart (TAFC-DEEP-DIVE.md).',
  options: {
    range: {
      type: 'pair',
      value: ['A', 'B'],
      help: 'Walk the values from A to B (default -1 to 3000).',
    },
  },
  positionals: {
    name: 'LISTING REGISTER START',
    min: 3,
    max: 3,
    help:
      'A function of asm/<library>/asm/functions, the register compared, as edx, ' +
      'and the address of the first cmp, in hex.',
  },
} as const satisfies Command;

export function main(): void {
  const { values, positionals } = parseCommandLine(COMMAND, process.argv.slice(2));
  const [listing, register, startText] = positionals as [string, string, string];
  const start = parseHex(startText);
  if (start === null) usageError(COMMAND, `START is not a hexadecimal address: '${startText}'`);
  const [low, high] = (values.range.at(-1) ?? ['-1', '3000']).map((text) => {
    const value = parseInteger(text);
    return value ?? usageError(COMMAND, `--range takes integers, not '${text}'`);
  }) as [number, number];
  let code: Code;
  let order: number[];
  try {
    [code, order] = read(listing);
  } catch (error) {
    fail(String(error));
  }
  const leaves = new Map<number, number[]>();
  for (let value = low; value <= high; value++) {
    const address = leaf(code, order, register, start, value);
    let list = leaves.get(address);
    if (list === undefined) leaves.set(address, (list = []));
    list.push(value);
  }
  for (const [address, list] of [...leaves].sort((a, b) => b[1].length - a[1].length)) {
    process.stdout.write(`${address.toString(16)}: ${ranges(list)}\n`);
  }
}

if (import.meta.main) await runTool(main);
