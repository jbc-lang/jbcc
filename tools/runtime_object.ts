// jbcc's runtime compiled once, for programs that would each compile it.
// A port of tools/runtime_object.py; see its docstring. Generated C is a
// program's feature macros, the runtime's header (jbc.h) and source
// (jbc.c), then the program. The runtime is compiled once with every
// feature into an object (and once more with JBC_UTF), so each program
// compiles only its own part after a short header: its feature macros and
// #include "jbc.h", precompiled when cc is Clang. Several processes may
// share one directory: everything is published by atomic rename.

import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

import { setHost } from '../src/core.ts';
import { read_runtime } from '../src/linker.ts';
import { nodeHost } from '../src/node-host.ts';

export const ROOT = path.resolve(import.meta.dir, '..');
export const SOURCE_DIRECTORY = path.join(ROOT, 'src/jbcc');
export const HEADER = 'jbcc-runtime.h';
export const OBJECT = 'jbcc-runtime.o';
export const PCH = 'jbcc-runtime.h.pch';
// The features that only add to the runtime: an object with all of them
// serves every program. JBC_UTF changes what the runtime does, so unit
// tests have an object of their own.
export const FEATURES = [
  'CALLONEXIT',
  'MATH',
  'EXECUTE',
  'PUTENV',
  'REGEXP',
  'XML',
  'CACHE',
  'HOST_INFO',
  'CHDIR',
  'HUSH',
  'TIMESTAMP',
  'SLEEP',
  'SEQUENTIAL',
  'SAVED_LISTS',
  'HASHED_FILES',
  'REPORT',
  'TERMINAL',
  'SESSION',
  'USERSTATS',
  'COMMON_SIZES',
] as const;
const UTF = Buffer.from('#define JBC_UTF 1');

function run(command: string[]): { status: number; stdout: Buffer; stderr: Buffer } {
  const result = Bun.spawnSync(command, { stdout: 'pipe', stderr: 'pipe' });
  return { status: result.exitCode ?? 1, stdout: Buffer.from(result.stdout), stderr: Buffer.from(result.stderr) };
}

let clang: boolean | undefined;

export function clang_available(): boolean {
  clang ??= run(['cc', '--version']).stdout.toString().toLowerCase().includes('clang');
  return clang;
}

