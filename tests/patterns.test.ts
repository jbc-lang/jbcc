// The lexer's and preprocessor's regular expressions, at the edges where
// Python's regex semantics, which jbcc keeps, differ from JavaScript's
// defaults. Expected values come from compiler.py's lex_line and
// Preprocessor under python3.
import { describe, expect, setDefaultTimeout, test } from 'bun:test';

import {
  DIRECTIVE,
  INCLUDE,
  PACKAGE_ARGUMENT,
  PACKAGE_DIRECTIVE,
  UNKNOWN_DOLLAR_DIRECTIVE,
  includeName,
  lexLine,
  matchAt,
  matchEnd,
} from '../src/lexer.ts';

// Clang compiles take longer than Bun's 5 s default when every core is busy.
setDefaultTimeout(60_000);

function lex(line: string): [[string, string, number][], boolean] {
  const words: Parameters<typeof lexLine>[3] = [];
  const [, continued] = lexLine(line, 1, 't.b', words, 0, { sourceLine: true });
  return [words.map((token) => [token.word, token.kind, token.column]), continued];
}

describe('lexer patterns', () => {
  test('a PROGRAM name ends at jBC white space, not at U+FEFF', () => {
    expect(lex('PROGRAM FOO\x1cBAR')[0]).toEqual([
      ['PROGRAM', 'program_header', 1],
      ['\x1c', 'symbol', 12],
      ['BAR', 'name', 13],
    ]);
    expect(lex('PROGRAM FOO\u2028BAR')[0]).toEqual([
      ['PROGRAM', 'program_header', 1],
      ['\u2028', 'symbol', 12],
      ['BAR', 'name', 13],
    ]);
    expect(lex('PROGRAM FOO\ufeffBAR')[0]).toEqual([['PROGRAM', 'program_header', 1]]);
  });

  test('an astral character is one token, and columns count code points', () => {
    expect(lex('\u{1f600} X')[0]).toEqual([
      ['\u{1f600}', 'symbol', 1],
      ['X', 'name', 3],
    ]);
    expect(lex('SUBROUTINE \u{1f600}(A)')[0]).toEqual([
      ['SUBROUTINE', 'name', 1],
      ['\u{1f600}', 'routine_name', 12],
      ['(', 'symbol', 13],
      ['A', 'name', 14],
      [')', 'symbol', 15],
    ]);
    expect(lex('CALL A.B\u{1f600} X')[0]).toEqual([
      ['CALL', 'name', 1],
      ['A.B\u{1f600}', 'routine_name', 6],
      ['X', 'name', 11],
    ]);
  });

  test('a CALL name runs to a space or tab only', () => {
    expect(lex('CALL \x85FOO')[0]).toEqual([
      ['CALL', 'name', 1],
      ['\x85FOO', 'routine_name', 6],
    ]);
  });

  test("a continuation's comment runs over U+2028 and U+0085, as Python's . does", () => {
    const words: [string, string, number][] = [
      ['X', 'name', 1],
      ['=', 'symbol', 3],
      ['1', 'number', 5],
    ];
    expect(lex('X = 1 \\ ; a\u2028b')).toEqual([words, true]);
    expect(lex('X = 1 ... ;\x85')).toEqual([words, true]);
  });
});

describe('preprocessor patterns', () => {
  function include(line: string): [string, number, number] | null {
    const match = INCLUDE.exec(line);
    if (!match) return null;
    const { name, start, end } = includeName(match);
    return [name, start, end];
  }

  test('INCLUDE separates and ends at jBC white space', () => {
    expect(include('$INSERT\x1cI_X')).toEqual(['I_X', 8, 11]);
    expect(include('\x85INCLUDE I_X\x1f')).toEqual(['I_X', 9, 12]);
    expect(include('$INSERT I_X\n')).toEqual(['I_X', 8, 11]);
    expect(include('$INSERT I_X\ufeff')).toEqual(['I_X\ufeff', 8, 12]);
    expect(include('$INSERT\ufeffI_X')).toBeNull();
  });

  test('a REM comment after INCLUDE needs no jBC word character after REM', () => {
    expect(include('$INSERT I_X ; REM \u00e9')).toEqual(['I_X', 8, 11]);
    expect(include('$INSERT I_X ;REM\u2028x')).toEqual(['I_X', 8, 11]);
    expect(include('$INSERT I_X ; REM\u00e9')).toBeNull();
    expect(include('$INSERT I_X ; REM\u0663')).toBeNull();
    expect(include('$INSERT I_X ; REM_')).toBeNull();
    expect(include('INSERT I_X;* c')).toEqual(['I_X', 7, 10]);
  });

  test('INCLUDE spans are UTF-16 indices; the preprocessor counts code points', () => {
    // Python: start 9, end 12 in code points.
    expect(include('$INSERT "\u{1f600} X" ; * c\u2028')).toEqual(['\u{1f600} X', 9, 13]);
  });

  test('directives fold ASCII case only, and end at an ASCII word boundary', () => {
    expect(DIRECTIVE.exec('#endif')?.[1]).toBe('endif');
    expect(DIRECTIVE.exec('#END\u0130F')?.[1]).toBe('END');
    expect(DIRECTIVE.exec('#DEFINEX')).toBeNull();
    expect(PACKAGE_DIRECTIVE.exec('$\u212aPACKAGE')).toBeNull();
    expect(UNKNOWN_DOLLAR_DIRECTIVE.test('$\u212aPACKAGE')).toBe(true);
    expect(UNKNOWN_DOLLAR_DIRECTIVE.test('$\u017f')).toBe(true);
    expect(UNKNOWN_DOLLAR_DIRECTIVE.test('$insert x')).toBe(false);
    expect(UNKNOWN_DOLLAR_DIRECTIVE.test('$\u0130NSERT x')).toBe(true);
    expect(UNKNOWN_DOLLAR_DIRECTIVE.test('$INSERTX')).toBe(true);
  });

  test('a package argument runs to the end of the line', () => {
    function argument(line: string): [string, number] | null {
      const directive = PACKAGE_DIRECTIVE.exec(line)!;
      const match = matchAt(PACKAGE_ARGUMENT, line, matchEnd(directive));
      return match && [match[1]!, match.indices![1]![0]];
    }
    expect(argument('$package A.B')).toEqual(['A.B', 9]);
    expect(argument('$using x ; rem c\u2028')).toEqual(['x', 7]);
    expect(argument('$USING x ; REMx')).toBeNull();
  });
});
