# Running T24's `.tut` unit tests

Goal: jbcc builds and runs T24 R19's own unit tests (`*.tut`) and reports
which pass. A passing test is evidence that jbcc translated and ran the
target routine correctly, beyond the corpus scans, which only translate.

The R19 corpus (`../t24-extract/201809-R19`) is proprietary: never copy a
test, a target or a record into this repository. Runs read the corpus in
place, and results are written to reports outside the repository. When a
test shows a construct jbcc gets wrong, write a small independent snippet
for jbcc's own tests and note which corpus file showed it (the corpus's
AGENTS.md).

## Status: parked (2026-11-29)

The R19 unit tests are parked. The work met its purpose, finding where
jbcc departs from TAFC in real T24 code, and further pass-rate gains would
rest on guesses about TAFJ, which has no sources here, rather than on TAFC.
jbcc's priority is a solid pre-component jBC compiler whose reference is
the binary TAFC PB201214 in the jbc-internals Docker image; the corpus is
used for best effort only.

### Baseline

`just tut` on 2026-11-29 (#98), 8 workers, 18 min with warm caches:

| State | Tests |
|---|---:|
| passed | 23,901 (90.9%) |
| failed | 1,849 |
| rejected | 449 |
| error | 57 |
| timeout | 27 |
| unsupported | 11 |
| target missing, no target, unlinked | 13 |

The report is kept outside the repository, as it names corpus files:
`.cache/tut-reports/2026-11-29-baseline.json`.

### As a regression check

Run the tests after runtime or compiler changes, or before a release, and
compare with the baseline; the comparison fails when a test that passed no
longer does:

```sh
just tut /tmp/tut.json
just tut-compare .cache/tut-reports/2026-11-29-baseline.json /tmp/tut.json
```

Known to vary: `EB.HANDLE.DEADLOCK_01` times out under load and passes
alone; `TestRScheckCutOffTime` and `TestOutwardMappingFramework.selectPreBulk`
depend on the date or the time of day.
`EB.GetLocalZoneTime_1` and `_2` need the
zone name `Asia/Calcutta`, which Ubuntu 24.04 and later keep in the
`tzdata-legacy` package; without it the time comes out in UTC.

### What the work changed, and where it lives

- jbcc's compiler and runtime follow TAFC wherever the tests showed a gap,
  each with a probe recorded against the Docker TAFC: TAFC-CROSSCHECK.md
  section 3 lists them, and CHANGELOG.md's "Behaviour changes" names the
  five that change the output of programs that ran before.
- The UTF runtime (`#ifdef JBC_UTF` in `src/jbcc/jbc.c`) and the runner
  (`tools/run_tuts.py`) hold everything inferred from how the tests use
  TAFJ's UTF framework. Ordinary programs never see it. Inferred, not
  verified:
  - stub choice (most specific, then newest; used once unless
    repeatable), a call that a used-up stub would match doing nothing,
    conditions that take matchers, a stub's `''` taking a record when no
    stub matches exactly, and a stubbed read with no value of its own
    answering from the records;
  - data-access routines (F.READ, F.MATREAD, CACHE.READ, F.WRITE, OPF,
    component table reads, including tables the definitions leave out,
    through their I_F inserts) answering from the test's records; a stub
    matching an opened file by its F. name;
  - the routines a test doesn't stub running as themselves, three calls
    deep, plus routines that call nothing, unless the test calls
    ignoreMissingStubs; component methods through generated wrappers;
  - TF.List and TF.ErrorHandling run by the runtime; a DEFC function
    without a stub doing nothing; a scalar for a MAT parameter becoming a
    matrix of its fields;
  - leniency TAFC lacks: a negative or out-of-bounds matrix subscript, a
    READ, MATREAD, WRITE, DELETE, CLOSE, CLOSESEQ or STATUS of a file
    never opened, and a matrix used before its DIM run on without
    stopping.
  - where TAFJ and TAFC differ, as the regression check on 2026-11-30
    showed: number literals written as their value (`1.0` is `1`,
    `183643962790805.` is `183643962790805`), SPLICE leaving out a pair
    whose elements are both empty, and FIELD, FIELDS and delimited substring
    assignment using the whole of a longer delimiter (T24's `#@#`) with
    no delimiter written after the value. jbcc follows TAFC in ordinary
    programs (TAFC-PROBES.md batches 11 and 12); the literals are the
    compiler option `tafj_literals`, which only `tools/run_tuts.py` sets,
    and the rest are `JBC_UTF`.

### What is left, and why it is out of scope

- Failed assertions (1,849): mostly logic that diverges inside a target,
  one test at a time. Clusters seen: TAFJ's arithmetic precision (about
  31 tests expect 10 to 14 decimals where TAFC's PRECISION 4 gives 4; no
  single rule fits), and about 170 assertions on error messages that
  diverge both ways.
- Calls no stub answers (about 445): 242 where the stub's parameters
  differ from what the target passes; 119 to methods with no jBC routine,
  Java services under TAFJ; 26 to routines deeper than three calls, where
  a deeper search adds timeouts.
- Errors (57): CALLJ, transactions, calendar conversions, FMT masks whose
  TAFC results follow no rule found (`'R2,2'`, `'1-2'`), IOCTL commands.
- Timeouts (27): T24's interactive template loops waiting for input.
- Rejected (449): mostly syntax TAFC rejects too (a string followed by
  `@VM` or `FM` without `:`, text after the final END), inserts the
  extract lacks, and component names the definitions don't declare.

### Picking it up again

- Inputs: the extract and catalog at `../t24-extract`
  (`201809-R19`, `catalog.sqlite`); `.cache/PB201214/include` (`just
  tafc-headers`); `.cache/domain-inserts/201809-R19` (the corpus
  checker). TAFC's XML library needs `libcurl.so.4`, which the probe image
  lacks; add Debian's `libcurl4` to probe DYNTOXML and its kin.
- Caches under `.cache/`: `tut-units` (translated units), `tut-runtime`
  (runtime objects and PCHs), `tut-objects` (routine objects). A compiler
  change empties `tut-units`; the others survive when the C they hold is
  unchanged.
- Debugging: `JBCC_UTF_TRACE=1` traces every stub call and why the other
  stubs don't answer; `--keep-logs DIR` keeps each test's output;
  `JBCC_TUT_REAL_DEPTH` and `JBCC_TUT_REAL_LIMIT` bound the real routines.
  For a hang, build the test's C and sample the running program with
  macOS `sample`, killing that program itself, not its shell.
- The method that worked: cluster the failures by the expected and
  actual values that differ (from the report and the traces), try a fix
  on the failing tests and on every 8th test for losses, batch a few
  fixes, and gate them with one full run and `just tut-compare`. Prefer a
  TAFC probe to an inference, and keep inferences behind `JBC_UTF`.

## What the corpus holds (2026-11-27)

- **26,307 tests**, all in R19. 25,877 are under `<Module>/<Component>/Test/UnitTests/`, and 430 are in flat folders. R07, R10 and R13 have none.
- **The format:** each test is a `TESTCASE name` unit that drives the UTF framework through `UTF.*` calls and ends with `END`. Name and target: `AA.CHECK.RECALCULATE.OPTION_14` tests `AA.CHECK.RECALCULATE.OPTION`.
- **Targets:** every test calls `UTF.setTarget`. 18,300 pass the routine name as a literal; the others assign it to a variable first, usually `RoutineName`. Of the literal targets:

  | Kind | Tests |
  |---|---|
  | SUBROUTINE | 15,296 |
  | Component method (such as `AA.Framework.getX`) | 2,821 |
  | FUNCTION | 138 |
  | PROGRAM | 7 |
  | Not in the corpus | 38 |

- **Runs:** 19,032 tests call `UTF.runTest()` once, 3,770 twice and 3,505 three times or more. The later runs use `UTF.reset` and `UTF.setRepeatable`.
- **Isolation:** 24,042 tests stub routines or seed records. 2,265 do neither, and 1,253 of those have a literal SUBROUTINE or FUNCTION target. Their median length is 77 lines.
- **The `.d` records** (185,691) aren't test fixtures. They are T24 system and model-bank data, one field per line:

  | File | Records |
  |---|---|
  | `F.EB.DICTIONARY` | 69,908 |
  | `F.EB.ERROR` | 27,703 |
  | `F.PGM.FILE` | 8,813 |
  | `F.FILE.CONTROL` | 5,811 |
  | `F.STANDARD.SELECTION` | 5,033 |

  A target can still read them, for example to look up an error message.

### The UTF API, by use

| Call | Uses | Meaning, as the tests and their template comments show it |
|---|---|---|
| `addStubParam(stub, in, out)` | 591,939 | for a stubbed call: the expected argument (a value, `UTF.any()` or `UTF.matches(pattern)`) and the value to return in it (`UTF.same()` leaves it) |
| `any()` | 386,678 | matches any argument |
| `same()` | 331,487 | leaves the argument unchanged |
| `addStub(name)` | 160,138 | stubs a routine the target calls; returns a handle |
| `addParam(var)` | 104,648 | the target's next argument, **by reference**: tests assert on the same variable after `runTest` |
| `assertEquals(actual, expected)` | 74,103 | the main check |
| `setRepeatable` | 66,928 | lets a stub answer more than one call (inferred) |
| `runTest()` | 45,160 | calls the target with the parameters |
| `reset` | 37,942 | clears parameters and stubs between runs (inferred) |
| `setRecord(file, key, record)` | 34,941 | seeds a record the target reads |
| `setTestNumber`, `setDescription` | 57,661 | labels only |
| `setTarget(name)` | 26,313 | the routine under test |
| `getNbInvocation(stub)` | 21,142 | how often a stub was called |
| `setParam` | 15,052 | replaces a parameter (inferred) |
| `ignoreMissingStubs` | 8,635 | makes a call to a routine that is not stubbed do nothing; without it the routine runs (inferred, step 4). |
| `getRecord(file, key)` | 4,484 | reads a record back after the run |
| `addStubPropertyChange`, `addStubCommonChange`, `addStubCacheChange` | 6,448 | a stub that also changes a property, a COMMON variable or the cache |
| `assertContains`, `assertTrue`, `assertFalse`, `assertNotEquals`, `matches`, `contains` | about 9,000 | further checks |

Others with fewer than 400 uses include `addStubPropertyCondition`,
`setStubReturnValue`, `addStubWriteDone` and `setEASYQAMode`.

### No reference implementation

UTF isn't in the dump. No jBC routine, component, Java class or jar
defines `UTF.*`, and TAFC PB201214 has no trace of it either. It is a
TAFJ-era (Java) framework. Unlike the TAFC cross-check (TAFC-CROSSCHECK.md),
there's no runtime to probe, so jbcc has to implement UTF from its use. The
tests' own assertions are the only check: a test that passes supports
both the target's translation and the UTF semantics it relies on, and a
failure can come from either.

## Plan

### 1. Translate the tests

- [x] Parse `TESTCASE name` units ending in `END`, as a program whose body
      is the test. `TESTCASE` at the start of a unit names the program, as
      `PROGRAM` does.
- [x] Translate `UTF.*` calls, both as statements and in expressions, to
      runtime calls, with the argument forms the tests use. Each call
      becomes `jbc_utf(method, count, arguments)`. A variable argument
      is passed by reference, an expression as a value, and a matrix
      whole, written `MAT X` or just `X`. Matrix support alone let
      697 more tests translate, mostly ones passing a DIMmed array or
      `R.NEW`. Until step 2, the runtime stops at the first
      UTF call.
- [x] Scan all 26,307 tests with `tools/check_corpus.py`, using the R19
      flags plus a test kind, and record the baseline: how many translate,
      and the first blockers. The option is `--t24-tests`, added to the
      R19 production flags.

#### Step 1 baseline (2026-11-27)

25,875 of the 26,307 tests translate to C that passes strict C99 checking.
23 are excluded, like the production units, for a domain class missing
from the dump, and 409 are rejected. The scan takes 3 min 29 s with 8
workers. On the way, jbcc learned to split string literals longer than
C99's 4,095-byte limit, which 21 tests use.

The rejections are mostly errors in the test sources that TAFC PB201214
rejects too:

| First blocker | Tests | Cause |
|---|---|---|
| `unexpected '@'`, `expected ')'` | 192 | a missing `:` before a system variable, as in `""@VM:""`; TAFC: syntax error |
| `expected '('` | 49 | `<>` on a matrix such as `R.NEW<X> = ...`, or MATBUILD into a matrix |
| `unexpected text after final END` | 24 | a second test body pasted after `END`; TAFC: syntax error |
| `unexpected '.'` | 14 | a stray `.` at the end of a line |
| `expected a dimensioned array ...` | 51 | `MAT X` for an X that is not DIMmed |
| `unsupported statement 'CachePut'`, `'PUTENV'` | 22 | JBC.h cache and PUTENV called as statements without their declarations; worth supporting |
| others | 57 | typos such as `TF.addStubParam`, and one-off forms |

These tests were presumably run only under TAFJ, which may accept some of
these forms, or never run. jbcc keeps TAFC's rules. The JBC.h and PUTENV
statement forms are the only ones to look at later.

### 2. A UTF runtime and a test runner

- [x] **UTF state:** the target, its parameters (as references), the
      runs and checks, and the first failure. In the runtime, under
      `JBC_UTF`, which only programs that call UTF get.
- [x] **`runTest`:** calls the target, a SUBROUTINE or FUNCTION of the
      program, with the parameters, and returns a FUNCTION's result. The
      program ends with a verdict as its last stderr line and exit status:
      passed (0), failed with the first failing check (3), unsupported (4:
      a UTF method of a later step, such as `addStub`) or not run (5).
      Checks: `assertEquals` and `assertNotEquals` (jBC `=`, so `"01"`
      equals `1`), `assertTrue`, `assertFalse`, `assertContains`,
      `assertStartsWith`, `assertEndsWith`, `assertMatches` (jBC
      `MATCHES`) and `assertLessThan`.
- [x] **A runner:** `tools/run_tuts.py`, or `just tut report.json`:
  - finds the target in `UTF.setTarget`, a literal or a variable assigned
    one; a component method (`AA.Account.AccountMaintain`) maps to its
    routine through the catalog's method table, or by the test's own
    name (`AA.ACCOUNT.VALIDATE.BUNDLE.HIERARCHY_1`) when the exported
    definition leaves the method out;
  - builds the test with its target, with the R19 scan's settings;
  - runs it with a time limit (10 s), in a fresh directory;
  - writes a JSON report with one state per test: no target, target
    missing, rejected, unlinked (with the first routine missing),
    not built, passed, failed (with the check), unsupported, not run,
    error (a runtime stop), crashed or timeout.
  - keeps work between tests and runs, under `.cache/`:
    - `tut-units/`: each translated unit (or the diagnostic rejecting
      it), keyed on its source, the run's settings and the sources of
      jbcc's compiler and these tools; `--no-unit-cache` turns it off;
    - `tut-runtime/`: the runtime compiled once with every feature and
      `JBC_UTF` (`tools/runtime_object.py`, as the native tests do), and
      each feature set's header, so that cc compiles only each program's
      own part after it; a
      program that fails to build that way is built whole, so the
      runtime object never decides a result; `--no-runtime-object` turns
      it off;
    - `tut-objects/`: each linked routine compiled once into an object,
      keyed on its C and the runtime header, and shared by every test that
      links it; a test compiles only its own part (prototypes, the test and
      its stubs). A routine that can't be compiled apart, or a program that
      fails to link that way, is built whole, so objects never decide a
      result; `--no-unit-objects` turns it off. The full corpus fills it
      with about 1.5 GB. All 26,307 tests then run in 23 min with empty
      caches and 18 min with them filled, down from 29, every test in the
      same state;
    - each worker takes batches of up to 48 tests from one module
      directory, so the routines they link stay in its memory;
    - a program with the routines the test doesn't stub is built once,
      and built again with them stubbed only when that fails (there is no
      separate syntax check).

    On every 8th test (3,289), 8 workers: 305 s before, 265 s with
    empty caches, 191 s with them filled, with the same results. All
    26,307 tests with mostly empty caches: 29 min, down from 39, with the
    same results (`EB.HANDLE.DEADLOCK_01`, a timeout under load, passed).

Inferred behaviour, to revisit as more tests run:

- `runTest` passes missing trailing parameters empty: some tests run a
  target with fewer parameters than it takes.
- `setParam(n, value)` sets parameter n, adding empty ones before it: a
  test calls it after `reset`, with no parameters left.
- `reset` clears the parameters and keeps the target (and, step 5, clears
  the stubs).

#### Step 2 baseline (2026-11-28)

All 26,307 tests in 2 min 53 s with 8 workers:

| State | Tests | Main causes |
|---|---:|---|
| passed | 745 | the target ran and every check held |
| failed | 26 | 11 in `EB.TABLE.DEF.MULTI.SUB.VALIDATE` (a count of 4 against 3), 2 UTF-8 transliterations in `SepaUtf8Process`, single date and code values |
| unsupported | 86 | `setEASYQAMode` (25), `addStub` (22), `ignoreMissingStubs` (19), `setRecord` (10) |
| error | 56 | `expected an integer dynamic-array index` (31), `PWR` out of range, DYNTOXML and calendar backends |
| timeout | 24 | |
| unlinked | 24,885 | 2,487 distinct first missing routines; 17,577 tests stop at an R19 component property accessor such as `EB.SystemTables.setRNew` (1,786) or `setIdNew` (1,431), and 2,087 at `TPSLogging`, a PP logging subroutine that linking on demand will bring in |
| rejected | 457 | the step 1 source errors, as with `--t24-tests` |
| target missing, no target | 28 | |

The accessors are the next blocker (step 4): R19 generates a `get`/`set`
pair for each component property, over a COMMON variable of the
component's insert.

### 3. A first set: no stubs, no records

Overtaken by steps 4 to 6: with stubs and records in place, the whole
corpus runs at once, and the report's states take the place of a fixed
set.

### 4. Linking targets

A target calls other routines: T24 library routines, component methods
and its own helpers.

- [x] Following the calls transitively doesn't work: T24's call graph is
      dense, and 186 of the first 300 tests needed more than 800
      routines. UTF tests are written for isolation instead: they stub
      what the target calls, and `ignoreMissingStubs` exists. So a test
      build links the test, its target and the component property
      accessors they use; every other routine the program calls gets a
      generated body that the UTF runtime answers (`link_units(...,
      stub_missing=True)`).
- [x] Component property accessors (`EB.SystemTables.setRNew(field,
      value)`, `getToday()`, `clearE()`, `getDynArrayFromRNew()`) are
      generated as jBC units from each property's binding in its
      component, as `jBC: I_COMMON ->R.NEW()`: a get, set or clear of the
      COMMON variable or matrix element. They include `I_COMMON` and
      `I_EQUATE` first, as T24 routines do; other inserts size their
      matrices with `I_COMMON`'s `EQU C$SYSDIM TO 500`.
- [x] A routine the test does not stub runs as itself, unless the test
      calls `ignoreMissingStubs`, under which an unstubbed call does
      nothing (inferred: 789 tests failed at a call to a routine they
      never stub, which TAFJ must have run). `tools/run_tuts.py` links the
      routines the target calls that the test doesn't stub, and theirs,
      three levels deep; a component method runs its routine through a
      generated wrapper, and a stub named after either stands for both.
      The calls below that level, and data-access routines such as
      `F.READ`, still go to the stubs and records. A test that names a
      stub with a variable, or whose routines don't link together (a
      COMMON layout, a name clash), is built without them. Of the 1,077
      tests failing at an unstubbed call, 1 level passes 300, 2 pass 364,
      3 pass 382, 4 pass 379, and no limit passes 276: deeper code needs
      more of T24's environment.

