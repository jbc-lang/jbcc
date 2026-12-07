// Features that need a backend jbcc does not have (XML, calendars, indices,
// transactions, DEFC, CALLJ, core dumps): the C compiles, and the program
// reports the missing backend only when it reaches the call. The pytest twin
// is tests/test_corpus.py.
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { dlopen } from 'bun:ffi';
import { readdirSync } from 'node:fs';
import path from 'node:path';

import {
  CLI,
  ROOT,
  expectRun,
  expectedBytes,
  expectedText,
  jbcc,
  latin1,
  nativeCompiler,
  run,
  runOrThrow,
} from './support.ts';

// Clang compiles take longer than Bun's 5 s default when every core is busy.
setDefaultTimeout(60_000);

const programs = (...parts: string[]): string => path.join(ROOT, 'tests/programs', ...parts);

// ------------------------------------------------------- missing backends

test.concurrent('JBASECOREDUMP requires an application snapshot backend', async () => {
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

  for (const fixtureName of ['snapshot_1.b', 'snapshot_2.b']) {
    source = programs('jbasecoredump-requires-an-application-snapshot-backend', fixtureName);
    const translated = await jbcc([source, '-o', c.cFile]);
    expect(translated.status).not.toBe(0);
    expect(translated.stderrText).toContain(
      expectedText('jbasecoredump-requires-an-application-snapshot-backend_2.stderr', { source }),
    );
  }
});

