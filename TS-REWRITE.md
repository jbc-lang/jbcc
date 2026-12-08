# TypeScript rewrite plan

jbcc moves from Python to TypeScript, developed with Bun and published to
npm as `@jbcc/c`. Everything moves: the compiler, the tests, the
tools and jfiles. When the move is done no Python is left in the
repository and jbcc is no longer released on PyPI.

## Where the work lives

All of the rewrite, this plan included, is on one branch, `port/harness`.
`main` stays as it is, with the Python compiler, and the playground and
the documentation are not updated for now. The npm releases of
`@jbcc/c` are published from `port/harness`; when it merges into
`main` is decided later.

## Goals

- **Translation speed.** Start in about 10 ms instead of about 55 ms, and
  translate faster than CPython's 4.8 ms per R07 unit.
- **Long-term maintenance.** One typed language, shared with the
  playground, using the TypeScript and npm ecosystem.
- **The browser.** The playground imports the compiler directly in its
  worker, with no Pyodide.

## Acceptance criterion

For every input, the TypeScript compiler produces the same bytes as Python
jbcc at the frozen reference commit:

- the generated `.c`;
- the diagnostics (stderr) and the exit status;
- every other file it writes (`-o`, runtime objects, `.const` data).

This holds across all of `tests/`, the TAFC probes and every unit of the
local corpora:

| Corpus | Files |
|---|---|
| tests (programs, snippets, tafc, corpus, io, hashed) | about 3,150 |
| R07 | 18,362 |
| R10 | 22,474 |
| R12 | 24,390 |
| R13 | 25,374 |
| R19 | 262,693 (39,675 catalogued production units) |

Only `--help` text may differ, and only deliberately. A unit that Python
rejects must be rejected by TypeScript with the same diagnostic.

## Where it starts (0.18.0)

- `src/jbcc/compiler.py`: 8,214 lines, about 225 functions, no
  dependencies outside the standard library.
- `src/jbcc/jbc.c`, `jbc.h` and `include/JBC.h`: the C runtime, 17.6k
  lines. It does not change, and the npm package ships it as files.
- `tests/`: 11,467 lines of pytest, plus 2.5 MB of expected
  `.stdout`/`.stderr` files that carry over unchanged.
- `tools/`: 6,841 lines (`check_corpus`, `c_batch`, `run_tuts`, the TAFC
  cross-check and deep-dive tools, coverage counters).
- `jfiles/`: 2,017 lines, published separately on PyPI.
- The playground loads the jbcc wheel into Pyodide (13 MB) next to the
  wasm Clang (109 MB).

## Rules for the port

1. **Freeze the reference.** Language work stops while phases 1–3 run. A
   fix that cannot wait goes into Python first, the reference outputs are
   regenerated, and the same fix goes into TypeScript.
2. **Port function for function.** Keep Python's names, order and control
   flow, so that a difference can be traced to one function and a Python
   change can be carried across. Restructure only after the acceptance
   criterion holds.
3. **No dependencies in the compiler.** Only `node:fs`, `node:path`,
   `node:child_process` and `node:os`, and only in the CLI layer. The core
   (lexer, preprocessor, compiler, linker) takes sources and an include
   resolver and returns strings, so the playground can import it.
4. **Runs under Node and Bun.** The published bin is plain JavaScript built
   from the TypeScript, with a `#!/usr/bin/env node` shebang, so both
   `npx @jbcc/c` and `bunx @jbcc/c` work. It targets Node 20
   or later. Bun runs development, tests and the build.
5. **`strict` TypeScript.** No `any` in the core. Python's loose shapes
   become discriminated unions: tokens, expressions, `NumericConstant`
   values with their exact rational.

## Python behaviours that change output

Each item gets a helper in `src/py.ts` and a unit test. Port reviews check
every call site against this list.