### 5. Stubs

- [x] `addStub(name)` returns a handle. Each `addStubParam(stub,
      expected, returned)` describes the next parameter: the value the
      call must pass, or `any()`, `matches(pattern)`, `contains(text)`,
      `greaterThan(n)` or `lessThan(n)`; and the value the stub returns
      there, or `same()` (or `any()`) to leave it.
- [x] A call goes to a stub of its name, in any case, whose expected
      values and conditions match and which isn't used up (a stub answers
      once unless `setRepeatable`). Of those, the most specific answers:
      the one with the most expected values and conditions that aren't
      `any()`; of equally specific ones, the newest. A call no stub
      matches fails the test with the call and its arguments, unless
      `ignoreMissingStubs` (a call to a routine the test never stubs runs
      the routine instead, step 4). Evidence: `AA.ACCOUNT.SETTLE.SUSP_2` defines
      two equally specific stubs and expects the second to answer;
      `EB.USER.ROLES.VALIDATE_005` defines a stub with two conditions and
      then a general one, and expects the first. Taking the first match
      (step 4 to 6 runs) left 569 invocation counts at 0; taking the
      newest instead passed 1,133 more tests but lost 199, of which
      specificity recovers 170.
- [x] `reset` clears the parameters, the stubs, the call counts and the
      records, and keeps the target: tests define their stubs and records
      again after each `reset`. Of the 5,961 tests that run more than
      once, clearing the records passes 133 more; keeping the records
      `setRecord` gave and dropping only what the target wrote passes 22
      (`RC.GET.BLOCK.CHARS_01` reads in a later run a record set before an
      earlier one).
