// The corpus checker (tools/check_corpus.ts), API coverage
// (tools/api_coverage.ts) and the runtime object (tools/runtime_object.ts).
// The pytest twin is tests/test_corpus.py.
import { setDefaultTimeout, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import * as runtimeObject from '../tools/runtime_object.ts';
import {
  CLI,
  ROOT,
  expectedText,
  jbcc,
  latin1,
  nativeCompiler,
  run,
  runOrThrow,
  temporaryDirectory,
} from './support.ts';

// Clang compiles take longer than Bun's 5 s default when every core is busy.
setDefaultTimeout(60_000);

/** text's lines, without their line ends. */
function lines(text: string): string[] {
  return text.split('\n').slice(0, text.endsWith('\n') ? -1 : undefined);
}

const CHECK_CORPUS = [process.execPath, path.join(ROOT, 'tools/check_corpus.ts')];

/** The stdout of a command that must succeed, as text. */
async function stdoutOf(command: readonly string[]): Promise<string> {
  return (await runOrThrow(command)).stdoutText;
}

/** check_corpus's JSON report, read without checks. */
type Report = any; // any: a JSON report

/** An include lookup of a file's report. */
type IncludeLookup = { file: string; rule: string; target: string; status: string; resolved?: string; domain?: string };

/** An API of the report's api_coverage, and its forms. */
type ApiEntry = { kind: string; name: string; guide: string; nominal_arity: number; forms: ApiForm[] };
type ApiForm = {
  variant: string;
  arity: number;
  occurrences: number;
  units: number;
  c99_checked_units: number;
  jbcc_support: string;
  example: { unit: string; file: string; line: number; column: number };
};

/** The JSON report of a check_corpus command that must succeed. */
async function reportOf(command: readonly string[]): Promise<Report> {
  return JSON.parse(await stdoutOf(command)) as Report;
}

/** Make a SQLite catalog database from an SQL script. */
function makeCatalog(catalog: string, script: string): void {
  const db = new Database(catalog, { create: true });
  db.exec(script);
  db.close();
}

// --------------------------------------------------------- the corpus check

test.concurrent('corpus reports deferred reads in includes', async () => {
  const corpus = path.join(ROOT, 'tests/corpus/deferred-include-reads');
  const command = [...CHECK_CORPUS, corpus];
  const strict = await reportOf(command);
  expect(strict.files['main.b']).toEqual({
    status: 'rejected',
    diagnostic: "I_EXAMPLE:2:5: unknown variable or unsupported function 'Missing'",
  });
  const deferred = await reportOf([...command, '--defer-unassigned-reads']);
  expect(deferred.first_blockers).toEqual({});
  expect(deferred.files['main.b']).toEqual({
    status: 'translated',
    warnings: ["I_EXAMPLE:2:5: warning: read of 'Missing' before assignment is deferred to runtime"],
  });
});

test.concurrent('corpus T24 fixes apply in memory to known files', async () => {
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
  const strict = await reportOf(command);
  const reports = (await reportOf([...command, '--t24-source-fixes'])).files;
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

/** Each file of a directory (not recursive) by name, as latin1 text. */
function contents(directory: string): Record<string, string> {
  return Object.fromEntries(
    readdirSync(directory).map((name) => [name, latin1(readFileSync(path.join(directory, name)))]),
  );
}

test.concurrent('R07 corpus can apply source fixes and report include stub', async () => {
  const fixture = path.join(ROOT, 'tests/corpus/r07');
  const root = path.join(fixture, '200707-R07');
  const bp = path.join(root, 'GLOBUS.BP');
  const original = contents(bp);
  const command = [...CHECK_CORPUS, root];
  const baseline = (await reportOf(command)).files;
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
  let report = (await reportOf([...command, ...options])).files;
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

  const withRealInclude = [...command, ...options, '-I', path.join(fixture, 'real-includes')];
  report = (await reportOf(withRealInclude)).files;
  expect(report[missing]).toEqual({ status: 'translated' });
  expect(contents(bp)).toEqual(original);
});

test.concurrent('R13 corpus applies source fixes in T24 BP', async () => {
  // R13 T24.BP/STEST.AZ.PD.DATES.CHK line 63 keeps the leading-dot
  // selector seen in R10 and R07.
  const root = path.join(ROOT, 'tests/corpus/r13/201307-R13');
  const dates = 'T24.BP/STEST.AZ.PD.DATES.CHK';
  const original = readFileSync(path.join(root, dates));
  const command = [...CHECK_CORPUS, root];
  const baseline = (await reportOf(command)).files;
  expect(baseline[dates].status).toBe('rejected');

  const report = (await reportOf([...command, '--t24-source-fixes'])).files;
  expect(report[dates]).toEqual({
    status: 'translated',
    source_fixes: [{ file: dates, line: 3, column: 16, before: '.AZ.SLS.TYPE.I', after: 'AZ.SLS.TYPE.I' }],
  });
  expect(readFileSync(path.join(root, dates)).equals(original)).toBe(true);
});

test.concurrent('R19 corpus applies source fixes by path', async () => {
  // R19 AA I_DAS.AA.PRODUCT.LINE ends an EQU with a comma before the next
  // EQU line; the fix names the insert's path from the extract root.
  const root = path.join(ROOT, 'tests/corpus/r19/201809-R19');
  const source = 'AA/AA_ProductFramework/Source';
  const unit = `${source}/Private/DAS.AA.PRODUCT.LINE.b`;
  const insert = `${source}/Public/I_DAS.AA.PRODUCT.LINE`;
  const original = readFileSync(path.join(root, insert));
  const command = [...CHECK_CORPUS, root, '-I', path.join(root, source, 'Public')];
  const baseline = (await reportOf(command)).files;
  expect(baseline[unit].status).toBe('rejected');

  const report = (await reportOf([...command, '--t24-source-fixes'])).files;
  expect(report[unit]).toEqual({
    status: 'translated',
    source_fixes: [{ file: insert, line: 3, column: 48, before: ',', after: '' }],
  });
  expect(readFileSync(path.join(root, insert)).equals(original)).toBe(true);
});

test.concurrent('R19 corpus can exclude the test framework', async () => {
  const root = path.join(ROOT, 'tests/corpus/r19/201809-R19');
  const unit = 'SE/SE_TestRetail/Source/Private/TestRetail.checkBalance.b';
  const production = 'AA/AA_ProductFramework/Source/Private/DAS.AA.PRODUCT.LINE.b';
  const command = [...CHECK_CORPUS, root];
  const baseline = (await reportOf(command)).files;
  expect(baseline[unit].status).toBe('rejected');

  const report = (await reportOf([...command, '--t24-exclude-test-framework'])).files;
  expect(report[unit]).toEqual({ status: 'excluded', reason: 'T24 test framework component' });
  expect(report[production].status).toBe(baseline[production].status);
});

test.concurrent('R13 corpus can exclude local routines', async () => {
  const root = path.join(ROOT, 'tests/corpus/r13/201307-R13');
  const local = 'T24.BP/V.PL.B2LIM.NET';
  const command = [...CHECK_CORPUS, root];
  const baseline = await reportOf(command);
  expect(baseline.files[local]).toEqual({
    status: 'rejected',
    diagnostic: `${local}:2:1: include file 'I_F.PL.LOCAL.FIXTURE' not found`,
  });

  const option = ['--t24-exclude-local-routines'];
  const report = await reportOf([...command, ...option]);
  expect(report.files[local]).toEqual({ status: 'excluded', reason: 'Raiffeisen Bank Polska local routine' });
  expect(report.counts.excluded).toBe(1);
  expect('include file' in report.first_blockers).toBe(false);
});

test.concurrent('corpus report', async () => {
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

test.concurrent('corpus can summarize next name mismatch warnings', async () => {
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

test.concurrent('corpus API coverage counts parsed calls by form', async () => {
  const c = nativeCompiler();
  const fixture = path.join(ROOT, 'tests/corpus/api-coverage');
  const command = [...CHECK_CORPUS, path.join(fixture, 'corpus'), '--api-catalogue', path.join(fixture, 'spec')];
  const report = await reportOf(command);
  const apis: ApiEntry[] = report.api_coverage.apis;
  const entries = new Map(apis.map((api) => [`${api.kind}\0${api.name}`, api]));
  const entry = (kind: string, name: string) => entries.get(`${kind}\0${name}`)!;
  expect(entry('expression', 'ABS').guide).toBe('https://jbc-lang.org/pages/abs.html');
  expect(entry('expression', 'ABS').nominal_arity).toBe(1);
  expect(entry('expression', 'ABS').forms.some((form) => form.occurrences)).toBe(false);
  expect(entry('defc', 'Unused').forms).toEqual([]);
  const bitorForms = entry('expression', 'BITOR').forms;
  expect(bitorForms.length).toBe(1);
  const bitor = bitorForms[0]!;
  expect([bitor.arity, bitor.occurrences, bitor.units, bitor.c99_checked_units]).toEqual([2, 4, 3, 2]);
  expect(bitor.example).toEqual({ unit: 'main.b', file: 'I_EXAMPLE', line: 1, column: 16 });
  const nativeForms = entry('defc', 'CExample').forms;
  expect(nativeForms.length).toBe(1);
  const native = nativeForms[0]!;
  expect([native.occurrences, native.jbcc_support]).toEqual([1, 'backend required']);
  const forms = Object.fromEntries(
    entry('expression', 'ENCRYPT').forms.map((form) => [form.variant, form.jbcc_support]),
  );
  expect(forms).toEqual({
    'method 1 (ROT13)': 'ROT13 implemented',
    'method 4 (Base64)': 'backend required',
  });
  const reportPath = path.join(c.directory, 'coverage.json');
  writeFileSync(reportPath, JSON.stringify(report));
  const markdown = await stdoutOf([process.execPath, path.join(ROOT, 'tools/api_coverage.ts'), reportPath]);
  expect(markdown).toContain('The `corpus` corpus scan passed strict C99 checking');
  expect(markdown).toContain(expectedText('corpus-api-coverage-counts-parsed-calls-by-form.stdout'));
  expect(markdown).toContain(expectedText('corpus-api-coverage-counts-parsed-calls-by-form_2.stdout'));
});

test.concurrent('corpus uses T24 catalog kinds for selected extract', async () => {
  const c = nativeCompiler();
  const fixture = path.join(ROOT, 'tests/corpus/file-catalog');
  const catalog = path.join(c.directory, 'catalog.sqlite');
  makeCatalog(catalog, readFileSync(path.join(fixture, 'catalog.sql'), 'utf8'));
  const root = path.join(fixture, 'sample-r07');
  const command = [...CHECK_CORPUS, root, '--t24-catalog', catalog];
  const report = await reportOf(command);
  expect(report.counts).toEqual({ 'C header': 1, 'include fragment': 1, translated: 2 });
  expect(report.files['GLOBUS.BP/Constants.h'].status).toBe('include fragment');
  expect(report.files['GLOBUS.BP/Native.h'].status).toBe('C header');
  expect(report.files['GLOBUS.BP/I_Unit'].status).toBe('translated');
  expect(report.files['GLOBUS.BP/Main.b'].status).toBe('translated');
});

test.concurrent('corpus index resolves and reports component includes', async () => {
  const c = nativeCompiler();
  const fixture = path.join(ROOT, 'tests/corpus/indexed-includes');
  const catalog = path.join(c.directory, 'catalog.sqlite');
  makeCatalog(catalog, readFileSync(path.join(fixture, 'catalog.sql'), 'utf8'));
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
  const report = await reportOf(command);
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
  expect(traces.map((e: IncludeLookup) => [e.file, e.rule, e.resolved])).toEqual([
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

test.concurrent('corpus generates domain inserts from catalogued classes', async () => {
  const c = nativeCompiler();
  const fixture = path.join(ROOT, 'tests/corpus/domain-inserts');
  const catalog = path.join(c.directory, 'catalog.sqlite');
  makeCatalog(catalog, readFileSync(path.join(fixture, 'catalog.sql'), 'utf8'));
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
  let report = await reportOf(command);
  expect(report.counts).toEqual({ translated: 1, rejected: 2 });
  expect(report.include_lookups).toEqual({ generated: 1, resolved: 1, missing: 1, ambiguous: 1 });
  const files = report.files;
  const uses = 'Shop/Shop_Orders/Source/Private/Uses.b';
  const domain = 'Shop/Shop_Orders/Definition/OrderDomain.domain';
  expect(files[uses].include_lookups.map((e: IncludeLookup) => [e.target, e.status, e.domain ?? null])).toEqual([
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
  report = await reportOf(without);
  expect(report.files[uses].include_lookups[0].status).toBe('missing');

  const excluded = (await reportOf([...command, '--t24-exclude-missing-domains'])).files;
  expect(excluded['Shop/Shop_Orders/Source/Private/Missing.b'].status).toBe('excluded');
  expect(excluded['Shop/Shop_Orders/Source/Private/Missing.b'].reason).toBe(
    'generated insert I_OrderService_Unknown has no .domain class in the dump',
  );
  expect(excluded[uses].status).toBe(files[uses].status);
  expect(excluded['Shop/Shop_Orders/Source/Private/Ambiguous.b'].status).toBe('rejected');
});

test.concurrent('corpus checks qualified component signatures', async () => {
  const c = nativeCompiler();
  const fixture = path.join(ROOT, 'tests/corpus/component-calls');
  const catalog = path.join(c.directory, 'catalog.sqlite');
  makeCatalog(catalog, readFileSync(path.join(fixture, 'catalog.sql'), 'utf8'));
  const command = [
    ...CHECK_CORPUS,
    path.join(fixture, 'sample-r19'),
    '--t24-catalog',
    catalog,
    '--t24-component-calls',
    '-j',
    '2',
  ];
  const report = await reportOf(command);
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

test.concurrent('corpus can stub void results for testing', async () => {
  const c = nativeCompiler();
  const fixture = path.join(ROOT, 'tests/corpus/component-calls');
  const catalog = path.join(c.directory, 'catalog.sqlite');
  makeCatalog(catalog, readFileSync(path.join(fixture, 'catalog.sql'), 'utf8'));
  const command = [
    ...CHECK_CORPUS,
    path.join(fixture, 'sample-r19'),
    '--t24-catalog',
    catalog,
    '--t24-component-calls',
    '--t24-stub-void-results',
  ];
  const report = await reportOf(command);
  expect(report.files['VoidExpression.b']).toEqual({
    status: 'translated',
    package_directives: report.files['VoidExpression.b'].package_directives,
    warnings: [
      'VoidExpression.b:2:5: warning: component method ' +
        "'Shop.Prices.setCurrent' has no return value; using 0 for testing",
    ],
  });
  expect(report.files['WrongArity.b'].status).toBe('rejected');

  const relaxed = (await reportOf([...command, '--t24-relax-access'])).files['PrivateAccess.b'];
  expect(relaxed.status).toBe('translated');
  expect(relaxed.warnings).toEqual([
    "PrivateAccess.b:2:1: warning: component member 'Shop.Prices.Reset' " + 'has private access; allowed for testing',
  ]);

  const stubbed = (await reportOf([...command, '--t24-stub-members'])).files['StubbedMember.b'];
  expect(stubbed.status).toBe('translated');
  expect(stubbed.warnings).toEqual([
    'StubbedMember.b:3:10: warning: component member ' + "'TF.L3Helper.testPublishedMethod' is stubbed for testing",
  ]);
});

test.concurrent('corpus report can preserve source bytes', async () => {
  const corpus = path.join(ROOT, 'tests/corpus/legacy-include-bytes');
  const command = [...CHECK_CORPUS, corpus];
  let report = await reportOf(command);
  expect(report.counts).toEqual({ encoding: 1, 'include fragment': 1 });
  expect(report.files['main.b']).toEqual({
    status: 'encoding',
    diagnostic: 'I_SHARED:1:10: invalid UTF-8 at byte 0xfd',
  });
  report = await reportOf([...command, '--source-encoding', 'bytes']);
  expect(report.counts).toEqual({ translated: 1, 'include fragment': 1 });
});

test.concurrent('corpus matrix signatures', async () => {
  const c = nativeCompiler();
  writeFileSync(path.join(c.directory, 'forward'), 'SUBROUTINE F(MAT A)\nCALL EXT(MAT A)\nIF 0 THEN CALL F(MAT A)\n');
  writeFileSync(path.join(c.directory, 'mixed'), 'DIM A(1)\nCALL EXT(MAT A)\nCALL EXT(A(1))\n');
  const result = await runOrThrow([...CHECK_CORPUS, c.directory]);
  const files = JSON.parse(result.stdoutText).files;
  expect(files.forward.status).toBe('translated');
  expect(files.mixed.diagnostic).toContain('mixed:3:6: external calls disagree on signature');
});

test.concurrent('corpus checks external arities and reports the linkage conflict', async () => {
  const c = nativeCompiler();
  const source = path.join(c.directory, 'caller');
  writeFileSync(source, "CALL Report('')\nCALL Report\n");
  const command = [...CHECK_CORPUS, c.directory];
  let report = await reportOf(command);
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
  report = await reportOf(command);
  expect(report.files.caller).toEqual({
    status: 'rejected',
    diagnostic: 'caller:2:6: recursive call has incompatible signature',
  });
});

test.concurrent('corpus checks a unit with named COMMON alone', async () => {
  // A unit rendered alone, as the corpus checker renders each one, has
  // no jbc_common_size: only a linked program sizes its COMMON blocks
  // (tests/tafc/common-members.b). R12 showed it: every unit with a named
  // COMMON failed strict C checking.
  const c = nativeCompiler();
  writeFileSync(path.join(c.directory, 'SHARED.b'), 'SUBROUTINE SHARED\nCOMMON /BLOCK/ A, B\nA = 1\nRETURN\nEND\n');
  const report = await reportOf([...CHECK_CORPUS, c.directory]);
  expect(report.files['SHARED.b']).toEqual({ status: 'translated' });
});

// ------------------------------------------------------- the runtime object

test.concurrent('runtime object makes program hooks public', () => {
  // With the runtime precompiled, a hook it declares and the program
  // defines, such as jbc_utf_call_target, loses its static.
  const program = Buffer.from('static int jbc_utf_call_target(int n)\n{\n}\nstatic int other(void);\n');
  expect(latin1(runtimeObject.thinProgram(program, new Set(['jbc_utf_call_target'])))).toBe(
    '#include "jbcc-runtime.h"\nint jbc_utf_call_target(int n)\n{\n}\nstatic int other(void);\n',
  );
});

test.concurrent('runtime header declares every public function', () => {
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

test.concurrent.skipIf(!runtimeObject.clangAvailable())('runtime object keeps report output', async () => {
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
  const objects = new runtimeObject.RuntimeObjects(path.join(tmp, 'runtime'), flags);
  const [features, program] = objects.split(readFileSync(generated))!;
  expect(features.includes('JBC_REPORT')).toBe(true);
  const [directory, hooks] = objects.forFeatures(features);
  const thin = path.join(tmp, 'program.c');
  writeFileSync(thin, runtimeObject.thinProgram(program, hooks));
  const binary = path.join(tmp, 'program');
  await runOrThrow([
    'cc',
    ...flags,
    ...runtimeObject.includeFlags(directory),
    thin,
    path.join(directory, runtimeObject.OBJECT),
    '-lm',
    '-o',
    binary,
  ]);
  const result = await run([binary], { timeout: 5 });
  expect(latin1(result.stdout)).toBe(latin1(readFileSync(source.replace(/\.b$/, '.stdout'))));
});
