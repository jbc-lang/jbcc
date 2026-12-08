// jfiles against files made by TAFC. The pytest twin is test_jfiles.py.
//
// `fixtures/KIND/NAME` is a file TAFC PB201214 made, and `NAME.list` is what
// TAFC's SELECT and READ returned for it: for each record its key, its
// length and its first and last byte.

import { describe, expect, test } from 'bun:test';
import { closeSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { main } from '../src/cli.ts';
import { j3, j4, jp, jr, kind, type Model, open } from '../src/index.ts';

const FIXTURES = path.join(import.meta.dir, 'fixtures');
const FILES = readdirSync(FIXTURES)
  .flatMap((type) =>
    readdirSync(path.join(FIXTURES, type))
      .filter((name) => !name.includes('.'))
      .map((name) => path.join(FIXTURES, type, name)),
  )
  .sort();
const encode = (text: string) => new TextEncoder().encode(text);
const name = (file: string) => `${path.basename(path.dirname(file))}-${path.basename(file)}`;

type Listed = [string, number, number, number];

function expected(file: string): Listed[] {
  return readFileSync(file + '.list', 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [key, length, first, last] = line.split(' ');
      return [key!, Number(length), Number(first), Number(last)];
    });
}

function scratch(): string {
  const directory = mkdtempSync(path.join(tmpdir(), 'jfiles-'));
  scratches.push(directory);
  return directory;
}
const scratches: string[] = [];
process.on('exit', () => {
  for (const directory of scratches) rmSync(directory, { recursive: true, force: true });
});

/** The command's status, stdout and stderr. */
function cli(...args: string[]): [number, Buffer, string] {
  const directory = scratch();
  const out = openSync(path.join(directory, 'out'), 'w');
  const err = openSync(path.join(directory, 'err'), 'w');
  const status = main(args, out, err);
  closeSync(out);
  closeSync(err);
  return [status, readFileSync(path.join(directory, 'out')), readFileSync(path.join(directory, 'err'), 'utf8')];
}

describe('records match TAFC', () => {
  for (const file of FILES) {
    test(name(file), () => {
      expect(kind(file)).toBe(path.basename(path.dirname(file)).toUpperCase());
      const handle = open(file);
      const listed = Array.from(handle.records(), ([key, body]): Listed => [
        new TextDecoder().decode(key),
        body.length,
        body[0] ?? 0,
        body.at(-1) ?? 0,
      ]);
      expect(listed).toEqual(expected(file));
      for (const [key, length] of expected(file)) expect(handle.read(encode(key))?.length).toBe(length);
      expect(handle.read(encode('no such key'))).toBeNull();
      handle.close();
    });
  }
});

describe('written file reads back', () => {
  const models: [string, Model][] = [
    ['j3', j3],
    ['j4', j4],
    ['jp', jp],
    ['jr', jr],
  ];
  for (const [label, model] of models) {
    // The write side of each model: a file it makes and fills is read back
    // through the package's reader. (That its bytes are TAFC's is checked
    // by tests/hashed_files.test.ts and where the models are developed.)
    test(label, () => {
      const file = path.join(scratch(), 'made');
      model.createFrom(file, model === jr ? '-' : '3', 1800000000);
      let handle = model.open(file, true, () => 1800000000);
      const records = new Map<string, Uint8Array>();
      for (let n = 0; n < 60; n++) records.set(`key ${n}`, new Uint8Array(n * 97).fill(65 + (n % 26)));
      for (const [key, body] of records) {
        handle.write(encode(key), encode('old'));
        handle.write(encode(key), body);
      }
      for (let n = 0; n < 60; n += 3) {
        handle.delete(encode(`key ${n}`));
        records.delete(`key ${n}`);
      }
      handle.close();
      handle = open(file);
      const read = new Map(Array.from(handle.records(), ([key, body]) => [new TextDecoder().decode(key), body]));
      expect(read).toEqual(records);
      handle.close();
      handle = model.open(file, true);
      handle.clear();
      handle.close();
      expect(open(file).keys()).toEqual([]);
    });
  }
});

describe('commands', () => {
  for (const file of FILES) {
    test(name(file), () => {
      const listed = expected(file);
      const keys = listed.map(([key]) => key);

      let [status, out] = cli('keys', file);
      expect(status).toBe(0);
      expect(out.toString('latin1').split('\n').slice(0, -1)).toEqual(keys);

      [status, out] = cli('stat', file);
      expect(status).toBe(0);
      expect(out.toString()).toStartWith(`type=${path.basename(path.dirname(file)).toUpperCase()} frame=`);

      const [key, length, first] = listed[0]!;
      [status, out] = cli('get', file, key);
      expect(status).toBe(0);
      expect(out).toEqual(Buffer.alloc(length, first));

      [status, out] = cli('show', file, key);
      expect(status).toBe(0);
      expect(out.toString()).toStartWith(`${key}  (${length} bytes)\n  1: `);

      [status, out] = cli('dump', file);
      expect(status).toBe(0);
      expect(out.toString().split('\n').filter(Boolean)).toHaveLength(keys.length);
    });
  }
});

test('show prints a record as a tree', () => {
  const file = path.join(scratch(), 'FILE');
  j4.create(file, 3);
  const handle = j4.open(file, true);
  handle.write(encode('MULTI'), Uint8Array.from(Buffer.from('name\xfea\xfdb1\xfcb2\xfelast', 'latin1')));
  handle.close();
  const [status, out] = cli('show', file);
  expect(status).toBe(0);
  expect(out.toString()).toBe(
    'MULTI  (17 bytes)\n' +
      '  1: name\n' +
      '  2:\n' +
      '    2.1: a\n' +
      '    2.2:\n' +
      '      2.2.1: b1\n' +
      '      2.2.2: b2\n' +
      '  3: last\n',
  );
});

test('show escapes what does not print', () => {
  const file = path.join(scratch(), 'FILE');
  j4.create(file, 3);
  const handle = j4.open(file, true);
  handle.write(encode('K'), Uint8Array.from(Buffer.from('caf\xc3\xa9\x01 \xfe\xe9t\xe9\x00  ', 'latin1')));
  handle.close();
  const [, out] = cli('show', file);
  // Valid UTF-8 is decoded; an attribute that is not is read as Latin-1.
  // Trailing spaces go.
  expect(out.toString()).toBe('K  (14 bytes)\n  1: café\\x01\n  2: été\\x00\n');
});

test('errors', () => {
  const directory = scratch();
  const other = path.join(directory, 'other');
  writeFileSync(other, 'not a jBASE file');
  expect(kind(other)).toBeNull();
  let [status, , err] = cli('show', other);
  expect(status).toBe(1);
  expect(err).toContain('is not a jBASE hashed file');
  expect(cli('keys', path.join(directory, 'missing'))[0]).toBe(1);
  [status, , err] = cli();
  expect(status).toBe(2);
  expect(err).toStartWith('jfiles: read any jBASE hashed file');
  expect(cli('get', FILES[0]!)[0]).toBe(2);
  expect(cli('get', FILES[0]!, 'no such key')).toEqual([1, Buffer.alloc(0), 'no such record: no such key\n']);
});
