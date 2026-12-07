// jBASE files on disk through the record statements: the hashed types J4,
// JR, J3 and JP, and UD directories. The pytest twin is
// tests/test_hashed_files.py.
//
// tests/hashed/j4, jr, j3 and jp hold scenarios: operations (`*.ops`) and
// the listing TAFC PB201214 printed after applying them (`*.list`, observed
// reference runs). jbcc applies each scenario with tests/hashed/ops.b, the
// program TAFC ran, and must print TAFC's listing and leave the bytes the
// jfiles models leave, which are TAFC's bytes for every scenario
// (jfiles/README.md). `just tafc-files` runs the same scenarios against
// TAFC itself.
//
// The jfiles models are the Python package in jfiles/src: the files a test
// creates or replays, and the records it reads back, go through it (the
// `jfiles` bridge below), so the fixtures are the same bytes the pytest
// twin (tests/test_hashed_files.py) uses.
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

import {
  C_FLAGS,
  CLI,
  ROOT,
  runOrThrow,
  nativeCompiler,
  precompiledRuntime,
  fillTemplate,
  run,
  latin1,
  temporaryDirectory,
  withEnv,
} from './support.ts';

// Clang compiles take longer than Bun's 5 s default when every core is busy.
setDefaultTimeout(60_000);

const HASHED = path.join(ROOT, 'tests/hashed');
const STAMP = 1800000000; // the time TAFC's clock gave when it made the listings
const KINDS = ['j4', 'jr', 'j3', 'jp'] as const;
type Kind = (typeof KINDS)[number];
const FRAME: Record<Kind, number> = { j4: 4096, jr: 4096, j3: 1024, jp: 4096 };
const SCENARIOS: [Kind, string][] = KINDS.flatMap((kind) =>
  readdirSync(path.join(HASHED, kind))
    .filter((name) => name.endsWith('.ops'))
    .sort()
    .map((name) => [kind, name.slice(0, -'.ops'.length)] as [Kind, string]),
);
const ENV: Record<string, string> = withEnv({ JBCC_FILE_TIME: String(STAMP) });
delete ENV.JEDIFILEPATH;

// ------------------------------------------------------- the jfiles models

const BRIDGE = `
import json, sys
sys.path.insert(0, sys.argv[1])
from jfiles import j3, j4, jp, jr
MODELS = {'j4': j4, 'jr': jr, 'j3': j3, 'jp': jp}
STAMP = int(sys.argv[2])

def create(kind, path, params='-', method='-'):
    if kind != 'jr' and params == '-':
        params = '3'
    model = MODELS[kind]
    model.create_from(str(path), params, STAMP)
    if method != '-':
        with open(path, 'r+b') as f:
            f.seek(model.HASH_BYTE)
            f.write(bytes([int(method)]))

def replay(kind, lines, path):
    file = MODELS[kind].open(str(path), writable=True, clock=lambda: STAMP)
    for line in lines:
        op = line.split(' ')
        if op[0] == 'W':
            file.write(op[1].encode(), bytes([int(op[2])]) * int(op[3]))
        elif op[0] == 'D':
            file.delete(op[1].encode())
        elif op[0] == 'C':
            file.clear()
    file.close()

out = []
for call in json.load(sys.stdin):
    op, kind, path = call['op'], call['kind'], call['path']
    if op == 'create':
        create(kind, path, call.get('params', '-'), call.get('method', '-'))
        out.append(None)
    elif op == 'replay':
        replay(kind, call['lines'], path)
        out.append(None)
    else:
        file = MODELS[kind].open(str(path))
        if op == 'records':
            out.append([[k.hex(), b.hex()] for k, b in file.records()])
        else:
            out.append([k.hex() for k in file.keys()])
        file.close()
json.dump(out, sys.stdout)
`;

type Call =
  | { op: 'create'; kind: Kind; path: string; params?: string; method?: string }
  | { op: 'replay'; kind: Kind; path: string; lines: string[] }
  | { op: 'records' | 'keys'; kind: Kind; path: string };

