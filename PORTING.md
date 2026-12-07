# Porting guide: compiler.py to TypeScript

> These rules governed the literal port (phases 2–5 of TS-REWRITE.md).
> TS-ALIGNMENT.md replaces them: new code follows TypeScript conventions,
> and only the generated C and the diagnostics must stay byte-identical.

Rules for translating `src/jbcc/compiler.py` (the frozen reference) into
`src/**/*.ts`. The acceptance criterion is byte-identical output, so the
port is a **literal, function-for-function translation**. TS-REWRITE.md
has the plan; this file is the rulebook.

## Layout

`tools/port/names.json` maps every top-level Python name, and every
`Compiler` method, to its TypeScript module. Import a name from the module
the map gives; never redefine it.

| Python lines | Module | Contents |
|---|---|---|
| — | `src/py.ts` | Python semantics helpers (given, do not edit without asking) |
| — | `src/path.ts` | `PyPath`, pathlib's PurePosixPath (given) |
| — | `src/core.ts` | `Token`, `NumericConstant`, `Diagnostic`, `SourceLimitError`, `SourceEncodingError`, encodings, the `Host` (given) |
| 1–938 | `src/tables.ts` | constants, regexes, `fold_constants` (`NumericConstant` is in core) |
| 939–1271 | `src/lexer.ts` | `angle_tokens` … `is_equate` (`Token` is in core) |
| 1272–1635 | `src/preprocessor.ts` | `Preprocessor` |
| 1636–1681 | `src/text.ts` | `C_LITERAL_LIMIT`, `long_string`, `c_string` (the error classes are in core) |
| 1682–1846 | `src/matrix.ts` | `CommonBlock` … `ForAssignments` |
| 1847–2895 | `src/compiler/core.ts` | `class Compiler`: constructor (`__init__`) and methods to `reuse_scalar` |
| 2896–4049 | `src/compiler/part-c.ts` | `Compiler` methods `expression` … `sequential_statement` |
| 4050–5195 | `src/compiler/part-d.ts` | `Compiler` methods `record_read_destination` … `component_call` |
| 5196–5883 | `src/compiler/part-e.ts` | `Compiler` methods `call_symbol` … `step_value` |
| 5884–7115 | `src/compiler/part-f.ts` | `Compiler` methods `statement` … `render` |
| 7116–7417 | `src/render.ts` | `routine_symbol` … `render_subroutine_exists` |
| 7418–7910 | `src/linker.ts` | `compile_unit` … `build_executable` |
| 7911–8214 | `src/cli.ts` | `BlockHelpFormatter`, `option_help`, `HELP_EPILOG`, `main` |

## Names

- Keep every Python name: functions, methods, fields, locals and
  constants keep their snake_case or UPPER_CASE spelling, classes their
  CamelCase. A reviewer must be able to put the two files side by side.
- Keep the order of functions and of statements inside them. Keep
  comments (translated to `//`), and docstrings as `/** */` comments.
- Do not refactor, simplify, deduplicate or "fix" anything, even an
  obvious Python bug: the output must stay the same.

## The Compiler class across files

`src/compiler/core.ts` declares the class, all instance fields (from
`__init__` and from any `self.x = ...` anywhere in the class: list every
field there, typed as well as is cheap) and its own methods. The other
parts add methods with module augmentation:

```ts
// src/compiler/part-c.ts
import { Compiler } from './core.ts';

declare module './core.ts' {
  interface Compiler {
    expression(slot?: string | null, locate_source?: boolean): Expr;
    // ... one signature per method in this part
  }
}

Compiler.prototype.expression = function (this: Compiler, slot = null, locate_source = false) {
  // ...
};
```

Every part must be imported once by `src/compiler/index.ts`, which
exports `Compiler`. Other modules import `Compiler` from
`./compiler/index.ts` (or `../compiler/index.ts`) so that all methods are
attached.

Fields set outside `__init__` in the Python (`self.foo = ...` in some
method) must still be declared in `core.ts`; if you own a later part and
find one missing, list it in your report instead of editing core.ts.

## Python semantics

