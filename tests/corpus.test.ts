// A port of tests/test_corpus.py: the corpus checker (tools/check_corpus.ts),
// API coverage (tools/api_coverage.ts), the R19 component readers
// (tools/t24_components.ts), missing backends, UTF unit tests and the
// runtime object.
import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { dlopen } from 'bun:ffi';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { setHost } from '../src/core.ts';
import type { ComponentMember } from '../src/compiler/index.ts';
import { compileProgram, type CompileUnitOptions } from '../src/linker.ts';
import { nodeHost } from '../src/node-host.ts';
import * as runtime_object from '../tools/runtime_object.ts';
import { propertyBindings, readComponentMembers, readComponentMethods } from '../tools/t24_components.ts';
import {
  CLI,
  ROOT,
  runOrThrow,
  nativeCompiler,
  expectedBytes,
  expectedText,
  jbcc,
  run,
  temporaryDirectory,
  type Run,
} from './support.ts';

setHost(nodeHost);

/** text's lines, without their line ends. */
function lines(text: string): string[] {
  return text.split('\n').slice(0, text.endsWith('\n') ? -1 : undefined);
}

const CHECK_CORPUS = [process.execPath, path.join(ROOT, 'tools/check_corpus.ts')];

const latin1 = (data: Buffer | Uint8Array): string => Buffer.from(data).toString('latin1');

/** assert (returncode, stdout, stderr) == (code, stdout, stderr) for bytes. */
function expectRun(result: Run, code: number, stdout: Buffer | string, stderr: Buffer | string): void {
  expect([result.status, latin1(result.stdout), latin1(result.stderr)]).toEqual([
    code,
    latin1(Buffer.from(stdout)),
    latin1(Buffer.from(stderr)),
  ]);
}

/** subprocess.check_output(command, text=True) */
async function check_output(command: readonly string[]): Promise<string> {
  return (await runOrThrow(command)).stdoutText;
}

/** json.loads(subprocess.check_output(command, text=True)) */
// any: a JSON report
async function report_of(command: readonly string[]): Promise<any> {
  return JSON.parse(await check_output(command));
}

/** sqlite3.connect(catalog).executescript(fixture/catalog.sql) */
function make_catalog(catalog: string, script: string): void {
  const db = new Database(catalog, { create: true });
  db.exec(script);
  db.close();
}

const programs = (...parts: string[]): string => path.join(ROOT, 'tests/programs', ...parts);

// ------------------------------------------------------- missing backends

test.concurrent('test_jbasecoredump_requires_an_application_snapshot_backend', async () => {
  const c = nativeCompiler();
  let source = programs('jbasecoredump-missing-backend.b');
  const result = await c.compileAndRun(source, { cwd: c.directory });
  expectRun(
    result,
    1,
    expectedBytes('jbasecoredump-requires-an-application-snapshot-backend.stdout'),
    expectedText('jbasecoredump-requires-an-application-snapshot-backend.stderr', { source }),
  );
  expect(readdirSync(c.directory).filter((name) => name.startsWith('JBASECOREDUMP'))).toEqual([]);

  for (const fixture_name of ['snapshot_1.b', 'snapshot_2.b']) {
    source = programs('jbasecoredump-requires-an-application-snapshot-backend', fixture_name);
    const translated = await jbcc([source, '-o', c.cFile]);
    expect(translated.status).not.toBe(0);
    expect(translated.stderrText).toContain(
      expectedText('jbasecoredump-requires-an-application-snapshot-backend_2.stderr', { source }),
    );
  }
});

test.concurrent('test_validate_product_license_requires_a_backend_when_reached', async () => {
  const c = nativeCompiler();
  const source = programs('validate-product-license-requires-a-backend-when-reached', 'license.b');
  const result = await c.compileAndRun(source);
  expectRun(
    result,
    1,
    expectedBytes('validate-product-license-requires-a-backend-when-reached.stdout'),
    expectedText('validate-product-license-requires-a-backend-when-reached.stderr', { source }),
  );
});

test.concurrent('test_itype_requires_backend_only_when_evaluation_is_reached', async () => {
  const c = nativeCompiler();
  const source = programs('itype-missing-backend.b');
  const result = await c.compileAndRun(source);
  expectRun(
    result,
    1,
    expectedBytes('itype-requires-backend-only-when-evaluation-is-reached.stdout'),
    expectedText('itype-requires-backend-only-when-evaluation-is-reached.stderr', { source }),
  );
});

test.concurrent('test_dyntoxmlext_requires_a_backend_when_reached', async () => {
  const c = nativeCompiler();
  const source = programs('xml-transforms-require-a-backend-when-reached/xml_7.b');
  const result = await c.compileAndRun(source);
  expectRun(
    result,
    1,
    expectedBytes('xml-transforms-require-a-backend-when-reached.stdout'),
    expectedText('xml-transforms-require-a-backend-when-reached.stderr', { source, value_2: 'DYNTOXMLEXT' }),
  );
});

/** ctypes.util.find_library('xml2') and find_library('xslt'): the
 * libraries load, under any of the names the runtime tries (jbc.c):
 * libxml2.so.16 from libxml2 2.14 on Linux, .so.2 before. */
function _xml_libraries(): boolean {
  const candidates: [string[], string][] =
    process.platform === 'darwin'
      ? [
          [['libxml2.dylib', 'libxml2.2.dylib'], 'xmlInitParser'],
          [['libxslt.dylib', 'libxslt.1.dylib'], 'xsltInit'],
        ]
      : [
          [['libxml2.so.2', 'libxml2.so.16'], 'xmlInitParser'],
          [['libxslt.so.1'], 'xsltInit'],
        ];
  return candidates.every(([libraries, symbol]) =>
    libraries.some((library) => {
      try {
        dlopen(library, { [symbol]: { args: [], returns: 'void' } }).close();
        return true;
      } catch {
        return false;
      }
    }),
  );
}

const XML_LIBRARIES = _xml_libraries();

for (const [fixture_name, output, id] of [
  // XMLTOXML needs a stylesheet, and XMLTODYN an XML declaration
  // (tests/tafc/xml-transforms.b).
  ['xml_1.b', '-1', 'xml-1'],
  ['xml_2.b', '-1', 'xml-2'],
  ['xml_3.b', 'Invalid XML document', 'xml-3'],
  ['xml_4.b', '0', 'xml-4'],
  ['xml_5.b', '0', 'xml-5'],
  [
    'xml_6.b',
    '<?xml version="1.0" encoding ="ASCII"?><array>' +
      '<data attribute="1" value="1" subvalue="1">a</data>' +
      '<data attribute="2" value="1" subvalue="1">b</data></array>',
    'xml-6',
  ],
] as const) {
  // libxml2 and libxslt load when a transform is reached; a skipped one
  // leaves its status unassigned.
  test.concurrent.skipIf(!XML_LIBRARIES)(`test_xml_transforms_without_a_stylesheet[${id}]`, async () => {
    const c = nativeCompiler();
    const source = programs('xml-transforms-require-a-backend-when-reached', fixture_name);
    const result = await c.compileAndRun(source);
    expectRun(result, 0, '0\n' + output + '\n', '');
  });
}

for (const name of ['DATELOCALETOGREGORIAN', 'DATEGREGORIANTOLOCALE']) {
  test.concurrent(`test_calendar_conversions_require_a_backend_when_reached[${name}]`, async () => {
    const c = nativeCompiler();
    const source = programs('calendar-conversions-require-a-backend-when-reached', `${name.toLowerCase()}.b`);
    const result = await c.compileAndRun(source);
    expectRun(
      result,
      1,
      expectedBytes('calendar-conversions-require-a-backend-when-reached.stdout'),
      expectedText('calendar-conversions-require-a-backend-when-reached.stderr', { source, value_2: name }),
    );
  });
}

