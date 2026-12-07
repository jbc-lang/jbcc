// Compile-time and runtime diagnostics, the preprocessor, source encodings
// and byte conversions. The pytest twin is tests/test_diagnostics.py.
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { ROOT, expectRun, expectedBytes, expectedText, headerOptions, jbcc, nativeCompiler } from './support.ts';

// Clang compiles take longer than Bun's 5 s default when every core is busy.
setDefaultTimeout(60_000);

// ------------------------------------------------------------- helpers

function bytes(text: string): Buffer {
  return Buffer.from(text, 'latin1');
}

function utf8(text: string): Buffer {
  return Buffer.from(text, 'utf8');
}

const EMPTY = Buffer.alloc(0);

/** Every byte but 0, in order. */
const NONZERO_BYTES = Buffer.from(Array.from({ length: 255 }, (_, i) => i + 1));

/** CP037_TO_LATIN1[b] is the latin-1 byte of EBCDIC code page 037's byte b:
 * code page 037 maps its 256 bytes onto U+0000..U+00FF. */
const CP037_TO_LATIN1 = Buffer.from(
  '000102039c09867f978d8e0b0c0d0e0f101112139d8508871819928f1c1d1e1f' +
    '80818283840a171b88898a8b8c050607909116939495960498999a9b14159e1a' +
    '20a0e2e4e0e1e3e5e7f1a22e3c282b7c26e9eaebe8edeeefecdf21242a293bac' +
    '2d2fc2c4c0c1c3c5c7d1a62c255f3e3ff8c9cacbc8cdcecfcc603a2340273d22' +
    'd8616263646566676869abbbf0fdfeb1b06a6b6c6d6e6f707172aabae6b8c6a4' +
    'b57e737475767778797aa1bfd0dddeae5ea3a5b7a9a7b6bcbdbe5b5dafa8b4d7' +
    '7b414243444546474849adf4f6f2f3f57d4a4b4c4d4e4f505152b9fbfcf9faff' +
    '5cf7535455565758595ab2d4d6d2d3d530313233343536373839b3dbdcd9da9f',
  'hex',
);
const LATIN1_TO_CP037 = Buffer.alloc(256);
for (let b = 0; b < 256; b++) LATIN1_TO_CP037[CP037_TO_LATIN1[b]!] = b;

/** EBCDIC (code page 037) bytes as latin-1. */
function cp037ToLatin1(data: Buffer): Buffer {
  return Buffer.from(Array.from(data, (b) => CP037_TO_LATIN1[b]!));
}

/** Latin-1 bytes as EBCDIC (code page 037). */
function latin1ToCp037(data: Buffer): Buffer {
  return Buffer.from(Array.from(data, (b) => LATIN1_TO_CP037[b]!));
}

// ---------------------------------------------------------------- tests