test.concurrent('validate product license requires a backend when reached', async () => {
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

test.concurrent('itype requires backend only when evaluation is reached', async () => {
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

test.concurrent('DYNTOXMLEXT requires a backend when reached', async () => {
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

/** Whether libxml2 and libxslt load, under any of the names the runtime
 * tries (jbc.c):
 * libxml2.so.16 from libxml2 2.14 on Linux, .so.2 before. */
function xmlLibrariesLoad(): boolean {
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

const XML_LIBRARIES = xmlLibrariesLoad();

describe('XML transforms without a stylesheet', () => {
  for (const [fixtureName, output, id] of [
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
    test.concurrent.skipIf(!XML_LIBRARIES)(id, async () => {
      const c = nativeCompiler();
      const source = programs('xml-transforms-require-a-backend-when-reached', fixtureName);
      const result = await c.compileAndRun(source);
      expectRun(result, 0, '0\n' + output + '\n', '');
    });
  }
});

describe('calendar conversions require a backend when reached', () => {
  for (const name of ['DATELOCALETOGREGORIAN', 'DATEGREGORIANTOLOCALE']) {
    test.concurrent(name, async () => {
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
});

describe('READXML requires a backend when reached', () => {
  for (const [fixtureName, name, id] of [
    ['readxml.b', 'READXML', 'readxml'],
    ['readxmlu.b', 'READXMLU', 'readxmlu'],
  ] as const) {
    test.concurrent(id, async () => {
      const c = nativeCompiler();
      const source = programs('readxml-requires-a-backend-when-reached', fixtureName);
      const result = await c.compileAndRun(source);
      expectRun(
        result,
        1,
        expectedBytes('readxml-requires-a-backend-when-reached.stdout'),
        expectedText('readxml-requires-a-backend-when-reached.stderr', { source, value_2: name }),
      );
    });
  }
});

describe('XML transform argument diagnostics', () => {
  for (const [caseNumber, call, marker, messageFixture, id] of [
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
    test.concurrent(id, async () => {
      const c = nativeCompiler();
      const message = expectedText(messageFixture);
      const statement = `CRT ${call}`;
      const source = programs('xml-transform-argument-diagnostics', `xml_${caseNumber}.b`);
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
});

describe('indices requires backend only when a query is reached', () => {
  for (const [fixtureName, id] of [
    ['indices_1.b', 'indices-1'],
    ['indices_2.b', 'indices-2'],
  ] as const) {
    test.concurrent(id, async () => {
      const c = nativeCompiler();
      const source = programs('indices-requires-backend-only-when-a-query-is-reached', fixtureName);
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
});

test.concurrent('indices requires a file variable', async () => {
  const c = nativeCompiler();
  const source = programs('indices-requires-variable.b');
  const result = await jbcc([source, '-o', c.cFile]);
  expect(result.status).toBe(1);
  expect(result.stderrText).toBe(expectedText('indices-requires-a-file-variable.stderr', { source }));
});

test.concurrent('debug reports location only when reached', async () => {
  const c = nativeCompiler();
  const source = programs('debug-missing-backend.b');
  const result = await c.compileAndRun(source);
  expect(result.status).not.toBe(0);
  expect(latin1(result.stdout)).toBe(latin1(expectedBytes('debug-reports-location-only-when-reached.stdout')));
  expect(latin1(result.stderr)).toBe(
    latin1(Buffer.from(expectedText('debug-reports-location-only-when-reached.stderr', { source }))),
  );
});

test.concurrent('CALLJ reports missing backend only when reached', async () => {
  const c = nativeCompiler();
  const source = programs('callj-missing-backend.b');
  const result = await c.compileAndRun(source);
  expect(result.status, result.stderrText).toBe(1);
  expect(latin1(result.stdout)).toBe(latin1(expectedBytes('callj-reports-missing-backend-only-when-reached.stdout')));
  expect(latin1(result.stderr)).toBe(
    latin1(Buffer.from(expectedText('callj-reports-missing-backend-only-when-reached.stderr', { source }))),
  );
});

test.concurrent('CALLJ requires setting', async () => {
  const c = nativeCompiler();
  const source = programs('callj-missing-setting.b');
  const result = await jbcc([source, '-o', c.cFile]);
  expect(result.status).toBe(1);
  expect(result.stderrText).toBe(expectedText('callj-requires-setting.stderr', { source }));
});

describe('transactions report missing backend at the call', () => {
  for (const [caseNumber, keyword, id] of [
    [1, 'TRANSTART', 'transtart-1'],
    [2, 'TRANSTART', 'transtart-2'],
    [3, 'TRANSTART', 'transtart-3'],
    [4, 'TRANSEND', 'transend'],
    [5, 'TRANSABORT', 'transabort'],
  ] as const) {
    test.concurrent(id, async () => {
      const c = nativeCompiler();
      const source = programs('transactions-report-missing-backend-at-the-call', `transactions_${caseNumber}.b`);
      const result = await c.compileAndRun(source);
      expect(result.status, result.stderrText).toBe(1);
      expect(latin1(result.stdout)).toBe(
        latin1(expectedBytes('transactions-report-missing-backend-at-the-call.stdout')),
      );
      expect(latin1(result.stderr)).toBe(
        latin1(
          Buffer.from(expectedText('transactions-report-missing-backend-at-the-call.stderr', { source, keyword })),
        ),
      );
    });
  }
});

test.concurrent('transactions require a conditional arm', async () => {
  const c = nativeCompiler();
  const source = programs('transtart-missing-arm.b');
  const result = await jbcc([source, '-o', c.cFile]);
  expect(result.status).toBe(1);
  expect(result.stderrText).toBe(expectedText('transactions-require-a-conditional-arm.stderr', { source }));
});

test.concurrent('transaction dialect reports missing backend', async () => {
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

test.concurrent('transaction start requires a conditional arm', async () => {
  const c = nativeCompiler();
  const source = programs('transaction-start-missing-arm.b');
  const result = await jbcc([source, '-o', c.cFile]);
  expect([result.status, result.stderrText]).toEqual([
    1,
    expectedText('transaction-start-requires-a-conditional-arm.stderr', { source }),
  ]);
});

test.concurrent('DEFC declarations and runtime diagnostics', async () => {
  const c = nativeCompiler();
  for (const [fixtureName, diagnostic] of [
    ['foreign_1.b', Buffer.alloc(0)],
    ['foreign_2.b', expectedBytes('defc-declarations-and-runtime-diagnostics.stderr')],
    ['foreign_3.b', expectedBytes('defc-declarations-and-runtime-diagnostics_2.stderr')],
    ['foreign_4.b', expectedBytes('defc-declarations-and-runtime-diagnostics_3.stderr')],
  ] as const) {
    const source = programs('defc-declarations-and-runtime-diagnostics', fixtureName);
    const result = await c.compileAndRun(source);
    if (diagnostic.length) {
      expect([result.status, latin1(result.stdout)]).toEqual([1, '']);
      expect(latin1(result.stderr)).toBe(latin1(Buffer.concat([Buffer.from(source), diagnostic, Buffer.from('\n')])));
    } else {
      expectRun(result, 0, expectedBytes('defc-declarations-and-runtime-diagnostics.stdout'), '');
    }
  }
});

describe('DEFC rejects invalid types and argument counts', () => {
  for (const [fixtureName, diagnosticFixture, id] of [
    ['foreign_1.b', 'defc-rejects-invalid-types-and-argument-counts.stderr', 'foreign-1'],
    ['foreign_2.b', 'defc-rejects-invalid-types-and-argument-counts_2.stderr', 'foreign-2'],
    ['foreign_3.b', 'defc-rejects-invalid-types-and-argument-counts_3.stderr', 'foreign-3'],
  ] as const) {
    test.concurrent(id, async () => {
      const c = nativeCompiler();
      const diagnostic = expectedText(diagnosticFixture);
      const source = programs('defc-rejects-invalid-types-and-argument-counts', fixtureName);
      const result = await jbcc([source, '-o', c.cFile]);
      expect(result.status).toBe(1);
      expect(result.stderrText).toBe(`${source}${diagnostic}\n`);
    });
  }
});