for (const [fixture_name, name, id] of [
  ['readxml.b', 'READXML', 'readxml'],
  ['readxmlu.b', 'READXMLU', 'readxmlu'],
] as const) {
  test.concurrent(`test_readxml_requires_a_backend_when_reached[${id}]`, async () => {
    const c = nativeCompiler();
    const source = programs('readxml-requires-a-backend-when-reached', fixture_name);
    const result = await c.compileAndRun(source);
    expectRun(
      result,
      1,
      expectedBytes('readxml-requires-a-backend-when-reached.stdout'),
      expectedText('readxml-requires-a-backend-when-reached.stderr', { source, value_2: name }),
    );
  });
}

for (const [case_number, call, marker, message_fixture, id] of [
  [1, "XMLTODYN('<array/>')", ')', 'xml-transform-argument-diagnostics.stderr', 'xmltodyn-array'],
  [2, "XMLTOXML('<doc/>', '', 0)", '0', 'xml-transform-argument-diagnostics_2.stderr', 'xmltoxml-doc-0'],
  [
    3,
    "XMLTODYN('<array/>', '', Code<1>)",
    '<1>',
    'xml-transform-argument-diagnostics_3.stderr',
    'xmltodyn-array-code-1',
  ],
  [
    4,
    "XMLTOXML('<doc/>', '', Code, Extra)",
    ', Extra',
    'xml-transform-argument-diagnostics_3.stderr',
    'xmltoxml-doc-code-extra',
  ],
  [5, "DYNTOXML('a', '', 0)", '0', 'xml-transform-argument-diagnostics_2.stderr', 'dyntoxml-a-0'],
] as const) {
  test.concurrent(`test_xml_transform_argument_diagnostics[${id}]`, async () => {
    const c = nativeCompiler();
    const message = expectedText(message_fixture);
    const statement = `CRT ${call}`;
    const source = programs('xml-transform-argument-diagnostics', `xml_${case_number}.b`);
    const result = await jbcc([source, '-o', c.cFile]);
    expect(result.status).not.toBe(0);
    expect(result.stderrText).toContain(
      expectedText('xml-transform-argument-diagnostics_4.stderr', {
        source,
        value_2: statement.lastIndexOf(marker) + 1,
        message,
      }),
    );
  });
}

for (const [fixture_name, id] of [
  ['indices_1.b', 'indices-1'],
  ['indices_2.b', 'indices-2'],
] as const) {
  test.concurrent(`test_indices_requires_backend_only_when_a_query_is_reached[${id}]`, async () => {
    const c = nativeCompiler();
    const source = programs('indices-requires-backend-only-when-a-query-is-reached', fixture_name);
    const result = await c.compileAndRun(source, { options: ['--memory-file', 'BOOKS'] });
    expect(result.status).toBe(1);
    expect(latin1(result.stdout)).toBe(
      latin1(expectedBytes('indices-requires-backend-only-when-a-query-is-reached.stdout')),
    );
    expect(latin1(result.stderr)).toBe(
      latin1(Buffer.from(expectedText('indices-requires-backend-only-when-a-query-is-reached.stderr', { source }))),
    );
  });
}

test.concurrent('test_indices_requires_a_file_variable', async () => {
  const c = nativeCompiler();
  const source = programs('indices-requires-variable.b');
  const result = await jbcc([source, '-o', c.cFile]);
  expect(result.status).toBe(1);
  expect(result.stderrText).toBe(expectedText('indices-requires-a-file-variable.stderr', { source }));
});

test.concurrent('test_debug_reports_location_only_when_reached', async () => {
  const c = nativeCompiler();
  const source = programs('debug-missing-backend.b');
  const result = await c.compileAndRun(source);
  expect(result.status).not.toBe(0);
  expect(latin1(result.stdout)).toBe(latin1(expectedBytes('debug-reports-location-only-when-reached.stdout')));
  expect(latin1(result.stderr)).toBe(
    latin1(Buffer.from(expectedText('debug-reports-location-only-when-reached.stderr', { source }))),
  );
});

test.concurrent('test_callj_reports_missing_backend_only_when_reached', async () => {
  const c = nativeCompiler();
  const source = programs('callj-missing-backend.b');
  const result = await c.compileAndRun(source);
  expect(result.status, result.stderrText).toBe(1);
  expect(latin1(result.stdout)).toBe(latin1(expectedBytes('callj-reports-missing-backend-only-when-reached.stdout')));
  expect(latin1(result.stderr)).toBe(
    latin1(Buffer.from(expectedText('callj-reports-missing-backend-only-when-reached.stderr', { source }))),
  );
});

test.concurrent('test_callj_requires_setting', async () => {
  const c = nativeCompiler();
  const source = programs('callj-missing-setting.b');
  const result = await jbcc([source, '-o', c.cFile]);
  expect(result.status).toBe(1);
  expect(result.stderrText).toBe(expectedText('callj-requires-setting.stderr', { source }));
});

for (const [case_number, keyword, id] of [
  [1, 'TRANSTART', 'transtart-1'],
  [2, 'TRANSTART', 'transtart-2'],
  [3, 'TRANSTART', 'transtart-3'],
  [4, 'TRANSEND', 'transend'],
  [5, 'TRANSABORT', 'transabort'],
] as const) {
  test.concurrent(`test_transactions_report_missing_backend_at_the_call[${id}]`, async () => {
    const c = nativeCompiler();
    const source = programs('transactions-report-missing-backend-at-the-call', `transactions_${case_number}.b`);
    const result = await c.compileAndRun(source);
    expect(result.status, result.stderrText).toBe(1);
    expect(latin1(result.stdout)).toBe(latin1(expectedBytes('transactions-report-missing-backend-at-the-call.stdout')));
    expect(latin1(result.stderr)).toBe(
      latin1(Buffer.from(expectedText('transactions-report-missing-backend-at-the-call.stderr', { source, keyword }))),
    );
  });
}

test.concurrent('test_transactions_require_a_conditional_arm', async () => {
  const c = nativeCompiler();
  const source = programs('transtart-missing-arm.b');
  const result = await jbcc([source, '-o', c.cFile]);
  expect(result.status).toBe(1);
  expect(result.stderrText).toBe(expectedText('transactions-require-a-conditional-arm.stderr', { source }));
});

test.concurrent('test_transaction_dialect_reports_missing_backend', async () => {
  const c = nativeCompiler();
  const source = programs('transaction-dialect.b');
  const binary = path.join(c.directory, 'transactions');
  await runOrThrow([...CLI, '--exe', source, '-o', binary]);
  let result = await run([binary, 'skip'], { timeout: 5 });
  expectRun(result, 0, expectedBytes('transaction-dialect-reports-missing-backend.stdout'), '');
  for (const [operation, line] of [
    ['start', 4],
    ['commit', 6],
    ['abort', 8],
  ] as const) {
    result = await run([binary, operation], { timeout: 5 });
    const error = expectedText('transaction-dialect-reports-missing-backend.stderr', {
      source,
      line,
      value_3: operation.toUpperCase(),
    });
    expectRun(result, 1, '', error);
  }
});

test.concurrent('test_transaction_start_requires_a_conditional_arm', async () => {
  const c = nativeCompiler();
  const source = programs('transaction-start-missing-arm.b');
  const result = await jbcc([source, '-o', c.cFile]);
  expect([result.status, result.stderrText]).toEqual([
    1,
    expectedText('transaction-start-requires-a-conditional-arm.stderr', { source }),
  ]);
});

test.concurrent('test_defc_declarations_and_runtime_diagnostics', async () => {
  const c = nativeCompiler();
  for (const [fixture_name, diagnostic] of [
    ['foreign_1.b', Buffer.alloc(0)],
    ['foreign_2.b', expectedBytes('defc-declarations-and-runtime-diagnostics.stderr')],
    ['foreign_3.b', expectedBytes('defc-declarations-and-runtime-diagnostics_2.stderr')],
    ['foreign_4.b', expectedBytes('defc-declarations-and-runtime-diagnostics_3.stderr')],
  ] as const) {
    const source = programs('defc-declarations-and-runtime-diagnostics', fixture_name);
    const result = await c.compileAndRun(source);
    if (diagnostic.length) {
      expect([result.status, latin1(result.stdout)]).toEqual([1, '']);
      expect(latin1(result.stderr)).toBe(latin1(Buffer.concat([Buffer.from(source), diagnostic, Buffer.from('\n')])));
    } else {
      expectRun(result, 0, expectedBytes('defc-declarations-and-runtime-diagnostics.stdout'), '');
    }
  }
});