const PRESERVE_CASES: [string, string, string][] = [
  ['invalid_1.b', 'diagnostics-preserve-existing-output.stderr', 'invalid-1-n-2'],
  ['invalid_2.b', 'diagnostics-preserve-existing-output_2.stderr', 'invalid-2-begin-case'],
  ['invalid_3.b', 'diagnostics-preserve-existing-output_3.stderr', 'invalid-3-begin-case'],
  ['invalid_4.b', 'diagnostics-preserve-existing-output_2.stderr', 'invalid-4-begin-case-end-case'],
  ['invalid_7.b', 'diagnostics-preserve-existing-output_6.stderr', 'invalid-7-call-f-1'],
  ['invalid_8.b', 'diagnostics-preserve-existing-output_7.stderr', 'invalid-8-call-f-1'],
  ['invalid_9.b', 'diagnostics-preserve-existing-output_8.stderr', 'invalid-9-call-f-1'],
  ['invalid_10.b', 'diagnostics-preserve-existing-output_9.stderr', 'invalid-10-open-f-x-else-stop'],
  ['invalid_11.b', 'diagnostics-preserve-existing-output_10.stderr', 'invalid-11-open-x-else-stop'],
  ['invalid_12.b', 'diagnostics-preserve-existing-output_11.stderr', 'invalid-12-rewind-on-2'],
  ['invalid_13.b', 'diagnostics-preserve-existing-output_12.stderr', 'invalid-13-readt-x'],
  ['invalid_14.b', 'diagnostics-preserve-existing-output_13.stderr', 'invalid-14-writet-x'],
  ['invalid_15.b', 'diagnostics-preserve-existing-output_14.stderr', 'invalid-15-weof'],
  ['invalid_16.b', 'diagnostics-preserve-existing-output_15.stderr', 'invalid-16-debug-1'],
  ['invalid_17.b', 'diagnostics-preserve-existing-output_16.stderr', 'invalid-17-if-1-then-crt-1'],
  ['invalid_18.b', 'diagnostics-preserve-existing-output_17.stderr', 'invalid-18-crt-done'],
  ['invalid_20.b', 'diagnostics-preserve-existing-output_19.stderr', 'invalid-20-program'],
  ['invalid_21.b', 'diagnostics-preserve-existing-output_20.stderr', 'invalid-21-function-f'],
  ['invalid_22.b', 'diagnostics-preserve-existing-output_21.stderr', 'invalid-22-program-one-two'],
  ['invalid_23.b', 'diagnostics-preserve-existing-output_22.stderr', 'invalid-23-n-1'],
  ['invalid_24.b', 'diagnostics-preserve-existing-output_22.stderr', 'invalid-24-n-1'],
  ['invalid_25.b', 'diagnostics-preserve-existing-output_23.stderr', 'invalid-25-go-1'],
  ['invalid_26.b', 'diagnostics-preserve-existing-output_24.stderr', 'invalid-26-program-goto'],
  ['invalid_27.b', 'diagnostics-preserve-existing-output_19.stderr', 'invalid-27-crt-1'],
  ['invalid_28.b', 'diagnostics-preserve-existing-output_25.stderr', 'invalid-28-crt-unknown.function-3'],
  ['invalid_30.b', 'diagnostics-preserve-existing-output_27.stderr', 'invalid-30-id-1'],
  ['invalid_31.b', 'diagnostics-preserve-existing-output_28.stderr', 'invalid-31-filename-1'],
  ['invalid_32.b', 'diagnostics-preserve-existing-output_29.stderr', 'invalid-32-readnext-userno-else-stop'],
  ['invalid_33.b', 'diagnostics-preserve-existing-output_30.stderr', 'invalid-33-read-userno-from-key-else-abort'],
  ['invalid_34.b', 'diagnostics-preserve-existing-output_31.stderr', 'invalid-34-crt-rnd'],
  ['invalid_35.b', 'diagnostics-preserve-existing-output_32.stderr', 'invalid-35-crt-dround-1-2-3'],
  ['invalid_36.b', 'diagnostics-preserve-existing-output_33.stderr', 'invalid-36-crt-adds-x'],
  ['invalid_37.b', 'diagnostics-preserve-existing-output_34.stderr', 'invalid-37-crt-subs-1'],
  ['invalid_38.b', 'diagnostics-preserve-existing-output_35.stderr', 'invalid-38-crt-muls-1-2-3'],
  ['invalid_41.b', 'diagnostics-preserve-existing-output_38.stderr', 'invalid-41-crt-sdiv-1'],
  ['invalid_42.b', 'diagnostics-preserve-existing-output_38.stderr', 'invalid-42-crt-sdiv-1-2-3-4'],
  ['invalid_43.b', 'diagnostics-preserve-existing-output_39.stderr', 'invalid-43-crt-divs-1'],
  ['invalid_44.b', 'diagnostics-preserve-existing-output_40.stderr', 'invalid-44-crt-cats-x'],
  ['invalid_45.b', 'diagnostics-preserve-existing-output_41.stderr', 'invalid-45-crt-compare-x'],
  ['invalid_46.b', 'diagnostics-preserve-existing-output_42.stderr', 'invalid-46-crt-nes-1-2-3'],
  ['invalid_47.b', 'diagnostics-preserve-existing-output_43.stderr', 'invalid-47-crt-eqs-x'],
  ['invalid_48.b', 'diagnostics-preserve-existing-output_44.stderr', 'invalid-48-crt-num'],
  ['invalid_49.b', 'diagnostics-preserve-existing-output_44.stderr', 'invalid-49-crt-num-1-2'],
  ['invalid_50.b', 'diagnostics-preserve-existing-output_45.stderr', 'invalid-50-crt-iconv-20121231'],
  ['invalid_51.b', 'diagnostics-preserve-existing-output_46.stderr', 'invalid-51-crt-fields-x'],
  ['invalid_52.b', 'diagnostics-preserve-existing-output_47.stderr', 'invalid-52-crt-group-x'],
  ['invalid_53.b', 'diagnostics-preserve-existing-output_47.stderr', 'invalid-53-crt-group-x-1-1-1'],
  ['invalid_54.b', 'diagnostics-preserve-existing-output_48.stderr', 'invalid-54-crt-str-x'],
  ['invalid_55.b', 'diagnostics-preserve-existing-output_49.stderr', 'invalid-55-crt-bytelen'],
  ['invalid_56.b', 'diagnostics-preserve-existing-output_50.stderr', 'invalid-56-crt-utf8'],
  ['invalid_57.b', 'diagnostics-preserve-existing-output_51.stderr', 'invalid-57-crt-latin1-a-b'],
  ['invalid_58.b', 'diagnostics-preserve-existing-output_52.stderr', 'invalid-58-crt-lendp'],
  ['invalid_59.b', 'diagnostics-preserve-existing-output_52.stderr', 'invalid-59-crt-lendp-a-b'],
  ['invalid_60.b', 'diagnostics-preserve-existing-output_53.stderr', 'invalid-60-crt-itype'],
  ['invalid_61.b', 'diagnostics-preserve-existing-output_53.stderr', 'invalid-61-crt-itype-a-b'],
  ['invalid_62.b', 'diagnostics-preserve-existing-output_54.stderr', 'invalid-62-crt-replace-a-1-x'],
  ['invalid_63.b', 'diagnostics-preserve-existing-output_55.stderr', 'invalid-63-crt-dquote'],
  ['invalid_64.b', 'diagnostics-preserve-existing-output_56.stderr', 'invalid-64-crt-squote-1-2'],
  ['invalid_65.b', 'diagnostics-preserve-existing-output_57.stderr', 'invalid-65-crt-ln'],
  ['invalid_66.b', 'diagnostics-preserve-existing-output_58.stderr', 'invalid-66-crt-exp'],
  ['invalid_67.b', 'diagnostics-preserve-existing-output_59.stderr', 'invalid-67-crt-sqrt-1-2'],
  ['invalid_68.b', 'diagnostics-preserve-existing-output_60.stderr', 'invalid-68-crt-pwr-2'],
  ['invalid_69.b', 'diagnostics-preserve-existing-output_61.stderr', 'invalid-69-crt-summation-1-2'],
  ['invalid_70.b', 'diagnostics-preserve-existing-output_62.stderr', 'invalid-70-crt-trims-a-b'],
  ['invalid_71.b', 'diagnostics-preserve-existing-output_63.stderr', 'invalid-71-crt-trimbs'],
  ['invalid_72.b', 'diagnostics-preserve-existing-output_64.stderr', 'invalid-72-crt-trimfs-a-b'],
  ['invalid_73.b', 'diagnostics-preserve-existing-output_65.stderr', 'invalid-73-crt-rem-1'],
  ['invalid_74.b', 'diagnostics-preserve-existing-output_66.stderr', 'invalid-74-crt-mod-1'],
  ['invalid_75.b', 'diagnostics-preserve-existing-output_67.stderr', 'invalid-75-crt-left-x'],
  ['invalid_76.b', 'diagnostics-preserve-existing-output_68.stderr', 'invalid-76-crt-right-x-1-2'],
  ['invalid_77.b', 'diagnostics-preserve-existing-output_69.stderr', 'invalid-77-crt-delete-a'],
  ['invalid_78.b', 'diagnostics-preserve-existing-output_69.stderr', 'invalid-78-crt-delete-a-1-2-3-4'],
  ['invalid_79.b', 'diagnostics-preserve-existing-output_70.stderr', 'invalid-79-crt-extract-a'],
  ['invalid_80.b', 'diagnostics-preserve-existing-output_70.stderr', 'invalid-80-crt-extract-a-1-2-3-4'],
  ['invalid_81.b', 'diagnostics-preserve-existing-output_71.stderr', 'invalid-81-crt-minimum'],
  ['invalid_82.b', 'diagnostics-preserve-existing-output_72.stderr', 'invalid-82-crt-maximum-1-2'],
  ['invalid_83.b', 'diagnostics-preserve-existing-output_73.stderr', 'invalid-83-crt-substrings-x-1'],
  ['invalid_84.b', 'diagnostics-preserve-existing-output_74.stderr', 'invalid-84-crt-splice-a-b'],
  ['invalid_85.b', 'diagnostics-preserve-existing-output_75.stderr', 'invalid-85-crt-trimf'],
  ['invalid_86.b', 'diagnostics-preserve-existing-output_76.stderr', 'invalid-86-crt-trimb-a-b'],
  ['invalid_87.b', 'diagnostics-preserve-existing-output_77.stderr', 'invalid-87-crt-alpha'],
  ['invalid_88.b', 'diagnostics-preserve-existing-output_77.stderr', 'invalid-88-crt-alpha-a-b'],
  ['invalid_89.b', 'diagnostics-preserve-existing-output_78.stderr', 'invalid-89-crt-isalpha'],
  ['invalid_90.b', 'diagnostics-preserve-existing-output_79.stderr', 'invalid-90-crt-isdigit-1-2'],
  ['invalid_91.b', 'diagnostics-preserve-existing-output_80.stderr', 'invalid-91-crt-neg'],
  ['invalid_92.b', 'diagnostics-preserve-existing-output_80.stderr', 'invalid-92-crt-neg-1-2'],
  ['invalid_93.b', 'diagnostics-preserve-existing-output_81.stderr', 'invalid-93-crt-upcase'],
  ['invalid_94.b', 'diagnostics-preserve-existing-output_82.stderr', 'invalid-94-crt-lowcase-1-2'],
  ['invalid_95.b', 'diagnostics-preserve-existing-output_83.stderr', 'invalid-95-crt-getenv-x-1'],
  ['invalid_96.b', 'diagnostics-preserve-existing-output_84.stderr', 'invalid-96-crt-putenv-a-b'],
  ['invalid_97.b', 'diagnostics-preserve-existing-output_85.stderr', 'invalid-97-r-1-2'],
  ['invalid_98.b', 'diagnostics-preserve-existing-output_86.stderr', 'invalid-98-r-1-2-3-4-0'],
  ['invalid_99.b', 'diagnostics-preserve-existing-output_87.stderr', 'invalid-99-close'],
  ['invalid_100.b', 'diagnostics-preserve-existing-output_88.stderr', 'invalid-100-close-f-g-on-error-null'],
  ['invalid_101.b', 'diagnostics-preserve-existing-output_25.stderr', 'invalid-101-crt-date-1'],
  ['invalid_102.b', 'diagnostics-preserve-existing-output_25.stderr', 'invalid-102-crt-time-1'],
  ['invalid_103.b', 'diagnostics-preserve-existing-output_25.stderr', 'invalid-103-crt-timedate-1'],
  ['invalid_104.b', 'diagnostics-preserve-existing-output_89.stderr', 'invalid-104-for-i-1-to-2'],
  ['invalid_105.b', 'diagnostics-preserve-existing-output_90.stderr', 'invalid-105-loop-while-0'],
  ['invalid_106.b', 'diagnostics-preserve-existing-output_24.stderr', 'invalid-106-if-0-then-x-1'],
];

