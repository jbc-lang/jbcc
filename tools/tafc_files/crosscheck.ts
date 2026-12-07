// A port of tools/tafc_files/crosscheck.py.
//
// jbcc's J4, JR, J3, JP and UD files against the TAFC PB201214 runtime.
//
// For every scenario in tests/hashed, TAFC and jbcc apply the same operations
// to files that TAFC's CREATE-FILE made: each alone, and in turn on one file.
// The files must come out the same bytes, and each runtime must list the
// other's file as the scenario's recorded listing. Then both run the
// CREATE-FILE, CLEAR-FILE and DELETE-FILE commands of
// tests/hashed/create.commands, and tests/hashed/ud.b on a UD file: they
// must print the same and leave the same files. Last come the locks: a
// TAFC process and a jbcc process meet on one file, one holding a lock and
// the other asking for it, and two of each work on one file at the same
// time; and the statuses of damaged files, the STATUS statement and a file
// deleted under an open descriptor (container.sh).
//
// Runs on Linux with Docker and the tafc-106034 image, so on hpz
// (../cloud-audit/hpz/jbcc.md): the jbcc program is linked statically and
// runs inside the TAFC container. jbcc is bin/jbcc.ts, run with this Bun.
// Usage: crosscheck.ts [--chunks N] [--record] [NAME ...]

import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ArgumentParser, INT, run_main, sys_exit } from '../tafc_crosscheck/argparse.ts';

const ROOT = path.resolve(import.meta.dir, '../..');
const HERE = path.resolve(import.meta.dir);
const HASHED = path.join(ROOT, 'tests/hashed');
const IMAGE = 'tafc-106034:latest';
const JBCC = path.join(ROOT, 'bin/jbcc.ts');

/** subprocess.run(command, env=...), output through: the status. */
function call(command: string[], env?: Record<string, string>): number {
  const done = Bun.spawnSync(command, { stdin: 'inherit', stdout: 'inherit', stderr: 'inherit', env });
  // A process killed by signal N has returncode -N, as in Python.
  if (done.signalCode) return -((os.constants.signals as Record<string, number>)[done.signalCode] ?? 0);
  return done.exitCode ?? 0;
}

/** shutil.copy(source, target): into a directory, keeping the mode. */
function copy(source: string, target: string): void {
  let destination = target;
  try {
    if (statSync(target).isDirectory()) destination = path.join(target, path.basename(source));
  } catch {
    // a new file
  }
  copyFileSync(source, destination);
  chmodSync(destination, statSync(source).mode & 0o7777);
}

/** sorted(directory.glob('*' + suffix)) */
function glob(directory: string, suffix: string): string[] {
  let names: string[];
  try {
    names = readdirSync(directory);
  } catch {
    return [];
  }
  return names
    .filter((name) => name.endsWith(suffix))
    .sort()
    .map((name) => path.join(directory, name));
}

/** str.splitlines(keepends=True) */
function splitlines_keepends(text: string): string[] {
  const lines: string[] = [];
  const re = /\r\n|[\n\r\v\f\x1c\x1d\x1e\x85\u2028\u2029]/g;
  let start = 0;
  for (let match = re.exec(text); match; match = re.exec(text)) {
    lines.push(text.slice(start, match.index + match[0].length));
    start = match.index + match[0].length;
  }
  if (start < text.length) lines.push(text.slice(start));
  return lines;
}

function stem(file: string): string {
  const name = path.basename(file);
  const i = name.lastIndexOf('.');
  return i > 0 && i < name.length - 1 ? name.slice(0, i) : name;
}

function main(): number {
  const parser = new ArgumentParser(undefined, "jbcc's J4, JR, J3, JP and UD files against the TAFC PB201214 runtime.");
  parser.add_argument('--chunks', {
    type: INT,
    default: 6,
    help: 'processes that apply a scenario, in turn (default 6)',
  });
  parser.add_argument('--record', { action: 'store_true', help: "save TAFC's output and file lists in tests/hashed" });
  parser.add_argument('names', { nargs: '*', help: 'scenarios, all by default' });
  const args = parser.parse_args();
  if (process.platform !== 'linux') sys_exit('Run this on Linux: the jbcc program runs in the container.');
  const work = mkdtempSync(path.join(os.tmpdir(), 'jbcc-tafc-files-'));
  try {
    chmodSync(work, 0o755);
    for (const program of ['ops', 'create', 'ud', 'hold', 'locked', 'wait', 'busy', 'failures', 'status', 'deleted']) {
      const status = call(
        [process.execPath, JBCC, '--exe', '-o', path.join(work, 'jbcc-' + program), path.join(HASHED, program + '.b')],
        { ...(process.env as Record<string, string>), CC_FLAGS: '-static' },
      );
      if (status)
        throw new Error(`CalledProcessError: jbcc --exe ${program}.b returned non-zero exit status ${status}.`);
      copy(path.join(HASHED, program + '.b'), work);
    }
    copy(path.join(HASHED, 'create.commands'), work);
    for (const expected of glob(HASHED, '.stdout').filter((file) => /^locked\..*\.stdout$/.test(path.basename(file)))) {
      copy(expected, work);
    }
    for (const name of ['container.sh', 'faketime.c']) copy(path.join(HERE, name), path.join(work, name));
    mkdirSync(path.join(work, 'out'));
    chmodSync(path.join(work, 'out'), 0o777);
    let count = 0;
    for (const kind of ['j4', 'jr', 'j3', 'jp']) {
      const target = path.join(work, 'in', kind.toUpperCase());
      mkdirSync(target, { recursive: true });
      for (const scenario of glob(path.join(HASHED, kind), '.ops')) {
        if (args.names.length && !args.names.includes(stem(scenario))) continue;
        count += 1;
        copy(scenario, target);
        copy(scenario.replace(/\.ops$/, '.list'), target);
        const lines = splitlines_keepends(readFileSync(scenario, 'utf8')).slice(1);
        if (args.chunks === 0) throw new Error('ZeroDivisionError: integer division or modulo by zero');
        const size = Math.max(1, Math.ceil(lines.length / args.chunks));
        const chunks = path.join(target, stem(scenario) + '.chunks');
        mkdirSync(chunks);
        for (let number = 0; number < Math.max(lines.length, 1); number += size) {
          const part = path.join(chunks, `${String(number).padStart(6, '0')}.ops`);
          writeFileSync(part, lines.slice(number, number + size).join(''), 'utf8');
        }
      }
    }
    const returncode = call(['docker', 'run', '--rm', '-v', `${work}:/jf`, IMAGE, '/jf/container.sh']);
    for (const program of ['create', 'ud']) {
      for (const kind of ['stdout', 'files']) {
        const recorded = path.join(work, 'out', `${program}.tafc.${kind}`);
        if (args.record && existsSync(recorded)) copy(recorded, path.join(HASHED, path.basename(recorded)));
        rmSync(recorded, { force: true });
      }
    }
    if (returncode && readdirSync(path.join(work, 'out')).length) {
      const kept = mkdtempSync(path.join(os.tmpdir(), 'jbcc-tafc-files-failed-'));
      cpSync(path.join(work, 'out'), kept, { recursive: true });
      process.stderr.write(`The files that differ are in ${kept}\n`);
    }
    return returncode;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (import.meta.main) await run_main(main);