for (const [fixture_name, diagnostic_fixture, id] of [
  ['foreign_1.b', 'defc-rejects-invalid-types-and-argument-counts.stderr', 'foreign-1'],
  ['foreign_2.b', 'defc-rejects-invalid-types-and-argument-counts_2.stderr', 'foreign-2'],
  ['foreign_3.b', 'defc-rejects-invalid-types-and-argument-counts_3.stderr', 'foreign-3'],
] as const) {
  test.concurrent(`test_defc_rejects_invalid_types_and_argument_counts[${id}]`, async () => {
    const c = nativeCompiler();
    const diagnostic = expectedText(diagnostic_fixture);
    const source = programs('defc-rejects-invalid-types-and-argument-counts', fixture_name);
    const result = await jbcc([source, '-o', c.cFile]);
    expect(result.status).toBe(1);
    expect(result.stderrText).toBe(`${source}${diagnostic}\n`);
  });
}

// --------------------------------------------------------- the corpus check

test.concurrent('test_corpus_reports_deferred_reads_in_includes', async () => {
  const corpus = path.join(ROOT, 'tests/corpus/deferred-include-reads');
  const command = [...CHECK_CORPUS, corpus];
  const strict = await report_of(command);
  expect(strict.files['main.b']).toEqual({
    status: 'rejected',
    diagnostic: "I_EXAMPLE:2:5: unknown variable or unsupported function 'Missing'",
  });
  const deferred = await report_of([...command, '--defer-unassigned-reads']);
  expect(deferred.first_blockers).toEqual({});
  expect(deferred.files['main.b']).toEqual({
    status: 'translated',
    warnings: ["I_EXAMPLE:2:5: warning: read of 'Missing' before assignment is deferred to runtime"],
  });
});

test.concurrent('test_corpus_t24_fixes_apply_in_memory_to_known_files', async () => {
  const c = nativeCompiler();
  const cases: Record<string, [Buffer, [number, number, string, string][]]> = {
    'STEST.AZ.PD.DATES.CHK': [
      Buffer.from("EQUATE AZ.SLS.TYPE.I TO 2\r\nA = 'a':@FM:'b'\r\nB = A<.AZ.SLS.TYPE.I,1>\r\nCRT B\r\n"),
      [[3, 7, '.AZ.SLS.TYPE.I', 'AZ.SLS.TYPE.I']],
    ],
    'TK.VALIDATE.SYSGEN.FILES': [
      Buffer.from('* 1ST.RECORD = 1\n1ST.RECORD = 1\nIF 1ST.RECORD THEN CRT "1ST.RECORD"\n'),
      [
        [2, 1, '1ST.RECORD', 'FIRST.RECORD'],
        [3, 4, '1ST.RECORD', 'FIRST.RECORD'],
      ],
    ],
    'LIST.DATA': [Buffer.from('THE.ARGS = "F...":FM:"F..."\nCRT THE.ARGS\n'), [[1, 19, 'FM', '@FM']]],
  };
  for (const [name, [source]] of Object.entries(cases)) writeFileSync(path.join(c.directory, name), source);
  mkdirSync(path.join(c.directory, 'nested'));
  writeFileSync(path.join(c.directory, 'nested/LIST.DATA'), cases['LIST.DATA']![0]);

  const command = [...CHECK_CORPUS, c.directory];
  const strict = await report_of(command);
  const reports = (await report_of([...command, '--t24-source-fixes'])).files;
  for (const [name, [source, edits]] of Object.entries(cases)) {
    expect(strict.files[name].status).toBe('rejected');
    expect(reports[name]).toEqual({
      status: 'translated',
      source_fixes: edits.map(([line, column, before, after]) => ({ file: name, line, column, before, after })),
    });
    expect(readFileSync(path.join(c.directory, name)).equals(source)).toBe(true);
  }
  expect(reports['nested/LIST.DATA']).toEqual(strict.files['nested/LIST.DATA']);
});

/** {path: path.read_bytes() for path in directory.iterdir()} */
function contents(directory: string): Record<string, string> {
  return Object.fromEntries(
    readdirSync(directory).map((name) => [name, latin1(readFileSync(path.join(directory, name)))]),
  );
}

test.concurrent('test_r07_corpus_can_apply_source_fixes_and_report_include_stub', async () => {
  const fixture = path.join(ROOT, 'tests/corpus/r07');
  const root = path.join(fixture, '200707-R07');
  const bp = path.join(root, 'GLOBUS.BP');
  const original = contents(bp);
  const command = [...CHECK_CORPUS, root];
  const baseline = (await report_of(command)).files;
  const missing = 'GLOBUS.BP/LA.FIXTURE.b';
  const compare = 'GLOBUS.BP/COMPARE.DB.JBASE';
  const dates = 'GLOBUS.BP/STEST.AZ.PD.DATES.CHK';
  const rates = 'GLOBUS.BP/MG.EOD.REDEFINE.CONTRACT.RATES';
  const cdf = 'GLOBUS.BP/TU.LIB.STD.CDF';
  const inv = 'GLOBUS.BP/TU.LIB.STD.INV';
  expect(baseline[missing].diagnostic).toContain("include file 'I_F.LA.PARAMETER' not found");
  expect(baseline[dates].status).toBe('rejected');
  expect(baseline[rates]).toEqual({
    status: 'rejected',
    diagnostic: `${rates}:5:14: expected 1 subscripts for 'CR.REC'`,
  });
  expect(baseline[cdf].status).toBe('rejected');
  expect(baseline[inv].status).toBe('rejected');

  const options = ['--t24-source-fixes', '--stub-r07-la-parameter'];
  let report = (await report_of([...command, ...options])).files;
  expect(report[missing]).toEqual({ status: 'translated', include_stubs: ['I_F.LA.PARAMETER'] });
  expect(report[compare]).toEqual({
    status: 'translated',
    source_fixes: [{ file: compare, line: 1, column: 10, before: '/usr/jbc/include/JBC.h', after: 'JBC.h' }],
  });
  expect(report[dates]).toEqual({
    status: 'translated',
    source_fixes: [{ file: dates, line: 3, column: 16, before: '.AZ.SLS.TYPE.I', after: 'AZ.SLS.TYPE.I' }],
  });
  expect(report[rates]).toEqual({
    status: 'translated',
    source_fixes: [{ file: rates, line: 5, column: 34, before: ',1', after: '' }],
  });
  expect(report[cdf]).toEqual({
    status: 'translated',
    source_fixes: [
      { file: cdf, line: 1, column: 6, before: '-3.125e-002', after: '-0.03125' },
      { file: cdf, line: 2, column: 6, before: '1.25E2', after: '125' },
    ],
  });
  expect(report[inv]).toEqual({
    status: 'translated',
    source_fixes: [{ file: inv, line: 1, column: 6, before: '1.2300E+02', after: '123.00' }],
  });

  const with_real_include = [...command, ...options, '-I', path.join(fixture, 'real-includes')];
  report = (await report_of(with_real_include)).files;
  expect(report[missing]).toEqual({ status: 'translated' });
  expect(contents(bp)).toEqual(original);
});

test.concurrent('test_r13_corpus_applies_source_fixes_in_t24_bp', async () => {
  // R13 T24.BP/STEST.AZ.PD.DATES.CHK line 63 keeps the leading-dot
  // selector seen in R10 and R07.
  const root = path.join(ROOT, 'tests/corpus/r13/201307-R13');
  const dates = 'T24.BP/STEST.AZ.PD.DATES.CHK';
  const original = readFileSync(path.join(root, dates));
  const command = [...CHECK_CORPUS, root];
  const baseline = (await report_of(command)).files;
  expect(baseline[dates].status).toBe('rejected');

  const report = (await report_of([...command, '--t24-source-fixes'])).files;
  expect(report[dates]).toEqual({
    status: 'translated',
    source_fixes: [{ file: dates, line: 3, column: 16, before: '.AZ.SLS.TYPE.I', after: 'AZ.SLS.TYPE.I' }],
  });
  expect(readFileSync(path.join(root, dates)).equals(original)).toBe(true);
});

