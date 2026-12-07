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
| `src/compiler/` | `core.ts`, `part-c.ts` … `part-f.ts` | One `Compiler` class split by `compiler.py` line ranges, methods attached from several files |
| Regex | `PyPattern`, `PyMatch`; 29 patterns in the tools | Python regex syntax translated at run time |
| `tools/corpus_py.ts` | shared by the corpus tools | `json.dumps`, `Counter`, `textwrap`, the surrogateescape decoder |
| CLI parsing | 4 copies (`src/cli.ts`, `run_tuts`, `count_usage`, `tafc_crosscheck/argparse.ts`) | argparse rebuilt |
| `any` | 30 uses | Python's dynamic types carried over |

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

### Step 0: make the gate independent of internals

The replay (`tools/port/replay.ts`) compares, besides the C and the
diagnostics, compiler internals read by their Python names: a unit's
`calls`, `call_symbol`, `signature`, `package_directives` and the render
helpers. The first rename would break it, so it changes first:

- Compare only what stays fixed: rendered units and programs, runtime
  features, diagnostics and warnings, exit statuses. Drop the internal
  structures, or reduce them to what reaches the C.
- Leave out stderr that comes from CLI parsing (usage errors, help), which
  may now change; keep the compiler's own diagnostics.
- Drop `tools/port/replay.py` and the recorder from the gate: the stores
  are the reference now, and Python is not needed to read them.
- Add a fast mode: the `tests` store (1,810 jobs) and a fixed, checked-in
  sample of the corpus stores.
- Time the full replay of all 132,140 jobs and record it here.

### Step 1: names

- Rename snake_case functions, methods and fields to camelCase, and drop
  the `Py` and `py` prefixes, using the type checker's rename so every use
  follows.
- Python-style constants (`C_LITERAL_LIMIT`, `RESERVED_WORDS`) stay in
  UPPER_CASE, as TypeScript code does.
- `tools/port/names.json` and PORTING.md's tables stop describing the
  code; mark PORTING.md as history.

### Step 2: the Python helpers

Replace the helpers in `src/py.ts` one at a time, most used first:
`slice` (47 uses), `at`, `count`, `index`, `split`, `strip`, `truthy`,
`pyEquals`, `sorted`, `repr`, `isdigit`. Kind 1 becomes native code. Kind 2
moves to a small jBC text module (for example `src/text.ts`) under names
that say what jBC needs. `PyError` and `PyOSError` become specific error
classes. `src/py.ts` is deleted at the end of the step.

### Step 3: paths

Replace `PyPath` with plain strings and `node:path`, or a small path type
only where one earns its place. `src/path.ts` goes.

### Step 4: regular expressions

Write the patterns as JavaScript regex literals, with the `u` or `v` flag
where Unicode classes matter. `PyPattern` and `PyMatch` go. Python's
Unicode `\s` and `\w` stay explicit classes where they reach the output.

### Step 5: the compiler's structure

Replace the `part-c` … `part-f` split with modules by concern:
expressions, statements, I/O, calls and linking, rendering. Where the
`Compiler` class is too large to read, split out collaborators (symbol
tables, the emitter) instead of attaching methods across files. Remove the
remaining `any` and tighten the types.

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

| When | What | Cost |
|---|---|---|
| Every commit | `bunx tsc --noEmit -p .`, `bun test`, fast replay (step 0) | minutes |
| End of each step | Full replay of all 132,140 recorded jobs | to be timed in step 0; no Clang |
| Before the realignment merges | Corpus scans (R07–R19) and the R19 TUT run, on hpz | about an hour each |

The corpus scans and the TUT run add little for compiler-only changes:
when the replay shows the C is byte-identical, Clang and the test programs
see the same input. They are needed for the tools in step 6, which now
change their report format, so those runs are compared by content (the
same units, verdicts and counts) with the phase 5 reports, not byte for
byte. Results that depend on the date or time of the run are expected to
differ (16 tests in the R19 TUT run).

## Done when

- `src/py.ts`, `src/path.ts`, `tools/corpus_py.ts` and the argparse copies
  are gone, and no name starts with `Py` or `py`.
- No snake_case function or method names, and no `any` outside
  deliberate JSON boundaries.
- The compiler is split by concern, not by `compiler.py` line ranges.
- The full replay passes, and the corpus and TUT runs agree by content
  with the phase 5 reports.