- [x] `setStubReturnValue` (a FUNCTION's result), `getNbInvocation` (a
      handle, or a routine name for every call to it),
      `addStubCommonChange(stub, VAR, value)` and
      `addStubPropertyChange(stub, component, property, value)`.
- [x] A handle that was never created, as `setRepeatable(stub)` after
      `STUB = addStub(...)`, is ignored.
- [x] `addStubPropertyCondition(stub, component, property, value)` and
      `addStubCommonCondition(stub, VAR, value)`: the stub answers only
      while the property or COMMON variable has the value. Tests chain
      stubs this way, each moving `Comi` on for the next.
- [x] `addStubWriteDone(stub, file, key, record)` writes the record when
      the stub answers; `addStubCommonChange` on a COMMON matrix such as
      `R.NEW` fills it from the value's fields, as MATPARSE does.
- [x] `setStopping(stub)`: the call ends the target's run, as a routine
      that stops processing (`StoreEndError`); `runTest` returns.
- [x] `addEasyQAStub(name, n, MAT in, MAT out, error)`, from tests
      converted from EASYQA recordings: a repeatable stub whose expected and
      returned values come from the matrices, where `'*'` is `any()` and
      `same()`. `setEASYQAMode()` marks those tests and has no effect found.
- [x] `setDate(day, month, year)` and `setTime(h, m, s)` fix what `DATE()`
      and `TIME()` return; the `startsWith` matcher; `assertGreaterThan`.