/** Run calls through the jfiles models in one Python process. */
async function jfiles(calls: Call[]): Promise<unknown[]> {
  const result = await runOrThrow(['python3', '-I', '-c', BRIDGE, path.join(ROOT, 'jfiles/src'), String(STAMP)], {
    input: JSON.stringify(calls),
  });
  return JSON.parse(result.stdoutText) as unknown[];
}

/** The file CREATE-FILE makes for a scenario's first line. */
function create(kind: Kind, file: string, params = '-', method = '-'): Promise<unknown[]> {
  return jfiles([{ op: 'create', kind, path: file, params, method }]);
}

function replay(kind: Kind, lines: string[], file: string): Promise<unknown[]> {
  return jfiles([{ op: 'replay', kind, path: file, lines }]);
}

/** file.records() as [key, body] pairs of Buffers. */
async function records(kind: Kind, file: string): Promise<[Buffer, Buffer][]> {
  const [pairs] = (await jfiles([{ op: 'records', kind, path: file }])) as [string, string][][];
  return pairs!.map(([k, b]) => [Buffer.from(k, 'hex'), Buffer.from(b, 'hex')]);
}

async function keys(kind: Kind, file: string): Promise<Buffer[]> {
  const [list] = (await jfiles([{ op: 'keys', kind, path: file }])) as string[][];
  return list!.map((k) => Buffer.from(k, 'hex'));
}

// ---------------------------------------------------------------- programs

async function build(source: string, directory: string): Promise<string> {
  mkdirSync(directory, { recursive: true });
  const cFile = path.join(directory, 'generated.c');
  await runOrThrow([...CLI, source, '-o', cFile]);
  const runtime = precompiledRuntime();
  const inputs = runtime ? runtime.compilerInputs(cFile) : [cFile];
  const binary = path.join(directory, 'program');
  await runOrThrow(['cc', ...C_FLAGS, ...inputs, '-lm', '-o', binary]);
  return binary;
}

const PROGRAM_NAMES = [
  'ops',
  'statements',
  'failures',
  'create',
  'ud',
  'hold',
  'locked',
  'wait',
  'busy',
  'status',
  'deleted',
] as const;
type Programs = Record<(typeof PROGRAM_NAMES)[number], string>;
let built: Promise<Programs> | undefined;

/** Every program of PROGRAM_NAMES, built once for the whole file. */
function programs(): Promise<Programs> {
  built ??= (async () => {
    const work = temporaryDirectory('hashed-');
    const binaries = await Promise.all(
      PROGRAM_NAMES.map((name) => build(path.join(HASHED, name + '.b'), path.join(work, name))),
    );
    return Object.fromEntries(PROGRAM_NAMES.map((name, i) => [name, binaries[i]!])) as Programs;
  })();
  return built;
}

function sortPairs(pairs: [Buffer, Buffer][]): [string, string][] {
  return pairs
    .map(([k, b]) => [k.toString('hex'), b.toString('hex')] as [string, string])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
}

// --------------------------------------------------------------- scenarios

describe('scenario matches TAFC', () => {
  for (const [kind, name] of SCENARIOS) {
    test.concurrent(`${kind}-${name}`, async () => {
      const binaries = await programs();
      const tmp = temporaryDirectory();
      const scenario = path.join(HASHED, kind, name + '.ops');
      const lines = readFileSync(scenario, 'utf8').split(/\r\n|\r|\n/);
      if (lines.at(-1) === '') lines.pop();
      const [, params, method] = lines[0]!.trim().split(/\s+/);
      const mine = path.join(tmp, 'mine');
      const model = path.join(tmp, 'model');
      await create(kind, mine, params, method);
      await create(kind, model, params, method);
      const result = await run([binaries.ops, mine, scenario], { env: ENV });
      await replay(kind, lines.slice(1), model);
      expect([result.status, latin1(result.stderr)]).toEqual([0, '']);
      expect(latin1(result.stdout)).toBe(latin1(readFileSync(path.join(HASHED, kind, name + '.list'))));
      expect(readFileSync(mine).equals(readFileSync(model))).toBe(true);
    });
  }
});