Use `src/py.ts` for every behaviour below. A plain JavaScript rendering is
wrong for these, silently.

| Python | TypeScript |
|---|---|
| `if x:` / `not x` / `x or y` / `x and y` / `bool(x)` where x may be a list, dict, set, string, number or None | `truthy(x)`. Plain JS truthiness is only safe for values that are certainly booleans or certainly objects that are never empty. `x or y` → `truthy(x) ? x : y`. |
| `a // b`, `a % b` on ints | `floorDiv`, `floorMod` (unless both are known non-negative) |
| `int(s)` | `pyInt(s)`; `int(fraction)` → `fraction.toBigInt()` |
| `Fraction` | `Rational` (`Rational.parse(text)`, `.add/.sub/.mul/.div/.pow/.abs/.compare`) |
| `s.strip(c)`, `lstrip`, `rstrip`, `split`, `rsplit`, `partition`, `rpartition`, `count`, `index` | the helpers of the same name |
| `s.upper()`, `lower()`, `casefold()`, `isdigit()`, `isalpha()`, `isalnum()`, `isspace()`, `isascii()` | the helpers of the same name (Python's Unicode tables) |
| `s[i]` with i possibly negative, `s[a:b]`, `lst[a:b]` | `at`, `slice`, `sliceList` (plain `s[i]`/`s.slice` only when indices are certainly non-negative and in range) |
| `x in list_or_tuple` / `x in set_or_dict` | `contains(container, x)` when x can be a tuple/Token; `.includes`/`.has` when x is a primitive string or number |
| `==` between tuples, lists, Tokens | `pyEquals(a, b)` |
| `sorted(xs, key=..., reverse=...)`, `max`, `min` with keys | `sorted`, `pyMax`, `pyMin` (code point order, tuple order, stable) |
| dict with tuple keys / set of tuples | `Map<string, V>` keyed by `tupleKey(...)`; keep the tuple itself in the value if it is read back |
| dict / set | `Map` / `Set` (insertion order, like Python dicts). Never a plain object keyed by user words. |
| iterating a **set** where order reaches the output | Python's set order is hash order; flag it in your report with the line, do not guess |
| `repr(x)`, `f'{x!r}'` | `repr(x)` |
| `s * n` | `times(s, n)` |
| `textwrap.dedent`, `shlex.split/quote/join` | `dedent`, `shlexSplit`, `shlexQuote`, `shlexJoin` |
| `str(x)` of a NumericConstant / expression value | `str(x)` from core, or `String(x)` |
| `isinstance(x, str)` | `isStr(x)` from core (true for NumericConstant too) |
| `isinstance(x, NumericConstant)` | `x instanceof NumericConstant` |
| generators (`yield`) | `function*` / `*method()` with `yield`; `list(gen)` → `[...gen]` |
| `zip`, `enumerate`, `range` | plain loops; note zip stops at the shortest |
| `x is None` | `x === null \|\| x === undefined` (use `== null` only for this) |
| `print(x, file=sys.stderr)` | `printStderr(String(x))` from core |
| `Path.read_text(encoding=e)` | `readText(path, e)` from core |
| `path.is_file()`, `path.resolve()` | `host().isFile(path)`, `host().resolve(path)` |
| `Path(__file__).with_name('jbc.c')` | `packagePath('jbc.c')` |
| `os.environ.get(name)` | `host().env(name)` |
| `str.encode(enc, errors='surrogateescape')` / `bytes.decode(enc)` | `encode(text, enc)` / `decode(bytes, enc)` from core |
| `'%03o' % b`, `f'{n:02x}'`, other format specs | write them out (`b.toString(8).padStart(3, '0')`) |
| exceptions caught by type | Python's `except Diagnostic` → `if (e instanceof Diagnostic)`, rethrow anything else |
| `ValueError`, `KeyError`, `IndexError`, `ZeroDivisionError` that the Python catches | the helpers throw `PyError` with `pyType` set; check `e instanceof PyError && e.pyType === 'ValueError'`. A `dict[key]` that the Python relies on raising KeyError must be translated so it throws `new PyError('KeyError', ...)`. |

### Strings

- Python `str` indexes by code point, JavaScript by UTF-16 unit. Sources
  read with `--source-encoding bytes` hold only U+0000–U+00FF, and UTF-8
  sources rarely hold astral characters, so plain indexing is acceptable,
  but `len(s)` used for a **column number** or a **C byte count** must be
  `[...s].length` or computed on the encoded bytes exactly as the Python
  does.
- Python `str.split('\n')` and JS `split('\n')` agree. `str.splitlines()`
  does not have a JS equivalent; write it out if it appears.
- Python's `str.replace(a, b)` replaces all occurrences: use
  `replaceAll`. `str.replace(a, b, 1)` → `replace` with a string pattern.
- `str.startswith(tuple)` → test each.
- `str.join(iterable)` → `[...iterable].join(sep)`.

### Regular expressions

Translate each pattern by hand and keep the Python source as a comment
above it.

- `(?P<name>...)` → `(?<name>...)`; `(?P=name)` → `\k<name>`.
- `re.match(p, s)` anchors at the start: use a sticky (`y`) regex with
  `lastIndex = 0`, or prefix `^` when the pattern has no alternation at
  top level (wrap: `^(?:...)`).
- `re.fullmatch` → `^(?:...)$` — but see `$` below.
- Python's `$` (without MULTILINE) matches at the end **or before a final
  newline**. Translate it as `(?=\n?$)` unless the subject certainly
  has no newline (a single source line), where `$` is enough; say which in
  a comment. `\Z` → `$` (with no `m` flag).
- `.` in Python excludes only `\n`; in JavaScript it also excludes `\r`,
  ` `, ` `. Write `[^\n]` for Python's `.` (or use the `s` flag
  only when the Python used DOTALL).
