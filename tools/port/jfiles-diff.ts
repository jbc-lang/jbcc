// Compare the TypeScript jfiles (jfiles/src/*.ts) with the Python package
// it was ported from (jfiles/src/jfiles), while both exist.
//
// 1. Every command on every TAFC fixture prints the same bytes and exits
//    with the same status.
// 2. Random sequences of writes, deletes and clears, through both models,
//    on files of every type made with a range of CREATE-FILE parameters and
//    hash methods, leave the same bytes on disk after every sequence, and
//    the commands print the same on them.
//
//   bun tools/port/jfiles-diff.ts [ROUNDS]      (default 40 per file layout)

import { spawnSync } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { main } from '../../jfiles/src/cli.ts';
import { j3, jp } from '../../jfiles/src/j3.ts';
import * as j4 from '../../jfiles/src/j4.ts';
import * as jr from '../../jfiles/src/jr.ts';
import type { Model } from '../../jfiles/src/bytes.ts';

const ROOT = path.resolve(import.meta.dir, '../..');
const PYTHON_SRC = path.join(ROOT, 'jfiles/src');
const FIXTURES = path.join(ROOT, 'jfiles/tests/fixtures');
const STAMP = 1800000000;
const ROUNDS = Number(process.argv[2] ?? 40);
const MODELS: Record<string, Model> = { j3, j4, jp, jr };

const BRIDGE = `
import json, sys
sys.path.insert(0, sys.argv[1])
from jfiles import j3, j4, jp, jr
MODELS = {'j4': j4, 'jr': jr, 'j3': j3, 'jp': jp}
STAMP = int(sys.argv[2])
for job in json.load(sys.stdin):
    model = MODELS[job['kind']]
    path = job['path']
    if job.get('create'):
        model.create_from(path, job['params'], STAMP)
        if job['method'] != '-':
            with open(path, 'r+b') as f:
                f.seek(model.HASH_BYTE)
                f.write(bytes([int(job['method'])]))
    file = model.open(path, writable=True, clock=lambda: STAMP)
    for op in job['ops']:
        if op[0] == 'W':
            file.write(bytes.fromhex(op[1]), bytes.fromhex(op[2]))
        elif op[0] == 'D':
            file.delete(bytes.fromhex(op[1]))
        else:
            file.clear()
    file.close()
`;

const LAYOUTS: [string, string, string][] = [
  ['j4', '3', '-'],
  ['j4', '1', '2'],
  ['j4', '7,2,1', '3'],
  ['j4', '2,1,0', '4'],
  ['j4', '5,1,4', '6'],
  ['j3', '3', '-'],
  ['j3', '1', '2'],
  ['j3', '7,2,1', '4'],
  ['j3', '3,1,0', '6'],
  ['jp', '3', '-'],
  ['jp', '2,1,1', '3'],
  ['jp', '9,2,0', '5'],
  ['jr', '-', '-'],
  ['jr', 'INTMODS=3;EXTMODS=5', '2'],
  ['jr', 'INTMODS=2,3;EXTMODS=3,5;SECSIZE=100', '-'],
  ['jr', 'INTMODS=3,2,2;EXTMODS=2;DEALLOCATE=D', '4'],
  ['jr', 'INTMODS=2;EXTMODS=2,3;DEALLOCATE=P', '6'],
];

/** A small deterministic generator, so a failing round can be rerun. */
function random(seed: number): () => number {
  return () => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return seed / 0x1_0000_0000;
  };
}

function hex(data: Uint8Array): string {
  return Buffer.from(data).toString('hex');
}

function body(next: () => number): Uint8Array {
  const sizes = [0, 1, 5, 30, 200, 1000, 2100, 4000, 4100, 9000, 20000];
  const length = sizes[Math.floor(next() * sizes.length)]! + Math.floor(next() * 40);
  const alphabet = [0x41, 0x42, 0x20, 0x7a, 0xfe, 0xfd, 0xfc, 0x00, 0x0a, 0xc3, 0xa9, 0xff];
  return Uint8Array.from({ length }, () => alphabet[Math.floor(next() * alphabet.length)]!);
}

function operations(next: () => number, count: number): string[][] {
  const ops: string[][] = [];
  for (let n = 0; n < count; n++) {
    const key = hex(new TextEncoder().encode(`K${Math.floor(next() * 150)}`));
    const roll = next();
    if (roll < 0.7) ops.push(['W', key, hex(body(next))]);
    else if (roll < 0.98) ops.push(['D', key]);
    else ops.push(['C']);
  }
  return ops;
}

