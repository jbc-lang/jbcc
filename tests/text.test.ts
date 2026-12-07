// The jBC text rules that differ from JavaScript's defaults (src/jbc-text.ts),
// pinned at the edges where they reach the C or a diagnostic.
import { describe, expect, setDefaultTimeout, test } from 'bun:test';

import { JBC_SPACE, JBC_WORD, characterLength, compareCodePoints, trimSpace, trimSpaceStart } from '../src/jbc-text.ts';

// Clang compiles take longer than Bun's 5 s default when every core is busy.
setDefaultTimeout(60_000);

// Every character str.isspace() accepts, as compiler.py trimmed lines.
const SPACES =
  '\t\n\x0b\x0c\r\x1c\x1d\x1e\x1f \x85\xa0\u1680\u2000\u2001\u2002\u2003\u2004\u2005' +
  '\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000';

describe('jBC white space', () => {
  test('trims every Python white space character', () => {
    for (const space of SPACES) {
      expect(trimSpace(`${space}//${space}`)).toBe('//');
      expect(trimSpaceStart(`${space}#x${space}`)).toBe(`#x${space}`);
    }
  });

  test('keeps what String.prototype.trim would remove but Python does not', () => {
    expect(trimSpace('\ufeff//\ufeff')).toBe('\ufeff//\ufeff');
    expect(trimSpaceStart('\ufeff*')).toBe('\ufeff*');
  });

  test('trims what String.prototype.trim keeps', () => {
    expect(trimSpace('\x1c\x85//\x1f\x85')).toBe('//');
    expect('\x1c\x85//'.trim()).not.toBe('//');
  });

  test('leaves other characters, astral ones and lone surrogates alone', () => {
    expect(trimSpace('\u200b x \u200b')).toBe('\u200b x \u200b');
    expect(trimSpace(' \u{1f600}\u{1d7ce} ')).toBe('\u{1f600}\u{1d7ce}');
    expect(trimSpace('\ud800 \udc00')).toBe('\ud800 \udc00');
    expect(trimSpace(` \ud800`)).toBe('\ud800');
  });

  test('an all-space line trims to nothing', () => {
    expect(trimSpace(SPACES)).toBe('');
    expect(trimSpaceStart(SPACES)).toBe('');
  });
});

describe('jBC regex classes', () => {
  // Checked against python3: re.match(r'\s', ch) and re.match(r'\w', ch).
  const space = new RegExp(`^[${JBC_SPACE}]$`, 'u');
  const word = new RegExp(`^[${JBC_WORD}]$`, 'u');

  test("JBC_SPACE is Python's \\s, not JavaScript's", () => {
    for (const ch of SPACES) expect(space.test(ch)).toBe(true);
    expect(space.test('\ufeff')).toBe(false);
    expect(/\s/.test('\ufeff')).toBe(true);
    expect(/\s/.test('\x1c')).toBe(false);
    for (const ch of ['\u200b', 'x', '\u{1f600}', '\x00']) expect(space.test(ch)).toBe(false);
  });

  test("JBC_WORD is Python's Unicode \\w, not JavaScript's ASCII one", () => {
    for (const ch of ['a', 'Z', '0', '_', '\u00e9', '\u0663', '\u00b2', '\u216b', '\u00aa', '\u{1d7ce}']) {
      expect(word.test(ch)).toBe(true);
    }
    for (const ch of ['\u0301', '\u200b', '\u2028', '\ufeff', '-', ' ', '$']) expect(word.test(ch)).toBe(false);
    expect(/^\w$/u.test('\u00e9')).toBe(false);
  });
});

describe('code point order', () => {
  test('puts astral characters after the end of the BMP, unlike <', () => {
    expect(compareCodePoints('\u{10000}', '\uffff')).toBe(1);
    expect(compareCodePoints('\ufb01', '\u{1d400}')).toBe(-1);
    expect('\u{10000}' < '\uffff').toBe(true);
    expect(['\u{1f600}', '\ue000', 'z', '\uffff'].sort(compareCodePoints)).toEqual([
      'z',
      '\ue000',
      '\uffff',
      '\u{1f600}',
    ]);
  });

  test('orders lone surrogates by their value', () => {
    expect(compareCodePoints('\udc80', '\ud7ff')).toBe(1);
    expect(compareCodePoints('\udc80', '\ue000')).toBe(-1);
    expect(compareCodePoints('\udc80', '\u{10000}')).toBe(-1);
  });

  test('a prefix comes first, and equal strings compare equal', () => {
    expect(compareCodePoints('AB', 'ABC')).toBe(-1);
    expect(compareCodePoints('ABC', 'AB')).toBe(1);
    expect(compareCodePoints('A.B', 'A.B')).toBe(0);
    expect(compareCodePoints('', '')).toBe(0);
  });
});

describe('jBC characters', () => {
  test('counts an astral character and a lone surrogate as one character each', () => {
    expect(characterLength('ab')).toBe(2);
    expect(characterLength('a\u{1F600}b')).toBe(3);
    expect('a\u{1F600}b'.length).toBe(4);
    expect(characterLength('\udc80x\ud800')).toBe(3);
    expect(characterLength('')).toBe(0);
  });
});