- [x] A stub may name the routine that implements a component method:
      `addStub("OPF")` answers the target's `EB.DataAccess.Opf(...)`, through
      the catalog's method table.
- [x] The method table also takes the 4,693 `module method` definitions
      that the catalog leaves out, read from the `.component` files, so
      `addStub("TPSGUIFrameworkService.validate")` answers
      `PP.TPSGUIFramework.validate(...)`.
- [x] A MAT argument reads as its elements joined with field marks, so
      `addStubParam(STUB, '', ...)` matches an empty matrix, as tests give
      for `EB.READ.PARAMETER`'s `MAT DIM.PARAM.REC` (65 tests); a stub's
      value fills the matrix.
- [x] `CALL @methodName` to a routine the program lacks answers from the
      stubs, as tests stub the API names they put in records (`ack.api`).
- [x] `addStubPropertyChange` and `addStubPropertyCondition` on a
      matrix-backed property such as `RNew` set or read it whole, through
      `setDynArrayToRNew` and `getDynArrayFromRNew`.
- [x] Component constants with bare text values (`DasAllIds = ALL.IDS`,
      which tests expect as `"ALL.IDS"`) and dotted names
      (`FileDataObject.messageFormat = 10`, also without the bound EQU:
      `PaymentResponse.returnCode = 1`), and the fields of domain
      classes as their positions: `PP.LocalClearingService.ClrRequest.companyID`
      is 1, the first field of `LocalClearingDomain`'s `ClrRequest`. Tests
      expect the records built from them (`BNK^USACH^USD`).
- [x] A DEFC function the runtime lacks, such as T24's `Logger`, answers
      from the stubs in a unit test build (`stub_c_functions`).