test.concurrent('test_r19_corpus_applies_source_fixes_by_path', async () => {
  // R19 AA I_DAS.AA.PRODUCT.LINE ends an EQU with a comma before the next
  // EQU line; the fix names the insert's path from the extract root.
  const root = path.join(ROOT, 'tests/corpus/r19/201809-R19');
  const source = 'AA/AA_ProductFramework/Source';
  const unit = `${source}/Private/DAS.AA.PRODUCT.LINE.b`;
  const insert = `${source}/Public/I_DAS.AA.PRODUCT.LINE`;
  const original = readFileSync(path.join(root, insert));
  const command = [...CHECK_CORPUS, root, '-I', path.join(root, source, 'Public')];
  const baseline = (await report_of(command)).files;
  expect(baseline[unit].status).toBe('rejected');

  const report = (await report_of([...command, '--t24-source-fixes'])).files;
  expect(report[unit]).toEqual({
    status: 'translated',
    source_fixes: [{ file: insert, line: 3, column: 48, before: ',', after: '' }],
  });
  expect(readFileSync(path.join(root, insert)).equals(original)).toBe(true);
});

test.concurrent('test_r19_corpus_can_exclude_the_test_framework', async () => {
  const root = path.join(ROOT, 'tests/corpus/r19/201809-R19');
  const unit = 'SE/SE_TestRetail/Source/Private/TestRetail.checkBalance.b';
  const production = 'AA/AA_ProductFramework/Source/Private/DAS.AA.PRODUCT.LINE.b';
  const command = [...CHECK_CORPUS, root];
  const baseline = (await report_of(command)).files;
  expect(baseline[unit].status).toBe('rejected');

  const report = (await report_of([...command, '--t24-exclude-test-framework'])).files;
  expect(report[unit]).toEqual({ status: 'excluded', reason: 'T24 test framework component' });
  expect(report[production].status).toBe(baseline[production].status);
});

test.concurrent('test_r13_corpus_can_exclude_local_routines', async () => {
  const root = path.join(ROOT, 'tests/corpus/r13/201307-R13');
  const local = 'T24.BP/V.PL.B2LIM.NET';
  const command = [...CHECK_CORPUS, root];
  const baseline = await report_of(command);
  expect(baseline.files[local]).toEqual({
    status: 'rejected',
    diagnostic: `${local}:2:1: include file 'I_F.PL.LOCAL.FIXTURE' not found`,
  });

  const option = ['--t24-exclude-local-routines'];
  const report = await report_of([...command, ...option]);
  expect(report.files[local]).toEqual({ status: 'excluded', reason: 'Raiffeisen Bank Polska local routine' });
  expect(report.counts.excluded).toBe(1);
  expect('include file' in report.first_blockers).toBe(false);
});

test.concurrent('test_corpus_report', async () => {
  const c = nativeCompiler();
  writeFileSync(
    path.join(c.directory, 'ok'),
    'SUBROUTINE S(X)\nDEFFUN F()\nCALL OTHER(X)\n' + 'X = F(X)\nIF X THEN CALL S(X)\nCALL @X(X)\n',
  );
  writeFileSync(path.join(c.directory, 'bad'), 'MAT A = 2\n');
  writeFileSync(path.join(c.directory, 'I_SHARED'), 'EQU X TO 1\n');
  const report = await runOrThrow([...CHECK_CORPUS, c.directory]);
  const data = JSON.parse(report.stdoutText);
  expect(data.counts).toEqual({ translated: 1, rejected: 1, 'include fragment': 1 });
  expect(data.files.ok.status).toBe('translated');
  expect(data.first_blockers).toEqual({ "expected a dimensioned array 'A'": 1 });
  expect(data.files.bad.diagnostic).toContain('bad:1:5:');
});

test.concurrent('test_corpus_can_summarize_next_name_mismatch_warnings', async () => {
  const corpus = path.join(ROOT, 'tests/corpus/next-name-warnings');
  const good = path.join(corpus, 'good.b');
  const bad = path.join(corpus, 'bad.b');
  const command = [...CHECK_CORPUS, corpus, '-j', '2'];
  const verbose = await runOrThrow(command);
  const quiet = await runOrThrow([...command, '--quiet-next-warnings']);
  const report = JSON.parse(quiet.stdoutText);
  expect(report).toEqual(JSON.parse(verbose.stdoutText));
  expect(report.files['good.b'].status).toBe('translated');
  expect(report.files['bad.b'].status).toBe('rejected');
  for (const source of [good, bad]) {
    expect(verbose.stderrText).toContain(
      expectedText('corpus-can-summarize-next-name-mismatch-warnings.stderr', { source }),
    );
  }
  expect(lines(quiet.stderrText)).toEqual([
    expectedText('corpus-can-summarize-next-name-mismatch-warnings_2.stderr', { good }),
    expectedText('corpus-can-summarize-next-name-mismatch-warnings_3.stderr'),
  ]);
});

test.concurrent('test_corpus_api_coverage_counts_parsed_calls_by_form', async () => {
  const c = nativeCompiler();
  const fixture = path.join(ROOT, 'tests/corpus/api-coverage');
  const command = [...CHECK_CORPUS, path.join(fixture, 'corpus'), '--api-catalogue', path.join(fixture, 'spec')];
  const report = await report_of(command);
  const entries = new Map<
    string,
    any
  > // any: the report's JSON
  (
    report.api_coverage.apis.map((api: any) => [`${api.kind}\0${api.name}`, api]), // any: as above
  );
  const entry = (kind: string, name: string) => entries.get(`${kind}\0${name}`);
  expect(entry('expression', 'ABS').guide).toBe('https://jbc-lang.org/pages/abs.html');
  expect(entry('expression', 'ABS').nominal_arity).toBe(1);
  expect(entry('expression', 'ABS').forms.some((form: any) => form.occurrences)).toBe(false); // any: as above
  expect(entry('defc', 'Unused').forms).toEqual([]);
  const bitor_forms = entry('expression', 'BITOR').forms;
  expect(bitor_forms.length).toBe(1);
  const [bitor] = bitor_forms;
  const expected = { arity: 2, occurrences: 4, units: 3, c99_checked_units: 2 };
  expect(Object.fromEntries(Object.keys(expected).map((k) => [k, bitor[k]]))).toEqual(expected);
  expect(bitor.example).toEqual({ unit: 'main.b', file: 'I_EXAMPLE', line: 1, column: 16 });
  const native_forms = entry('defc', 'CExample').forms;
  expect(native_forms.length).toBe(1);
  const [native] = native_forms;
  expect([native.occurrences, native.jbcc_support]).toEqual([1, 'backend required']);
  const forms = Object.fromEntries(
    entry('expression', 'ENCRYPT').forms.map((form: any) => [form.variant, form.jbcc_support]), // any: as above
  );
  expect(forms).toEqual({
    'method 1 (ROT13)': 'ROT13 implemented',
    'method 4 (Base64)': 'backend required',
  });
  const report_path = path.join(c.directory, 'coverage.json');
  writeFileSync(report_path, JSON.stringify(report));
  const markdown = await check_output([process.execPath, path.join(ROOT, 'tools/api_coverage.ts'), report_path]);
  expect(markdown).toContain('The `corpus` corpus scan passed strict C99 checking');
  expect(markdown).toContain(expectedText('corpus-api-coverage-counts-parsed-calls-by-form.stdout'));
  expect(markdown).toContain(expectedText('corpus-api-coverage-counts-parsed-calls-by-form_2.stdout'));
});