describe('reads file made by TAFC', () => {
  for (const name of ['threshold', 'regrow']) {
    for (const kind of KINDS) {
      test.concurrent(`${kind}-${name}`, async () => {
        const binaries = await programs();
        const tmp = temporaryDirectory();
        const fixtures = path.join(ROOT, 'jfiles/tests/fixtures', kind);
        const empty = path.join(tmp, 'none.ops');
        writeFileSync(empty, '');
        const result = await run([binaries.ops, path.join(fixtures, name), empty], { env: ENV });
        expect([result.status, latin1(result.stderr)]).toEqual([0, '']);
        expect(latin1(result.stdout)).toBe(latin1(readFileSync(path.join(fixtures, name + '.list'))));
      });
    }
  }
});

const STATEMENTS = `missing 2
Ada^London^3
no 3
London
Bob^Rome
9000 2
Ada London 3
A^1
sections apart
Bob
key 1
key 2
key big
2
{type}
empty
Bob^Rome
`;

describe('record statements', () => {
  for (const search of [false, true]) {
    for (const kind of KINDS) {
      // With search, the file is found through JEDIFILEPATH.
      test.concurrent(`${kind}-${search}`, async () => {
        const binaries = await programs();
        const tmp = temporaryDirectory();
        const home = path.join(tmp, 'files');
        mkdirSync(home);
        await create(kind, path.join(home, 'CUSTOMERS'));
        await create(kind, path.join(home, 'CUSTOMERS]D'));
        const elsewhere = path.join(tmp, 'elsewhere');
        mkdirSync(elsewhere);
        const env = search ? { ...ENV, JEDIFILEPATH: '/nowhere:' + home } : ENV;
        const result = await run([binaries.statements], { env, cwd: search ? elsewhere : home });
        expect([result.status, result.stderrText]).toEqual([0, '']);
        expect(result.stdoutText).toBe(fillTemplate(STATEMENTS, { type: kind.toUpperCase() }));
        expect(sortPairs(await records(kind, path.join(home, 'CUSTOMERS')))).toEqual(
          sortPairs([
            [Buffer.from('2'), Buffer.from('Bob\xfeRome', 'latin1')],
            [Buffer.from('big'), Buffer.from('x'.repeat(9000))],
          ]),
        );
        expect(await keys(kind, path.join(home, 'CUSTOMERS]D'))).toEqual([]);
      });
    }
  }
});

describe('file that cannot be written', () => {
  for (const kind of KINDS) {
    test.concurrent(kind, async () => {
      const binaries = await programs();
      const file = path.join(temporaryDirectory(), 'LOCKED');
      await create(kind, file);
      chmodSync(file, 0o444);
      const result = await run([binaries.failures, file], { env: ENV });
      expect([result.status, result.stderrText]).toEqual([0, '']);
      expect(result.stdoutText).toBe('write error 24576 13\nno record 128\nselect 0\n');
    });
  }
});

describe('damaged file', () => {
  for (const kind of KINDS) {
    test.concurrent(kind, async () => {
      const binaries = await programs();
      const file = path.join(temporaryDirectory(), 'DAMAGED');
      await create(kind, file);
      await replay(kind, ['W 1 65 10'], file);
      truncateSync(file, FRAME[kind] + 100);
      const result = await run([binaries.failures, file], { env: ENV });
      expect([result.status, result.stderrText]).toEqual([0, '']);
      expect(result.stdoutText).toBe('write error 32768 22\nread error 32768 22\nselect 32768\n');
    });
  }
});

