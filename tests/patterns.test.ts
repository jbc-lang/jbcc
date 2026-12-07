// The lexer's and preprocessor's regular expressions, at the edges where
// Python's regex semantics, which jbcc keeps, differ from JavaScript's
// defaults. Expected values come from compiler.py's lex_line and
// Preprocessor under python3.
import { describe, expect, test } from 'bun:test';

import { lexLine } from '../src/lexer.ts';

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
    expect(lex('PROGRAM FOO BAR')[0]).toEqual([
      ['PROGRAM', 'program_header', 1],
      [' ', 'symbol', 12],
      ['BAR', 'name', 13],
    ]);
    expect(lex('PROGRAM FOO﻿BAR')[0]).toEqual([['PROGRAM', 'program_header', 1]]);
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
    expect(lex('X = 1 \\ ; a b')).toEqual([words, true]);
    expect(lex('X = 1 ... ;\x85')).toEqual([words, true]);
  });
});