test.concurrent('test_corpus_uses_t24_catalog_kinds_for_selected_extract', async () => {
  const c = nativeCompiler();
  const fixture = path.join(ROOT, 'tests/corpus/file-catalog');
  const catalog = path.join(c.directory, 'catalog.sqlite');
  make_catalog(catalog, readFileSync(path.join(fixture, 'catalog.sql'), 'utf8'));
  const root = path.join(fixture, 'sample-r07');
  const command = [...CHECK_CORPUS, root, '--t24-catalog', catalog];
  const report = await report_of(command);
  expect(report.counts).toEqual({ 'C header': 1, 'include fragment': 1, translated: 2 });
  expect(report.files['GLOBUS.BP/Constants.h'].status).toBe('include fragment');
  expect(report.files['GLOBUS.BP/Native.h'].status).toBe('C header');
  expect(report.files['GLOBUS.BP/I_Unit'].status).toBe('translated');
  expect(report.files['GLOBUS.BP/Main.b'].status).toBe('translated');
});

test.concurrent('test_corpus_index_resolves_and_reports_component_includes', async () => {
  const c = nativeCompiler();
  const fixture = path.join(ROOT, 'tests/corpus/indexed-includes');
  const catalog = path.join(c.directory, 'catalog.sqlite');
  make_catalog(catalog, readFileSync(path.join(fixture, 'catalog.sql'), 'utf8'));
  const root = path.join(fixture, 'sample-r19');
  const command = [
    ...CHECK_CORPUS,
    root,
    '--t24-catalog',
    catalog,
    '--t24-indexed-includes',
    '--source-prefix',
    'AA/Account',
    '-j',
    '2',
  ];
  const report = await report_of(command);
  expect(report.counts).toEqual({ translated: 2, rejected: 2 });
  expect(report.include_lookups).toEqual({ resolved: 4, missing: 1, ambiguous: 1 });
  const twin = report.files['AA/Account/Private/Twin.b'].include_lookups[0];
  expect(twin.status).toBe('resolved');
  expect(twin.resolved).toBe('BB/Billing/Public/I_Twin');
  expect(twin.identical_copies).toEqual(['BB/Billing/Public/I_Twin', 'Flat/I_Twin']);
  const files = report.files;
  const main = 'AA/Account/Private/Main.b';
  expect(files[main].package_directives).toEqual([
    { kind: 'package', name: 'AA.Account', file: main, line: 1, column: 10 },
    { kind: 'using', name: 'BB.Billing', file: main, line: 2, column: 8 },
  ]);
  const traces = files[main].include_lookups;
  expect(traces.map((e: any) => [e.file, e.rule, e.resolved])).toEqual([
    // any: the report's JSON
    [main, 'source directory', 'AA/Account/Private/I_Local'],
    [main, 'component', 'AA/Account/Public/I_Choice'],
    ['AA/Account/Public/I_Choice', 'release index', 'BB/Billing/Public/I_Global'],
  ]);
  const ambiguous = files['AA/Account/Private/Ambiguous.b'].include_lookups[0];
  expect(ambiguous.status).toBe('ambiguous');
  expect(ambiguous.candidates).toEqual(['BB/Billing/Public/I_Tied', 'Flat/I_Tied']);
  const missing = files['AA/Account/Private/Missing.b'];
  expect(missing.include_lookups[0].status).toBe('missing');
  expect(missing.package_directives[0].name).toBe('AA.Account');
});

test.concurrent('test_corpus_generates_domain_inserts_from_catalogued_classes', async () => {
  const c = nativeCompiler();
  const fixture = path.join(ROOT, 'tests/corpus/domain-inserts');
  const catalog = path.join(c.directory, 'catalog.sqlite');
  make_catalog(catalog, readFileSync(path.join(fixture, 'catalog.sql'), 'utf8'));
  const generated = path.join(c.directory, 'domain-inserts');
  const command = [
    ...CHECK_CORPUS,
    path.join(fixture, 'sample-r19'),
    '--t24-catalog',
    catalog,
    '--t24-indexed-includes',
    '--t24-domain-inserts',
    generated,
    '--source-prefix',
    'Shop',
    '-j',
    '2',
  ];
  let report = await report_of(command);
  expect(report.counts).toEqual({ translated: 1, rejected: 2 });
  expect(report.include_lookups).toEqual({ generated: 1, resolved: 1, missing: 1, ambiguous: 1 });
  const files = report.files;
  const uses = 'Shop/Shop_Orders/Source/Private/Uses.b';
  const domain = 'Shop/Shop_Orders/Definition/OrderDomain.domain';
  expect(files[uses].include_lookups.map((e: any) => [e.target, e.status, e.domain ?? null])).toEqual([
    // any: as above
    ['I_OrderService_Line', 'generated', domain],
    ['I_OrderService_Header', 'resolved', null],
  ]);
  expect(lines(readFileSync(path.join(generated, 'I_OrderService_Line'), 'utf8')).slice(-4)).toEqual([
    'EQU Line.sku TO 1',
    'EQU Line.quantity TO 2',
    'EQU Line.notes TO 3',
    'EQU Line.header TO 4',
  ]);
  expect(existsSync(path.join(generated, 'I_OrderService_Header'))).toBe(false);
  const missing = files['Shop/Shop_Orders/Source/Private/Missing.b'];
  expect(missing.status).toBe('rejected');
  expect(missing.include_lookups[0].status).toBe('missing');
  expect(missing.include_lookups[0].domain_class).toBe('absent');
  const ambiguous = files['Shop/Shop_Orders/Source/Private/Ambiguous.b'];
  expect(ambiguous.include_lookups[0].candidates).toEqual([
    'Shop/Shop_Archive/Definition/ArchiveDomain.domain',
    domain,
  ]);
  expect(ambiguous.diagnostic).toContain('ambiguous domain class');

  const without = [...command.slice(0, 6), ...command.slice(8)];
  report = await report_of(without);
  expect(report.files[uses].include_lookups[0].status).toBe('missing');

  const excluded = (await report_of([...command, '--t24-exclude-missing-domains'])).files;
  expect(excluded['Shop/Shop_Orders/Source/Private/Missing.b'].status).toBe('excluded');
  expect(excluded['Shop/Shop_Orders/Source/Private/Missing.b'].reason).toBe(
    'generated insert I_OrderService_Unknown has no .domain class in the dump',
  );
  expect(excluded[uses].status).toBe(files[uses].status);
  expect(excluded['Shop/Shop_Orders/Source/Private/Ambiguous.b'].status).toBe('rejected');
});

test.concurrent('test_corpus_checks_qualified_component_signatures', async () => {
  const c = nativeCompiler();
  const fixture = path.join(ROOT, 'tests/corpus/component-calls');
  const catalog = path.join(c.directory, 'catalog.sqlite');
  make_catalog(catalog, readFileSync(path.join(fixture, 'catalog.sql'), 'utf8'));
  const command = [
    ...CHECK_CORPUS,
    path.join(fixture, 'sample-r19'),
    '--t24-catalog',
    catalog,
    '--t24-component-calls',
    '-j',
    '2',
  ];
  const report = await report_of(command);
  expect(report.counts).toEqual({ translated: 1, rejected: 14 });
  expect(report.selection.component_calls).toBeTruthy();
  expect(report.files['Main.b'].status).toBe('translated');
  expect(report.files['Main.b'].warnings).toEqual([
    "Main.b:57:10: warning: table 'Shop.Prices.Archive' is not declared " +
      'by its component; using the standard table operations',
    "Main.b:68:1: warning: component member 'Shop.Prices.setDrawings' " +
      'is not declared by its component; accepting its arguments',
    "Main.b:69:5: warning: component member 'Shop.Prices.getDrawings' " +
      'is not declared by its component; accepting its arguments',
  ]);
  const failures: Record<string, string> = {
    'WrongArity.b': "2:5: arguments disagree with component declaration for 'Shop.Prices.getCurrent'",
    'WrongKind.b': "3:5: arguments disagree with component declaration for 'Shop.Prices.Format'",
    'PrivateAccess.b': "2:1: component member 'Shop.Prices.Reset' has private access",
    'ModuleAccess.b': "2:1: component member 'Shop.Prices.Clear' has module access",
    'MissingSharedMember.b': "3:1: unsupported statement 'Shop.Shared.setClash'",
    'PrivateTableAccess.b': "2:5: component member 'Shop.Prices.Ledger.Read' has private access",
    'WrongTableArity.b': "2:1: arguments disagree with component declaration for 'Shop.Prices.Prices.Write'",
    'VoidExpression.b': "2:5: component method 'Shop.Prices.setCurrent' has no return value",
    'InterfaceWithoutMethodName.b': "2:1: arguments disagree with component declaration for 'Shop.Prices.priceCheck'",
    'WrongRank.b': "2:5: arguments disagree with component declaration for 'Shop.Prices.getGrid'",
    'UnknownComponentTable.b': "2:10: unknown variable or unsupported function 'Shop.Missing.Archive.Read'",
    'UndeclaredTableOperation.b': "2:1: unsupported statement 'Shop.Prices.Archive.Rebuild'",
    'StubbedMember.b': "3:10: arguments disagree with component declaration for 'TF.L3Helper.testPublishedMethod'",
    'UnknownComponentAccessor.b': "2:5: unknown variable or unsupported function 'Shop.Missing.getDrawings'",
  };
  for (const [name, diagnostic] of Object.entries(failures)) {
    expect(report.files[name].diagnostic).toBe(`${name}:${diagnostic}`);
  }
});

