// Several units' C in one cc run (tools/c_batch.ts, check_corpus
// --c-batch). The pytest twin is tests/test_c_batch.py.
//
// The C is a latin-1 Buffer here, as tools/c_batch.ts reads it.
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import path from 'node:path';

import * as cBatch from '../tools/c_batch.ts';
import { ROOT, runOrThrow, run, temporaryDirectory } from './support.ts';

// Clang compiles take longer than Bun's 5 s default when every core is busy.
setDefaultTimeout(60_000);

const b = (text: string): Buffer => Buffer.from(text, 'latin1');

const HEADER = b('typedef struct { int value; } variable;\nint hook(const char *name);\n');
const HEADER_NAMES = cBatch.identifiers(HEADER);
const UNIT = `void routine_61_arity_1(variable *arg0);
int hook(const char *name)
{
    return name[0] == '{';
}
#define EMPTY_1 (&(variable){0})
struct frame_0 {
    variable v0;
};
static int body_0(struct frame_0 *frame, int entry)
{
    if (entry) routine_61_arity_1(&frame->v0);
#ifdef FEATURE
    routine_61_arity_1(EMPTY_1);
#endif
    return 0;
}
void routine_62(variable *arg0)
{
    struct frame_0 frame = {*arg0};
    body_0(&frame, 0);
}
`;

/** cc's exit status for the units joined after the header. */
async function cc(...units: string[]): Promise<number> {
  const names = units.map((unit) => cBatch.declared(b(unit), HEADER_NAMES));
  expect(names.every((n) => n)).toBe(true);
  const result = await run(
    ['cc', '-std=c99', '-Wall', '-Wextra', '-Werror', '-pedantic', '-fsyntax-only', '-x', 'c', '-'],
    {
      input: Buffer.concat([HEADER, cBatch.join(units.map((unit, i) => [b(unit), names[i]!] as const))]),
    },
  );
  return result.status;
}

test.concurrent('declared finds a units names and macros', () => {
  expect(cBatch.declared(b(UNIT), HEADER_NAMES)).toEqual([
    ['routine_61_arity_1', 'hook', 'frame_0', 'body_0', 'routine_62'],
    ['hook'],
    ['EMPTY_1'],
  ]);
});

describe('declared leaves a unit it cannot read alone', () => {
  for (const unit of [
    'int main(void)\n{\n    return 0;\n}\n',
    'enum { ONE };\n',
    '#include <stdio.h>\n',
    '#undef EMPTY_1\n',
    '  int indented;\n',
    'int one, two;\n',
    'int one; int two;\n',
    'void (*callback)(void);\n',
    '#define hook other\n',
    'typedef int variable;\n',
    'void f(void)\n{\nint first_column;\n}\n',
    'void f(void)\n{\n',
  ]) {
    test.concurrent(JSON.stringify(unit), () => {
      expect(cBatch.declared(b(unit), HEADER_NAMES)).toBeNull();
    });
  }
});

test.concurrent('units that declare one name differently pass together', async () => {
  const other = UNIT.replace('routine_61_arity_1(variable *arg0)', 'routine_61_arity_1(int arg0)').replace(
    'routine_61_arity_1(&frame->v0)',
    'routine_61_arity_1(frame->v0.value)',
  );
  expect(other).not.toBe(UNIT);
  expect(await cc(UNIT, other, UNIT)).toBe(0);
});

describe('a unit that fails alone fails its batch', () => {
  for (const [before, after] of [
    // What the unit before it declared is not this unit's to use.
    ['void routine_61_arity_1(variable *arg0);\n', ''],
    ['struct frame_0 {\n    variable v0;\n};\n', ''],
    ['#ifdef FEATURE\n    routine_61_arity_1(EMPTY_1);\n#endif\n', '    routine_61_arity_1(EMPTY_1);\n'],
    // A hook is still checked against the header's declaration.
    ['int hook(const char *name)', 'char hook(const char *name)'],
    ['    return 0;\n', '    return 0\n'],
  ] as const) {
    test.concurrent(`${before}-${after}`, async () => {
      expect(UNIT.split(before).length - 1).toBe(1);
      let faulty = UNIT.replace(before, after);
      if (faulty.includes('#define EMPTY_1') && !faulty.includes('#ifdef')) {
        faulty = faulty.replace('#define EMPTY_1 (&(variable){0})\n', '');
      }
      expect(await cc(faulty)).not.toBe(0);
      expect(await cc(UNIT, faulty, UNIT)).not.toBe(0);
    });
  }
});

test.concurrent('corpus check in batches reports what it reports unit by unit', async () => {
  const tmp = temporaryDirectory();
  const sources: Record<string, string> = {
    'CALLS.TWO': 'SUBROUTINE CALLS.TWO(A)\nCALL TARGET(A, 1)\nRETURN\nEND\n',
    'CALLS.ONE': 'SUBROUTINE CALLS.ONE(A)\nCALL TARGET(A)\nRETURN\nEND\n',
    'CALLS.MAT': 'SUBROUTINE CALLS.MAT\nDIM M(2)\nCALL TARGET(MAT M)\nRETURN\nEND\n',
    TARGET: 'SUBROUTINE TARGET(A)\nA = 1\nRETURN\nEND\n',
    'PROGRAM.ONE': 'CRT "one"\n',
    'PROGRAM.TWO': 'OPENSEQ "x" TO F ELSE CRT "none"\n',
    REJECTED: 'CRT (\n',
  };
  for (const [name, source] of Object.entries(sources)) writeFileSync(path.join(tmp, name), source);
  const command = [process.execPath, path.join(ROOT, 'tools/check_corpus.ts'), tmp];
  const alone = await runOrThrow([...command, '--c-batch', '1']);
  const batched = await runOrThrow([...command, '--c-batch', '4']);
  const defaulted = await runOrThrow(command);
  expect(batched.stdoutText).toBe(alone.stdoutText);
  expect(alone.stdoutText).toBe(defaulted.stdoutText);
  expect(defaulted.stderrText).toBe(alone.stderrText);
  const counts = JSON.parse(alone.stdoutText).counts;
  expect(counts).toEqual({ translated: 6, rejected: 1 });
  expect(batched.stderrText).toBe(
    alone.stderrText +
      'C batches: 3 cc runs for 6 units; 4 passed in a batch, ' +
      '2 not batchable, 0 batches rejected.\n',
  );
});