- [x] `addStubCacheChange(stub, "StaticCache_F.NAME", id, record)` stores
      the record that `CACHE.READ` returns once the stub answers; the
      `FileOpen` and `FileType` caches hold handles and are ignored.
      `setFilePointer(F.NAME, "F.NAME")` gives the variable a handle to that
      file's records. `lockRecord` does nothing. `endsWith` matches a
      suffix. `addStubCommonChange(stub, "Etext", value)` changes the
      EB.SystemTables property the name gives, its words joined (`R.NEW`
      is `RNew`); a value that names no variable (a setter's result,
      `UTF.any()`) changes nothing (all inferred). Of the 203 tests that
      used them, 164 pass; 9 still call misspelt methods
      (`assertEqauls`, `addStubParma`), `mockSYSTEM` or `removeStub`.
- [x] `JBCC_UTF_TRACE=1` prints each stubbed call, its arguments and
      whether a stub answered it, and for the other stubs of the name why
      not: the parameter and value each expects, used up, or a condition.

### 6. Records and T24 data access

- [x] `setRecord(file, key, record)` and `getRecord(file, key)`. A file
      is named without its company prefix: `F.ACCOUNT` and `FBNK.ACCOUNT`
      are `ACCOUNT`.
- [x] A data-access call that no stub answers reads and writes those
      records: `F.READ`, `F.READU`, `CACHE.READ`, `F.WRITE`, `F.DELETE`,
      `OPF`, their `EB.DataAccess` forms, and a component table's
      operations, as `AC.AccountOpening.Account.Read(id, error)`, through
      the table's `t24:` file, and its `table<Name>(id, error)` read, as
      `AC.AccountOpening.tableAccount`. `F.RELEASE` does nothing. A missing record sets the error variable to
      `RECORD NOT FOUND` (inferred).
- [x] The records are jbcc's in-memory files, created on demand and
      named without the company prefix, so the target's own `OPEN`,
      `READ` and `WRITE` statements see them, and `OPF` returns a handle
      they take.
- [ ] `EB.DataAccess.Das` selections.
- [ ] Load the `.d` system records a target needs, such as `F.EB.ERROR`,
      on demand.

#### Steps 4 to 6 baseline (2026-11-28)

All 26,307 tests in 54 min with 8 workers and a 5 s limit:

| State | Tests | Main causes |
|---|---:|---|
| passed | 14,865 | 56.5% of all tests |
| failed | 4,887 | 2,850 at an assertion; 1,876 at a call no stub matches, as `EB.ErrorProcessing.StoreEndError()` (108) and `EB.DataAccess.Das` (71) |
| timeout | 2,740 | mostly loops whose exit depends on what an unstubbed call returns; one sampled target appends to the list it REMOVEs from, which loops in TAFC too |
| unsupported | 1,745 | `setEASYQAMode` (757), `addStubPropertyCondition` (332), `addStubWriteDone` (235) |
| error | 1,565 | `expected a positive integer dimension` (214, inserts using C$SYSDIM without I_COMMON), FOR with text bounds (102), the `Logger` C function (101), WRITE without a file |
| rejected, target missing, no target, unlinked, crashed | 505 | the step 1 source errors; 10 SIGSEGV |

On the way, the runs found TAFC behaviour that jbcc now follows
(TAFC-CROSSCHECK.md, section 3): indices that are not positive integers
(`tests/tafc/array-index-conversion.b`) and `ABS` of text
(`tests/tafc/abs-non-numeric.b`).

#### Step 5 completion baseline (2026-11-28)

With the stub methods above, MATBUILD's trailing elements and stubs by
routine name, all 26,307 tests in 53 min:

| State | Tests | Main causes |
|---|---:|---|
| passed | 16,510 | 62.8% of all tests |
| failed | 4,844 | 3,107 at an assertion; 1,548 at a call no stub matches, as `ST.CompanyCreation.EbReadParameter` (67) and `EB.DataAccess.Das` (41) |
| timeout | 2,724 | as before |
| error | 1,584 | as before: C$SYSDIM without I_COMMON (214), `Logger` (101), FOR with text bounds (100) |
| unsupported | 137 | `addStubCacheChange` (50), `addStubCommonChange` with a quoted name (46), `setFilePointer` (25) |
| rejected and the rest | 508 | |

#### Stub choice baseline (2026-11-28)

With the most specific stub answering and `reset` clearing the stubs,
all 26,307 tests in 53 min:

| State | Tests | Change from the step 5 baseline |
|---|---:|---|
| passed | 17,696 | 67.3%; 1,197 more pass, 21 fewer |
| failed | 3,633 | 1,845 at `assertEquals` |
| timeout | 2,731 | |
| error | 1,604 | |
| unsupported | 137 | |
| rejected and the rest | 506 | |

#### Records baseline (2026-11-28)

With the records in jbcc's in-memory files, component `table<Name>`
reads, stubbed DEFC functions, and DIM and FOR following TAFC, all 26,307
tests in 54 min:

| State | Tests | Change from the stub choice baseline |
|---|---:|---|
| passed | 18,199 | 69.2%; 503 more |
| failed | 3,446 | |
| timeout | 2,816 | |
| error | 1,201 | 403 fewer |
| unsupported | 139 | |
| rejected and the rest | 506 | |

`reset` clearing the records (step 6) came after this run: on the tests
that run more than once it passes 133 more and 4 fewer, about 18,328 in
all. Against the run before the `table<Name>` reads, 4 tests stopped
passing: 2 timeouts under load, `SL.UPDATE.CHARGE.BALANCES_5` (a record
the target wrote survived `reset`, fixed above) and
`LC.PROCESS.CHARGES_9`, which now reads the account records it sets and
calls the exchange-rate stub on another branch (open).

#### TAFC rules baseline (2026-11-28)

With `reset` clearing the records and the DIM, INT, FIELD and empty
position rules above, all 26,307 tests in 55 min:

| State | Tests | Change from the records baseline |
|---|---:|---|
| passed | 18,466 | 70.2%; 268 more, 2 fewer |
| failed | 3,335 | |
| timeout | 2,851 | |
| error | 1,008 | 193 fewer |
| unsupported | 144 | |
| rejected and the rest | 503 | |