describe('file with a damaged group', () => {
  for (const kind of KINDS) {
    test.concurrent(kind, async () => {
      const binaries = await programs();
      const file = path.join(temporaryDirectory(), 'DAMAGED');
      await create(kind, file);
      await replay(kind, ['W 1 65 10', 'W 2 65 10'], file);
      const data = readFileSync(file);
      const at = data.indexOf(Buffer.from('1\xff' + 'A'.repeat(10), 'latin1'));
      expect(at).not.toBe(-1); // bytes.index raises when it is missing
      writeFileSync(file, Buffer.concat([data.subarray(0, at + 1), Buffer.from('A'), data.subarray(at + 2)]));
      const result = await run([binaries.failures, file], { env: ENV });
      expect([result.status, result.stderrText]).toEqual([0, '']);
      expect(result.stdoutText).toBe('write error 32768 2007\nread error 32768 2007\nselect 32768\n');
    });
  }
});

test.concurrent('short JR file is not opened', async () => {
  const binaries = await programs();
  const file = path.join(temporaryDirectory(), 'SHORT');
  await create('jr', file);
  truncateSync(file, 4000);
  const result = await run([binaries.failures, file], { env: ENV });
  expect([result.status, result.stdoutText]).toEqual([0, 'no file\n']);
});

test.concurrent('other files are not opened', async () => {
  const binaries = await programs();
  const tmp = temporaryDirectory();
  writeFileSync(path.join(tmp, 'TEXT'), 'JBC__HS4 is not all a file needs\n');
  for (const name of ['TEXT', 'ABSENT']) {
    const result = await run([binaries.failures, name], { env: ENV, cwd: tmp });
    expect([result.status, result.stdoutText]).toEqual([0, 'no file\n']);
  }
});

/** Every file under a directory as `sha256 size path`, the form of the
 * lists recorded from TAFC. */
function filesMade(directory: string): string[] {
  const lines: string[] = [];
  for (const relative of readdirSync(directory, { recursive: true }) as string[]) {
    const full = path.join(directory, relative);
    let stat;
    try {
      stat = statSync(full);
    } catch {
      continue;
    }
    if (!stat.isFile()) continue;
    const digest = createHash('sha256').update(readFileSync(full)).digest('hex');
    lines.push(`${digest} ${stat.size} ${relative}`);
  }
  return lines.sort();
}

describe('program matches TAFC', () => {
  for (const name of ['create', 'ud']) {
    // The output and the files of TAFC PB201214 for the same program
    // (observed reference runs: `just tafc-files --record`). `create` runs
    // the CREATE-FILE, CLEAR-FILE and DELETE-FILE commands of
    // create.commands, and `ud` the record statements on a UD file.
    test.concurrent(name, async () => {
      const binaries = await programs();
      const tmp = temporaryDirectory();
      const args = name === 'create' ? [path.join(HASHED, 'create.commands')] : [];
      const result = await run([binaries[name as 'create' | 'ud'], ...args], { env: ENV, cwd: tmp });
      expect([result.status, latin1(result.stderr)]).toEqual([0, '']);
      expect(latin1(result.stdout)).toBe(latin1(readFileSync(path.join(HASHED, name + '.tafc.stdout'))));
      const expected = readFileSync(path.join(HASHED, name + '.tafc.files'), 'utf8').split(/\r\n|\r|\n/);
      if (expected.at(-1) === '') expected.pop();
      expect(filesMade(tmp)).toEqual(expected.sort());
    });
  }
});

test.concurrent('UD record is a text file', async () => {
  // Line feeds are field marks and one at the end is dropped; a directory
  // without `.jbase_header` is a UD file too (TAFC PB201214, observed
  // 2026-12-03 in the tafc-106034 image).
  const c = nativeCompiler();
  const folder = path.join(c.directory, 'NOTES');
  mkdirSync(folder);
  writeFileSync(path.join(folder, 'a'), 'x\ny');
  writeFileSync(path.join(folder, 'b'), '\n\nq\n\n');
  writeFileSync(path.join(folder, 'c]2fd'), 'slash\n');
  const source = path.join(c.directory, 'notes.b');
  writeFileSync(
    source,
    `    OPEN "NOTES" TO F ELSE CRT "no file" ; STOP
    SSELECT F
    LOOP
        READNEXT K ELSE EXIT
        READ R FROM F, K ELSE R = "?"
        CRT K:"=":OCONV(R, "MX")
    REPEAT
`,
  );
  const result = await c.compileAndRun(source, { cwd: c.directory, env: ENV });
  expect([result.status, latin1(result.stderr)]).toEqual([0, '']);
  expect(result.stdoutText).toBe('a=78FE79\nb=FEFE71FE\nc/d=736C617368\n');
});

