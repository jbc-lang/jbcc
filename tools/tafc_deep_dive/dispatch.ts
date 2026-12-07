// A port of tools/tafc_deep_dive/dispatch.py.
//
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

import { split, strip } from '../py_compat.ts';
import { ArgumentParser, INT, PATH, run_main } from '../tafc_crosscheck/argparse.ts';
import { splitlines } from '../tafc_crosscheck/crosscheck.ts';
import { pyIntBase } from './pyint.ts';

// r"^\s*([0-9a-f]+):\s+(\S+)(?:\t(.*))?$" (one line of an ASCII listing)
const INSTRUCTION = /^[ \t\n\r\f\v]*([0-9a-f]+):[ \t\n\r\f\v]+([^ \t\n\r\f\v]+)(?:\t([^\n]*))?$/;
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

type Code = Map<number, [string, string]>;

/** {address: [mnemonic, operands]} and the addresses in order. */
export function read(listing: string): [Code, number[]] {
  const code: Code = new Map();
  for (const line of splitlines(readFileSync(listing, 'utf8'))) {
    const found = INSTRUCTION.exec(line);
    if (found) {
      code.set(pyIntBase(found[1]!, 16), [found[2]!, strip((found[3] || '').split('#')[0]!)]);
    }
  }
  return [code, [...code.keys()].sort((a, b) => a - b)];
}

/** order.index(value): a ValueError when it is not there. */
function index(order: readonly number[], value: number): number {
  const position = order.indexOf(value);
  if (position < 0) throw new Error(`ValueError: ${value} is not in list`);
  return position;
}

/** code[address]: a KeyError when it is not there. */
function get(code: Code, address: number): [string, string] {
  const entry = code.get(address);
  if (entry === undefined) throw new Error(`KeyError: ${address}`);
  return entry;
}

/** The first address value reaches that is not part of the tree. */
export function leaf(code: Code, order: readonly number[], register: string, start: number, value: number): number {
  let position = index(order, start);
  let compared: number | null = null;
  for (let i = 0; i < 10_000; i++) {
    const address = order[position];
    if (address === undefined) throw new Error('IndexError: list index out of range');
    const [mnemonic, operands] = get(code, address);
    if (mnemonic === 'cmp' && operands.startsWith(register + ', ')) {
      const operand = operands.split(', ')[1];
      if (operand === undefined) throw new Error('IndexError: list index out of range');
      try {
        compared = pyIntBase(operand, 0);
      } catch {
        return address;
      }
    } else if (CONDITIONS.has(mnemonic) && compared !== null) {
      if (CONDITIONS.get(mnemonic)!(value, compared)) {
        position = index(order, pyIntBase(split(operands)[0]!, 16));
        continue;
      }
    } else if (mnemonic === 'jmp' && operands.startsWith('0x')) {
      const target = pyIntBase(split(operands)[0]!, 16);
      if (get(code, target)[0] !== 'cmp') return target;
      position = index(order, target);
      continue;
    } else if (!(mnemonic === 'nop' || (mnemonic === 'mov' && operands.split(',')[0]!.includes('ptr [')))) {
      return address;
    }
    position += 1;
  }
  throw new Error('RuntimeError: no leaf');
}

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
  spans.push([first!, last]);
  return spans.map(([a, b]) => (a === b ? String(a) : `${a}-${b}`)).join(', ');
}

export function main(): void {
  const parser = new ArgumentParser(undefined, 'Which values a TAFC runtime function tells apart (TAFC-DEEP-DIVE.md).');
  parser.add_argument('listing', { type: PATH });
  parser.add_argument('register');
  parser.add_argument('start', { type: { name: '<lambda>', convert: (text: string) => pyIntBase(text, 16) } });
  parser.add_argument('--range', { nargs: 2, type: INT, default: [-1, 3000] });
  const options = parser.parse_args();
  const [code, order] = read(options.listing);
  const leaves = new Map<number, number[]>();
  for (let value = options.range[0]; value <= options.range[1]; value++) {
    const address = leaf(code, order, options.register, options.start, value);
    if (!leaves.has(address)) leaves.set(address, []);
    leaves.get(address)!.push(value);
  }
  for (const [address, values] of [...leaves].sort((a, b) => b[1].length - a[1].length)) {
    process.stdout.write(`${address.toString(16)}: ${ranges(values)}\n`);
  }
}

if (import.meta.main) await run_main(main);
