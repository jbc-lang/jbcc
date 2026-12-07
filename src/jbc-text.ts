// Text rules jbcc applies to jBC source where JavaScript's defaults differ.

import { PY_SPACE_CLASS } from './tables.ts';

// jbcc trims source lines of the white space Python's str.isspace() knows,
// which String.prototype.trim does not: it adds U+001C-U+001F and U+0085
// and leaves out U+FEFF.
const LEADING_SPACE = new RegExp(`^[${PY_SPACE_CLASS}]+`);
const TRAILING_SPACE = new RegExp(`[${PY_SPACE_CLASS}]+$`);

/** line without its leading jBC white space. */
export function trimSpaceStart(line: string): string {
  return line.replace(LEADING_SPACE, '');
}

/** line without its leading and trailing jBC white space. */
export function trimSpace(line: string): string {
  return trimSpaceStart(line).replace(TRAILING_SPACE, '');
}