describe('diagnostics preserve existing output', () => {
  for (const [fixtureName, locationFixture, id] of PRESERVE_CASES) {
    test.concurrent(id, async () => {
      const c = nativeCompiler();
      const location = expectedText(locationFixture);
      const source = path.join(ROOT, 'tests/programs/diagnostics-preserve-existing-output', fixtureName);
      writeFileSync(c.cFile, 'previous output');
      const result = await jbcc([...headerOptions([source]), '--reject-unassigned-reads', source, '-o', c.cFile]);
      expect(result.status).not.toBe(0);
      expect(result.stderrText).toContain(source + location);
      expect(readFileSync(c.cFile, 'utf8')).toBe('previous output');
    });
  }
});

describe('period label diagnostics', () => {
  for (const [fixtureName, locationFixture, id] of [
    ['period_1.b', 'period-label-diagnostics.stderr', 'period-1'],
    ['period_2.b', 'period-label-diagnostics_2.stderr', 'period-2'],
  ] as const) {
    test.concurrent(id, async () => {
      const c = nativeCompiler();
      const location = expectedText(locationFixture);
      const source = path.join(ROOT, 'tests/programs/period-label-diagnostics', fixtureName);
      const result = await jbcc([source, '-o', c.cFile]);
      expect(result.status).not.toBe(0);
      expect(result.stderrText).toContain(source + location);
    });
  }
});