test.concurrent('q pointer opens another file', async () => {
  // A name without a data section opens through the dictionary record of
  // that name: the dictionary itself for "Q", and the file named in the
  // third field when there is one (TAFC PB201214, observed 2026-12-03).
  const c = nativeCompiler();
  const source = path.join(c.directory, 'pointer.b');
  writeFileSync(
    source,
    `    EXECUTE "CREATE-FILE STOCK 1 1" CAPTURING C
    EXECUTE "CREATE-FILE DICT ALIAS 1" CAPTURING C
    OPEN "STOCK" TO F ELSE CRT "no file" ; STOP
    WRITE "nuts" TO F, "7"
    OPEN "ALIAS" TO A ELSE CRT "no alias" ; STOP
    READ R FROM A, "ALIAS" ELSE R = "?"
    CRT R
    OPEN "DICT", "ALIAS" TO D ELSE CRT "no dictionary" ; STOP
    WRITE "Q":@FM:@FM:"STOCK" TO D, "ALIAS"
    OPEN "ALIAS" TO A ELSE CRT "no alias" ; STOP
    READ R FROM A, "7" ELSE R = "?"
    CRT R
    WRITE "Qx" TO D, "ALIAS"
    OPEN "ALIAS" TO A THEN CRT "opens" ELSE CRT "no alias"
`,
  );
  const result = await c.compileAndRun(source, { cwd: c.directory, env: ENV });
  expect([result.status, latin1(result.stderr)]).toEqual([0, '']);
  expect(result.stdoutText).toBe('Q\nnuts\nno alias\n');
});

test.concurrent('recursive delete leaves a directory', async () => {
  // DELETE-FILE -r of a directory: TAFC PB201214 walks into it and does
  // not come back (observed 2026-12-04; its loop over the entries skips `.`
  // without reading on). jbcc's own decision: the directory and what is in
  // it stay, and the word is reported as no file.
  const c = nativeCompiler();
  const source = path.join(c.directory, 'recursive.b');
  writeFileSync(
    source,
    `    EXECUTE "CREATE-FILE NOTES TYPE=UD" CAPTURING C
    EXECUTE "CREATE-FILE PLACE/STOCK 1 1" CAPTURING C
    EXECUTE "DELETE-FILE -r NOTES PLACE PLACE/STOCK" CAPTURING C RETURNING R
    CRT CHANGE(C, @FM, "|")
    CRT CHANGE(CHANGE(R, @FM, "|"), @VM, "]")
    OPEN "NOTES" TO F THEN CRT "NOTES opens"
    OPEN "PLACE/STOCK" TO F ELSE CRT "PLACE/STOCK is gone"
    OPEN "DICT", "PLACE/STOCK" TO F THEN CRT "its dictionary stays"
`,
  );
  const result = await c.compileAndRun(source, { cwd: c.directory, env: ENV });
  expect([result.status, latin1(result.stderr)]).toEqual([0, '']);
  expect(result.stdoutText).toBe(
    '[ 201 ] NOTES is not a file name|[ 201 ] PLACE is not a file name' +
      '|FILE PLACE/STOCK DELETED\n' +
      '201]NOTES]JEDI_FILEOP_NO_SUCH_FILE|201]PLACE]JEDI_FILEOP_NO_SUCH_FILE' +
      '|JEDI_FILEOP_DELETEFILE_OK]PLACE/STOCK]JEDI_FILEOP_DELETEFILE_OK\n' +
      'NOTES opens\nPLACE/STOCK is gone\nits dictionary stays\n',
  );
});