The 2 that stopped passing read in a later run a record set before an
earlier `reset` (step 6): `RC.GET.BLOCK.CHARS_01` and
`GST.RETRIEVE.ENTITLEMENT.DETAILS_1`.

#### Stub matching and constants baseline (2026-11-28)

With stubs for `module method` routines, MAT arguments and `CALL @name`,
whole-matrix property changes, the component constants and domain fields
above, and REMOVE following TAFC past the end of its list, all 26,307
tests:

| State | Tests | Change from the TAFC rules baseline |
|---|---:|---|
| passed | 22,067 | 83.9%; 3,603 more, 2 fewer |
| failed | 2,795 | |
| timeout | 43 | 2,808 fewer: REMOVE kept the last element, so `WHILE X:POS` loops never ended |
| error | 718 | |
| unsupported | 200 | |
| rejected and the rest | 484 | |

The 2 that stopped passing: `TestRScheckCutOffTime` now passes today's
date to a stub that expects a fixed one, and `LIMIT.HISTORY.MOVE_1`
compares the whole `ROld` matrix, whose COMMON elements start at `0`
under prime (as in TAFC), with a record that leaves them empty. Whether
TAFJ, which the tests were written against, starts COMMON at `''` is
open.

#### Errors that continue baseline (2026-11-28)

With FMT masks, text matrix subscripts, unassigned matrix elements, MOD of
text, READNEXT from a variable and negative cursor coordinates following
TAFC (TAFC-CROSSCHECK.md, section 3), all 26,307 tests:

| State | Tests | Change from the stub matching baseline |
|---|---:|---|
| passed | 22,335 | 84.9%; 268 more, none fewer |
| failed | 2,843 | |
| timeout | 42 | |
| error | 400 | 318 fewer |
| unsupported | 203 | |
| rejected and the rest | 484 | |

Starting COMMON at `''` instead of `0` in unit test builds, to check
whether TAFJ's initial value explains the remaining failures, passed 19
more of the 3,513 failing tests and stopped 303 more on unassigned reads;
COMMON keeps TAFC's `0`.

#### UTF methods baseline (2026-11-28)

With `addStubCacheChange`, `setFilePointer`, `lockRecord`, `endsWith` and
quoted `addStubCommonChange` names, all 26,307 tests:

| State | Tests | Change from the errors that continue baseline |
|---|---:|---|
| passed | 22,511 | 85.6%; 177 more, 1 fewer (`EB.HANDLE.DEADLOCK_01`, a timeout under load before) |
| failed | 2,874 | |
| timeout | 42 | |
| error | 386 | |
| unsupported | 10 | misspelt methods, `mockSYSTEM`, `removeStub` |
| rejected and the rest | 484 | |

#### Real routines baseline (2026-11-28)

With the routines a test does not stub running as themselves, three calls
deep (step 4), all 26,307 tests in 38 min:

| State | Tests | Change from the UTF methods baseline |
|---|---:|---|
| passed | 22,895 | 87.0%; 385 more, 1 fewer (`ND.DEAL_03`, a timeout under load that passes alone) |
| failed | 2,473 | |
| timeout | 44 | |
| error | 402 | |
| unsupported | 10 | |
| rejected and the rest | 483 | |

#### Test calls and leaves baseline (2026-11-29)

