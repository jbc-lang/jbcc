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

### Step 6: the tools and the CLI (done)

- One parser: `src/command-line.ts`, on top of `util.parseArgs`. It
  adds what parseArgs lacks: the help text (options under headings,
  descriptions wrapped below each option, an epilog), values from a
  fixed list, integer and number values, `--memory-lock FILE KEY` (an
  option with two values) and counted positional arguments. `--help`
  prints the help and exits 0; a usage error prints the message, the
  usage line and "Run 'NAME --help' for the options." and exits 2. jbcc
  (`src/cli.ts`), `check_corpus`, `api_coverage`, `run_tuts`,
  `compare_tut_reports`, `count_usage`, `probe_coverage`, the TAFC
  crosscheck, fuzz and files tools and the deep-dive tools use it; the
  argparse copies in `src/cli.ts`, `run_tuts.ts`, `count_usage.ts` and
  `tafc_crosscheck/argparse.ts` are gone. Like `cli.ts` and
  `node-host.ts`, it is for the command-line programs only; the
  compiler modules still import nothing from `node:`.
- Every option keeps its name and meaning. The help and the messages
  are new text, and abbreviated long options (`--tafj` for
  `--tafj-syntax`, as argparse allowed) are no longer accepted; the
  recorded replay jobs use none. `tafc_files --chunks` below 1 is now a
  usage error instead of a division by zero, and a negative `--range`
  value is written `--range=-1 3000`.
- `tools/py_compat.ts`, `tools/py_path.ts`, `tools/corpus_py.ts`,
  `tools/unicode-data.ts`, `tafc_crosscheck/pyrandom.ts` and
  `tafc_deep_dive/pyint.ts` are gone, with their generators
  (`tools/port/gen/`) and `tests/port/py.test.ts`. The tools use native
  regular expressions (`BOL`/`EOL` lookarounds for Python's `re.M`
  anchors, the `d` flag for group offsets), `JSON.stringify`, a `Map`
  and a sort for `Counter`, `compareCodePoints` where Python sorted
  strings, `joinPath`/`parentPath` (`src/paths.ts`) and `node:path` for
  paths, and `wrapText` (`src/command-line.ts`) for `textwrap`. The
  fuzzer's random numbers still come from MT19937, now
  `tafc_crosscheck/mersenne-twister.ts`, so a seed gives the same
  programs as before; BLAKE2b stays in `run_tuts` (the unit indexes it
  makes are in the C).
- Names: the snake_case names declared in `tools/` are camelCase,
  renamed by a codemod on the TypeScript language service with a list
  of properties to keep. Properties that are JSON keys keep their
  names: the reports' keys (`api_coverage`'s `guide_call`,
  `jbcc_support`, … and the crosscheck report's `compile_status`,
  `tafc_log`, …) and the replay store's recorded keys. No `any` is left
  in `tools/` except the replay's recorded JSON (`type Json`).
- Reports: the JSON keys and their content are unchanged. The layout is
  `JSON.stringify`'s (indent 2 for `check_corpus`, 1 for `run_tuts` and
  the TAFC reports): non-ASCII characters are written as they are, not
  escaped, and a number such as 10.0 is written 10. The fuzz report
  quotes its examples as JSON instead of Python's repr.
- A fix on the way: `run_tuts`' unit cache stored the worker's
  `nextWarning` callback ("unit state holds a function") since step 1
  renamed the fields it left out; it no longer does.
- Parity, on hpz, old code against new, compared by content (JSON
  equal, stderr equal as sorted lines, markdown and text byte for
  byte): `check_corpus` on R19's ST components (with `--c-batch 32`,
  and `ST/ST_Channels` with `-j 1`), on all of R13 with
  `--api-catalogue` and on R13 with `--tafc-strict`; `api_coverage` of
  the R13 report; `run_tuts --limit 200` without the unit cache and
  with it (filled, then read); `compare_tut_reports`; the crosscheck's
  `recorded`, `probe` and `compile` modes; `fuzz` (two seeds, and the
  generated programs for three seeds); `tafc_files`; `count_usage` and
  `probe_coverage` on R13; the deep-dive tools. Exit statuses are
  unchanged; only the help and usage texts differ.
- Left open: `t24_components` decodes the `.component` files with
  `TextDecoder` (an invalid byte becomes U+FFFD) where Python used
  surrogateescape; R19's files are valid UTF-8, so the parity runs do
  not show a difference. `pyFormat` and `pyText` in `tests/support.ts`
  waited for step 7. The worker-memory question (Node against Bun) is
  not decided here.

### Step 7: tests (done)