describe('created file takes records', () => {
  for (const type of ['J4', 'JR', 'J3', 'JP', 'UD']) {
    test.concurrent(type, async () => {
      const c = nativeCompiler();
      const source = path.join(c.directory, 'made.b');
      writeFileSync(
        source,
        `    EXECUTE "CREATE-FILE STOCK 1 3 TYPE=${type}"
    OPEN "STOCK" TO F ELSE CRT "no file" ; STOP
    OPEN "DICT", "STOCK" TO D ELSE CRT "no dictionary" ; STOP
    WRITE "nuts" TO F, "7"
    READ R FROM F, "7" ELSE R = "?"
    CRT R
    SELECT D
    READNEXT K THEN CRT "dictionary holds ":K ELSE CRT "empty dictionary"
`,
      );
      const result = await c.compileAndRun(source, { cwd: c.directory, env: ENV });
      expect([result.status, latin1(result.stderr)]).toEqual([0, '']);
      expect(result.stdoutText).toBe(
        `[ 417 ] File STOCK]D created , type = ${type}\n` +
          `[ 417 ] File STOCK created , type = ${type}\n` +
          'nuts\nempty dictionary\n',
      );
    });
  }
});

// ----------------------------------------------------- locks between processes
// What TAFC PB201214 gives in these cases was observed on 2026-12-03;
// `just tafc-files` runs them with a TAFC process on one side and a jbcc
// process on the other.

const LOCKED: Record<string, string> = Object.fromEntries(
  ['U', 'L', 'F'].map((mode) => [mode, readFileSync(path.join(HASHED, `locked.${mode}.stdout`), 'utf8')]),
);
const HOLDING: Record<string, string> = { U: 'holding 2 0\n', L: 'holding 1 0\n', F: 'holding 3 3\n' };

/** A running process whose stdout is read a line at a time (Popen with
 * stdout=PIPE). */
class Process {
  readonly child;
  private readonly reader: { read(): Promise<{ done: boolean; value?: Uint8Array }> };
  private buffered = Buffer.alloc(0);
  private ended = false;

  constructor(command: string[], { stdin = false, stderr = false }: { stdin?: boolean; stderr?: boolean } = {}) {
    this.child = Bun.spawn(command, {
      env: ENV,
      stdin: stdin ? 'pipe' : 'ignore',
      stdout: 'pipe',
      stderr: stderr ? 'pipe' : 'inherit',
    });
    this.reader = (this.child.stdout as ReadableStream<Uint8Array>).getReader();
  }

  private async more(): Promise<boolean> {
    if (this.ended) return false;
    const { done, value } = await this.reader.read();
    if (done) {
      this.ended = true;
      return false;
    }
    this.buffered = Buffer.concat([this.buffered, Buffer.from(value!)]);
    return true;
  }

  async readline(): Promise<string> {
    for (;;) {
      const at = this.buffered.indexOf(10);
      if (at !== -1) {
        const line = this.buffered.subarray(0, at + 1);
        this.buffered = this.buffered.subarray(at + 1);
        return line.toString('utf8');
      }
      if (!(await this.more())) {
        const rest = this.buffered;
        this.buffered = Buffer.alloc(0);
        return rest.toString('utf8');
      }
    }
  }

  /** Send input, close stdin, and give the rest of stdout and all of
   * stderr once the process exits, at most timeout seconds. */
  async communicate(input: string | null, timeout: number): Promise<[string, string]> {
    if (input !== null && this.child.stdin) {
      const sink = this.child.stdin as import('bun').FileSink;
      sink.write(input);
      await sink.end();
    }
    const work = (async () => {
      const stderr = this.child.stderr
        ? new Response(this.child.stderr as ReadableStream<Uint8Array>).text()
        : Promise.resolve('');
      while (await this.more());
      const out = this.buffered.toString('utf8');
      this.buffered = Buffer.alloc(0);
      const err = await stderr;
      await this.child.exited;
      return [out, err] as [string, string];
    })();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        this.child.kill('SIGKILL');
        reject(new Error(`timed out after ${timeout} s`));
      }, timeout * 1000);
    });
    try {
      return await Promise.race([work, expired]);
    } finally {
      clearTimeout(timer);
    }
  }

  get status(): number | null {
    return this.child.exitCode;
  }
}