function typescript(kind: string, file: string, params: string, method: string, ops: string[][], create: boolean) {
  const model = MODELS[kind]!;
  if (create) {
    model.createFrom(file, params, STAMP);
    if (method !== '-') {
      const bytes = readFileSync(file);
      bytes[model.HASH_BYTE] = Number(method);
      writeFileSync(file, bytes);
    }
  }
  const handle = model.open(file, true, () => STAMP);
  for (const op of ops) {
    if (op[0] === 'W') handle.write(Buffer.from(op[1]!, 'hex'), Buffer.from(op[2]!, 'hex'));
    else if (op[0] === 'D') handle.delete(Buffer.from(op[1]!, 'hex'));
    else handle.clear();
  }
  handle.close();
}

function python(jobs: object[]): void {
  const result = spawnSync('python3', ['-I', '-c', BRIDGE, PYTHON_SRC, String(STAMP)], {
    input: JSON.stringify(jobs),
    maxBuffer: 1 << 30,
  });
  if (result.status !== 0) throw new Error(`python: ${result.stderr}`);
}

/** stdout, stderr and status of a command, through both implementations. */
function commands(file: string, key: string | undefined): [string, string][] {
  const runs: string[][] = [['keys'], ['stat'], ['dump'], ['show']];
  if (key !== undefined) runs.push(['get', key], ['show', key, 'missing key']);
  const out: [string, string][] = [];
  const scratch = mkdtempSync(path.join(tmpdir(), 'jfiles-cli-'));
  for (const run of runs) {
    const args = [run[0]!, file, ...run.slice(1)];
    const py = spawnSync(
      'python3',
      [
        '-I',
        '-c',
        'import sys; sys.path.insert(0, sys.argv[1]); from jfiles.cli import main; sys.exit(main(["jfiles"] + sys.argv[2:]))',
        PYTHON_SRC,
        ...args,
      ],
      { maxBuffer: 1 << 30 },
    );
    const stdout = path.join(scratch, 'out');
    const stderr = path.join(scratch, 'err');
    const o = openSync(stdout, 'w');
    const e = openSync(stderr, 'w');
    const status = main(args, o, e);
    closeSync(o);
    closeSync(e);
    const pyText = `${py.status}\n${hex(py.stdout)}\n${py.stderr}`;
    const tsText = `${status}\n${hex(readFileSync(stdout))}\n${readFileSync(stderr, 'utf8')}`;
    out.push([
      args.join(' '),
      pyText === tsText ? '' : `python:\n${pyText.slice(0, 400)}\nts:\n${tsText.slice(0, 400)}`,
    ]);
  }
  rmSync(scratch, { recursive: true });
  return out;
}

let failures = 0;
let checks = 0;

function report(what: string, difference: string): void {
  checks += 1;
  if (!difference) return;
  failures += 1;
  console.log(`DIFFERS ${what}\n${difference}\n`);
}

for (const kind of readdirSync(FIXTURES).sort()) {
  for (const name of readdirSync(path.join(FIXTURES, kind))
    .filter((n) => !n.includes('.'))
    .sort()) {
    const file = path.join(FIXTURES, kind, name);
    const first = readFileSync(file + '.list', 'utf8').split(' ')[0];
    for (const [what, difference] of commands(file, first)) report(`fixture ${kind}/${name}: ${what}`, difference);
  }
}

const work = mkdtempSync(path.join(tmpdir(), 'jfiles-diff-'));
try {
  LAYOUTS.forEach(([kind, params, method], layout) => {
    const next = random(layout + 1);
    const mine = path.join(work, `${layout}-ts`);
    const theirs = path.join(work, `${layout}-py`);
    for (let round = 0; round < ROUNDS; round++) {
      const ops = operations(next, 1 + Math.floor(next() * 25));
      typescript(kind, mine, params, method, ops, round === 0);
      python([{ kind, path: theirs, params, method, ops, create: round === 0 }]);
      const same = Buffer.compare(readFileSync(mine), readFileSync(theirs)) === 0;
      report(`${kind} ${params} method ${method} round ${round}`, same ? '' : 'the files differ');
      if (!same) break;
    }
    const key = Buffer.from(
      readFileSync(mine).length ? (MODELS[kind]!.open(mine).keys()[0] ?? Buffer.from('none')) : Buffer.from('none'),
    ).toString('latin1');
    for (const [what, difference] of commands(mine, key)) {
      report(`${kind} ${params}: ${what}`, difference);
    }
  });
} finally {
  rmSync(work, { recursive: true, force: true });
}

console.log(`${checks - failures} of ${checks} checks agree`);
process.exit(failures ? 1 : 0);
