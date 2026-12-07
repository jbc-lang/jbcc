# TypeScript realignment

Phase 5a of TS-REWRITE.md, between the tools (phase 5) and the playground
(phase 6). The literal port reached byte-identical output by translating
`compiler.py` function for function, with Python's semantics rebuilt in
TypeScript. This phase turns that into code that reads as if it had been
written in TypeScript from the start. It replaces the porting rules in
PORTING.md, which apply only to the history of the port.

## What stays fixed

- **The generated C**, byte for byte: every unit, every whole program,
  every runtime feature set.
- **The compiler's diagnostics**: the errors and warnings jbcc reports for
  jBC source, their text and their source locations. They stay identical
  because the cross-check against the recorded jobs is stronger with them.
  Rewording one is a deliberate change in its own commit, with the
  recorded expectations updated in the same commit.
- **Exit statuses** of compiles that fail.

Everything else may change: CLI parsing, help and usage text, the tools'
messages, their JSON report formatting, and every internal name and
module. Nothing has to match Python any more.

## What the port looks like now

| Area | Scale | Python shape |
|---|---|---|
| `src/py.ts` | 758 lines, imported by 29 files | Python's `str` methods, slicing, `int()`, `repr`, `sorted`, equality and truthiness rebuilt |
| `src/path.ts` | `PyPath`, 314 uses | pathlib's `PurePosixPath` |
| Naming | 297 snake_case functions to 130 camelCase | Python names kept as they were |
| `src/compiler/` | `core.ts`, `part-c.ts` … `part-f.ts` | One `Compiler` class split by `compiler.py` line ranges, methods attached from several files (step 5: modules by concern) |
| Regex | `PyPattern`, `PyMatch`; 29 patterns in the tools | Python regex syntax translated at run time |
| `tools/corpus_py.ts` | shared by the corpus tools | `json.dumps`, `Counter`, `textwrap`, the surrogateescape decoder |
| CLI parsing | 4 copies (`src/cli.ts`, `run_tuts`, `count_usage`, `tafc_crosscheck/argparse.ts`) | argparse rebuilt |
| `any` | 30 uses | Python's dynamic types carried over (step 5: none left in `src/`) |

## Three kinds of Python behaviour

1. **Imitation that changes nothing.** Python-style `slice`, `at`,
   `count`, `index`, `truthy`, `PyPath` and the `Py` names. These become
   `String.prototype.slice`, `.at()`, `.includes()`, plain path strings
   with `node:path`, `if (x)`, and specific error classes.
2. **Behaviour that shapes the output.** Python's strings count and slice
   by code point; JavaScript's count UTF-16 units, so they differ outside
   the BMP. Python's `str.isspace`, `casefold`, `int()` and code-point
   ordering in `sorted` differ from JavaScript's too. Where one of these
   reaches the C or a diagnostic, it becomes a small, named jBC text
   function ("length in characters", "jBC white space") with a comment
   saying why. Where the recorded jobs and the tests show no difference,
   it becomes plain JavaScript.
3. **Structure.** Modules by concern, camelCase names, native regex
   literals, no `any`.

The recorded jobs may not reach every edge of kind 2 (astral characters,
unusual white space, surrogates). Before a kind-2 helper is replaced, add
focused tests that pin its behaviour where it reaches the output.

## Steps

Each step is a series of small commits. Each commit passes the per-change
checks below, and each step ends with the full replay.

### Step 0: make the gate independent of internals (done)

- The replay compares only what stays fixed: units' C and the C fragments
  the tools link them with, programs' C, diagnostics and warnings, exit
  statuses. Compiler internals, CLI usage and help text, and the names of
  errors that are not diagnostics are left out.
- It calls the compiler through typed imports, and the recorded Python
  option names are translated in one place, so a rename is carried
  through by the type checker instead of crashing the replay.
- The stores are the reference; Python is not needed to replay them.
- `--fast` replays the tests store and a fixed sixteenth of each corpus
  store (9,050 jobs).
- A gap closed on the way: the first recordings kept no C for 39,460
  units (30% of the corpus jobs), those that omit an argument in a call,
  because the recorder rendered their empty arguments without
  signatures. `replay.py --fill` replayed them once through the Python
  compiler and recorded their C; all of them match.

### Step 1: names (done for the compiler)

- The 600 snake_case names declared in `src/` (functions, methods,
  fields, option properties, parameters and locals) are camelCase, with
  every use in `src/`, `tools/` and `tests/` renamed by the language
  service. UPPER_CASE constants stay.