async function hold(binaries: Programs, mode: string, file: string): Promise<Process> {
  const holder = new Process([binaries.hold, mode, file], { stdin: true });
  expect(await holder.readline()).toBe(HOLDING[mode]!);
  return holder;
}

async function letGo(holder: Process): Promise<void> {
  // A process that waited can have the record or the file by now.
  const [out] = await holder.communicate('\n', 30);
  expect(['released 0\n', 'released -2\n', 'released -3\n']).toContain(out);
  expect(holder.status).toBe(0);
}

describe('lock of another process', () => {
  for (const mode of Object.keys(LOCKED)) {
    for (const kind of KINDS) {
      test.concurrent(`${mode}-${kind}`, async () => {
        const binaries = await programs();
        const file = path.join(temporaryDirectory(), 'SHARED');
        await create(kind, file);
        const holder = await hold(binaries, mode, file);
        let result;
        try {
          result = await run([binaries.locked, file], { env: ENV, timeout: 30 });
        } finally {
          await letGo(holder);
        }
        expect([result.status, result.stderrText]).toEqual([0, '']);
        expect(result.stdoutText).toBe(LOCKED[mode]!);
      });
    }
  }
});

describe('statement waits for another process', () => {
  for (const [held, wanted] of ['UU', 'LU', 'FU', 'UF', 'FF', 'FW'].map((pair) => [pair[0]!, pair[1]!])) {
    for (const kind of KINDS) {
      test.concurrent(`${held}-${wanted}-${kind}`, async () => {
        const binaries = await programs();
        const file = path.join(temporaryDirectory(), 'SHARED');
        await create(kind, file);
        // FILELOCK holds up a write to a group that has a frame. The first
        // write to an empty JR file locks nothing in FILELOCK's range.
        await replay(kind, ['W k1 65 10'], file);
        const holder = await hold(binaries, held!, file);
        const waiter = new Process([binaries.wait, wanted!, file]);
        try {
          // The waiter is still waiting half a second later.
          const finished = await Promise.race([
            waiter.child.exited.then(() => true),
            new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 500)),
          ]);
          expect(finished).toBe(false);
        } finally {
          await letGo(holder);
        }
        const [out] = await waiter.communicate(null, 30);
        expect(waiter.status).toBe(0);
        expect(out).toBe('waiting\ndone ' + { U: '2', F: '3', W: '0' }[wanted as 'U' | 'F' | 'W'] + '\n');
      });
    }
  }
});

test.concurrent('write does not wait for a record lock', async () => {
  const binaries = await programs();
  const file = path.join(temporaryDirectory(), 'SHARED');
  await create('j4', file);
  const holder = await hold(binaries, 'U', file);
  let result;
  try {
    result = await run([binaries.wait, 'W', file], { env: ENV, timeout: 30 });
  } finally {
    await letGo(holder);
  }
  expect(result.stdoutText).toBe('waiting\ndone -2\n');
});