All 26,307 tests in 40 min, with these changes:
- a dynamic-array position below -1 appends, as in TAFC;
- a scalar the test passes for the target's MAT parameter is a matrix of
  its fields (`EOD.ACCOUNTING`'s `MAT YR.LOCKED.ACCOUNT`), which the
  scalar takes back after the run; such a matrix read with fewer
  subscripts takes the missing ones as 1, as in TAFC;
- a call that a used-up stub would match does nothing (routines call
  `EB.ErrorProcessing.StoreEndError` again after its one stub answered),
  after the test's records have had their turn;
- a DEFC function the test doesn't stub, such as `Logger`, does nothing;
- the routines the test itself calls run as themselves (`CHARX(30)`), and
  past the depth, so do routines that call nothing
  (`AA.Framework.OptionSelected`). A method whose routine only calls the
  method, as `TF.List.insert`, is the runtime's own and stays a stub.

| State | Tests | Change from the real routines baseline |
|---|---:|---|
| passed | 23,146 | 88.0%; 251 more, none fewer |
| failed | 2,242 | |
| timeout | 39 | |
| error | 387 | |
| unsupported | 10 | |
| rejected and the rest | 483 | |

Of the failures, `EB.API.RoundAmount` stubs expect amounts that TAFJ
computed differently (`9691.6363636320024` where jbcc has `9690.6672`).

#### Lenient unit tests baseline (2026-11-29)

All 26,307 tests in 39 min, with these changes:
- in a unit test, an assignment at a negative matrix subscript goes to
  element 0, and a subscript past the bounds names no element: a read
  gives `''` and an assignment is lost (R19 tests pass whose targets
  assign `R.NEW(V-9)` with V unset, or go past `T`'s bounds, so TAFJ
  doesn't stop there, where TAFC does);
- in a unit test, a WRITE to a file the target never opened is lost;
- TF.List (items separated by item marks) and TF.ErrorHandling (one
  exception, kept as fields) are the runtime's own: R19's TF.LIST.*
  routines are empty placeholders, and CONSUME.EXCEPTION is missing;
- printer output goes to the test's work directory;
- LOCATE starts, TRIM strings and `#` FMT patterns follow TAFC
  (TAFC-CROSSCHECK.md).

| State | Tests | Change from the test calls and leaves baseline |
|---|---:|---|
| passed | 23,350 | 88.8%; 206 more, 2 fewer (`EB.HANDLE.DEADLOCK_01`, a timeout under load; `TestOutwardMappingFramework.selectPreBulk`, which fails on main too since this morning: it depends on the time of day) |
| failed | 2,238 | |
| timeout | 41 | |
| error | 184 | |
| unsupported | 11 | |
| rejected and the rest | 483 | |

#### Typo masks and early matrices baseline (2026-11-29)

All 26,307 tests in 28 min (unit cache cold after a compiler change),
with these changes:
- FMT masks from T24's typos follow TAFC (TAFC-CROSSCHECK.md);
- in a unit test, a matrix used before its DIM runs is allocated, 1,000
  elements for one dimension (R19 tests write `MAT R = ''` before
  `DIM R(...)`, where TAFC stops), and the DIM resizes it;
- test programs get a 512 MB stack: a test's body is one C function and
  each GOSUB enters it again, so the largest tests crashed.

| State | Tests | Change from the lenient unit tests baseline |
|---|---:|---|
| passed | 23,397 | 88.9%; 47 more, none fewer |
| failed | 2,252 | |
| timeout | 40 | |
| error | 130 | |
| crashed | 0 | |
| unsupported | 11 | |
| rejected and the rest | 477 | |

#### Collector and conditions baseline (2026-11-29)

All 26,307 tests, with these changes:
- the runtime's collector no longer scans every matrix element and live
  variable for each pending value, which made T24 programs with large
  COMMON blocks run for minutes (`ND.DEAL` passes in 0.3 s);
- a stub's condition takes a matcher, as
  `addStubCommonCondition(STUB, COMI, UTF.matches(...))` does: `CFQ`
  stubs never answered, and loops waiting on COMI ran until the timeout;
- every feature set gets a precompiled runtime.

| State | Tests | Change from the typo masks and early matrices baseline |
|---|---:|---|
| passed | 23,419 | 89.0%; 22 more, none fewer |
| failed | 2,239 | |
| timeout | 31 | 9 fewer; the rest loop in the targets, as nested FORs over the test's data or more CFQ loops |
| error | 130 | |
| unsupported | 11 | |
| rejected and the rest | 477 | |

#### XML transforms baseline (2026-11-29)

All 26,307 tests in 27 min (unit cache cold after a compiler change),
with DYNTOXML, XMLTODYN and XMLTOXML through libxml2 and libxslt
(TAFC-CROSSCHECK.md): 11 of the 36 tests that stopped at them pass; most
of the rest transform with stylesheets their records hold.

| State | Tests | Change from the collector and conditions baseline |
|---|---:|---|
| passed | 23,429 | 89.1%; 11 more, 1 fewer (`EB.HANDLE.DEADLOCK_01`, a timeout under load) |
| failed | 2,264 | |
| timeout | 32 | |
| error | 94 | |
| unsupported | 11 | |
| rejected and the rest | 477 | |

#### Text operands baseline (2026-11-29)

All 26,307 tests in 28 min (unit cache cold after a compiler change),
with FOR, ON, DEL, DELETE, FIND, FINDSTR, DROUND, CHANGE, LOCALDATE,
LOCATE and date OCONV taking empty and text operands as TAFC does
(TAFC-CROSSCHECK.md), and, in a unit test, a DELETE from a file never
opened doing nothing.

| State | Tests | Change from the XML transforms baseline |
|---|---:|---|
| passed | 23,442 | 89.1%; 13 more, none fewer |
| failed | 2,272 | |
| timeout | 32 | |
| error | 73 | |
| unsupported | 11 | |
| rejected and the rest | 477 | |

#### SHA-256 and file leniency baseline (2026-11-29)

All 26,307 tests in 29 min, with ENCRYPT's SHA-256, FMT masks of width
0 and LOCALTIME of `''` as TAFC gives them, and, in a unit test, CLOSE
and STATUS of a file never opened doing nothing or taking ELSE.

| State | Tests | Change from the text operands baseline |
|---|---:|---|
| passed | 23,453 | 89.2%; 11 more, none fewer |
| failed | 2,274 | |
| timeout | 31 | |
| error | 61 | |
| unsupported | 11 | |
| rejected and the rest | 477 | |

#### Undeclared tables baseline (2026-11-29)

All 26,307 tests in 31 min (unit cache cold after a runner change). A
component table that the definitions don't declare, as
EB.SystemTables's FileControl, now reads and writes the T24 file whose
I_F insert its name spells (FILE.CONTROL); before, such a read found no
record and targets stopped in FATAL.ERROR or took their error paths. A
table file whose name starts like a company prefix (FILE.) keeps it.

| State | Tests | Change from the SHA-256 and file leniency baseline |
|---|---:|---|
| passed | 23,665 | 90.0%; 213 more, 1 fewer (`EB.HANDLE.DEADLOCK_01`, a timeout under load) |
| failed | 2,068 | |
| timeout | 29 | |
| error | 57 | |
| unsupported | 11 | |
| rejected and the rest | 477 | |

#### F.MATREAD and file variables baseline (2026-11-29)

All 26,307 tests in 29 min, with F.MATREAD answering from the test's
records and a stub expecting a file by its F. name (`'F.ACCOUNT$HIS'`)
matching the variable OPF opened, which holds the in-memory file's name.

| State | Tests | Change from the undeclared tables baseline |
|---|---:|---|
| passed | 23,705 | 90.1%; 41 more, 1 fewer (`FUNDS.TRANSFER_10`: its FRead stub, which expects the file by its F. name and returns no record, now answers where the records did; with TAFJ's file variable unknown, the 11 that the matching gains outweigh it) |
| failed | 2,028 | |
| timeout | 29 | |
| error | 57 | |
| unsupported | 11 | |
| rejected and the rest | 477 | |

#### Function method wrappers baseline (2026-11-29)

All 26,307 tests in 30 min. A component method implemented by a
FUNCTION of two or more arguments, as AA.Framework.OptionSelected, now
runs its routine: the generated wrapper declared `DEFFUN NAME(, )`,
which did not compile, so the method had stayed a stub. Routines that
call nothing are linked past the routine limit too, and the cache's
generated sources follow the tools.

| State | Tests | Change from the F.MATREAD and file variables baseline |
|---|---:|---|
| passed | 23,725 | 90.2%; 20 more, none fewer |
| failed | 2,009 | |
| timeout | 28 | |
| error | 57 | |
| unsupported | 11 | |
| rejected and the rest | 477 | |

#### Stubbed reads baseline (2026-11-29)

All 26,307 tests in 27 min, with three changes found by clustering the
expected and actual values of the failing stubs and assertions:
- a stub of a data-access read with no return value of its own answers
  from the test's records when they hold the record, and what the stub
  sets explicitly overrides them (inferred);
- when no stub matches a call exactly, a parameter a stub expects as ''
  takes a record (inferred; taking '' as any() outright loses more than
  it gains);
- under prime, numbers with blanks around them compare as numbers, as in
  TAFC (`tests/tafc/compare-blanks.b`).

Left alone: TAFJ's arithmetic precision (about 31 tests expect 10 to 14
decimals where jbcc divides to PRECISION 4; no single rule fits them),
and about 170 assertions on error messages that diverge both ways.

| State | Tests | Change from the function method wrappers baseline |
|---|---:|---|
| passed | 23,890 | 90.8%; 168 more, 3 fewer (`TestRScheckCutOffTime`, which depends on the date; `EOD.ACCOUNTING_22` and `ACH.PROCESS.CORP.FILES.SELECT_3`, which the stub rules change) |
| failed | 1,845 | |
| timeout | 27 | |
| error | 57 | |
| unsupported | 11 | |
| rejected and the rest | 477 | |

#### COMMON members baseline (2026-11-29)

All 26,307 tests in 29 min. Of the 464 tests jbcc rejected, 11 now build:
units that declare a named COMMON block with fewer or more members share
it by position, as in TAFC (`tests/tafc/common-members.b`). The other 449
are mostly constructs TAFC rejects too (`""@VM`, text after the final
END), inserts the extract lacks, and undeclared component names. The
runtime header is also precompiled.

| State | Tests | Change from the stubbed reads baseline |
|---|---:|---|
| passed | 23,901 | 90.9%; 11 more, none fewer |
| failed | 1,849 | |
| timeout | 27 | |
| error | 57 | |
| rejected | 449 | 15 fewer |
| unsupported and the rest | 24 | |

#### Files never opened, again (2026-12-02)

All 26,307 tests in 18 min on the Mac, after jbcc 0.15.0 and the snippet
sweep (TAFC-PROBES.md, batch 25). Since 0.14.0 a READ, READU or MATREAD
of a variable that holds no file stops with NOT_FILE_VAR, as TAFC does,
and a failed CLOSESEQ stops too; in a unit test that ended 52 tests whose
targets read files their OPF stubs never opened. There these statements
take ELSE or do nothing again (`tests/programs/testcase/unopened.tut`).

| State | Tests | Change from the COMMON members baseline |
|---|---:|---|
| passed | 24,089 | 91.6%; 194 more, 5 fewer |
| failed | 1,693 | |
| timeout | 25 | |
| error | 33 | |
| rejected | 443 | 6 fewer |
| unsupported and the rest | 24 | |

The 5 fewer fail on a value, not looked into:
`AA.UPDATE.INTEREST.ACCRUALS_10` (`]]0` where 0 is expected),
`AA.GET.POOL.ORCH.DETAILS_1` to `_3` (a leading value mark is missing)
and `E.GET.AA.ACTIVITY.DETS_1`. Before the fix main had 24,034 passed and
115 errors.

#### Linux run (2026-12-02)

All 26,307 tests in 36 min on hpz (Ubuntu 26.04, GCC 15, 16 workers), the
first full run on Linux. Against the Mac's report of the same day it
showed two faults:

- `AC.GET.LOCKED.AMOUNT_1` and `AVAIL.FUNDS.TIDY.UP_1` crashed. Each gives
  a matrix to `UTF.addParam` in its `setParams` part and dimensions it
  afterwards; the DIM moves the elements, and the test runtime kept
  their old place, so the target read freed memory, which macOS left
  readable. What the test kept now follows the DIM
  (`tests/programs/testcase/redim.tut`).
- `EB.GetLocalZoneTime_1` and `_2` fail there on the zone name
  `Asia/Calcutta` (see "As a regression check"); jbcc is not at fault.
  `tzdata-legacy` was installed on hpz after this run, and both tests
  pass there now.

| State | Tests | Change from the hpz run before the fix |
|---|---:|---|
| passed | 24,088 | 91.6%; 3 more (the two crashes and `EB.HANDLE.DEADLOCK_01`), none fewer |
| failed | 1,695 | |
| timeout | 24 | |
| error | 33 | |
| crashed | 0 | 2 fewer |
| rejected | 443 | |
| unsupported and the rest | 24 | |

### 7. The rest

- [x] The component-method targets, through the catalog's method table
      or the test's name (step 2).
- [x] Tests that run more than once (`reset`, `setRepeatable`).
- [ ] The remaining unsupported UTF methods (step 5).
- [ ] Sort the assertion failures into jbcc bugs, UTF assumptions and
      TAFJ behaviour, with `JBCC_UTF_TRACE` and TAFC probes. Found so far:
  - a jbcc bug: MATBUILD kept trailing empty elements, which TAFC leaves
    out (`tests/tafc/matbuild-trailing.b`); records built from `R.NEW`
    then compared unequal;
  - jbcc errors on values T24 code passes before its environment is set,
    now following TAFC (TAFC-CROSSCHECK.md, section 3): a DIM of 0 or
    `''` (`DIM LOCALI(V)`) gives 10 elements, and FOR takes an empty bound
    as 0; a DIM run again resizes a local matrix and keeps a COMMON or
    MAT parameter's dimensions; INT of text keeps its leading digits; a
    FIELD position below 1 means 1; and an empty substring start, length
    or INS position is 0 (see the TAFC rules baseline below);
  - TAFJ arithmetic: `FRA.VALUATION_0` expects `-5792.70`, where TAFC
    PB201214 and jbcc give `-5792.69` from the same inputs at PRECISION 4.
    Tests written against TAFJ's Java decimals can fail under TAFC's
    rules; jbcc keeps TAFC's.
- [x] Track the pass rate over all 26,307 tests in this file, in the
      same way R19-CORPUS.md tracks translation (the baselines above).

## Open questions

- The exact meaning of `setRepeatable`, `reset`, `setParam` and
  `ignoreMissingStubs`. These are inferred above; settle each one by which
  reading makes more of its tests pass.
- Stub matching is inferred too (step 5): by position, the most specific
  match wins and then the newest, used up unless repeatable.
- Whether UTF runs each test in a fresh session, with COMMON, the cache and
  files reset, or shares one session across a test's runs.
- The T24 environment a target expects: COMMON variables such as `TODAY`,
  `ID.COMPANY` and `R.USER`, and the company and user records.
  `setEASYQAMode` and the property and COMMON stub changes suggest that
  UTF sets some of these up.
