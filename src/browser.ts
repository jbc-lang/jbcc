// The API for translating jBC projects to C in a browser host (the
// playground), a port of src/jbcc/browser.py. The caller sets a Host
// (setHost) that serves the project's files, then calls translate().

import { Diagnostic, SourceLimitError, Token, type Expr } from './core.ts';
import { compileProgram, readRuntime } from './linker.ts';
import { PyPath } from './path.ts';

export { Diagnostic, SourceLimitError, readRuntime as read_runtime };

export type IncludeResolver = (source: PyPath, name: string, line: number, column: number) => PyPath | null;
export type SourceFilter = (path: PyPath, source: string) => string;

/** Standalone C for a main program and its linked routines. emulation is
 * 'prime' (the default, as T24 runs) or 'jbase'. */
export function translate(
  paths: readonly PyPath[],
  {
    includeResolver,
    includeDepth = null,
    sourceFilter = null,
    emulation = 'prime',
  }: {
    includeResolver: IncludeResolver;
    includeDepth?: number | null;
    sourceFilter?: SourceFilter | null;
    emulation?: string;
  },
): string {
  const resolve = (source: PyPath, name: string, _directories: unknown, token: Token) =>
    includeResolver(source, name, token.line, token.column);
  const [source] = compileProgram(paths, [], [], [], [], {
    browser: true,
    includeResolver: resolve,
    includeDepth,
    sourceFilter,
    emulation,
  }) as [Expr, unknown];
  return String(source);
}