describe('processes share a file', () => {
  for (const params of ['small', 'large']) {
    for (const kind of KINDS) {
      // Four processes write, delete and read their own keys of one file.
      test.concurrent(`${params}-${kind}`, async () => {
        const binaries = await programs();
        const file = path.join(temporaryDirectory(), 'BUSY');
        const sizes: Record<Kind, string> = { j4: '3', jr: '-', j3: '3,4', jp: '3' };
        await create(kind, file, params === 'small' ? sizes[kind] : '-');
        const count = 150;
        const names = ['a', 'b', 'c', 'd'];
        const running = names.map((name) => new Process([binaries.busy, file, name, String(count)], { stderr: true }));
        for (const [i, name] of names.entries()) {
          const process = running[i]!;
          const [out, err] = await process.communicate(null, 300);
          expect([process.status, out, err]).toEqual([0, `finished ${name}\n`, '']);
        }
        const expected = new Map<string, string>();
        for (const name of names) {
          for (let i = 1; i <= count; i++) {
            expected.set(
              Buffer.from(`${name}-${i}`).toString('hex'),
              Buffer.from(name.repeat(20 + ((i * 37) % 3000))).toString('hex'),
            );
          }
          for (let i = 5; i <= count; i += 5) {
            // del raises KeyError when the key is missing.
            expect(expected.delete(Buffer.from(`${name}-${i - 3}`).toString('hex'))).toBe(true);
          }
        }
        const found = new Map((await records(kind, file)).map(([k, b]) => [k.toString('hex'), b.toString('hex')]));
        expect([...found.entries()].sort()).toEqual([...expected.entries()].sort());
        const result = await run([binaries.busy, file, 'CHECK', String(count)], { env: ENV });
        expect(result.stdoutText).toBe(`checked ${expected.size} selected ${expected.size} bad 0\n`);
      });
    }
  }
});

test.concurrent('status of a file', async () => {
  const binaries = await programs();
  const tmp = temporaryDirectory();
  for (const [kind, params] of [
    ['j4', '7,2'],
    ['jr', '-'],
    ['j3', '5'],
    ['jp', '5'],
  ] as [Kind, string][]) {
    await create(kind, path.join(tmp, kind.toUpperCase()), params);
  }
  mkdirSync(path.join(tmp, 'UD'));
  const result = await run([binaries.status], { env: ENV, cwd: tmp });
  expect([result.status, result.stderrText]).toEqual([0, '']);
  const lines = result.stdoutText.split(/\r\n|\r|\n/);
  if (lines.at(-1) === '') lines.pop();
  const info = lines.filter((line) => line.startsWith('fileinfo '));
  expect(info).toEqual(['fileinfo 1 30', 'fileinfo 1 30 22=3', ...Array(3).fill('fileinfo 1 30')]);
  // Each line is a name, a space and a value; a later line with the same
  // name wins.
  const shown: Record<string, string> = {};
  for (const line of lines) {
    const at = line.indexOf(' ');
    expect(at, line).not.toBe(-1);
    shown[line.slice(0, at)] = line.slice(at + 1);
  }
  const modulo: Record<string, string> = {
    J4: '7|2',
    JR: '3,7,19 31|1',
    J3: '5|0',
    JP: '5|1',
    UD: '0|0',
  };
  for (const [name, numbers] of Object.entries(modulo)) {
    const mode = statSync(path.join(tmp, name)).mode.toString(8);
    expect(shown[name]).toBe(`31|${mode}|./${name}|${name}|${numbers}|./${name}|unset`);
  }
  const stat = statSync(path.join(tmp, 'J4'), { bigint: true });
  expect(shown.numbers).toBe(
    `0|0|0|0|${stat.size}|${stat.nlink}|${stat.uid}|${stat.gid}` + `|${stat.ino}|${stat.dev}|0|0|0|0|0|0|0`,
  );
  expect(shown.empty).toBe('[]');
});

describe('deleted file stays open', () => {
  for (const kind of KINDS) {
    test.concurrent(kind, async () => {
      const binaries = await programs();
      const tmp = temporaryDirectory();
      await create(kind, path.join(tmp, 'GONE'));
      await create(kind, path.join(tmp, 'GONE]D'));
      const result = await run([binaries.deleted], { env: ENV, cwd: tmp });
      expect([result.status, result.stderrText]).toEqual([0, '']);
      expect(result.stdoutText).toBe(
        'before one\nopenpath 1\nsystem 0\nafter one\nwritten two\nkeys 2\n' +
          'opens again 0\nopenpath missing 128 2\n',
      );
      expect(existsSync(path.join(tmp, 'GONE'))).toBe(false);
    });
  }
});