/** The runtime as generated C holds it (read_runtime). */
export function runtime_text(): Buffer {
  setHost(nodeHost);
  return Buffer.from(read_runtime(), 'utf8');
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The program after the runtime, including HEADER. The hooks, program
 * functions that routines compiled apart call, lose their static. */
export function thin_program(program: Buffer, hooks: Iterable<string> = []): Buffer {
  const names = [...hooks].sort();
  let text = program.toString('latin1');
  if (names.length) {
    const pattern = new RegExp(`^static ([^\\n;{]*\\b(?:${names.map(escapeRegExp).join('|')})\\()`, 'gm');
    text = text.replace(pattern, '$1');
  }
  return Buffer.concat([Buffer.from(`#include "${HEADER}"\n`), Buffer.from(text, 'latin1')]);
}

/** cc flags that find HEADER in directory, through its precompiled form
 * when there is one and cc is Clang, and jbc.h. */
export function include_flags(directory: string): string[] {
  const flags = ['-I', directory, '-I', SOURCE_DIRECTORY];
  if (usable_pch(directory)) flags.push('-include-pch', path.join(directory, PCH));
  return flags;
}

export function usable_pch(directory: string): boolean {
  return existsSync(path.join(directory, PCH)) && clang_available();
}

/** Precompile HEADER where it stays, as the precompiled file records its
 * path. Several processes may run it. */
export function precompile(directory: string, flags: readonly string[]): void {
  if (existsSync(path.join(directory, PCH)) || existsSync(path.join(directory, 'no-pch'))) return;
  if (!clang_available()) {
    writeFileSync(path.join(directory, 'no-pch'), '');
    return;
  }
  const temporary = path.join(directory, `${PCH}.${process.pid}.tmp`);
  const built = run([
    'cc',
    ...flags,
    '-I',
    SOURCE_DIRECTORY,
    '-x',
    'c-header',
    path.join(directory, HEADER),
    '-o',
    temporary,
  ]);
  if (built.status) {
    rmSync(temporary, { force: true });
    writeFileSync(path.join(directory, 'no-pch'), '');
  } else {
    renameSync(temporary, path.join(directory, PCH));
  }
}

/** The length of the longest proper prefix of data that is also its
 * suffix: data repeats itself with period data.length minus it, and with
 * no shorter one. */
function longest_border(data: Uint8Array): number {
  const border = new Int32Array(data.length + 1);
  border[0] = -1;
  let k = -1;
  for (let i = 0; i < data.length; i++) {
    while (k >= 0 && data[k] !== data[i]) k = border[k]!;
    border[i + 1] = ++k;
  }
  return border[data.length]!;
}

/** Rename the directory work to target, unless another process did. */
function publish(work: string, target: string): void {
  try {
    renameSync(work, target);
  } catch {
    rmSync(work, { recursive: true, force: true });
  }
}

/** The runtime objects and each feature set's header, built once in a
 * directory that several processes may share. */
export class RuntimeObjects {
  readonly directory: string;
  readonly flags: string[];
  readonly runtime: Buffer;
  readonly digest: string;
  readonly root: string;
  private readonly built = new Map<string, [string, Set<string>]>();
  /** The runtime as text, and split_joined's bound (see there). */
  private readonly runtime_string: string;
  private period = -1;

  constructor(directory: string, flags: readonly string[]) {
    this.directory = directory;
    this.flags = [...flags];
    this.runtime = runtime_text();
    this.runtime_string = read_runtime();
    this.digest = createHash('sha256')
      .update(this.runtime)
      .update(JSON.stringify(this.flags))
      .update(readFileSync(import.meta.path))
      .digest('hex')
      .slice(0, 24);
    this.root = path.join(this.directory, this.digest);
  }

  /** [features, program], or null when source lacks the runtime. */
  split(source: Buffer): [Buffer, Buffer] | null {
    const i = source.indexOf(this.runtime);
    if (i < 0) return null;
    return [source.subarray(0, i), source.subarray(i + this.runtime.length)];
  }

  /** split(encode([features, runtime, program].join("\n"))) without
   * building or encoding that text, which holds the whole runtime: the
   * encoded features + "\n" and "\n" + program. encode is UTF-8 (Buffer.from
   * or core's encodeUtf8), which encodes each character on its own, so
   * the text's bytes are those of its three parts, the joins being newlines
   * that no surrogate pairs across, and the runtime's bytes are this.runtime
   * when it is the runtime text, without surrogates. split takes their first
   * occurrence: one d bytes before the runtime's place would overlap it,
   * which needs the runtime to repeat itself with period d. So when the
   * features' bytes are shorter than the runtime's shortest period, the
   * runtime's place is the first; otherwise this encodes and splits the
   * whole text. The program's part is given when asked for, as a caller
   * may need only the features. */
  split_joined(
    features: string,
    runtime: string,
    program: () => string,
    encode: (text: string) => Buffer,
  ): [Buffer, () => Buffer] | null {
    if (this.period < 0) {
      this.period = /\p{Cs}/u.test(this.runtime_string) ? 0 : this.runtime.length - longest_border(this.runtime);
    }
    const head = encode(features + '\n');
    if (runtime === this.runtime_string && head.length < this.period) return [head, () => encode('\n' + program())];
    const parts = this.split(encode([features, runtime, program()].join('\n')));
    return parts && [parts[0], () => parts[1]];
  }

  /** The runtime object, with every feature and JBC_UTF or not. */
  object(utf: boolean): string {
    const name = utf ? 'runtime-utf.o' : 'runtime.o';
    const target = path.join(this.root, name);
    if (existsSync(target)) return target;
    mkdirSync(this.root, { recursive: true });
    const defines = FEATURES.map((feature) => `-DJBC_${feature}=1`);
    if (utf) defines.push('-DJBC_UTF=1');
    const temporary = path.join(this.root, `${name}.${process.pid}.tmp`);
    const built = run([
      'cc',
      ...this.flags,
      ...defines,
      '-I',
      SOURCE_DIRECTORY,
      '-c',
      path.join(SOURCE_DIRECTORY, 'jbc.c'),
      '-o',
      temporary,
    ]);
    if (built.status) throw new Error(`cc failed building the runtime:\n${built.stderr}`);
    renameSync(temporary, target);
    return target;
  }

  /** [directory, hooks] of these feature macros' HEADER and the runtime
   * object (OBJECT) beside it. */
  for_features(features: Buffer): [string, Set<string>] {
    const key = features.toString('latin1');
    const cached = this.built.get(key);
    if (cached) return cached;
    const name = createHash('sha256').update(features).digest('hex').slice(0, 16);
    const target = path.join(this.root, name);
    if (!existsSync(path.join(target, OBJECT))) {
      const runtime = this.object(features.includes(UTF));
      const work = mkdtempSync(path.join(this.root, 'build-'));
      writeFileSync(
        path.join(work, HEADER),
        Buffer.concat([
          Buffer.from(`/* jbcc runtime ${this.digest} */\n#ifndef JBCC_RUNTIME_H\n#define JBCC_RUNTIME_H\n`),
          features,
          Buffer.from('\n#include "jbc.h"\n#endif\n'),
        ]),
      );
      symlinkSync(path.relative(work, runtime), path.join(work, OBJECT));
      publish(work, target);
    }
    precompile(target, this.flags);
    const result: [string, Set<string>] = [target, new Set()];
    this.built.set(key, result);
    return result;
  }
}