describe('comparison signs keep reference spacing rules', () => {
  for (const [fixtureName, column, id] of [
    ['compare_1.b', 7, 'compare-1'],
    ['compare_2.b', 9, 'compare-2'],
    ['compare_3.b', 9, 'compare-3'],
  ] as const) {
    test.concurrent(id, async () => {
      const c = nativeCompiler();
      const source = path.join(ROOT, 'tests/programs/comparison-signs-keep-reference-spacing-rules', fixtureName);
      const result = await jbcc([source, '-o', c.cFile]);
      expect(result.status).toBe(1);
      expect(result.stderrText).toBe(
        expectedText('comparison-signs-keep-reference-spacing-rules.stderr', { source, column }),
      );
    });
  }
});

test.concurrent('cipher diagnostics', async () => {
  const c = nativeCompiler();
  const fixtures = path.join(ROOT, 'tests/programs/cipher-diagnostics');
  for (const [index, fn] of ['ENCRYPT', 'DECRYPT'].entries()) {
    const caseNumber = index + 1;
    for (const method of [5]) {
      const source = path.join(fixtures, `${fn.toLowerCase()}-${method}.b`);
      const result = await c.compileAndRun(source);
      const label = `function=${fn} method=${method}`;
      expect([result.status, result.stdout.toString('latin1')], label).toEqual([
        1,
        expectedBytes('cipher-diagnostics.stdout').toString('latin1'),
      ]);
      expect(result.stderr.toString('latin1'), label).toBe(
        utf8(expectedText('cipher-diagnostics.stderr', { source, function: fn })).toString('latin1'),
      );
    }

    const source = path.join(fixtures, `crypt_${caseNumber}.b`);
    const result = await jbcc([source, '-o', c.cFile]);
    expect(result.status, fn).toBe(1);
    expect(result.stderrText, fn).toBe(expectedText('cipher-diagnostics_2.stderr', { source, function: fn }));
  }
});