| Python | JavaScript hazard | Rule |
|---|---|---|
| `if items:` on a list, dict or set | empty containers are truthy | use explicit `.length` / `.size` checks; never test a container itself |
| tuples as dict keys or set members, `==` on lists or tuples | identity comparison | use string keys (`a + '\0' + b`) or a structural `equals` |
| `a // b`, `a % b` with negatives | truncation towards zero | `floorDiv` / `floorMod` helpers |
| `int()` without limit, `Fraction` | precision lost past 2⁵³ | `bigint`, and a small `Rational` over `bigint` for numeric literals |
| `str` indexed by code point | UTF-16 units, surrogate pairs | in UTF-8 mode convert source to a code-point array where indices or columns matter; check columns in diagnostics |
| `--source-encoding bytes` (latin-1 plus `surrogateescape`) | — | read bytes and map each to one char code (a binary string); encode back byte for byte |
| `upper()`, `lower()`, `isdigit()`, `isalpha()`, `isalnum()`, `isspace()` | different Unicode rules | helpers that reproduce Python's tables for the ranges the corpora use; ASCII fast path |
| `partition`, `rstrip(chars)`, `lstrip(chars)`, negative slices, `str * n` | not built in | helpers |
| `re` with `re.ASCII` / `re.IGNORECASE` (16 uses) | `\w`, `\d`, `\s` and case folding differ | `u` flag off, explicit ASCII classes |
| `sorted()` on strings or tuples | UTF-16 vs code-point order, tuple ordering | a `pyCompare` that orders by code point and compares tuples element by element |
| dict insertion order | — | `Map`, never plain objects keyed by user names (`__proto__`, `constructor`) |
| generators (`yield`) | — | JavaScript generators |
| `textwrap`, `shlex` | not built in | small ports of the parts used |
| `argparse` and `BlockHelpFormatter` | not built in | a hand-written parser with the same options, errors and exit codes; help text is the one allowed difference |

## Phases

### Phase 0: set up (done or trivial)

- [x] The npm name: `@jbcc/c`, under the `jbcc` npm org (created).
  Unscoped `jbcc` was refused as too similar to `jscs`; the earlier
  placeholder `@jbc-lang/jbcc` 0.0.1 is no longer used.
- [x] npm trusted publishing for `@jbcc/c` from `jbc-lang/jbcc`:
  `publish-npm.yml` on `c-v*` tags from `port/harness`, environment
  `npm`, with a placeholder `0.0.0-stage` holding the name
  (RELEASING-NPM.md).
- [ ] Tag the frozen reference commit, for example `py-reference`.

### Phase 1: the differential harness

The harness comes before any TypeScript. It is useful on its own, as a
frozen snapshot of what 0.18.0 produces.

- A Python driver, `tools/dump_reference.py`, translates every input with
  the options its test or corpus run uses. For each unit it writes the C,
  the stderr and the exit status into a content-addressed store
  (`.cache/reference/<corpus>/<unit>.{c,err,status}`). Corpus runs use
  the same option sets as the `check_corpus.py` commands in
  R13-CORPUS.md, R19-CORPUS.md and the others.
- An option manifest (`.cache/reference/manifest.jsonl`) lists each unit
  with its source paths, include directories and flags, so the TypeScript
  side runs exactly the same jobs.
- A Bun driver (`tools/diff.ts`) runs the TypeScript compiler over the
  manifest in parallel workers and compares bytes. It reports, for each
  difference, the first differing line of C or stderr, and groups
  differences by the construct that emitted the line (from a debug trace
  both compilers can write beside the C, mapping C lines to emitting
  functions) so the worst offender is fixed first.
- A reducer (`tools/reduce.ts`) cuts a differing unit down to the
  smallest source that still differs, and saves it in `tests/port/` as a
  regression case.
- Corpus sources stay local (`../t24-extract`) and are never committed.
  The long corpus runs go to `hpz`, as `../cloud-audit/hpz/jbcc.md`
  says.

Done when the reference store covers every row of the acceptance table
and regenerating it twice gives identical bytes.

### Phase 2: port the compiler

Layout under `src/`, following the order of `compiler.py`:

| Module | Python source |
|---|---|
| `py.ts` | the helpers above |
| `text.ts` | C string escaping, `long_string`, encodings |
| `lexer.ts` | `Token`, the tokenizer |
| `preprocessor.ts` | `Preprocessor`, `ConditionalDirective`, include resolution |
| `diagnostics.ts` | `Diagnostic`, `SourceLimitError`, `SourceEncodingError` |
| `compiler.ts` | `Compiler`, `CommonBlock`, `Matrix`, `ForAssignments` |
| `linker.ts` | `compile_unit`, `compile_program`, `link_units`, `LinkedParts`, `link_parts` |
| `runtime.ts` | `read_runtime`, locating the shipped `jbc.c` / `jbc.h` / `JBC.h` |
| `cli.ts` | `main`: options, `-o`, `--exe`, `--run`, calling `cc` |
| `browser.ts` | `translate()`, the playground API (from `browser.py`) |