test.concurrent('test_corpus_can_stub_void_results_for_testing', async () => {
  const c = nativeCompiler();
  const fixture = path.join(ROOT, 'tests/corpus/component-calls');
  const catalog = path.join(c.directory, 'catalog.sqlite');
  make_catalog(catalog, readFileSync(path.join(fixture, 'catalog.sql'), 'utf8'));
  const command = [
    ...CHECK_CORPUS,
    path.join(fixture, 'sample-r19'),
    '--t24-catalog',
    catalog,
    '--t24-component-calls',
    '--t24-stub-void-results',
  ];
  const report = await report_of(command);
  expect(report.files['VoidExpression.b']).toEqual({
    status: 'translated',
    package_directives: report.files['VoidExpression.b'].package_directives,
    warnings: [
      'VoidExpression.b:2:5: warning: component method ' +
        "'Shop.Prices.setCurrent' has no return value; using 0 for testing",
    ],
  });
  expect(report.files['WrongArity.b'].status).toBe('rejected');

  const relaxed = (await report_of([...command, '--t24-relax-access'])).files['PrivateAccess.b'];
  expect(relaxed.status).toBe('translated');
  expect(relaxed.warnings).toEqual([
    "PrivateAccess.b:2:1: warning: component member 'Shop.Prices.Reset' " + 'has private access; allowed for testing',
  ]);

  const stubbed = (await report_of([...command, '--t24-stub-members'])).files['StubbedMember.b'];
  expect(stubbed.status).toBe('translated');
  expect(stubbed.warnings).toEqual([
    'StubbedMember.b:3:10: warning: component member ' + "'TF.L3Helper.testPublishedMethod' is stubbed for testing",
  ]);
});

test.concurrent('test_corpus_report_can_preserve_source_bytes', async () => {
  const corpus = path.join(ROOT, 'tests/corpus/legacy-include-bytes');
  const command = [...CHECK_CORPUS, corpus];
  let report = await report_of(command);
  expect(report.counts).toEqual({ encoding: 1, 'include fragment': 1 });
  expect(report.files['main.b']).toEqual({
    status: 'encoding',
    diagnostic: 'I_SHARED:1:10: invalid UTF-8 at byte 0xfd',
  });
  report = await report_of([...command, '--source-encoding', 'bytes']);
  expect(report.counts).toEqual({ translated: 1, 'include fragment': 1 });
});

test.concurrent('test_corpus_matrix_signatures', async () => {
  const c = nativeCompiler();
  writeFileSync(path.join(c.directory, 'forward'), 'SUBROUTINE F(MAT A)\nCALL EXT(MAT A)\nIF 0 THEN CALL F(MAT A)\n');
  writeFileSync(path.join(c.directory, 'mixed'), 'DIM A(1)\nCALL EXT(MAT A)\nCALL EXT(A(1))\n');
  const result = await runOrThrow([...CHECK_CORPUS, c.directory]);
  const files = JSON.parse(result.stdoutText).files;
  expect(files.forward.status).toBe('translated');
  expect(files.mixed.diagnostic).toContain('mixed:3:6: external calls disagree on signature');
});

test.concurrent('test_corpus_checks_external_arities_and_reports_the_linkage_conflict', async () => {
  const c = nativeCompiler();
  const source = path.join(c.directory, 'caller');
  writeFileSync(source, "CALL Report('')\nCALL Report\n");
  const command = [...CHECK_CORPUS, c.directory];
  let report = await report_of(command);
  expect(report.first_blockers).toEqual({});
  expect(report.files.caller).toEqual({
    status: 'translated',
    linkage_diagnostic: "caller:2:6: calls to 'Report' use different argument counts (1 and 0)",
  });

  const definition = path.join(c.directory, 'report');
  writeFileSync(definition, 'SUBROUTINE Report(Value)\nCRT Value\n');
  const result = await jbcc([source, definition, '-o', c.cFile]);
  expect(result.status).toBe(1);
  expect(result.stderrText).toBe(
    expectedText('corpus-checks-external-arities-and-reports-the-linkage-conflict.stderr', { source }),
  );

  writeFileSync(source, 'SUBROUTINE Recur(MAT A)\nCALL Recur\n');
  report = await report_of(command);
  expect(report.files.caller).toEqual({
    status: 'rejected',
    diagnostic: 'caller:2:6: recursive call has incompatible signature',
  });
});

// ------------------------------------------------------------ UTF tests