- Left as they are on purpose: the lexer's token kinds (`'routine_name'`,
  `'system_name'`), C identifiers inside emitted strings, and the
  argparse `dest` names in `src/cli.ts` (step 6).
- The `Py` and `py` prefixes are not renamed: `src/py.ts` and `PyPath` go
  away in steps 2 and 3.
- Names declared in `tools/` and `tests/` stay snake_case until step 6
  and step 7.
- Renames the type checker cannot see were fixed by hand: option names
  built from strings (`'tafjSyntax' in`, the CLI's unit options) or
  spread and cast into option objects (two Bun tests).

### Step 2: the Python helpers (done for the compiler)

- `src/` no longer imports Python helpers. Native code took the place of
  `truthy` (typed tests: `x`, `.length > 0`, `.size > 0`, `!== null`),
  `at`, `slice`, `sliceList`, `times`, `count`, `index`, `contains`
  (`isStop` for the compiler's stop words), `partition`, `rsplit`,
  `strip` with explicit characters, `pyEquals` (`Token.equals`, a small
  `sameItems`), `tupleKey` (`factKey`), and `upper`, `lower` and
  `casefold`, whose arguments are ASCII names or words that cannot match
  a component member's key. `isdigit` and `int()` read number tokens,
  which hold only ASCII digits, so they became `/^[0-9]+$/` and `Number`.
- Kind 2 kept, in `src/jbc-text.ts` with tests in `tests/text.test.ts`:
  `trimSpace` and `trimSpaceStart` (Python's `str.isspace()` white space,
  which `trim` is not: U+001C-U+001F and U+0085 in, U+FEFF out) for
  source lines in the lexer and preprocessor; `compareCodePoints` for the
  names jbcc sorts into the C (code point order, not UTF-16 unit order).
  Lines of generated C are trimmed with `trimStart`.
- Errors: `OSError` in `src/errors.ts` keeps the text
  `[Errno 2] No such file or directory: 'x'`, quoting with `quoteText`
  (Python's `repr()`, pinned in `tests/errors.test.ts`); CC and CC_FLAGS
  are split by `src/shell.ts` with a `ShellSyntaxError`; internal
  invariants throw plain `Error`s. `Rational` is in `src/rational.ts`,
  and folding checks for a zero divisor instead of catching one.
- The CLI keeps small local `dedent` and `parseInteger` until step 6.
- `src/py.ts` moved to `tools/py_compat.ts` (with `tools/unicode-data.ts`),
  because the tools and two Bun suites still use its helpers. It
  re-exports `OSError` as `PyOSError`, `Rational` and the shell functions
  from `src/`, so the tools' `instanceof` checks see the compiler's
  errors. It goes with the tools in step 6.

### Step 3: paths (done for the compiler)

- `src/` takes plain path strings: `Token.path`, `Compiler`, the
  preprocessor's directories and resolvers, `compileUnit`,
  `compileProgram`, `translate`, the `Host` (`readBytes`, `isFile`,
  `resolve`, `packageDir`), `DriverSystem` and `CliSystem`. Paths are
  compared and keyed by their text. The Node host uses `node:path`; the
  compiler modules import nothing from `node:`, so they still run in a
  browser.
- Kind 2 kept, in `src/paths.ts` with tests in `tests/paths.test.ts`:
  `joinPath` (`str(PurePosixPath(*segments))`: repeated slashes and `.`
  dropped, a trailing slash dropped, `..` kept, exactly two leading
  slashes kept, `''` is `.`, an absolute segment starts again) and
  `parentPath` (`.parent`). The text reaches diagnostics and the C's
  source locations through the CLI's path arguments (`-o`, sources,
  `-I`, normalised as argparse's `type=Path` did), the paths of included
  files (the including file's parent or an include directory joined with
  the name as written, `..` and all) and the built-in `JBC.h`.
  `path.posix.normalize` and `join` would resolve `..` and change them.
- Recorded jobs pass their paths through unchanged: the recorder kept
  `str(Path)`, already in that form.
- `src/path.ts` moved to `tools/py_path.ts` for `check_corpus`,
  `api_coverage`, `run_tuts` and `tafc_crosscheck`, whose reports print
  paths and take names, stems, parents and relative paths the pathlib
  way; they convert with `String()` and `new PyPath()` where they call
  the compiler or the Host, and `check_corpus` turns its path options
  into `PyPath`s after parsing. `t24_components`, `count_usage`,
  `probe_coverage`, the replay and the Bun suites (except
  `tafc_probes`, which calls `tafc_crosscheck`) use strings. It goes with
  the tools in step 6.

### Step 4: regular expressions (done for the compiler)

- `PyPattern`, `PyMatch` (both copies) and the preprocessor's `reMatch`
  and `reFullmatch` are gone. The lexer's and preprocessor's patterns are
  regex literals, or `new RegExp` where they are built from `NAME` or
  the jBC classes. `re.match(s, pos)` became a sticky (`y`) pattern run
  with `matchAt` (set `lastIndex`, `exec`), `fullmatch` a pattern that
  ends in `$`, `start(n)` the `d` flag's indices, `end()` `matchEnd`.
  TOKEN's `lastgroup` is the named group that matched (`tokenKind`),
  INCLUDE's `lastindex` the quoted or bare name group (`includeName`),
  and a routine header's `TOKEN.fullmatch(name).lastgroup == 'name'` is
  `NAME` matching the name whole.
- Kind 2 kept, with tests in `tests/text.test.ts` and
  `tests/patterns.test.ts` (expected values from Python): Python's
  Unicode `\s` and `\w` are `JBC_SPACE` and `JBC_WORD` in
  `src/jbc-text.ts` (equal to Python 3.15's over every code point). They
  reach the output where PROGRAM names end (white space), where an
  INCLUDE line separates and ends its name, and in INCLUDE's `REM\b`
  (`REM(?![JBC_WORD])`), which decides whether `$INSERT X ; REMé` is an
  include. Python's `.` stays `[^\n]` (JavaScript's `.` also stops at
  `\r`, U+2028 and U+2029) in TOKEN, SOURCE_CONTINUATION, INCLUDE and
  PACKAGE_ARGUMENT; TOKEN keeps the `u` flag so an astral character is
  one symbol. Spans are UTF-16 indices, and columns are still counted in
  code points where a token is made.
- Plain JavaScript where Python's behaviour cannot differ: the
  directive patterns (ASCII words under `re.IGNORECASE | re.ASCII`) use
  `i` without `u`, which folds ASCII letters only, and JavaScript's ASCII
  `\b`; Python's `$` before a final newline needs no lookahead, because
  every pattern runs on single lines, which hold no `\n`, and
  `fullmatch` anchors at the very end anyway. `Rational.parse` reads
  number tokens, which are ASCII digits.
- The tools keep their own Python regex translation in
  `tools/corpus_py.ts` until step 6; it takes `JBC_SPACE` and `JBC_WORD`
  from `src/jbc-text.ts`.

### Step 5: the compiler's structure (done)

- `Compiler` (`src/compiler/compiler.ts`, was `core.ts`) is a plain class
  again: the unit's state, the token cursor (`word`, `following`,
  `advance`, `expect`, `identifier`, `statementWord`), diagnostics
  (`error`, `tafcRejects`, `assignmentError`), output (`emit`,
  `temporary`, `location`), names (`variable`, `readVariable`) and the
  API the linker and the tools call (`parse`, `render`, `signature`,
  `callSymbol`). No module augmentation and no `Compiler.prototype`
  assignments are left.
- The constructs are exported functions that take the Compiler as `c`,
  in modules by concern (`index.ts` lists them):
  `unit.ts` (the header, the final checks and the unit's C: `parseUnit`,
  `renderUnit`), `statements.ts` (sequences and the dispatch on a
  statement's first word), `expressions.ts` (operators, `primary`,
  `builtinCall`, `systemValue`, postfix selectors, shared argument
  forms), `assignment.ts` (targets, `++`/`--`, compound operators,
  `assignmentStatement`, CLEAR), `control-flow.ts` (IF and THEN/ELSE
  arms, CASE, LOOP, FOR, jumps and labels, STOP), `calls.ts` (CALL,
  DEFFUN, component and UTF calls, DEFC), `matrices.ts` (DIM, COMMON,
  MAT), `dynamic-arrays.ts` (INS, DEL, REMOVE, FIND, LOCATE, CHANGE),
  `files.ts` (OPEN, READ, WRITE, DELETE, locks, transactions, sequential
  files, tapes), `select-lists.ts`, `io.ts` (PRINT, PRINTER, HEADING,
  EXECUTE, GET(ARG.)), `sets.ts` (the set operations the assignment
  facts use, once instead of two copies) and `features.ts`.
- Why functions and not more classes: every construct reads and writes
  the same state (the cursor, the assignment facts, the emitted body),
  so a class per concern would only hold a back reference to the
  Compiler. The moves were mechanical: a codemod on the TypeScript
  compiler API turned each method into a function, `this` into `c`, and
  every call `x.m(...)` on a Compiler into `m(x, ...)`, so evaluation
  order and side effects are unchanged.
- One collaborator extracted: `RuntimeFeatures` (21 `uses*` flags and
  `terminal`), the parts of the C runtime a unit uses, with
  `FEATURE_MACROS`, from which `runtimeFeatures` in `linker.ts` writes
  the program's `#define`s in the same order. Not extracted: the
  definite-assignment tracking (`assigned`, `maybeAssigned`,
  `assignmentFacts`, `forAssignments`, `clearAssignments`), the emitter
  (`body`, `depth`, `temporaries`) and the cursor. Each is read and
  written across nearly every construct, in orders the C depends on
  (a body line's index is a GOTO or GOSUB site, a temporary's number is
  in the C), so a wrapper would add indirection without hiding any
  state. `tools/run_tuts.ts` registers `RuntimeFeatures` in its unit
  cache's classes.
- Two inline arms became functions: the assignment statement (88 lines
  of `statement`) and, in `primary`, the built-in functions (316 lines,
  `builtinCall`) and the `@` names (129 lines, `systemValue`). `statement`
  is still one long dispatch (about 660 lines) whose order of tests
  decides what a word means; splitting it further is a choice for later.
- `any`: none left in `src/`. The linker's options take the
  Preprocessor's `SourceFilter` and `IncludeResolver`, the Compiler's
  `ApiCall` and `ComponentMember`; `Compiler.calls` holds `CallKinds`,
  `localArrays` its bounds and location. A `ComponentMember`'s third
  element is a constant's literal or a method's signature, narrowed
  where it is used.
- Renames: `pyLen` (lexer) and `cp` (preprocessor) are
  `characterLength` in `src/jbc-text.ts`, tested in
  `tests/text.test.ts`; `PyUnicodeDecodeError` is `Utf8DecodeError`
  (its `name` and message stay Python's, which the tools report);
  `fsdecode` is `decodeSurrogateEscape`; the unused `str` and `isStr`
  are gone. The CLI's argparse names wait for step 6.
  Comments that described the Python (`__init__`, `(compiler.py
  lines …)` headers of the old parts, snake_case method names, "as in
  the Python") are gone from the compiler modules. The other modules
  start with what they hold and end their header with the
  `compiler.py` line range they still mirror; `tables.ts` and
  `lexer.ts` keep their per-definition `compiler.py:NN` notes for
  comparison with the frozen reference.

### Step 6: the tools and the CLI

- One CLI parser: `util.parseArgs` from `node:util`, or a small shared
  module on top of it. The four argparse copies go.
- Reports use `JSON.stringify`; `corpus_py.ts` goes. Counter becomes a
  `Map` and a sort; `textwrap` a short function, if still needed.
- Tool tests that check help or messages are updated to the new text.
- Worker memory: the tools may run under Node where that holds much less
  memory than Bun (see the setup measurements in the phase 5 notes); decide
  here, with a measured run of `run_tuts` under both.

### Step 7: tests

The Bun suites are a translation of the pytest suites. Rename and group
them as TypeScript tests would be, keep every case, and drop helpers that
only existed to mirror pytest fixtures.

## Checks

The TypeScript is formatted with `bun fmt` (style in `bunfig.toml`: 120
columns, single quotes); `just format` runs it next to ruff, and `just
check` checks it. Run `just format` before every commit.

| When | What | Cost |
|---|---|---|
| While working | `bun tools/port/replay.ts --fast` | about 16 s |
| Every commit | `just ts-gate`: `tsc`, `bun test`, full replay of all 132,140 jobs | replay about 3.5 min on the Mac, no Clang |
| Before the realignment merges | Corpus scans (R07–R19) and the R19 TUT run, on hpz | about an hour each |

The corpus scans and the TUT run add little for compiler-only changes:
when the replay shows the C is byte-identical, Clang and the test programs
see the same input. They are needed for the tools in step 6, which now
change their report format, so those runs are compared by content (the
same units, verdicts and counts) with the phase 5 reports, not byte for
byte. Results that depend on the date or time of the run are expected to
differ (16 tests in the R19 TUT run).

## Done when

- `tools/py_compat.ts`, `tools/py_path.ts`, `tools/corpus_py.ts` and the argparse copies
  are gone, and no name starts with `Py` or `py`.
- No snake_case function or method names, and no `any` outside
  deliberate JSON boundaries.
- The compiler is split by concern, not by `compiler.py` line ranges.
- The full replay passes, and the corpus and TUT runs agree by content
  with the phase 5 reports.