Order of work: `py.ts` and `text.ts` with unit tests, then lexer and
preprocessor (diffed on the preprocessed token stream through a debug
dump on both sides), then the compiler top-down, then the linker and CLI.
Several agents can port different parts of `Compiler` in parallel once the
lexer and the shared types exist; each part is merged only when the
harness shows it introduces no new differences.

Done when `tools/diff.ts` reports zero differences on `tests/`.

### Phase 3: converge on the corpora

Run the harness over R07, R10, R12, R13 and then R19. Fix differences
from the largest group down. Each fix adds its reduced case to
`tests/port/`.

Done when the harness reports zero differences on every row of the
acceptance table, on both the Mac and `hpz`. This is the acceptance gate
for the whole rewrite.

### Phase 4: port the tests

- Move the pytest suites to `bun:test`, file for file
  (`test_snippets.py` → `snippets.test.ts`, and so on), keeping the
  checked-in `.b`, `.stdout` and `.stderr` files unchanged.
- Port `conftest.py` and `precompiled_runtime.py`: the runtime compiled
  once with every feature, and the `--embedded-runtime` mode that compiles
  the whole runtime into every program.
- `just test`, `just test-parallel` and `just test-embedded` keep their
  names and meaning.
- AGENTS.md's rule "generate jBC source in Python only when..." becomes
  "in TypeScript".

Done when the Bun suites pass, and both suites agree on the same commit
(same tests, same pass/fail).

### Phase 5: port the tools

In order of use: `check_corpus` and `c_batch` (corpus scans), then
`run_tuts` and `compare_tut_reports`, then the TAFC cross-check, deep-dive
and probe tools, then the counters (`api_coverage`, `count_usage`,
`probe_coverage`, `t24_components`, `runtime_object`). SQLite catalogue
access uses `bun:sqlite`.

Done when a full corpus scan with the TypeScript `check_corpus` gives the
same JSON report as the last Python scan, and a TUT run gives the same
report as the last Python TUT run.

Status: done on `port/harness`. The corpus reports are byte-identical on
R07, R10, R12, R13 and R19; the R19 TUT report matches apart from 16
tests whose output depends on the date or time of the run.

### Phase 5a: TypeScript realignment

Status: done. Steps 0–7 of TS-ALIGNMENT.md, with the full replay, the R19
and R13 corpus scans and the whole R19 TUT run agreeing with the phase 5
reports.

Parked before phase 6. The literal port reads as Python written in
TypeScript: Python's string helpers, `PyPath`, snake_case names, a
`Compiler` split by `compiler.py` line ranges, and copies of argparse and
`json.dumps`. Phase 6 waits until the compiler reads as if it had been
written in TypeScript from the start. TS-ALIGNMENT.md on `port/harness` has
the steps and the checks.

Only the generated C and the compiler's diagnostics stay byte-identical.
Tool output, CLI help and error text, and report formatting may change.

### Phase 6: the playground

Starts after phase 5a. Parked: the playground is not updated for now.

- Replace the Pyodide worker with a direct import of `browser.ts`.
  `browser.py` and `jbcc-wheel.mjs` go away; the playground pins
  `@jbcc/c` in `package.json`.
- Translation runs without the C compiler loaded, so live diagnostics and
  a C preview while typing become possible (a follow-up, not part of the
  gate).
- The Playwright tests pass unchanged, and the first-run download shrinks
  by 13 MB.

### Phase 7: jfiles

Port jfiles to TypeScript as `@jbcc/files` (bin `jfiles`), with its
tests. The acceptance criterion is the same in kind: the same output for
every fixture, and the same bytes for every file the models write. Its last
PyPI release gets a note pointing to npm.

- [x] The port: `jfiles/src/*.ts` (`bytes`, `hash`, `j4`, `j3` for J3 and
  JP, `jr`, `show`, `cli`, `index`) and `jfiles/bin/jfiles.ts`, beside the
  Python package in `jfiles/src/jfiles`.
- [x] Tests: `jfiles/tests/jfiles.test.ts`, the twin of `test_jfiles.py`.
  `tests/hashed_files.test.ts` makes and reads its files with the
  TypeScript models instead of calling Python, so every TAFC scenario
  checks that the runtime and the TypeScript models leave the same bytes.
