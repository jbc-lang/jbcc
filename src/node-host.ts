// The Host (src/core.ts) and the CliSystem (src/cli.ts) for Node and Bun:
// the real filesystem, streams, environment and C compiler.

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as nodePath from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { encodeUtf8, type Host } from './core.ts';
import { PyPath } from './path.ts';
import { PyOSError } from './py.ts';
import type { CliSystem } from './cli.ts';

// os.strerror for the errors jbcc's users meet.
const STRERROR: Record<string, [number, string]> = {
  EPERM: [1, 'Operation not permitted'],
  ENOENT: [2, 'No such file or directory'],
  EIO: [5, 'Input/output error'],
  EACCES: [13, 'Permission denied'],
  EEXIST: [17, 'File exists'],
  EXDEV: [18, 'Invalid cross-device link'],
  ENOTDIR: [20, 'Not a directory'],
  EISDIR: [21, 'Is a directory'],
  EINVAL: [22, 'Invalid argument'],
  EMFILE: [24, 'Too many open files'],
  ENOSPC: [28, 'No space left on device'],
  EROFS: [30, 'Read-only file system'],
  ENAMETOOLONG: [63, 'File name too long'],
  ELOOP: [62, 'Too many levels of symbolic links'],
  ENOTEMPTY: [66, 'Directory not empty'],
};

/** A Node error as Python's OSError: "[Errno N] strerror: 'filename'". */
function toPyOSError(error: unknown, filename?: string): unknown {
  if (error instanceof PyOSError) return error;
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code !== 'string') return error;
  const known = STRERROR[code];
  // Linux and macOS number some errors differently; take the platform's.
  const errno = (os.constants.errno as Record<string, number>)[code] ?? known?.[0] ?? 0;
  return new PyOSError(errno, known?.[1] ?? code, filename);
}

/** Write all of text to a file descriptor synchronously, so nothing is
 * lost when the process exits right after. */
function writeAll(fd: number, text: string): void {
  const data = Buffer.from(text, 'utf8');
  let offset = 0;
  while (offset < data.length) {
    try {
      offset += fs.writeSync(fd, data, offset, data.length - offset);
    } catch (error) {
      if ((error as { code?: string }).code === 'EAGAIN') continue;
      throw error;
    }
  }
}

/** Path.resolve() (strict=False): absolute, symlinks resolved as far as
 * the path exists, '..' and '.' removed. */
function resolvePath(path: PyPath): PyPath {
  const absolute = path.isAbsolute() ? String(path) : nodePath.join(process.cwd(), String(path));
  let resolved = '/';
  for (const part of absolute.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      resolved = nodePath.dirname(resolved);
      continue;
    }
    const candidate = resolved === '/' ? `/${part}` : `${resolved}/${part}`;
    let stat: fs.Stats | null = null;
    try {
      stat = fs.lstatSync(candidate);
    } catch {
      stat = null;
    }
    if (stat?.isSymbolicLink()) {
      try {
        resolved = fs.realpathSync.native(candidate);
      } catch {
        resolved = candidate;
      }
    } else {
      resolved = candidate;
    }
  }
  return new PyPath(resolved);
}

export const nodeHost: Host = {
  readBytes(path: PyPath): Uint8Array {
    try {
      return new Uint8Array(fs.readFileSync(String(path)));
    } catch (error) {
      throw toPyOSError(error, String(path));
    }
  },
  isFile(path: PyPath): boolean {
    try {
      return fs.statSync(String(path)).isFile();
    } catch {
      return false;
    }
  },
  resolve: resolvePath,
  cwd(): string {
    return process.cwd();
  },
  packageDir(): PyPath {
    // The directory that holds jbc.c: src/jbcc beside this file.
    return new PyPath(fileURLToPath(new URL('./jbcc/', import.meta.url)));
  },
  writeStderr(text: string): void {
    writeAll(2, text);
  },
  writeStdout(text: string): void {
    writeAll(1, text);
  },
  env(name: string): string | undefined {
    return process.env[name];
  },
};

/** tempfile's random names: prefix plus eight characters. */
function tempName(prefix: string): string {
  const letters = 'abcdefghijklmnopqrstuvwxyz0123456789_';
  let name = prefix;
  for (let i = 0; i < 8; i++) name += letters[Math.floor(Math.random() * letters.length)];
  return name;
}

function tempDirectory(): string {
  return process.env.TMPDIR || process.env.TEMP || process.env.TMP || os.tmpdir();
}

export const nodeSystem: CliSystem = {
  prog: 'jbcc',

  run(command: readonly string[]): number {
    const completed = spawnSync(command[0]!, command.slice(1), { stdio: 'inherit' });
    if (completed.error) throw toPyOSError(completed.error, command[0]);
    if (completed.status !== null) return completed.status;
    const signal = completed.signal ? os.constants.signals[completed.signal] : undefined;
    return signal !== undefined ? -signal : 1;
  },

  makeTempDir({ dir = null, prefix = 'tmp' }: { dir?: PyPath | null; prefix?: string }): PyPath {
    const parent = dir === null ? tempDirectory() : String(dir);
    for (;;) {
      const candidate = nodePath.join(parent, tempName(prefix));
      try {
        fs.mkdirSync(candidate, { mode: 0o700 });
        return new PyPath(nodePath.isAbsolute(candidate) ? candidate : nodePath.resolve(candidate));
      } catch (error) {
        if ((error as { code?: string }).code === 'EEXIST') continue;
        throw toPyOSError(error, candidate);
      }
    }
  },

  removeDir(path: PyPath): void {
    fs.rmSync(String(path), { recursive: true, force: true });
  },

  writeFile(path: PyPath, text: string): void {
    try {
      fs.writeFileSync(String(path), encodeUtf8(text));
    } catch (error) {
      throw toPyOSError(error, String(path));
    }
  },

  replace(source: PyPath, destination: PyPath): void {
    try {
      fs.renameSync(String(source), String(destination));
    } catch (error) {
      throw toPyOSError(error, String(source));
    }
  },

  writeFileAtomic(path: PyPath, text: string): void {
    // NamedTemporaryFile(dir=path.parent, delete=False): mode 0600, then
    // os.replace, removing the temporary file if anything fails.
    let name: string | null = null;
    for (;;) {
      const candidate = nodePath.join(String(path.parent), tempName('tmp'));
      try {
        const fd = fs.openSync(candidate, 'wx', 0o600);
        name = candidate;
        try {
          fs.writeFileSync(fd, encodeUtf8(text));
        } finally {
          fs.closeSync(fd);
        }
        break;
      } catch (error) {
        if (name === null && (error as { code?: string }).code === 'EEXIST') continue;
        if (name !== null && fs.existsSync(name)) fs.unlinkSync(name);
        throw toPyOSError(error, nodePath.resolve(candidate));
      }
    }
    try {
      fs.renameSync(name, String(path));
    } catch (error) {
      throw toPyOSError(error, name);
    } finally {
      if (fs.existsSync(name)) fs.unlinkSync(name);
    }
  },

  absolute(path: PyPath): PyPath {
    return path.isAbsolute() ? path : new PyPath(process.cwd(), path);
  },
};
