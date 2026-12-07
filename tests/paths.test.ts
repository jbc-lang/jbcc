// Path text in pathlib's form (src/paths.ts), pinned at the edges where it
// differs from node:path. The expected values are what Python 3 prints for
// str(PurePosixPath(...)) and str(PurePosixPath(...).parent).
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import * as nodePath from 'node:path';

import { joinPath, parentPath } from '../src/paths.ts';

// Clang compiles take longer than Bun's 5 s default when every core is busy.
setDefaultTimeout(60_000);

// [path, str(PurePosixPath(path)), str(PurePosixPath(path).parent)]
const CASES: [string, string, string][] = [
  ['', '.', '.'],
  ['.', '.', '.'],
  ['./', '.', '.'],
  ['a', 'a', '.'],
  ['a/', 'a', '.'],
  ['a//b', 'a/b', 'a'],
  ['a/./b', 'a/b', 'a'],
  ['./a', 'a', '.'],
  ['a/.', 'a', '.'],
  ['..', '..', '.'],
  ['../a', '../a', '..'],
  ['a/../b', 'a/../b', 'a/..'],
  ['a/b/..', 'a/b/..', 'a/b'],
  ['/', '/', '/'],
  ['//', '//', '//'],
  ['///', '/', '/'],
  ['////a', '/a', '/'],
  ['//a', '//a', '//'],
  ['//a/b', '//a/b', '//a'],
  ['///a//b/', '/a/b', '/a'],
  ['/./a', '/a', '/'],
];

describe('path text', () => {
  test('prints a path as pathlib does', () => {
    for (const [path, text] of CASES) expect([path, joinPath(path)]).toEqual([path, text]);
  });

  test('takes the parent as pathlib does', () => {
    for (const [path, , parent] of CASES) expect([path, parentPath(path)]).toEqual([path, parent]);
  });

  test('joins as pathlib does: an absolute segment starts again', () => {
    expect(joinPath('a', '/b')).toBe('/b');
    expect(joinPath('a', '//b')).toBe('//b');
    expect(joinPath('a', '///b')).toBe('/b');
    expect(joinPath('//a', 'b')).toBe('//a/b');
    expect(joinPath('/a', 'b')).toBe('/a/b');
    expect(joinPath('a', '')).toBe('a');
    expect(joinPath('', 'b')).toBe('b');
    expect(joinPath('.', 'x')).toBe('x');
    expect(joinPath('/pkg/', 'include', 'JBC.h')).toBe('/pkg/include/JBC.h');
  });

  test('keeps .. where path.posix.normalize and join resolve it', () => {
    expect(joinPath('a/b', '../c')).toBe('a/b/../c');
    expect(nodePath.posix.join('a/b', '../c')).toBe('a/c');
    expect(joinPath('a/')).toBe('a');
    expect(nodePath.posix.normalize('a/')).toBe('a/');
  });
});
