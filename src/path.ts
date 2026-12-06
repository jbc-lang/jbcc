// pathlib.PurePosixPath, for the parts jbcc uses: building paths, str(),
// parent, name and joining. str() of a PyPath is exactly what Python
// prints for the same path, which diagnostics and generated C depend on.
// Filesystem access (is_file, read_text, resolve) goes through the Host
// (src/core.ts), so the playground and the harness can supply their own.

export class PyPath {
  /** "/" for an absolute path, "//" for one with exactly two leading
   * slashes (POSIX keeps them), "" otherwise. */
  readonly root: string;
  readonly parts: readonly string[];

  constructor(...segments: (string | PyPath)[]) {
    let root = '';
    let parts: string[] = [];
    for (const segment of segments) {
      if (segment instanceof PyPath) {
        if (segment.root) {
          root = segment.root;
          parts = [...segment.parts];
        } else parts.push(...segment.parts);
        continue;
      }
      if (segment.startsWith('/')) {
        root = segment.startsWith('//') && !segment.startsWith('///') ? '//' : '/';
        parts = [];
      }
      for (const part of segment.split('/')) {
        if (part === '' || part === '.') continue;
        parts.push(part);
      }
    }
    this.root = root;
    this.parts = parts;
  }

  static of(value: string | PyPath): PyPath {
    return value instanceof PyPath ? value : new PyPath(value);
  }

  toString(): string {
    const body = this.parts.join('/');
    if (this.root) return this.root + body;
    return body || '.';
  }

  /** path / segment */
  join(...segments: (string | PyPath)[]): PyPath {
    return new PyPath(this, ...segments);
  }

  get parent(): PyPath {
    if (this.parts.length === 0) return this;
    const parent = new PyPath();
    (parent as { root: string }).root = this.root;
    (parent as { parts: readonly string[] }).parts = this.parts.slice(0, -1);
    return parent;
  }

  get name(): string {
    return this.parts.length ? this.parts[this.parts.length - 1]! : '';
  }

  get suffix(): string {
    const name = this.name;
    const i = name.lastIndexOf('.');
    return i > 0 && i < name.length - 1 ? name.slice(i) : '';
  }

  get stem(): string {
    const suffix = this.suffix;
    return suffix ? this.name.slice(0, -suffix.length) : this.name;
  }

  withName(name: string): PyPath {
    if (!this.name) throw new Error(`${this} has an empty name`);
    return this.parent.join(name);
  }

  isAbsolute(): boolean {
    return this.root !== '';
  }

  equals(other: unknown): boolean {
    return other instanceof PyPath && other.toString() === this.toString();
  }
}
