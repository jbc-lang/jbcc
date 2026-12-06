// The API for translating jBC projects to C in a browser host (the
// playground), a port of src/jbcc/browser.py. The caller sets a Host
// (setHost) that serves the project's files, then calls translate().

import { Diagnostic, SourceLimitError, Token, type Expr } from './core.ts';
import { compile_program, read_runtime } from './linker.ts';
import { PyPath } from './path.ts';

export { Diagnostic, SourceLimitError, read_runtime };

export type IncludeResolver = (source: PyPath, name: string, line: number, column: number) => PyPath | null;
export type SourceFilter = (path: PyPath, source: string) => string;

/** Standalone C for a main program and its linked routines. emulation is
 * 'prime' (the default, as T24 runs) or 'jbase'. */
export function translate(
  paths: readonly PyPath[],
  {
    include_resolver,
    include_depth = null,
    source_filter = null,
    emulation = 'prime',
  }: {
    include_resolver: IncludeResolver;
    include_depth?: number | null;
    source_filter?: SourceFilter | null;
    emulation?: string;
  },
): string {
  const resolve = (source: PyPath, name: string, _directories: unknown, token: Token) =>
    include_resolver(source, name, token.line, token.column);
  const [source] = compile_program(paths, [], [], [], [], {
    browser: true,
    include_resolver: resolve,
    include_depth,
    source_filter,
    emulation,
  }) as [Expr, unknown];
  return String(source);
}
