// Path text as Python's pathlib.PurePosixPath prints it. A source path
// reaches the diagnostics ("file:line:col: message") and the C (the
// location strings of runtime errors), and jbcc has always printed it in
// pathlib's form: repeated slashes and '.' parts dropped, a trailing slash
// dropped, '..' kept as written (unlike path.posix.normalize), exactly two
// leading slashes kept, and '.' for an empty path. The CLI's path
// arguments and the paths of included files are built with these
// functions. They also keep the compiler free of node:path, so that it
// runs in a browser; the Node host uses node:path directly.

/** The text of the path the segments make when joined, as
 * str(PurePosixPath(*segments)) gives it: an absolute segment starts
 * the path again. */
export function joinPath(...segments: string[]): string {
  let root = '';
  let parts: string[] = [];
  for (const segment of segments) {
    if (segment.startsWith('/')) {
      root = segment.startsWith('//') && !segment.startsWith('///') ? '//' : '/';
      parts = [];
    }
    for (const part of segment.split('/')) {
      if (part !== '' && part !== '.') parts.push(part);
    }
  }
  const body = parts.join('/');
  return root ? root + body : body || '.';
}

/** The directory part of a path, as PurePosixPath(path).parent gives
 * it: '.' for a bare name, the root for a path just under it. */
export function parentPath(path: string): string {
  const text = joinPath(path);
  const root = text.startsWith('//') ? '//' : text.startsWith('/') ? '/' : '';
  const slash = text.lastIndexOf('/');
  if (slash < root.length) return root || '.';
  return text.slice(0, slash);
}
