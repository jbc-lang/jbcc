/**
 * Several units' generated C in one cc run (tools/check_corpus.ts --c-batch).
 * A port of tools/c_batch.py.
 *
 * Starting cc costs several times what parsing one unit's own C does, so the
 * corpus check can give cc a batch of units at once. Each unit must still be
 * checked as if alone: it may not see what another unit declared, and two
 * units may declare one name differently. C has no scopes for that, so each
 * unit's file-scope names are renamed for the length of the unit:
 *
 *     #define body_0 jbccu7_body_0
 *     ... the unit ...
 *     #undef body_0
 *
 * and the macros the unit defines are undefined after it. A name the
 * runtime's header also declares, such as a hook the program defines, is
 * first declared under its new name with the header's type, so the unit's
 * definition is still checked against the header.
 *
 * declared() finds a unit's names from the layout of jbcc's generated C,
 * where a file-scope declaration starts in the first column. A unit it can't
 * read with certainty is null, and is checked alone. A batch that cc rejects
 * says nothing about its units: each is then checked alone too, so a batch
 * can only ever pass units, and passes one only when all of its names were
 * renamed.
 *
 * Python works on bytes here. The port reads the C as latin-1 strings, one
 * character per byte, so names are latin-1 strings (Python's bytes), and
 * the patterns use ASCII classes, as bytes patterns do.
 */

import { PyError } from './py_compat.ts';
import { bytesRstrip, bytesStrip } from './corpus_py.ts';

// PREFIX = b"jbccu%d_"
export const PREFIX = (number: number): string => `jbccu${number}_`;

const WS = '[ \\t\\n\\r\\x0b\\x0c]';

// String and character literals and comments, which may hold braces.
// rb'"(?:\\.|[^"\\\n])*"|\'(?:\\.|[^\'\\\n])*\'|/\*.*?\*/|//[^\n]*', re.S
const _LITERALS = /"(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*'|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g;
// rb"[A-Za-z_]\w*"
const _IDENTIFIER = /[A-Za-z_][A-Za-z0-9_]*/g;
// rb"#\s*(\w+)(?:\s+(\w+))?" (match)
const _DIRECTIVE = new RegExp(`^#${WS}*([A-Za-z0-9_]+)(?:${WS}+([A-Za-z0-9_]+))?`);
// rb"\([^()]*\)"
const _PARENTHESES = /\([^()]*\)/g;
// rb"\([^()]*\)|\{[^{}]*\}|\[[^\[\]]*\]"
const _GROUPS = /\([^()]*\)|\{[^{}]*\}|\[[^\[\]]*\]/g;
// rb"\s*(?:([A-Za-z_]\w*)\s*)?;?\s*$" (match; the subject holds no \n)
const _BLOCK_END = new RegExp(`^${WS}*(?:([A-Za-z_][A-Za-z0-9_]*)${WS}*)?;?${WS}*$`);
// rb"\)\s*;?\s*$" (search; the subject holds no \n)
const _PROTOTYPE_END = new RegExp(`\\)${WS}*;?${WS}*$`);
const _CONDITIONALS = new Set(['ifdef', 'ifndef', 'if', 'else', 'elif', 'endif']);
const _KEYWORDS = new Set(
  `auto break case char const continue default do double else enum
    extern float for goto if inline int long register restrict return short
    signed sizeof static struct switch typedef union unsigned void volatile
    while _Bool _Complex _Imaginary`.split(/\s+/),
);

function _literal(match: string): string {
  return '"\''.includes(match.slice(0, 1)) ? '0' : '';
}

function _without(pattern: RegExp, text: string): string {
  for (;;) {
    const shorter = text.replace(pattern, '');
    if (shorter === text) return text;
    text = shorter;
  }
}

function findall(pattern: RegExp, text: string): string[] {
  return text.match(pattern) ?? [];
}

function latin1(data: Uint8Array): string {
  return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('latin1');
}

/** Every identifier in text, as the header's names for declared(). */
export function identifiers(text: Uint8Array): Set<string> {
  return new Set(findall(_IDENTIFIER, latin1(text).replace(_LITERALS, _literal)));
}

export type Declared = [names: string[], typed: string[], macros: string[]];

/** [names, typed, macros] of a unit's C after the runtime: the
 * file-scope names it declares, those of them the header declares too,
 * and the macros it defines. null when the unit can't be batched. */