test.concurrent('hexadecimal conversion diagnostics', async () => {
  const c = nativeCompiler();
  for (const [fixtureName, fn] of [
    ['hex-variant-2_1.b', 'DTX'],
    ['hex-variant-2_2.b', 'XTD'],
  ]) {
    const source = path.join(ROOT, 'tests/programs/hexadecimal-conversion-diagnostics', fixtureName!);
    const result = await jbcc([source, '-o', c.cFile]);
    expect(result.status, fixtureName).not.toBe(0);
    expect(result.stderrText, fixtureName).toContain(
      expectedText('hexadecimal-conversion-diagnostics_2.stderr', { source, function: fn }),
    );
  }
});

test.concurrent('lit equates expand quoted source', async () => {
  const c = nativeCompiler();
  const main = path.join(ROOT, 'tests/programs/lit-equates-expand-quoted-source/main.b');
  const show = path.join(ROOT, 'tests/programs/lit-equates-expand-quoted-source/show.b');
  const result = await c.compileAndRun([main, show]);
  expectRun(result, 0, expectedBytes('lit-equates-expand-quoted-source.stdout'), EMPTY);
});

test.concurrent('lit equate diagnostic points inside definition', async () => {
  const c = nativeCompiler();
  const definition = 'EQUATE BROKEN LIT "CRT MISSING"';
  const include = path.join(ROOT, 'tests/programs/lit-equate-diagnostic-points-inside-definition/I_INVALID');
  const source = path.join(ROOT, 'tests/programs/lit-equate-diagnostic-points-inside-definition/main.b');
  const result = await jbcc(['--reject-unassigned-reads', source, '-o', path.join(c.directory, 'main.c')]);
  expect(result.status).not.toBe(0);
  expect(
    result.stderr.includes(
      utf8(
        expectedText('lit-equate-diagnostic-points-inside-definition.stderr', {
          include,
          value_2: definition.indexOf('MISSING') + 1,
        }),
      ),
    ),
    result.stderrText,
  ).toBe(true);
});