- Python `\s`, `\d`, `\w` are Unicode-aware for str patterns unless
  `re.ASCII`; JavaScript `\d` and `\w` are ASCII and `\s` is a different
  Unicode set. Write explicit classes: `[ \t\n\r\f\v]` for ASCII `\s`,
  `[0-9]` for ASCII `\d`, `[A-Za-z0-9_]` for ASCII `\w`. For the
  Unicode forms, use the helpers in py.ts (`isspace`, `isdigit`) in code,
  or ask.
- `re.IGNORECASE` → the `i` flag (ASCII patterns only; say if not).
- `m.group(n)` returns None for an unmatched group; JS gives `undefined`.
  `m.lastindex`, `m.start()`, `m.end()`: compute from the JS match
  (`m.index`, `m[0].length`, the `d` flag for group indices).
- Global state: a regex with `g` or `y` keeps `lastIndex`; reset it or
  create the regex where it is used.

## Types

- `strict` TypeScript. Prefer real types for tokens, paths, strings,
  booleans and numbers. Expression values (C text) are
  `Expr = string | NumericConstant`, exported from `src/core.ts`.
- `any` is allowed in phase 2 where a precise type would cost real time
  (deeply nested tuples, heterogeneous lists). Each `any` gets a
  `// any: <why>` comment so they can be counted and removed later.
- Python tuples become arrays (readonly where cheap). NamedTuples become
  classes with the same field names and an `equals`/`key` like `Token`.
- Default arguments: same defaults. Keyword-only arguments (`*,`) become
  a trailing options object with the same field names:
  `compile_unit(path, directories, index = 0, { source_encoding = 'utf-8', ... } = {})`.
  Callers pass `{ source_encoding: 'bytes' }`. Keep Python's defaults.
- Python `None` → `null` (and accept `undefined` where an argument may be
  omitted).

## Checks before you report

- `bunx tsc --noEmit -p .` — your module must have no errors of its own;
  errors that come from a module another agent owns (a missing import) are
  expected until integration. List the names you import from others.
- No `console.log`. No Node imports outside `src/cli.ts` and the host
  implementations.
- Report: the module(s) written, Python line range covered, every place
  you were unsure the semantics match (with Python line numbers), every
  set iteration whose order could reach the output, and any Compiler field
  you needed that core.ts does not declare.