- [x] Differential check: `just jfiles-diff` runs every command on every
  fixture through both, and random writes, deletes and clears through both
  models on 17 file layouts (the four types, several CREATE-FILE parameter
  sets and hash methods 2 to 6, JR splits and DEALLOCATE). All 830 checks
  agree.
- [x] Package: `tools/npm/build-files.ts`, `tools/npm/smoke-files.sh`,
  `just npm-files-package`, and `publish-npm-files.yml` on `files-v*` tags.
- [x] One-time npm setup for `@jbcc/files` (RELEASING-NPM.md), and the
  first release, 0.3.0 (2026-12-08, with provenance).
- [ ] `sync.py`: the models are developed as Python scripts in
  jbc-internals, next to the TAFC fixtures and the checker. Until they are
  developed in TypeScript there, a change to them is ported by hand and
  `just jfiles-diff` shows it was ported exactly.

### Phase 8: switch over

Two parts. The first, the npm release, comes from `port/harness` and does
not touch `main`; the second waits until moving `main`, the playground and
the documentation is decided.

**Part 1: release `@jbcc/c` on npm.**

- [x] Package: `tools/npm/build.ts` builds it in `build/npm`: the `jbcc`
  command bundled for Node 20 or later (`lib/jbcc.js`, also run by Bun),
  the C runtime beside it, `README-NPM.md` as its README, the licence and
  the notices. The repository's `package.json` stays private and holds
  the version. `jbcc --version` prints it.
- [x] Checks: `just npm-package` packs it and runs `tools/npm/smoke.sh`,
  which installs the tarball into an empty project and translates, builds
  and runs a program with it.
- [x] Workflow: `publish-npm.yml`, on `c-vX.Y.Z` tags from `port/harness`:
  `tsc`, `bun test`, build, pack and smoke test under Node 20, then
  publish that tarball with trusted publishing and provenance.
- [x] Release `@jbcc/c` 0.19.0, continuing the Python version line
  (2026-12-08, with provenance).

**Part 2: retire Python** (waits).

- Rewrite RELEASING.md for npm. The release steps for the playground, the
  guide's Run buttons and the org front page stay, with npm versions
  instead of wheels; the playground (phase 6) imports `@jbcc/c`.
- Replace `uvx jbcc` / `pip install jbcc` everywhere: README.md,
  README-PYPI.md (removed), the jbc-skills skills, `jbc-lang/profile`,
  `jbc-language/site/examples.md` and the guide.
- Publish a last Python release on PyPI whose description says jbcc has
  moved to `npx @jbcc/c`, and record the move in NEWS.md and
  CHANGELOG.md.
- Delete `src/jbcc/*.py`, `tests/*.py`, `tools/*.py`, `jfiles/` Python,
  `pyproject.toml`, `uv.lock`, the ruff recipes and the
  jbcc-python-format rule. Keep `py-reference` as the tag of the last
  Python compiler. The C runtime stays in `src/jbcc` or moves beside the
  TypeScript, with `tools/npm/build.ts` following it.

## Risks

- **The freeze slips.** Every Python change during phases 1–3 costs a
  regeneration and a second implementation. Keep the freeze short and run
  the phases back to back.
- **Hidden reliance on Python semantics.** The table above covers what a
  read of the code found; the harness finds the rest. Every surprise gets
  a row in the table and a helper.
- **Corpus coverage is only as good as the option sets.** A code path
  reached only by a flag no corpus run uses is not checked. The manifest
  must include every option combination that `tests/` and the corpus
  documents use, and `COVERAGE.md` gains a column for options.
- **Speed.** A line-by-line port keeps Python's allocation patterns.
  Measure after phase 3 (R07 throughput and CLI start-up against the
  baselines above) and optimise only with the harness green.

## Baselines to beat

Measured on the Mac with 0.18.0:

- CLI start-up and import: about 53 ms; a small program end to end:
  about 60 ms.
- In-process translation of 400 R07 units: 1.9 s, 4.8 ms per unit,
  about 1.3 MB/s of source.
- R19 scan (with `cc` checking, 8 workers, jbcc 0.3.0 in R19-CORPUS.md):
  about 4 minutes. `cc` takes most of this, so it measures the tools more
  than the compiler. Re-measure with 0.18.0 when phase 1 runs.