test.concurrent('preprocessor conditionals and include guards', async () => {
  const c = nativeCompiler();
  const source = path.join(ROOT, 'tests/programs/preprocessor-conditionals-and-include-guards/guarded.b');
  const result = await c.compileAndRun(source);
  expectRun(result, 0, expectedBytes('preprocessor-conditionals-and-include-guards.stdout'), EMPTY);
});

describe('preprocessor conditional diagnostics', () => {
  for (const [variant, locationFixture] of [
    ['1', 'preprocessor-conditional-diagnostics.stderr'],
    ['2', 'preprocessor-conditional-diagnostics_2.stderr'],
    ['3', 'preprocessor-conditional-diagnostics_3.stderr'],
    ['4', 'preprocessor-conditional-diagnostics_4.stderr'],
    ['5', 'preprocessor-conditional-diagnostics_5.stderr'],
  ] as const) {
    test.concurrent(variant, async () => {
      const c = nativeCompiler();
      const fixtures = path.join(ROOT, 'tests/programs/preprocessor-conditional-diagnostics');
      const source = path.join(fixtures, 'main.b');
      const location = expectedText(locationFixture);
      const include = path.join(fixtures, variant, 'I_BAD');
      const result = await jbcc(['-I', path.dirname(include), source, '-o', c.cFile]);
      expect(result.status).not.toBe(0);
      expect(result.stderrText).toContain(include + location);
    });
  }
});

test.concurrent('duplicate package keeps the first', async () => {
  // jpp takes a second $PACKAGE too (TAFC PB201214).
  const c = nativeCompiler();
  const source = path.join(ROOT, 'tests/programs/duplicate-package.b');
  const result = await c.compileAndRun(source);
  expect([result.status, result.stdout.toString('latin1')]).toEqual([0, 'unreachable\n']);
});

test.concurrent('source encoding preserves legacy and UTF-8 literal bytes', async () => {
  const c = nativeCompiler();
  const directory = path.join(ROOT, 'tests/programs/source-encoding-preserves-legacy-and-utf8-literal-bytes');
  const source = path.join(directory, 'main.b');
  const routine = path.join(directory, 'show.b');
  const result = await c.compileAndRun([source, routine], { options: ['--source-encoding', 'bytes'] });
  expectRun(result, 0, expectedBytes('source-encoding-preserves-legacy-and-utf8-literal-bytes.stdout'), EMPTY);
});

test.concurrent('source NUL is ignored in comments', async () => {
  const c = nativeCompiler();
  const source = path.join(ROOT, 'tests/programs/source-nul-is-ignored-in-comments/main.b');
  const result = await c.compileAndRun(source);
  expectRun(result, 0, expectedBytes('source-nul-is-ignored-in-comments.stdout'), EMPTY);
});

