// R19's unit tests (*.tut): the UTF framework jbcc links them with, its
// stubs, and how tools/run_tuts.ts finds targets, wraps components and
// batches tests. The pytest twin is tests/test_corpus.py.
import { setDefaultTimeout, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { setHost } from '../src/core.ts';
import type { ComponentMember } from '../src/compiler/index.ts';
import { compileProgram, type CompileUnitOptions } from '../src/linker.ts';
import { nodeHost } from '../src/node-host.ts';
import { propertyBindings, readComponentMembers, readComponentMethods } from '../tools/t24_components.ts';
import { ROOT, jbcc, latin1, nativeCompiler, run, runOrThrow, temporaryDirectory, type Run } from './support.ts';

// Clang compiles take longer than Bun's 5 s default when every core is busy.
setDefaultTimeout(60_000);

setHost(nodeHost);

const programs = (...parts: string[]): string => path.join(ROOT, 'tests/programs', ...parts);

/** Make a SQLite catalog database from an SQL script. */
function makeCatalog(catalog: string, script: string): void {
  const db = new Database(catalog, { create: true });
  db.exec(script);
  db.close();
}

// ------------------------------------------------------------ UTF tests

test.concurrent('testcase units translate', async () => {
  // A T24 unit test (*.tut, TUT.md) translates: TESTCASE names the
  // program, UTF calls take scalars by reference, expressions by value and
  // whole matrices. Built alone, the test fails at runTest: its target
  // isn't linked.
  const c = nativeCompiler();
  const source = programs('testcase/sample.tut');
  const generated = await jbcc([source, '-o', c.cFile]);
  expect(generated.status, generated.stderrText).toBe(0);
  const text = readFileSync(c.cFile, 'utf8');
  expect(text).toContain('#define JBC_UTF 1');
  expect(text).toContain('jbc_utf("addParam", 1, (jbc_utf_argument[]){{&');
  expect(text.split('jbc_utf("addParam", 1, (jbc_utf_argument[]){{NULL, (jbc_matrix)').length - 1).toBe(2);
  const result = await c.compileAndRun(source);
  expect(result.status).toBe(3);
  expect(latin1(result.stderr)).toContain("target 'SAMPLE.ROUTINE' is not a routine of the program");
});

const TESTCASES = path.join(ROOT, 'tests/programs/testcase');

test.concurrent('UTF runs a subroutine target', async () => {
  // UTF.runTest calls the target with the parameters by reference; the
  // test asserts on them afterwards. reset clears the parameters, and the
  // first failing check is the verdict (exit status 3).
  const c = nativeCompiler();
  const result = await c.compileAndRun([path.join(TESTCASES, 'split.tut'), path.join(TESTCASES, 'SAMPLE.SPLIT.b')]);
  expect(result.status).toBe(3);
  expect(
    latin1(result.stderr).endsWith('split.tut:23:5: UTF.assertEquals("1", "2"): deliberately wrong\n'),
    latin1(result.stderr),
  ).toBe(true);
  expect(latin1(result.stderr).startsWith('UTF: failed 1, first at ')).toBe(true);
});

test.concurrent('UTF runs a function target', async () => {
  // runTest returns a FUNCTION target's result; setParam replaces a
  // parameter; the other checks hold.
  const c = nativeCompiler();
  const result = await c.compileAndRun([path.join(TESTCASES, 'twice.tut'), path.join(TESTCASES, 'SAMPLE.TWICE.b')]);
  expect([result.status, latin1(result.stderr)]).toEqual([0, 'UTF: passed 6 checks in 2 runs\n']);
});

/** A record as the Map compileProgram's options take. */
function toMap(value: Record<string, string> | undefined): Map<string, string> | undefined {
  return value === undefined ? undefined : new Map(Object.entries(value));
}

/** Build a unit test with compile_program's options, as
 * tools/run_tuts.ts links one, and run it. */
async function utfBuild(
  c: ReturnType<typeof nativeCompiler>,
  sources: readonly string[],
  options: {
    utfAliases?: Record<string, string>;
    utfRoutines?: Record<string, string>;
    utfTables?: Record<string, string>;
    stubMissing?: boolean;
    unitOptions?: { stubCFunctions?: boolean; componentMembers?: Record<string, ComponentMember> };
  } = {},
): Promise<Run & { warnings: string }> {
  const unitOptions: CompileUnitOptions | undefined = options.unitOptions
    ? {
        ...(options.unitOptions.stubCFunctions !== undefined
          ? { stubCFunctions: options.unitOptions.stubCFunctions }
          : {}),
        ...(options.unitOptions.componentMembers
          ? { componentMembers: new Map(Object.entries(options.unitOptions.componentMembers)) }
          : {}),
      }
    : undefined;
  // The compiler's warnings are captured, not printed among the test
  // results. Compiling is synchronous, so no other test runs meanwhile.
  let warnings = '';
  setHost({ ...nodeHost, writeStderr: (text: string) => void (warnings += text) });
  let source: string;
  try {
    [source] = compileProgram(
      sources.map((s) => path.join(TESTCASES, s)),
      [],
      [],
      [],
      [],
      {
        stubMissing: options.stubMissing,
        utfAliases: toMap(options.utfAliases),
        utfRoutines: toMap(options.utfRoutines),
        utfTables: toMap(options.utfTables),
        unitOptions: unitOptions,
      },
    );
  } finally {
    setHost(nodeHost);
  }
  writeFileSync(c.cFile, source);
  const program = path.join(c.directory, 'utf-test');
  await runOrThrow(['cc', '-std=c99', '-Wall', '-Wextra', '-Werror', '-pedantic', c.cFile, '-o', program]);
  return { ...(await run([program])), warnings };
}

function expectUtf(result: Run, code: number, stderr: string): void {
  expect([result.status, latin1(result.stderr)]).toEqual([code, stderr]);
}

test.concurrent('UTF target aliases and missing parameters', async () => {
  // An alias names a routine, as an R19 component method does; missing
  // trailing parameters are empty, and setParam pads before its position.
  const result = await utfBuild(nativeCompiler(), ['padded.tut', 'SAMPLE.SPLIT.b'], {
    utfAliases: { 'Sample.Split': 'SAMPLE.SPLIT' },
  });
  expectUtf(result, 0, 'UTF: passed 2 checks in 1 runs\n');
});

test.concurrent('UTF stubs answer the targets calls', async () => {
  // With stub_missing, each routine the program doesn't define answers
  // from the test's stubs: expected arguments (a value, any() or a
  // matcher), returned values or same(), a FUNCTION's result, a COMMON
  // change, setRepeatable and invocation counts. Stub names match calls
  // whatever their case; reset clears the stubs. Of the matching stubs the
  // most specific answers, and of equally specific ones the newest.
  const result = await utfBuild(nativeCompiler(), ['stubbed.tut', 'SAMPLE.LOOKUP.b'], { stubMissing: true });
  expectUtf(result, 0, 'UTF: passed 7 checks in 2 runs\n');
});

test.concurrent('UTF call that no stub matches fails', async () => {
  const result = await utfBuild(nativeCompiler(), ['unmatched.tut', 'SAMPLE.LOOKUP.b'], { stubMissing: true });
  expect(result.status).toBe(3);
  expect(
    latin1(result.stderr).endsWith(
      'UTF: failed 2, first at the target called SAMPLE.FETCH("KX", ""), ' + 'which no stub matches\n',
    ),
    latin1(result.stderr),
  ).toBe(true);
});

test.concurrent('UTF stubs chained by property conditions', async () => {
  // addStubPropertyCondition makes a stub answer only while a property
  // has a value, read with its get accessor, and addStubPropertyChange sets
  // the next; addStubWriteDone writes a record when the stub answers, and
  // startsWith matches an argument's start. setEASYQAMode has no effect.
  const result = await utfBuild(
    nativeCompiler(),
    ['chained.tut', 'SAMPLE.STEPS.b', 'SAMPLE.STATE.b', 'SAMPLE.STATE.SET.b'],
    { stubMissing: true },
  );
  expectUtf(result, 0, 'UTF: passed 2 checks in 1 runs\n');
});

test.concurrent('UTF recorded stubs dates and stopping', async () => {
  // setDate and setTime fix DATE() and TIME(); addEasyQAStub builds a stub from in and out
  // matrices; addStubCommonCondition checks a COMMON variable; a stub
  // marked setStopping ends the target's run, and runTest returns.
  const result = await utfBuild(nativeCompiler(), ['recorded.tut', 'SAMPLE.RECORDED.b'], { stubMissing: true });
  expectUtf(result, 0, 'UTF: passed 8 checks in 1 runs\n');
});

test.concurrent('UTF stub named after the implementing routine', async () => {
  // utf_routines maps a component method, as calls name it, to the
  // routine implementing it: a stub of either name answers.
  const result = await utfBuild(nativeCompiler(), ['routine-stub.tut', 'SAMPLE.VIA.b'], {
    stubMissing: true,
    utfRoutines: { 'sample.access.fetch': 'SAMPLE.FETCH.ROUTINE' },
  });
  expectUtf(result, 0, 'UTF: passed 3 checks in 1 runs\n');
});

test.concurrent('UTF stubs C functions', async () => {
  // With stub_c_functions, a DEFC function the runtime lacks, such as
  // T24's Logger, answers from the stubs.
  const result = await utfBuild(nativeCompiler(), ['cfunction.tut', 'SAMPLE.LOG.b'], {
    stubMissing: true,
    unitOptions: { stubCFunctions: true },
  });
  expectUtf(result, 0, 'UTF: passed 2 checks in 1 runs\n');
});

test.concurrent('UTF stubs take matrix arguments', async () => {
  // A stub compares a MAT argument by its elements joined with field
  // marks and fills the matrix from its value.
  const result = await utfBuild(nativeCompiler(), ['matstub.tut', 'SAMPLE.PARAMS.b'], { stubMissing: true });
  expectUtf(result, 0, 'UTF: passed 2 checks in 1 runs\n');
});

test.concurrent('UTF scalar for matrix parameter', async () => {
  // A scalar for the target's MAT parameter is a matrix of its fields
  // and takes the matrix back; a used-up stub's call does nothing.
  const result = await utfBuild(nativeCompiler(), ['matparam.tut', 'SAMPLE.MATPARAM.b'], { stubMissing: true });
  expectUtf(result, 0, 'UTF: passed 3 checks in 1 runs\n');
});

test.concurrent('UTF matrix parameter dimensioned after add param', async () => {
  // A matrix given to addParam and dimensioned afterwards is the matrix
  // the target gets (TUT.md).
  const result = await utfBuild(nativeCompiler(), ['redim.tut', 'SAMPLE.REDIM.b'], { stubMissing: true });
  expectUtf(result, 0, 'UTF: passed 2 checks in 1 runs\n');
});

test.concurrent('UTF native components', async () => {
  // TF.List and TF.ErrorHandling answer from the runtime when the test
  // doesn't stub them.
  const members: Record<string, ComponentMember> = {};
  for (const [name, kind] of [
    ['add', 'subroutine'],
    ['insert', 'subroutine'],
    ['set', 'subroutine'],
    ['remove', 'function'],
    ['get', 'function'],
    ['size', 'function'],
  ] as const) {
    members[`tf.list.${name}`] = ['public', kind, null, 'tf.list'];
  }
  for (const [name, kind] of [
    ['setexception', 'subroutine'],
    ['consumeexception', 'function'],
  ] as const) {
    members[`tf.errorhandling.${name}`] = ['public', kind, null, 'tf.errorhandling'];
  }
  const result = await utfBuild(nativeCompiler(), ['native.tut', 'SAMPLE.NATIVE.b'], {
    stubMissing: true,
    unitOptions: { componentMembers: members, stubCFunctions: true },
  });
  expectUtf(result, 0, 'UTF: passed 5 checks in 1 runs\n');
  const stubbed = (file: string, at: string, member: string): string =>
    `${path.join(TESTCASES, file)}:${at}: warning: component member '${member}' is stubbed for testing\n`;
  expect(result.warnings).toBe(
    [
      stubbed('native.tut', '8:5', 'TF.List.add'),
      stubbed('native.tut', '9:5', 'TF.List.add'),
      stubbed('native.tut', '10:5', 'TF.List.insert'),
      stubbed('native.tut', '11:5', 'TF.List.insert'),
      stubbed('native.tut', '12:15', 'TF.List.remove'),
      stubbed('native.tut', '13:5', 'TF.List.set'),
      stubbed('native.tut', '15:22', 'TF.List.get'),
      stubbed('native.tut', '16:22', 'TF.List.size'),
      stubbed('native.tut', '17:5', 'TF.ErrorHandling.setException'),
      stubbed('native.tut', '21:22', 'TF.ErrorHandling.consumeException'),
      stubbed('SAMPLE.NATIVE.b', '4:17', 'TF.ErrorHandling.consumeException'),
    ].join(''),
  );
});

test.concurrent('UTF MATREAD and opened file stubs', async () => {
  // F.MATREAD answers from the records, and a stub expecting 'F.SAMPLE'
  // matches the variable OPF opened.
  const result = await utfBuild(nativeCompiler(), ['matread.tut', 'SAMPLE.MATREAD.b'], { stubMissing: true });
  expectUtf(result, 0, 'UTF: passed 2 checks in 1 runs\n');
});

test.concurrent('UTF reads and CLOSESEQ of files never opened', async () => {
  // In a unit test, READ, READU and MATREAD of a file the target never
  // opened take ELSE, and CLOSESEQ of one, or of a file OPENSEQ did not
  // find, does nothing (TUT.md).
  const result = await utfBuild(nativeCompiler(), ['unopened.tut', 'SAMPLE.UNOPENED.b'], { stubMissing: true });
  expectUtf(result, 0, 'UTF: passed 1 checks in 1 runs\n');
});

test.concurrent('UTF stubbed reads and empty record parameters', async () => {
  // A stubbed read without a value of its own answers from the records;
  // a stub's '' takes a record when no stub matches exactly.
  const result = await utfBuild(nativeCompiler(), ['stubread.tut', 'SAMPLE.STUBREAD.b'], { stubMissing: true });
  expectUtf(result, 0, 'UTF: passed 2 checks in 1 runs\n');
});

test.concurrent('UTF cache changes and file pointers', async () => {
  // addStubCacheChange fills CACHE.READ's records, setFilePointer hands
  // the target an open file, endsWith matches a suffix.
  const result = await utfBuild(nativeCompiler(), ['cached.tut', 'SAMPLE.CACHED.b'], { stubMissing: true });
  expectUtf(result, 0, 'UTF: passed 2 checks in 1 runs\n');
});

test.concurrent('UTF records answer data access', async () => {
  // setRecord seeds records that unstubbed F.READ, CACHE.READ and
  // component table reads return; F.WRITE stores one that getRecord reads
  // back. They are in-memory files, so the target's READ, OPEN and WRITE
  // statements see them too. F.SAMPLE and FBNK.SAMPLE name the same
  // file.
  const result = await utfBuild(nativeCompiler(), ['records.tut', 'SAMPLE.LOAD.b'], {
    stubMissing: true,
    utfTables: { 'sample.records.sample': 'SAMPLE' },
  });
  expectUtf(result, 0, 'UTF: passed 9 checks in 1 runs\n');
});

test.concurrent('run tuts synthesizes property accessors', async () => {
  // A component property bound to an insert's variable gets get, set
  // and clear accessors, with indices for a matrix.
  const runTuts = await import('../tools/run_tuts.ts');
  const component =
    'public property readwrite Today : string {\n    jBC: I_SAMPLE ->TODAY\n}\n' +
    'public property readonly Rows : string {\njBC: I_SAMPLE ->ROWS()\n}\n';
  const bindings = Object.fromEntries(propertyBindings(component));
  expect(bindings).toEqual({
    getToday: ['get', 'I_SAMPLE', 'TODAY', 0],
    setToday: ['set', 'I_SAMPLE', 'TODAY', 0],
    clearToday: ['clear', 'I_SAMPLE', 'TODAY', 0],
    getRows: ['get', 'I_SAMPLE', 'ROWS', 1],
    getDynArrayFromRows: ['getDynArrayFrom', 'I_SAMPLE', 'ROWS', 1],
  });
  expect(runTuts.accessorSource('x.settoday', bindings.setToday!)).toBe(
    'SUBROUTINE x.settoday(VALUE)\n$INSERT I_COMMON\n$INSERT I_EQUATE\n$INSERT I_SAMPLE\n' +
      'TODAY = VALUE\nRETURN\nEND\n',
  );
  expect(runTuts.accessorSource('x.getrows', bindings.getRows!)).toBe(
    'FUNCTION x.getrows(I1)\n$INSERT I_COMMON\n$INSERT I_EQUATE\n$INSERT I_SAMPLE\n' + 'RETURN ROWS(I1)\nEND\n',
  );
});

test.concurrent('UTF without its target', async () => {
  // A target that isn't linked fails the test at runTest.
  const result = await nativeCompiler().compileAndRun(path.join(TESTCASES, 'twice.tut'));
  expect(result.status).toBe(3);
  expect(latin1(result.stderr)).toContain("target 'SAMPLE.TWICE' is not a routine of the program");
});

test.concurrent('run tuts finds the target', async () => {
  // tools/run_tuts.ts takes the target from a literal, or from a
  // variable assigned one literal, with CRLF line ends.
  const runTuts = await import('../tools/run_tuts.ts');
  expect(runTuts.testTarget('UTF.setTarget("A.B")\r\n')).toBe('A.B');
  expect(runTuts.testTarget('N = "X.Y"\r\n  UTF.setTarget(N)\r\n')).toBe('X.Y');
  expect(runTuts.testTarget('N = "X"\nN = "Y"\nUTF.setTarget(N)\n')).toBeNull();
});

test.concurrent('long string literals split for C99', async () => {
  // A literal longer than C99's 4,095-byte limit is joined from pieces.
  const c = nativeCompiler();
  const source = path.join(c.directory, 'long.b');
  writeFileSync(source, "X = '" + 'ab'.repeat(3000) + "'\nCRT LEN(X), X[5999, 2]\n");
  const result = await c.compileAndRun(source);
  expect([result.status, latin1(result.stdout)], result.stderrText).toEqual([0, '6000\tab\n']);
});

test.concurrent('component readers take domains module methods and text constants', async () => {
  // Domain class fields are their positions, `module method` routines
  // come from the definitions, and a bare constant value is text.
  const tmp = temporaryDirectory();
  const root = path.join(tmp, 'sample-r19');
  mkdirSync(path.join(root, 'Shop'), { recursive: true });
  writeFileSync(
    path.join(root, 'Shop/Shop.Orders.component'),
    'component Shop.Orders\n' +
      'public constant AllIds(ORD$ALL.IDS) = ALL.IDS\n' +
      'module constant Line.total(Line.total) = 3\n' +
      'module constant Line.count = 4\n' +
      'public method place(IN iRequest OrderDomain:Request [0..1])\n' +
      '{\n    jBC: ORDER.PLACE\n}\n' +
      'module method check (\n    INOUT iOrder string\n)\n \n{\n' +
      '          jBC: OrdersService.check\n}\n' +
      'public method hook(IN iOrder string)\n{\n    jBC: variable\n}\n',
  );
  writeFileSync(
    path.join(root, 'Shop/OrderDomain.domain'),
    'Domain OrderDomain\nClasses {\n' +
      '    Request\n    {\n        customer : mml:string\n\n' +
      '        currency : mml:string\n' +
      '        lines -> byValue OrderDomain:Line *\n    }\n}\n',
  );
  const catalog = path.join(tmp, 'catalog.sqlite');
  makeCatalog(
    catalog,
    'CREATE TABLE file_path (extract TEXT, rel TEXT, kind TEXT, component_name TEXT);' +
      'INSERT INTO file_path VALUES' +
      " ('sample-r19', 'Shop/Shop.Orders.component', 'component', 'Shop.Orders')," +
      " ('sample-r19', 'Shop/OrderDomain.domain', 'domain', NULL);",
  );
  const members = readComponentMembers(catalog, root);
  expect(members.get('shop.orders.allids')).toEqual(['public', 'constant', 'ALL.IDS', 'shop.orders']);
  expect(members.get('shop.orders.line.total')).toEqual(['module', 'constant', '3', 'shop.orders']);
  expect(members.get('shop.orders.line.count')).toEqual(['module', 'constant', '4', 'shop.orders']);
  expect(['customer', 'currency', 'lines'].map((field) => members.get(`shop.orders.request.${field}`)![2])).toEqual([
    '1',
    '2',
    '3',
  ]);
  expect(Object.fromEntries(readComponentMethods(catalog, root))).toEqual({
    'Shop.Orders.place': 'ORDER.PLACE',
    'Shop.Orders.check': 'OrdersService.check',
  });
});

test.concurrent('run tuts wraps component methods around their routines', async () => {
  // A component method the test does not stub runs the routine its
  // definition names, through a generated wrapper.
  const runTuts = await import('../tools/run_tuts.ts');
  const c = nativeCompiler();
  const work = c.directory;
  writeFileSync(
    path.join(work, 'Shop.Orders.place.b'),
    runTuts.methodWrapper('Shop.Orders.place', 'ORDER.PLACE', [false, true], false),
  );
  writeFileSync(
    path.join(work, 'Shop.Orders.total.b'),
    runTuts.methodWrapper('Shop.Orders.total', 'ORDER.TOTAL', [false, false], true),
  );
  writeFileSync(
    path.join(work, 'ORDER.PLACE.b'),
    'SUBROUTINE ORDER.PLACE(ID, MAT LINES)\nLINES(1) = ID\nRETURN\nEND\n',
  );
  writeFileSync(path.join(work, 'ORDER.TOTAL.b'), 'FUNCTION ORDER.TOTAL(N, M)\nRETURN N * M\nEND\n');
  writeFileSync(
    path.join(work, 'main.b'),
    'DIM L(2)\nCALL Shop.Orders.place("A1", MAT L)\n' +
      'DEFFUN Shop.Orders.total()\nCRT L(1) : " " : Shop.Orders.total(21, 2)\n',
  );
  const result = await c.compileAndRun([
    path.join(work, 'main.b'),
    path.join(work, 'Shop.Orders.place.b'),
    path.join(work, 'Shop.Orders.total.b'),
    path.join(work, 'ORDER.PLACE.b'),
    path.join(work, 'ORDER.TOTAL.b'),
  ]);
  expect([result.status, latin1(result.stdout)]).toEqual([0, 'A1 42\n']);
});

test.concurrent('run tuts batches tests by module', async () => {
  // A worker gets tests of one module directory at a time, the largest
  // batches first, so that the routines they link stay in its cache.
  const runTuts = await import('../tools/run_tuts.ts');
  const tests = [...Array.from({ length: 5 }, (_, i) => `AA/AA_X/Test/t${i}.tut`), 'EB/EB_Y/Test/u.tut'];
  expect(runTuts.batches(tests, 2)).toEqual([tests.slice(0, 2), tests.slice(2, 4), [tests[4]!], [tests[5]!]]);
});
