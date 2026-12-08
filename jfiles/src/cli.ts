// jfiles: read any jBASE hashed file (J3, J4, JP or JR).

import { writeSync } from 'node:fs';

import { ascii, concat, Corrupt, Disk, equal, type HashedFile, hex, type Model, utf8 } from './bytes.ts';
import { j3, jp } from './j3.ts';
import * as j4 from './j4.ts';
import * as jr from './jr.ts';
import { show } from './show.ts';

export const USAGE = `jfiles: read any jBASE hashed file (J3, J4, JP or JR).

The file type is taken from the first 8 bytes of the file.

    jfiles show FILE [KEY ...]   records as trees of attributes, values and subvalues
    jfiles keys FILE             the record keys, one on a line
    jfiles get FILE KEY          one record body, as it is stored
    jfiles dump FILE             every record: key in hex, length, body in hex
    jfiles stat FILE             the file type and its header parameters`;

/** The four formats by the magic number that starts their files. */
export const MODELS: [Uint8Array, string, Model][] = [
  [ascii('JBC__HS3'), 'J3', j3],
  [ascii('JBC__HS4'), 'J4', j4],
  [ascii('JBC__HSP'), 'JP', jp],
  [ascii('JBC__HSR'), 'JR', jr],
];

function magic(path: string): [Uint8Array, string, Model] | undefined {
  const disk = new Disk(path, 'r');
  try {
    const head = disk.read(0, 8);
    return MODELS.find(([bytes]) => equal(bytes, head));
  } finally {
    disk.close();
  }
}

/** The file type (`J3`, `J4`, `JP` or `JR`), or null for another file. */
export function kind(path: string): string | null {
  return magic(path)?.[1] ?? null;
}

/** Open a file of any of the four types for reading. */
export function open(path: string): HashedFile {
  const found = magic(path);
  if (!found) throw new Corrupt(`${path} is not a jBASE hashed file`);
  return found[2].open(path);
}

/** Output gathered and written to a file descriptor in large pieces. */
class Output {
  private parts: Uint8Array[] = [];
  private size = 0;

  constructor(private readonly fd: number) {}

  bytes(data: Uint8Array): void {
    this.parts.push(data);
    this.size += data.length;
    if (this.size >= 0x10000) this.flush();
  }

  line(text: string): void {
    this.bytes(utf8(text + '\n'));
  }

  flush(): void {
    if (!this.size) return;
    const data = concat(...this.parts);
    this.parts = [];
    this.size = 0;
    let done = 0;
    while (done < data.length) {
      try {
        done += writeSync(this.fd, data, done);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EAGAIN') throw error;
      }
    }
  }
}

function run(command: string, path: string, keys: string[], out: Output, err: Output): number {
  const file = open(path);
  try {
    switch (command) {
      case 'stat':
        out.line(`type=${kind(path)} ${file.stat()}`);
        return 0;
      case 'show':
        return show(file, keys, (line) => out.line(line));
      case 'keys':
        for (const key of file.keys()) out.bytes(concat(key, Uint8Array.of(0x0a)));
        return 0;
      case 'get': {
        const body = file.read(utf8(keys[0]!));
        if (body === null) {
          err.line(`no such record: ${keys[0]}`);
          return 1;
        }
        out.bytes(body);
        return 0;
      }
      default:
        for (const [key, body] of file.records()) out.line(`${hex(key)} ${body.length} ${hex(body)}`);
        return 0;
    }
  } finally {
    file.close();
  }
}

/** The jfiles command: args without the program name; returns the exit status. */
export function main(args: string[], stdout = 1, stderr = 2): number {
  const out = new Output(stdout);
  const err = new Output(stderr);
  const command = args[0] ?? '';
  const counts = command === 'show' ? args.length >= 2 : command === 'get' ? args.length === 3 : args.length === 2;
  try {
    if (!['show', 'keys', 'get', 'dump', 'stat'].includes(command) || !counts) {
      err.line(USAGE);
      return 2;
    }
    try {
      return run(command, args[1]!, args.slice(2), out, err);
    } catch (error) {
      if (error instanceof Corrupt || (error as NodeJS.ErrnoException).code) {
        if ((error as NodeJS.ErrnoException).code === 'EPIPE') return 0;
        out.flush();
        err.line(`jfiles: ${(error as Error).message}`);
        return 1;
      }
      throw error;
    }
  } finally {
    try {
      out.flush();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EPIPE') throw error;
    }
    err.flush();
  }
}