describe('source NUL reports its location in active text', () => {
  for (const [variant, column] of [
    ['1', 10],
    ['2', 12],
    ['3', 11],
    ['4', 17],
  ] as const) {
    test.concurrent(variant, async () => {
      const c = nativeCompiler();
      const fixtures = path.join(ROOT, 'tests/programs/source-nul-reports-its-location-in-active-text');
      const source = path.join(fixtures, 'main.b');
      const include = path.join(fixtures, variant, 'I_VALUE');
      const result = await jbcc(['-I', path.dirname(include), source, '-o', c.cFile]);
      expect(result.status).toBe(1);
      expect(result.stderrText).toBe(
        expectedText('source-nul-reports-its-location-in-active-text.stderr', { include, column }),
      );
    });
  }
});

test.concurrent('default source encoding reports invalid UTF-8 in an include', async () => {
  const c = nativeCompiler();
  const directory = path.join(ROOT, 'tests/programs/default-source-encoding-reports-invalid-utf8-in-an-include');
  const source = path.join(directory, 'main.b');
  const prefix = '* étoile ';
  const include = path.join(directory, 'I_SHARED');
  const result = await jbcc([source, '-o', c.cFile]);
  expect(result.status).toBe(1);
  expect(result.stderrText).toBe(
    expectedText('default-source-encoding-reports-invalid-utf8-in-an-include.stderr', {
      include,
      value_2: [...prefix].length + 1,
    }),
  );
  expect(existsSync(c.cFile)).toBe(false);
});

test.concurrent('ASCII and EBCDIC', async () => {
  const c = nativeCompiler();
  writeFileSync(path.join(c.directory, 'hello'), Buffer.from('c8859393964091c2c3', 'hex'));
  const data = NONZERO_BYTES;
  writeFileSync(path.join(c.directory, 'bytes'), data);
  const result = await c.compileAndRun(path.join(ROOT, 'tests/io/ebcdic.b'), { cwd: c.directory });
  const expected = Buffer.concat([
    expectedBytes('ascii-and-ebcdic.stdout'),
    cp037ToLatin1(data),
    latin1ToCp037(data),
    data,
    data,
    expectedBytes('ascii-and-ebcdic_2.stdout'),
  ]);
  expectRun(result, 0, expected, EMPTY);
});

describe('ASCII and EBCDIC argument counts', () => {
  for (const [fixtureName, name, id] of [
    ['invalid_1.b', 'ASCII', 'invalid-1'],
    ['invalid_2.b', 'EBCDIC', 'invalid-2'],
  ] as const) {
    test.concurrent(id, async () => {
      const c = nativeCompiler();
      const source = path.join(ROOT, 'tests/programs/ascii-and-ebcdic-argument-counts', fixtureName);
      const result = await jbcc([source, '-o', c.cFile]);
      expect(result.status).not.toBe(0);
      expect(result.stderrText).toContain(
        expectedText('ascii-and-ebcdic-argument-counts.stderr', { source, value_2: name }),
      );
    });
  }
});

test.concurrent('UTF-8 and latin-1 round trip all nonzero bytes', async () => {
  const c = nativeCompiler();
  const data = NONZERO_BYTES;
  writeFileSync(path.join(c.directory, 'input'), data);
  const source = path.join(ROOT, 'tests/programs/utf8-and-latin1-round-trip-all-nonzero-bytes.b');
  const result = await c.compileAndRun(source, { cwd: c.directory });
  const expected = Buffer.concat([
    utf8(data.toString('latin1')),
    data,
    expectedBytes('utf8-and-latin1-round-trip-all-nonzero-bytes.stdout'),
  ]);
  expectRun(result, 0, expected, EMPTY);
});

describe('latin-1 rejects malformed and unrepresentable UTF-8', () => {
  for (const fixtureName of ['encoding_1.b', 'encoding_2.b', 'encoding_3.b', 'encoding_4.b', 'encoding_5.b']) {
    test.concurrent(`${fixtureName.replace('_', '-').replace(/\.b$/, '')}`, async () => {
      const c = nativeCompiler();
      const source = path.join(ROOT, 'tests/programs/latin1-rejects-malformed-and-unrepresentable-utf8', fixtureName);
      const result = await c.compileAndRun(source);
      expect(result.status).toBe(1);
      expect(result.stdout.toString('latin1')).toBe('');
      expect(result.stderr.toString('latin1')).toBe(
        utf8(expectedText('latin1-rejects-malformed-and-unrepresentable-utf8.stderr', { source })).toString('latin1'),
      );
    });
  }
});