export function declared(program: Uint8Array, header_names: ReadonlySet<string>): Declared | null {
  const names = new Map<string, string>(); // name -> 'tag', 'type' or 'object', in order
  const macros: string[] = [];
  let depth = 0;
  let parentheses = 0;
  let body_next = false;
  let prototype = false;

  const add = (name: string, kind: string): boolean => {
    if (_KEYWORDS.has(name) || name === 'main') return false;
    if (!names.has(name)) names.set(name, kind);
    if (names.get(name) !== kind) return false;
    return true;
  };

  for (const line of latin1(program).replace(_LITERALS, _literal).split('\n')) {
    if (!bytesStrip(line)) continue;
    const first = line.slice(0, 1);
    if (first === '#') {
      const directive = _DIRECTIVE.exec(line);
      if (!directive || bytesRstrip(line).endsWith('\\')) return null;
      if (directive[1] === 'define') {
        if (!directive[2]) return null;
        macros.push(directive[2]);
      } else if (!_CONDITIONALS.has(directive[1]!)) {
        return null;
      }
      continue;
    }
    const top = !depth && !parentheses;
    if (top !== !' \t}'.includes(first) && first !== '{') {
      // A declaration that starts indented, or a first-column line
      // inside a body: not the layout this reads.
      return null;
    }
    const after_depth = depth + count(line, '{') - count(line, '}');
    const after_parentheses = parentheses + count(line, '(') - count(line, ')');
    if (after_depth < 0 || after_parentheses < 0) return null;
    if (top && first === '{') {
      if (!body_next) return null;
      body_next = false;
    } else if (top) {
      if (body_next || /\benum\b/.test(line)) return null;
      const typedef = line.startsWith('typedef');
      if (after_parentheses) {
        // A prototype or a definition's head over several lines.
        const found = findall(_IDENTIFIER, line.split('(')[0]!);
        if (typedef || !found.length || !add(found[found.length - 1]!, 'object')) return null;
        prototype = true;
      } else if (after_depth) {
        // A block opens: a struct, an initializer or a body.
        const head = _without(_GROUPS, _without(_PARENTHESES, line).split('{')[0]!);
        const found = findall(_IDENTIFIER, head.split('=')[0]!);
        if (!found.length) return null;
        const tagged = found.length > 1 && ['struct', 'union'].includes(found[found.length - 2]!);
        if (typedef && ['struct', 'union'].includes(found[found.length - 1]!)) {
          // the name follows the block
        } else if (!add(found[found.length - 1]!, tagged ? 'tag' : 'object')) {
          return null;
        }
      } else {
        const flat = bytesRstrip(_without(_GROUPS, line));
        const found = findall(_IDENTIFIER, flat.split('=')[0]!);
        if (!found.length || flat.includes(',')) return null;
        if (!flat.endsWith(';')) {
          body_next = true; // a definition's head
        } else if (count(flat, ';') !== 1) {
          return null;
        }
        const tagged = found.length > 1 && ['struct', 'union'].includes(found[found.length - 2]!);
        const kind = typedef ? 'type' : tagged ? 'tag' : 'object';
        if (!add(found[found.length - 1]!, kind)) return null;
      }
    } else if (!after_depth && !after_parentheses) {
      if (prototype) {
        if (depth || !_PROTOTYPE_END.test(line)) return null;
        body_next = !bytesRstrip(line).endsWith(';');
        prototype = false;
      } else {
        // A block closes; a typedef's or a variable's name may follow.
        const close = line.lastIndexOf('}');
        if (close < 0) throw new PyError('ValueError', 'subsection not found');
        const end = _BLOCK_END.exec(line.slice(close + 1));
        if (!end) return null;
        if (end[1] && !add(end[1], 'object')) return null;
      }
    }
    depth = after_depth;
    parentheses = after_parentheses;
  }
  if (depth || parentheses || body_next || prototype) return null;
  const typed: string[] = [];
  for (const [name, kind] of names) {
    if (header_names.has(name)) {
      if (kind !== 'object') return null;
      typed.push(name);
    }
  }
  if (macros.some((macro) => header_names.has(macro) || names.has(macro))) return null;
  return [[...names.keys()], typed, macros];
}

function count(s: string, sub: string): number {
  return s.split(sub).length - 1;
}

/** One C text, after the runtime's header, of units given as
 * [program, declared(program, ...)] pairs. */
export function join(units: readonly (readonly [Uint8Array, Declared])[]): Buffer {
  const parts: Buffer[] = [];
  const text = (s: string): Buffer => Buffer.from(s, 'latin1');
  units.forEach(([program, [names, typed, macros]], number) => {
    const prefix = PREFIX(number);
    for (const name of typed) parts.push(text(`__typeof__(${name}) ${prefix}${name};\n`));
    for (const name of names) parts.push(text(`#define ${name} ${prefix}${name}\n`));
    parts.push(Buffer.from(program.buffer, program.byteOffset, program.byteLength));
    parts.push(text('\n'));
    for (const name of [...names, ...macros]) parts.push(text(`#undef ${name}\n`));
  });
  return Buffer.concat(parts);
}