test.concurrent('test_testcase_units_translate', async () => {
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

test.concurrent('test_utf_runs_a_subroutine_target', async () => {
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

test.concurrent('test_utf_runs_a_function_target', async () => {
  // runTest returns a FUNCTION target's result; setParam replaces a
  // parameter; the other checks hold.
  const c = nativeCompiler();
  const result = await c.compileAndRun([path.join(TESTCASES, 'twice.tut'), path.join(TESTCASES, 'SAMPLE.TWICE.b')]);
  expect([result.status, latin1(result.stderr)]).toEqual([0, 'UTF: passed 6 checks in 2 runs\n']);
});

/** A Python dict argument as compile_program's options take it. */
function as_map(value: Record<string, string> | undefined): Map<string, string> | undefined {
  return value === undefined ? undefined : new Map(Object.entries(value));
}

/** Build a unit test with compile_program's options, as
 * tools/run_tuts.ts links one, and run it. */
async function utf_build(
  c: ReturnType<typeof nativeCompiler>,
  sources: readonly string[],
  options: {
    utf_aliases?: Record<string, string>;
    utf_routines?: Record<string, string>;
    utf_tables?: Record<string, string>;
    stub_missing?: boolean;
    unit_options?: { stub_c_functions?: boolean; component_members?: Record<string, ComponentMember> };
  } = {},
): Promise<Run> {
  const unit_options: CompileUnitOptions | undefined = options.unit_options
    ? {
        ...(options.unit_options.stub_c_functions !== undefined
          ? { stubCFunctions: options.unit_options.stub_c_functions }
          : {}),
        ...(options.unit_options.component_members
          ? { componentMembers: new Map(Object.entries(options.unit_options.component_members)) }
          : {}),
      }
    : undefined;
  const [source] = compileProgram(
    sources.map((s) => path.join(TESTCASES, s)),
    [],
    [],
    [],
    [],
    {
      stubMissing: options.stub_missing,
      utfAliases: as_map(options.utf_aliases),
      utfRoutines: as_map(options.utf_routines),
      utfTables: as_map(options.utf_tables),
      unitOptions: unit_options,
    },
  );
  writeFileSync(c.cFile, source);
  const program = path.join(c.directory, 'utf-test');
  await runOrThrow(['cc', '-std=c99', '-Wall', '-Wextra', '-Werror', '-pedantic', c.cFile, '-o', program]);
  return run([program]);
}

function expectUtf(result: Run, code: number, stderr: string): void {
  expect([result.status, latin1(result.stderr)]).toEqual([code, stderr]);
}

test.concurrent('test_utf_target_aliases_and_missing_parameters', async () => {
  // An alias names a routine, as an R19 component method does; missing
  // trailing parameters are empty, and setParam pads before its position.
  const result = await utf_build(nativeCompiler(), ['padded.tut', 'SAMPLE.SPLIT.b'], {
    utf_aliases: { 'Sample.Split': 'SAMPLE.SPLIT' },
  });
  expectUtf(result, 0, 'UTF: passed 2 checks in 1 runs\n');
});

test.concurrent('test_utf_stubs_answer_the_targets_calls', async () => {
  // With stub_missing, each routine the program doesn't define answers
  // from the test's stubs: expected arguments (a value, any() or a
  // matcher), returned values or same(), a FUNCTION's result, a COMMON
  // change, setRepeatable and invocation counts. Stub names match calls
  // whatever their case; reset clears the stubs. Of the matching stubs the
  // most specific answers, and of equally specific ones the newest.
  const result = await utf_build(nativeCompiler(), ['stubbed.tut', 'SAMPLE.LOOKUP.b'], { stub_missing: true });
  expectUtf(result, 0, 'UTF: passed 7 checks in 2 runs\n');
});

test.concurrent('test_utf_call_that_no_stub_matches_fails', async () => {
  const result = await utf_build(nativeCompiler(), ['unmatched.tut', 'SAMPLE.LOOKUP.b'], { stub_missing: true });
  expect(result.status).toBe(3);
  expect(
    latin1(result.stderr).endsWith(
      'UTF: failed 2, first at the target called SAMPLE.FETCH("KX", ""), ' + 'which no stub matches\n',
    ),
    latin1(result.stderr),
  ).toBe(true);
});

test.concurrent('test_utf_stubs_chained_by_property_conditions', async () => {
  // addStubPropertyCondition makes a stub answer only while a property
  // has a value, read with its get accessor, and addStubPropertyChange sets
  // the next; addStubWriteDone writes a record when the stub answers, and
  // startsWith matches an argument's start. setEASYQAMode has no effect.
  const result = await utf_build(
    nativeCompiler(),
    ['chained.tut', 'SAMPLE.STEPS.b', 'SAMPLE.STATE.b', 'SAMPLE.STATE.SET.b'],
    { stub_missing: true },
  );
  expectUtf(result, 0, 'UTF: passed 2 checks in 1 runs\n');
});

test.concurrent('test_utf_recorded_stubs_dates_and_stopping', async () => {
  // setDate and setTime fix DATE() and TIME(); addEasyQAStub builds a stub from in and out
  // matrices; addStubCommonCondition checks a COMMON variable; a stub
  // marked setStopping ends the target's run, and runTest returns.
  const result = await utf_build(nativeCompiler(), ['recorded.tut', 'SAMPLE.RECORDED.b'], { stub_missing: true });
  expectUtf(result, 0, 'UTF: passed 8 checks in 1 runs\n');
});

test.concurrent('test_utf_stub_named_after_the_implementing_routine', async () => {
  // utf_routines maps a component method, as calls name it, to the
  // routine implementing it: a stub of either name answers.
  const result = await utf_build(nativeCompiler(), ['routine-stub.tut', 'SAMPLE.VIA.b'], {
    stub_missing: true,
    utf_routines: { 'sample.access.fetch': 'SAMPLE.FETCH.ROUTINE' },
  });
  expectUtf(result, 0, 'UTF: passed 3 checks in 1 runs\n');
});

test.concurrent('test_utf_stubs_c_functions', async () => {
  // With stub_c_functions, a DEFC function the runtime lacks, such as
  // T24's Logger, answers from the stubs.
  const result = await utf_build(nativeCompiler(), ['cfunction.tut', 'SAMPLE.LOG.b'], {
    stub_missing: true,
    unit_options: { stub_c_functions: true },
  });
  expectUtf(result, 0, 'UTF: passed 2 checks in 1 runs\n');
});

test.concurrent('test_utf_stubs_take_matrix_arguments', async () => {
  // A stub compares a MAT argument by its elements joined with field
  // marks and fills the matrix from its value.
  const result = await utf_build(nativeCompiler(), ['matstub.tut', 'SAMPLE.PARAMS.b'], { stub_missing: true });
  expectUtf(result, 0, 'UTF: passed 2 checks in 1 runs\n');
});

test.concurrent('test_utf_scalar_for_matrix_parameter', async () => {
  // A scalar for the target's MAT parameter is a matrix of its fields
  // and takes the matrix back; a used-up stub's call does nothing.
  const result = await utf_build(nativeCompiler(), ['matparam.tut', 'SAMPLE.MATPARAM.b'], { stub_missing: true });
  expectUtf(result, 0, 'UTF: passed 3 checks in 1 runs\n');
});

test.concurrent('test_utf_matrix_parameter_dimensioned_after_add_param', async () => {
  // A matrix given to addParam and dimensioned afterwards is the matrix
  // the target gets (TUT.md).
  const result = await utf_build(nativeCompiler(), ['redim.tut', 'SAMPLE.REDIM.b'], { stub_missing: true });
  expectUtf(result, 0, 'UTF: passed 2 checks in 1 runs\n');
});

test.concurrent('test_utf_native_components', async () => {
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
  const result = await utf_build(nativeCompiler(), ['native.tut', 'SAMPLE.NATIVE.b'], {
    stub_missing: true,
    unit_options: { component_members: members, stub_c_functions: true },
  });
  expectUtf(result, 0, 'UTF: passed 5 checks in 1 runs\n');
});

test.concurrent('test_utf_matread_and_opened_file_stubs', async () => {
  // F.MATREAD answers from the records, and a stub expecting 'F.SAMPLE'
  // matches the variable OPF opened.
  const result = await utf_build(nativeCompiler(), ['matread.tut', 'SAMPLE.MATREAD.b'], { stub_missing: true });
  expectUtf(result, 0, 'UTF: passed 2 checks in 1 runs\n');
});

test.concurrent('test_utf_reads_and_closeseq_of_files_never_opened', async () => {
  // In a unit test, READ, READU and MATREAD of a file the target never
  // opened take ELSE, and CLOSESEQ of one, or of a file OPENSEQ did not
  // find, does nothing (TUT.md).
  const result = await utf_build(nativeCompiler(), ['unopened.tut', 'SAMPLE.UNOPENED.b'], { stub_missing: true });
  expectUtf(result, 0, 'UTF: passed 1 checks in 1 runs\n');
});

test.concurrent('test_utf_stubbed_reads_and_empty_record_parameters', async () => {
  // A stubbed read without a value of its own answers from the records;
  // a stub's '' takes a record when no stub matches exactly.
  const result = await utf_build(nativeCompiler(), ['stubread.tut', 'SAMPLE.STUBREAD.b'], { stub_missing: true });
  expectUtf(result, 0, 'UTF: passed 2 checks in 1 runs\n');
});

test.concurrent('test_utf_cache_changes_and_file_pointers', async () => {
  // addStubCacheChange fills CACHE.READ's records, setFilePointer hands
  // the target an open file, endsWith matches a suffix.
  const result = await utf_build(nativeCompiler(), ['cached.tut', 'SAMPLE.CACHED.b'], { stub_missing: true });
  expectUtf(result, 0, 'UTF: passed 2 checks in 1 runs\n');
});

test.concurrent('test_utf_records_answer_data_access', async () => {
  // setRecord seeds records that unstubbed F.READ, CACHE.READ and
  // component table reads return; F.WRITE stores one that getRecord reads
  // back. They are in-memory files, so the target's READ, OPEN and WRITE
  // statements see them too. F.SAMPLE and FBNK.SAMPLE name the same
  // file.
  const result = await utf_build(nativeCompiler(), ['records.tut', 'SAMPLE.LOAD.b'], {
    stub_missing: true,
    utf_tables: { 'sample.records.sample': 'SAMPLE' },
  });
  expectUtf(result, 0, 'UTF: passed 9 checks in 1 runs\n');
});

test.concurrent('test_run_tuts_synthesizes_property_accessors', async () => {
  // A component property bound to an insert's variable gets get, set
  // and clear accessors, with indices for a matrix.
  const run_tuts = await import('../tools/run_tuts.ts');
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
  expect(run_tuts.accessorSource('x.settoday', bindings.setToday!)).toBe(
    'SUBROUTINE x.settoday(VALUE)\n$INSERT I_COMMON\n$INSERT I_EQUATE\n$INSERT I_SAMPLE\n' +
      'TODAY = VALUE\nRETURN\nEND\n',
  );
  expect(run_tuts.accessorSource('x.getrows', bindings.getRows!)).toBe(
    'FUNCTION x.getrows(I1)\n$INSERT I_COMMON\n$INSERT I_EQUATE\n$INSERT I_SAMPLE\n' + 'RETURN ROWS(I1)\nEND\n',
  );
});

test.concurrent('test_utf_without_its_target', async () => {
  // A target that isn't linked fails the test at runTest.
  const result = await nativeCompiler().compileAndRun(path.join(TESTCASES, 'twice.tut'));
  expect(result.status).toBe(3);
  expect(latin1(result.stderr)).toContain("target 'SAMPLE.TWICE' is not a routine of the program");
});

test.concurrent('test_run_tuts_finds_the_target', async () => {
  // tools/run_tuts.ts takes the target from a literal, or from a
  // variable assigned one literal, with CRLF line ends.
  const run_tuts = await import('../tools/run_tuts.ts');
  expect(run_tuts.testTarget('UTF.setTarget("A.B")\r\n')).toBe('A.B');
  expect(run_tuts.testTarget('N = "X.Y"\r\n  UTF.setTarget(N)\r\n')).toBe('X.Y');
  expect(run_tuts.testTarget('N = "X"\nN = "Y"\nUTF.setTarget(N)\n')).toBeNull();
});

test.concurrent('test_long_string_literals_split_for_c99', async () => {
  // A literal longer than C99's 4,095-byte limit is joined from pieces.
  const c = nativeCompiler();
  const source = path.join(c.directory, 'long.b');
  writeFileSync(source, "X = '" + 'ab'.repeat(3000) + "'\nCRT LEN(X), X[5999, 2]\n");
  const result = await c.compileAndRun(source);
  expect([result.status, latin1(result.stdout)], result.stderrText).toEqual([0, '6000\tab\n']);
});

test.concurrent('test_component_readers_take_domains_module_methods_and_text_constants', async () => {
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
  make_catalog(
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

test.concurrent('test_run_tuts_wraps_component_methods_around_their_routines', async () => {
  // A component method the test does not stub runs the routine its
  // definition names, through a generated wrapper.
  const run_tuts = await import('../tools/run_tuts.ts');
  const c = nativeCompiler();
  const work = c.directory;
  writeFileSync(
    path.join(work, 'Shop.Orders.place.b'),
    run_tuts.methodWrapper('Shop.Orders.place', 'ORDER.PLACE', [false, true], false),
  );
  writeFileSync(
    path.join(work, 'Shop.Orders.total.b'),
    run_tuts.methodWrapper('Shop.Orders.total', 'ORDER.TOTAL', [false, false], true),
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

test.concurrent('test_run_tuts_batches_tests_by_module', async () => {
  // A worker gets tests of one module directory at a time, the largest
  // batches first, so that the routines they link stay in its cache.
  const run_tuts = await import('../tools/run_tuts.ts');
  const tests = [...Array.from({ length: 5 }, (_, i) => `AA/AA_X/Test/t${i}.tut`), 'EB/EB_Y/Test/u.tut'];
  expect(run_tuts.batches(tests, 2)).toEqual([tests.slice(0, 2), tests.slice(2, 4), [tests[4]!], [tests[5]!]]);
});

// ------------------------------------------------------- the runtime object

test.concurrent('test_runtime_object_makes_program_hooks_public', () => {
  // With the runtime precompiled, a hook it declares and the program
  // defines, such as jbc_utf_call_target, loses its static.
  const program = Buffer.from('static int jbc_utf_call_target(int n)\n{\n}\nstatic int other(void);\n');
  expect(latin1(runtime_object.thinProgram(program, new Set(['jbc_utf_call_target'])))).toBe(
    '#include "jbcc-runtime.h"\nint jbc_utf_call_target(int n)\n{\n}\nstatic int other(void);\n',
  );
});

test.concurrent('test_runtime_header_declares_every_public_function', () => {
  // Generated code compiled against the runtime object sees only jbc.h, so
  // every function jbc.c exports must be declared there. A missing one only
  // fails when some program calls it, which may be no test at all.
  const source = readFileSync(path.join(ROOT, 'src/jbcc/jbc.c'), 'utf8');
  const header = readFileSync(path.join(ROOT, 'src/jbcc/jbc.h'), 'utf8');
  // r'^(?!static)(?:const )?(?:[a-z_]+ \**)+\**(jbc_\w+)\(', re.M
  const defined = new Set(
    [...source.matchAll(/(?<=^|\n)(?!static)(?:const )?(?:[a-z_]+ \**)+\**(jbc_[A-Za-z0-9_]+)\(/g)].map((m) => m[1]!),
  );
  expect(defined.size > 300, 'the pattern no longer finds the definitions').toBe(true);
  const missing = [...defined].filter((name) => !new RegExp(`\\b${name}\\b`).test(header)).sort();
  expect(missing, `declare in src/jbcc/jbc.h: ${missing}`).toEqual([]);
});

test.concurrent.skipIf(!runtime_object.clangAvailable())('test_runtime_object_keeps_report_output', async () => {
  // A program with HEADING, built against the runtime compiled once for
  // its feature macros, pages its output as when it is built whole: the
  // header takes jbc_output and jbc_print_channel as JBC_REPORT defines
  // them, not from the #else branch, and exports jbc_print_channel, whose
  // initializer is a macro.
  const tmp = temporaryDirectory();
  const flags = ['-std=c99', '-Wall', '-Wextra', '-Werror', '-pedantic'];
  const source = path.join(ROOT, 'tests/snippets/heading-page-break.b');
  const generated = path.join(tmp, 'whole.c');
  await runOrThrow([...CLI, source, '-o', generated]);
  const objects = new runtime_object.RuntimeObjects(path.join(tmp, 'runtime'), flags);
  const [features, program] = objects.split(readFileSync(generated))!;
  expect(features.includes('JBC_REPORT')).toBe(true);
  const [directory, hooks] = objects.forFeatures(features);
  const thin = path.join(tmp, 'program.c');
  writeFileSync(thin, runtime_object.thinProgram(program, hooks));
  const binary = path.join(tmp, 'program');
  await runOrThrow([
    'cc',
    ...flags,
    ...runtime_object.includeFlags(directory),
    thin,
    path.join(directory, runtime_object.OBJECT),
    '-lm',
    '-o',
    binary,
  ]);
  const result = await run([binary], { timeout: 5 });
  expect(latin1(result.stdout)).toBe(latin1(readFileSync(source.replace(/\.b$/, '.stdout'))));
});

test.concurrent('test_corpus_checks_a_unit_with_named_common_alone', async () => {
  // A unit rendered alone, as the corpus checker renders each one, has
  // no jbc_common_size: only a linked program sizes its COMMON blocks
  // (tests/tafc/common-members.b). R12 showed it: every unit with a named
  // COMMON failed strict C checking.
  const c = nativeCompiler();
  writeFileSync(path.join(c.directory, 'SHARED.b'), 'SUBROUTINE SHARED\nCOMMON /BLOCK/ A, B\nA = 1\nRETURN\nEND\n');
  const report = await report_of([...CHECK_CORPUS, c.directory]);
  expect(report.files['SHARED.b']).toEqual({ status: 'translated' });
});