test.concurrent('seq reads block bytes', async () => {
  const c = nativeCompiler();
  writeFileSync(path.join(c.directory, 'input'), bytes('\x01\xfeAB'));
  const source = path.join(ROOT, 'tests/programs/seq-reads-block-bytes.b');
  const result = await c.compileAndRun(source, { cwd: c.directory });
  expectRun(result, 0, expectedBytes('seq-reads-block-bytes.stdout'), EMPTY);
});

test.concurrent('seq wrong argument count', async () => {
  const c = nativeCompiler();
  const source = path.join(ROOT, 'tests/programs/seq-wrong-argument-count.b');
  const result = await jbcc([source, '-o', c.cFile]);
  expect(result.status).not.toBe(0);
  expect(result.stderrText).toContain(expectedText('seq-wrong-argument-count.stderr', { source }));
});

test.concurrent('CHECKSUM argument diagnostics', async () => {
  const c = nativeCompiler();
  for (const fixtureName of ['checksum_1.b', 'checksum_2.b']) {
    const source = path.join(ROOT, 'tests/programs/checksum-argument-diagnostics', fixtureName);
    const result = await jbcc([source, '-o', c.cFile]);
    expect(result.status, fixtureName).not.toBe(0);
    expect(result.stderrText, fixtureName).toContain(expectedText('checksum-argument-diagnostics.stderr', { source }));
  }

  const source = path.join(ROOT, 'tests/programs/checksum-argument-diagnostics/checksum-variant-2.b');
  const result = await c.compileAndRun(source);
  // Byte 0 counts as a byte, as in TAFC (tests/tafc/nul-core.b).
  expectRun(result, 0, bytes('66\n'), EMPTY);
});

describe('reserved words are not names', () => {
  for (const source of [
    'DATE = 5\n',
    'KEY<1> = 2\n',
    'DIM ABS(2)\n',
    'SUBROUTINE S(COUNT)\nRETURN\n',
    'COMMON /B/ PROGRAM\n',
  ]) {
    test.concurrent(`${source.replaceAll('\n', '\\n')}`, async () => {
      // jbccom's lexer returns a keyword for every reserved word, so TAFC
      // PB201214 rejects one as a name: "syntax error near RESERVED WORD".
      const c = nativeCompiler();
      const file = path.join(c.directory, 'reserved.b');
      writeFileSync(file, source);
      const result = await jbcc([file, '-o', c.cFile]);
      expect(result.status).not.toBe(0);
      expect(result.stderrText).toContain('is a reserved word and cannot be a name');
      const lenient = await jbcc(['--tafj-syntax', file, '-o', c.cFile]);
      expect(lenient.stderrText).not.toContain('reserved word');
    });
  }
});

describe('constant division by zero', () => {
  for (const [expression, rejected] of [
    ['1 / 0', true],
    ['1 / (2 - 2)', true],
    ['1 ** -1 / 0', true],
    ['X / 0', false],
    ["1 / '0'", false],
    ['MOD(1, 0)', false],
  ] as const) {
    test.concurrent(`${expression} ${rejected ? 'is rejected' : 'divides at runtime'}`, async () => {
      // jbccom folds number literals and refuses a constant zero divisor,
      // "Constant expression divides by 0"; anything else divides at runtime.
      const c = nativeCompiler();
      const file = path.join(c.directory, 'divide.b');
      writeFileSync(file, `X = 4\nY = ${expression}\nCRT "ok"\n`);
      const result = await jbcc([file, '-o', c.cFile]);
      expect(result.stderrText.includes('constant expression divides by 0')).toBe(rejected);
      expect(result.status !== 0).toBe(rejected);
    });
  }
});