- Test names are sentences in bun:test style: `test_snake_case` became
  `'snake case'`, with jBC keywords and acronyms upper case (`'STOP and
  ABORT from routine'`, `'TAFC strict rejects'`). A parametrised
  `test_name[id]` is a `describe('name')` around its loop, with one test
  per case named by the case's id, so `bun test -t 'damaged file'` runs
  one group. Three ids were rewritten to say what they mean: the C units
  of c_batch are named by their JSON, `constant division by zero` cases
  end in "is rejected" or "divides at runtime", and `run mode` cases say
  whether the program is kept and whether -v is on.
- Every case is kept. The suites ran on hpz with bun's JUnit reporter
  before and after: 1,706 tests both times, all passing, and every name
  before maps by the renaming rule (plus the three rewritten ids and the
  moved files) onto exactly one name after, with none left over.
- `tests/support.ts` names its helpers after what they do:
  `fillTemplate` (was `pyFormat`), `decodeOutput` (`pyText`),
  `temporaryDirectory` (`tmp_path`), `runOrThrow` (`check`),
  `nativeCompiler` (the `compiler` fixture) with `compileAndRun`, `cFile`
  and `directory`, `expectRunMatches`, `expectUnassignedWarning`; a run's
  `returncode` is its `status`. `withEnv` (process.env plus and minus
  variables), `latin1`, `expectBytes` and `expectRun` replace five local
  copies of the status/stdout/stderr comparison, four of the latin1 view
  and three environment builders. Local helpers named after Python
  calls are named after what they do (`runWithPid`, `stdoutOf`,
  `shellQuote` and `shellWords`, `outputLines`, `textLines`, the terminal
  suite's `Child`), and their comments no longer describe the Python.
- The suites' snake_case names (125 locals, parameters, helpers and
  `utfBuild`'s options) are camelCase, by the codemod of steps 1 and 6.
  The JSON keys the corpus tests read (`nominal_arity`, `jbcc_support`,
  `c99_checked_units`, `include_lookups`, …) keep their names.
- Files: `corpus.test.ts` held four areas; the missing backends moved to
  `backends.test.ts` and the UTF unit tests and run_tuts to
  `unit_tests.test.ts`. The terminal suite's libc bindings, pty modes and
  child processes moved to `tests/pty.ts`. Each suite starts with what it
  tests and names its pytest twin.
- `any`: the corpus report is one JSON boundary (`type Report = any`);
  the callbacks that took `any` take `ApiEntry`, `ApiForm` and
  `IncludeLookup`.
- Left as they are: the jBC text, path and pattern tests still name
  Python, whose behaviour they pin (kind 2), and `hashed_files` runs the
  jfiles models, which are Python. The expect() count went from 5,470 to
  about 5,444 (it varies by a few between runs, with polling loops):
  `routines`' comparison made three expect() calls where the shared
  `expectRun` makes one that checks the same status and bytes.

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
  are gone (step 6), and no name starts with `Py` or `py` (step 7 for
  `tests/support.ts`). *Holds:* no identifier in `src/`, `tools/`,
  `tests/` or `bin/` starts with `Py` or `py`.
- No snake_case function or method names, and no `any` outside
  deliberate JSON boundaries. *Holds:* the codemod lists no snake_case
  declaration left except the JSON keys it keeps (the tools' report keys,
  the replay store's recorded keys, three API coverage keys the corpus
  tests read); `any` is left in two places, the replay's recorded JSON
  (`type Json`) and the corpus report (`type Report`).
- The compiler is split by concern, not by `compiler.py` line ranges.
  *Holds* (step 5).
- The full replay passes, and the corpus and TUT runs agree by content
  with the phase 5 reports. *Holds.* The replay passes at every step,
  last at the end of step 7. On hpz at 45abd96, compared by content with
  the reports of the Python and the pre-step-6 tools:
  - the full R19 corpus scan: the JSON is equal, and so is stderr as
    sorted lines;
  - R13 with `--api-catalogue`, and R13 with `--tafc-strict`: the JSON is
    equal, and so is stderr as sorted lines; `api_coverage`'s markdown is
    byte for byte the same;
  - the whole R19 TUT run (26,307 tests): every count is the same except
    that one timeout now passes (`EB.HANDLE.DEADLOCK_01`). 24 tests differ
    in detail, and each one depends on the date or the time: 18 differed
    in phase 5 as well; `checkSyncDate` and `CALC.PROCESSING.TIME` show
    the date of the run; and `selectPreBulk` and
    `DFE.OUTWARD.FILE.EXTRACT.POST_03`, rerun under Python on the same
    day, give the TypeScript's results.

  R07–R12 are only on the Mac, so they were not rescanned. The replay
  covers their units' C.
