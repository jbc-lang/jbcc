# TAFC cross-check plan

This plan comes from running the guide's code blocks and targeted probes
through jbcc 0.7.0 (`dc0e07e`) and through the reference runtime, TAFC
PB201214 (change level 106034), under `JBCEMULATE=prime`. It lists what
the reference run showed and the work that follows from it. Tick an item
when it lands, and record the probe that supports each rule in the test
that checks it ("observed reference run", as AGENTS.md asks).

The 2026-11-27 round classified the 1006 unique guide code blocks as
follows: 216 same output, 84 different output, 114 rejected only by jbcc,
47 failing at run time only in jbcc, and 545 not compilable by TAFC
(syntax templates, fragments, subroutines).

## Reference runtime

- Image: `tafc-106034:latest`, which `../jbc-internals/docker-106034`
  builds with `TAFC_PB201214_LINUX_ELF_AS6_106034.tar.gz` baked in at
  `/opt/TAFC` and a licence from `jnolicense5`. `crosscheck.py` uses it by
  default and builds it with `build-tafc-106034.sh` if it is missing. On
  2026-11-30 all 123 recorded probes gave the same bytes on it as on the
  runner below; a one-probe run takes about 1.8 s against 3 s, as nothing
  is unpacked.
- Older runner, with `crosscheck.py --tarball[=PATH]`. Tarball: `../jbc-internals/TAFC_PB201214_LINUX_ELF_AS6_106034-unbound.tar.gz`,
  which runs without the licensed-user limit.
- Docker: `../jbc-internals/docker/` holds the `Dockerfile` and the
  `tafc-docker-run.sh` runner (image `jbc-internals-tafc-runner:local`;
  debian bookworm, gcc, libncurses5, CentOS 7 `libcrypto.so.10`). It runs
  one `program.b` per container, and its README explains how to rebuild
  the image. Rebuild it with:

  ```sh
  docker build --platform linux/amd64 --tag jbc-internals-tafc-runner:local ../jbc-internals/docker
  ```

- The batch cross-check needs more than that runner gives:
  - `JBC.h`: compile with `jcompile -I$JBCRELEASEDIR/include prog.b`.
    `jcompile` accepts a `.b` file directly.
  - jBASE files (`CREATE-FILE`, `COUNT`, `LIST`): `libTAFCjcf.so` needs
    `libssl.so.10`, but only for remote sockets. A stub library is
    enough. Build it inside the container:

    ```sh
    printf 'void abort(void);\nint SSL_get_error(void){abort();return 0;}\nint SSL_clear(void){abort();return 0;}\nint SSL_shutdown(void){abort();return 0;}\n' > ssl.c
    cc -shared -fPIC -Wl,-soname,libssl.so.10 -o /compat/libssl.so.10 ssl.c
    ```

    Then add `/compat` to `LD_LIBRARY_PATH` and set `JEDIFILEPATH` to the
    program's own working directory.
  - EXECUTE of shell commands calls `/bin/ksh`: `ln -s /bin/bash /bin/ksh`.
  - Set `TERM=vt100` (`@(-n)` and `SYSTEM(7)` depend on it) and use
    stdin `/dev/null` unless a probe needs input. `IN` reads stdin, not
    the DATA stack.
  - Run at most two TAFC programs in parallel per container. More than
    that sometimes fails with "Unable to Create Licensing semaphore" or
    "shared memory revision" errors.
  - `EMU=jbase` (set `JBCEMULATE=jbase`) separates emulation-dependent
    results from real differences.
- TAFC prints runtime warnings (`Divide by zero !!`,
  `Invalid or uninitialised variable -- NULL USED`,
  `Non-numeric value -- ZERO USED`) on stdout with a `Line n , Source X`
  line, and then continues.

## 0. Harness in the repository

- [x] `tools/tafc_crosscheck/container.sh` runs inside the
      jbc-internals image. It uses the TAFC baked into `tafc-106034`, or
      unpacks the tarball once in the older runner, adds the stub
      `libssl`, `ksh` and the include path, gives each program its own
      `JEDIFILEPATH`, and retries a program that fails during jBASE
      start-up. `tools/tafc_crosscheck/crosscheck.py` mounts the probes
      and the tarball, builds the image if it is missing, and builds the
      same probes with `jbcc --exe`.
- [x] The comparer writes `report.json` and `report.txt` under
      `.cache/tafc/`. It ignores CR, trailing spaces and blank edge
      lines, and marks a difference as volatile when the source reads
      the clock, the process or random numbers.
- [x] `just tafc-guide` extracts the guide blocks with
      `../jbc-language/check_examples.py` (building the site under
      `.cache`), runs both compilers and classifies the results.
- [x] `just tafc-probe [--record] PATHS` runs probes side by side and
      can save TAFC's stdout.
- [x] `tests/tafc/` has 149 probes with `NAME.tafc.stdout`, one or more
      for each item below. Each probe names its emulation and plan
      section. `just tafc-recorded` compares jbcc with them without
      Docker. A probe runs under its file name, as TAFC's warnings show
      it. These probes are not part of `just test`: move each one, or
      its assertions, into `tests/snippets/` when jbcc matches it.
- [x] Probe comments: `* tafc-emulation: prime|jbase` selects the
      emulation, `* jbcc-options: ...` passes jbcc options, and each
      `* tafc-program: NAME` line starts another program, written to
      `NAME.b` and built before the main one, for probes that EXECUTE
      jBC programs. Each `* tafc-subroutine: NAME` line starts a
      subroutine the probe CALLs: TAFC builds them into one shared
      library on `JBCOBJECTLIST` (`jcompile -s`), and jbcc links them
      into the probe. `* tafc-stdin-hex: 610A` gives the probe those
      bytes on standard input instead of `/dev/null`.
- [x] Multi-file tests: a probe without such parts runs with the files
      next to it. The subroutines and functions (`.b` files that start
      with SUBROUTINE or FUNCTION) that it names, and those they name, are
      added as `* tafc-subroutine: NAME` parts, and the files their
      `$INSERT` and `INCLUDE` lines name as `* tafc-include: NAME` parts,
      which both sides write next to the sources. So
      `just tafc-probe tests/routines/record-id` runs `main.b` with
      `select-id.b`. In a directory, only the programs are probes.
      `--record-same` saves TAFC's stdout only where jbcc prints the same.

## Emulation

`JBCEMULATE` selects a bundle of switches from
`$JBCRELEASEDIR/config/Config_EMULATE`; `Config_EMULATE.txt` describes
them. `prime` starts from `jbase` and changes about 40 switches. T24
runs under prime. The description file says that switches apply at
compile time unless marked `[Runtime]`. Compiling a probe under one
emulation and running it under the other showed:

| Feature | Decided by |
|---|---|
| `CONVERT(a, b, c)` argument order | compile emulation |
| `LOCATE x IN A<f>`, fields or values (`use_uv_locate`, not marked `[Runtime]`) | run emulation |
| MATCH patterns (`ext_pattern_match`) | run emulation |
| `COUNT` of overlapping matches | run emulation |
| Default `PRECISION 4` and truncation | neither |

Other `[Runtime]` switches in prime include `named_common = zero`,
`unnamed_common = zero`, `allow_unassigned_assignment`,
`multiple_cmd_execution`, `skip_spaces_and_tabs` and
`iconv_nonnumeric_return_null`.

Decision (2026-11-27): jbcc fixes the emulation when it translates. The
default is prime, and an `--emulation` option selects another bundle.
The generated program does not read `JBCEMULATE`. Each switch is
decided in one place, whether TAFC applies it at compile time or at
run time.

## 1. Prime emulation: CONVERT, LOCATE, MATCH

jbcc follows jBASE emulation for these three, but T24 runs under prime.
TAFC gives different results in the two emulations.

- [x] Add `--emulation {prime,jbase}` (default prime), and make it
      reachable from the browser translator as well. Keep a list of the
      switches each emulation sets, named as in `Config_EMULATE`.

- [x] `CONVERT(from, to, text)`: under prime the function form takes the
      text **last**, so `CONVERT('ab', 'xy', 'aabbc')` returns `xxyyc`.
      All 214 calls in R13 and R19 use this order, for example
      `CONVERT(VM,SM,R.NEW(..))`. The statement form
      `CONVERT a TO b IN x` is the same in both emulations. A repeated
      source byte uses its first mapping (already right).
- [x] `LOCATE x IN A<f>` with one coordinate searches **fields**
      starting at field f. `LOCATE x IN A<f,v>` searches values of field
      f starting at v. The corpus has about 6,300 (R13) and 7,800 (R19)
      one-coordinate forms. Check the result position and the THEN/ELSE
      branch.
- [x] The `BY` orders in prime, observed by inserting at the returned
      position:
  - `AL`: byte order.
  - `AR` and `AN`: numeric order when both values are numeric. Otherwise
    `AR` compares right-justified (`b2` before `b10`) and `AN` compares
    bytes (`b10` before `b2`).
  - `DL`, `DR` and `DN`: the same orders reversed.
  - An empty value sorts first.
- [x] Support the `LOCATE(x, A{, f{, v}}; pos{; order})` function form,
      which TAFC accepts.
- [x] MATCH patterns under prime: `"JOHN..."` and `"'JOHN'..."` give 1,
      `"5C"` gives 0 (`C` is not a code), and `"...'17A'..."` gives 1
      for a quoted literal. Recheck the guide's MATCHES block against
      prime.
- [x] Document the emulation and the option in the README.
- [x] Move the existing prime-based rules (NUM, COUNT, MATPARSE) behind
      the emulation, after probing them under jbase.

  Done (`tests/tafc/emulation-rules-*.b`, `matparse-edges-*.b`). Under
  jbase NUM takes a lone sign or point and rejects blanks; prime is the
  reverse. jbase COUNT, COUNTS and DCOUNT count overlapping matches.
  MATPARSE drops one trailing delimiter, sets SETTING to 0 on overflow and
  splits on bytes for `USING ''` under both; jbase joins the rest to the
  last element. ABSS and NEGS give 0 for empty elements under both. TAFC
  rejects `M(0)` under jbase at compile time; jbcc accepts it.

Found while doing this section:

- Prime LOCATE: the last coordinate is the start at the level below the
  others (`<f,v,s>` searches subvalues of value v from s). A separate
  `, start` applies only without coordinates. Both emulations drop
  trailing zero coordinates (`<2,0>` is `<2>`), and a miss with a start
  past the end returns the start. The function form takes the same
  coordinates. Probes: `tests/tafc/locate-forms-*.b`.
- `AR`/`DR` under prime: numbers numerically, two non-numbers
  right-justified, a mixed pair byte by byte. jbase right-justifies
  every pair.
- MATCH: prime has `...`, lower-case codes, `n-m` ranges and no `C`;
  jbase has `C`, upper case only and no ranges or `...`. MATCHFIELD uses
  the prime codes under both emulations. Under jbase, TAFC once applied
  prime rules to a MATCHES after several MATCHFIELD calls, and the same
  MATCHES after a single MATCHFIELD call did not; this was not followed
  up. Probes: `tests/tafc/match-codes-*.b`.
- Existing tests used the jbase CONVERT order. 91 calls in 32 test
  sources were rewritten to prime order; `locate`, `matches` and
  `spaced-array-read` expectations now follow TAFC prime.
- New, for section 4: `CRT 2 < 3 > 0, 2 < 3 >= 0` prints `0 0` in TAFC
  and `1 1` in jbcc (`tests/snippets/spaced-array-read.b`, line 8, with
  `OUT` renamed, because TAFC reserves it).

## 2. Numeric model at PRECISION

TAFC uses fixed-point decimal arithmetic. Probes: `10/3`, `COS(1)`,
`0.00004+0.00004`, `0.5555*0.5555`, `X=2/3; X*3`, `'0.33333'='0.3333'`.

- [x] The default PRECISION is 4: `10/3` gives `3.3333`, `COS(1)` gives
      `0.9998`, `SQRT(2)` gives `1.4142`.
- [x] Round each operand half-up in decimal to PRECISION places before
      arithmetic, not in binary: `0.06245*1` gives `0.0625`,
      `0.00004+0.00004` gives `0`, `-0.00005+0` gives `-0.0001`,
      `1-0.99999` gives `0`.
- [x] Truncate the results of `*`, `/` and the scientific functions to
      PRECISION: `2/3` gives `0.6666`, `0.5555*0.5555` gives `0.3085`,
      `0.0005*0.5` gives `0.0002`, and `1/3*1000000` gives `333300`.
      The truncated text is the stored value: `X=2/3; X*3` gives
      `1.9998`.
- [x] Comparisons and truth tests use the rounded values:
      `'0.33333' = '0.3333'` is 1, `IF '0.00004'` is false and
      `'1.00005' > 1` is 1.
- [x] `INT` does not round its operand (`INT(0.99999)` is 0).
      `ABS(-0.00005)` gives `0.0001`.
- [x] Integers have unlimited size: `99999999999999999999+1` and
      `1234567890123456789*10` are exact, with no overflow error.
- [x] `PRECISION` is set at compile time by position in the source. The
      first `PRECISION` statement also covers the code before it, even
      inside `IF 0 THEN`. A later one applies from its line onwards, and
      a GOSUB body uses the precision in force where it is written.
- [x] `SADD`, `SSUB` and `SMUL` keep 14 fractional places:
      `SADD(4.33333333333333333,1.8)` gives `6.13333333333333`, and
      `SMUL(0.0000000000000475,3.61)` gives `0.00000000000017`. Done:
      a same-sign sum rounds half away from zero, an opposite-sign sum,
      SMUL and SDIV truncate (`tests/tafc/string-math*.b`). SCMP crashes
      TAFC PB201214.
- [x] Update the README's arithmetic section and the PRECISION, DIV,
      DROUND, EXP, LN, SQRT and PWR paragraphs, and recheck
      `tests/snippets` outputs that relied on 15 places.

### TAFC's number model (disassembly of libTAFCfrmwrk.so)

From the `../jbc-internals/asm` disassembly, checked with probes. P is
the precision in force.

- PRECISION: the first `PRECISION` statement in a unit emits no code. It
  becomes the unit's static default (`JBASE_DEFAULT_PRECISION`,
  `PRECMULT`). Later ones compile to `SET_PRECISION_VI(n)`. Each CALLed
  unit runs at its own default (4 without PRECISION), and the caller's
  precision is restored on return (observed with BASIC/CATALOG).
- VAR forms: int64, a double holding the value × 10^P with its own
  precision byte, a string, or a BIGINT (decimal digits and a scale).
  Values with more than 15 integer digits, or with a scaled magnitude of
  2^51 or more, use BIGINT math.
- String to number (`JRunDGetNumeric`):
  - Under prime, leading and trailing spaces and tabs are skipped.
  - The syntax is an optional sign, digits, an optional point and
    digits. There is no exponent, and anything else warns
    `Non-numeric value -- ZERO USED` and uses 0.
  - `''`, `'-'`, `'.'`, `'.5'`, `'5.'` and `'+5'` are numeric.
  - Digits beyond P round half-up on the magnitude, so away from zero.
- `+` and `-` are exact on the rounded operands. `*` and `/` truncate
  the exact result toward zero to P. Int op int is exact (overflow moves
  to BIGINT), and int/int at P 0 is C integer division.
- Math functions (COS, SQRT, EXP, LN, PWR and the rest) compute in double
  and round the result half away from zero to P (`JRunDRoundValue`), so
  `EXP(1)` is 2.7183 while `2/3` is 0.6666. Trig functions use degrees.
  `SQRT(x<=0)` is 0.
- Number to string: strip trailing zeros, no `-0`, `0.` before a
  fraction, BIGINT with all its digits. NaN and Inf print as `0.0nan` and
  `0.0inf`, which is the division-by-zero quirk in section 3.
- Comparison (`JLibDCOMPARE_IBBI`): when both sides are numeric,
  compare at P after rounding, so `'0.33333' = '0.3333'` and `' 1' = 1`.
  A side that is non-numeric, or a string that parses to 0 without
  containing a `0` (`''`, `'-'`), compares as a string. BIGINT values
  compare exactly.
- Not modelled: mixed precision. A double computed at one precision and
  used at another is rescaled without rounding, and formatting a value
  turns it back into a string that is parsed again later.

Done for section 2 (2026-11-27), with the tests re-baselined against TAFC:

- Exact decimal arithmetic in the runtime (`struct exact`): operand
  rounding, `+`/`-` exact, `*`/`/` truncated, no integer overflow.
  `limit_places` now rounds, so comparisons, truth tests, ABS, NEG, MOD and
  SUM round at P too.
- The first PRECISION in a unit is its default; each unit sets its own
  precision on entry (4 without PRECISION) and restores the caller's.
- Math functions round at P (`format_decimal`). FADD, FSUB, FMUL and FDIV
  print ten significant digits, as TAFC's raw doubles do. DROUND without
  places uses 4.
- Not modelled: mixed precision (a literal under a lower later PRECISION,
  `tests/snippets/precision.b`), and whether TIMESTAMP rounds or
  truncates (jbcc rounds, unverified).
- Also done here: under prime, ADDS, SUBS, MULS, DIVS, ABSS and NEGS
  count empty and missing elements as 0, and warn and continue for a
  nonnumeric element or a zero divisor (part of section 3). REUSE of a
  dynamic array has no effect (TAFC), in arithmetic, EQS, LES and SPLICE.
  Prime truth tests ignore blanks (`NOT(' ')` is 1).

## 3. Errors that continue

- [x] Division by zero (`/`, `DIV`, and each element of `DIVS`) prints
      the warning, gives 0 and continues. TAFC prints the result of `/`
      as `0.0nan` when the divisor is an integer variable, and as
      `0.0inf` when it is the string `'0'`. A decimal divisor, an empty
      one, or one already used in a concatenation gives `0`. This
      formatting quirk is not worth copying: give 0. In `DIVS`, a missing element of
      the second array counts as 0. `MOD(7,0)` and `REM(7,0)` return 7.
- [x] Reading an unassigned variable warns, uses `''` and continues.
      After that read `ASSIGNED()` returns 1. jbcc rejects an undeclared
      variable at compile time; decide whether to keep that rejection.
- [x] A non-numeric operand in arithmetic warns, uses 0 and continues.
- [x] COMMON variables (named and blank) start at `0` and count as
      assigned. This replaces the provisional "unassigned" rule in
      LANGUAGE-GAPS.
- [x] Decide the warning text and stream. TAFC writes the warnings to
      stdout; jbcc could use stderr, but tests should match the text.

Done for section 3 (2026-11-27):

- Warnings go to stderr as `file:line:column: warning: ...`, with TAFC's
  wording (`Non-numeric value -- ZERO USED`, `unassigned variable 'X' --
  NULL USED`, `division by zero`). The harness drops TAFC's stdout
  warning lines before comparing.
- A read jbcc can prove unassigned compiles with a warning, as in TAFC
  (`tests/tafc/unassigned-continues.b`); `--reject-unassigned-reads`
  rejects it at compile time, which catches typos. A read that reaches run
  time follows TAFC: warn, assign `''`, continue, so `ASSIGNED` is then 1.
- Numeric text: `''`, `'-'`, `'+'`, `'.'` are 0 without a warning;
  `'+5'`, `'5.'`, `'.5'` are numbers; `'1E3'` and `'1]2'` warn
  (`tests/tafc/nonnumeric-operands.b`).
- COMMON scalars and matrix elements start at 0 under prime
  (`tests/tafc/common-matrix-initial.b`).
- Found on the way: an empty FMT, OCONV or ICONV mask returns the value
  unchanged (ICONV also sets STATUS 1 in TAFC; jbcc's conversion STATUS is
  section 5).
- Indices that are not positive integers (2026-11-28, found by T24's unit
  tests, TUT.md; `tests/tafc/array-index-conversion.b`):
  - A dynamic-array index skips blanks and truncates a fraction; text
    that is not a number is 0, with TAFC's non-numeric warning.
  - Read at a leading 0, `X<0>` is `''`. A later 0 means the whole
    element before it: `X<2,0>` is `X<2>`.
  - Assigned at a leading 0, `Y<0> = 'Z'` puts the value before the
    whole string with no delimiter (`ZA^B]C`). A later 0 replaces the
    whole element before it: `Y<2,0> = 'R'` gives `A^R`.
  - A matrix subscript skips blanks and truncates a fraction, and `''`
    is 0, but other text stops with ARRAY_SUBS.
  - Read, a negative matrix subscript is element 1, in local and COMMON
    matrices alike; assigned, it stops with ARRAY_SUBS. T24 code reads
    `R.NEW(V-9)` before the field count `V` is set.
  - Not followed: in TAFC `MAT M = value` leaves `M(0)` alone, and
    `Grid(0,0)` is ARRAY_SUBS on a two-dimensional matrix. jbcc's
    snippets rely on element 0, so this needs its own change.
- `ABS('')` is 0, and `ABS` of text that is not a number returns the text
  unchanged, without a warning (`tests/tafc/abs-non-numeric.b`; jbcc
  stopped with an error). A FOR loop whose bound is text that is not a
  number never ends in TAFC; jbcc keeps its error.
- `MATBUILD` without an end position leaves out trailing empty elements
  (`tests/tafc/matbuild-trailing.b`): a matrix of `a`, `''`, `c` and three
  empty elements builds `a^^c`. T24 unit tests compare records built from
  `R.NEW` this way. An end position changes nothing in that, and MATWRITE
  does the same (`tests/tafc/matbuild-trailing-ends.b`); jbcc's own
  records (STATUS, @USERSTATS) keep every field. TAFC builds a
  five-element COMMON matrix with an extra `0` at the end: it is element
  0, which starts as 0 in COMMON and which MATBUILD puts after the rest
  (`tests/tafc/matrix-element-zero-cleared.b`).
- A dimension of 0 or `''` gives a matrix of 10 elements: `A(10)` works and
  `A(11)` is ARRAY_SUBS (`tests/tafc/dim-zero.b`). T24 code runs
  `DIM LOCALI(V)` with the field count `V` unset. jbcc stopped with
  "expected a positive integer dimension"; it now gives 10 under prime.
  Not followed: `INMAT()` is 0 after such a DIM in TAFC.
- FOR takes an empty value or bound as 0, and an empty step runs no
  iteration (`tests/tafc/for-empty-bounds.b`); jbcc stopped with "FOR
  requires numeric bounds and step". Not followed: after `FOR I = 1 TO ''`
  TAFC leaves `I` unassigned, where jbcc has set it to 1.
- A REMOVE loop over a list that the loop appends to with `L<1,-1> = X`
  restarts after each append in TAFC too: the assignment resets the
  REMOVE pointer. Checked because a T24 unit test's target looped that
  way.
- A local DIM that runs again with other dimensions resizes the matrix
  and keeps the elements in their linear order; elements past the old
  size start empty (`tests/tafc/dim-again.b`). A COMMON matrix keeps the
  dimensions it was first given when another unit or DIM gives it others,
  and the members after it still line up (`tests/tafc/common-dims.b`).
  DIM of a MAT parameter keeps the caller's matrix and its dimensions
  (`tests/tafc/mat-param-dim.b`). Each reads past those dimensions as
  ARRAY_SUBS. jbcc stopped at the DIM with "incompatible ... dimensions"
  or "matrix resize is unsupported"; T24 code dimensions R.NEW-sized
  matrices with sizes that differ between units. The rank still has to
  agree in jbcc.
- INT of text that is not a number keeps its leading sign and digits:
  `INT('12abc')` is 12, `INT('-3.7q')` is -3 and `INT('abc')` is `''`;
  `INT('')` is 0 (`tests/tafc/int-text.b`). Not followed: `INT('+4')` is
  `+4` in TAFC and 4 in jbcc.
- A FIELD position or count that is empty or below 1 means 1, and a
  fraction truncates (`tests/tafc/field-positions.b`). A text position
  gave `a` and then `''` in two TAFC runs; jbcc takes it as 1.
- MATBUILD and `MAT A = MAT B` take an unassigned element as `''`
  (`tests/tafc/unassigned-matrix.b`), and MATBUILD leaves out trailing
  unassigned elements as it does empty ones; jbcc stopped with
  "unassigned element in matrix".
- MOD and REM take text that is not a number as 0
  (`tests/tafc/mod-text.b`), as T24 takes `MOD(DATE[1,4], 4)` of unset
  dates. Not followed: a zero divisor gives `0.0nan` in TAFC; jbcc returns
  the dividend.
- READNEXT from a variable that holds a dynamic array, not a select list,
  reads its fields and leaves it unchanged
  (`tests/tafc/readnext-variable.b`); jbcc stopped with "READNEXT requires
  a select list".
- `@(x,y)` with a negative coordinate is the one-argument code: `@(0,-3)`
  is `@(0)` and `@(-2,1)` is `@(-2)` (`tests/tafc/cursor-negative.b`);
  jbcc stopped with "negative cursor coordinate".
- A matrix subscript that is text and not a number is 0: `A('US0010001')`
  is `A(0)`, as T24 unit tests call `setRCompany('US0010001', R)`
  (`tests/tafc/matrix-text-subscript.b`). TAFC warns, and from the second
  such subscript in a program reports ARRAY_SUBS, on a read too; jbcc
  takes each as 0. jbcc stopped with "invalid matrix subscript".
- A dynamic-array position below -1 appends, as -1 does: `Y<-2> = 'c'`,
  `Y<1,-3> = 'd'` and `INS 'g' BEFORE Y<-2>` add a field or value at the
  end, and `DEL Y<-2>` does nothing (`tests/tafc/negative-array-index.b`);
  jbcc stopped with "expected an integer dynamic-array index".
- A MAT parameter read or assigned with fewer subscripts than the
  caller's matrix has takes the missing ones as 1: `X(2)` of a caller's
  `A(3,2)` is `A(2,1)` (`tests/tafc/mat-param-rank.b`); jbcc stopped with
  "wrong number of MAT parameter subscripts". A local matrix read that way
  fails to compile in TAFC, as in jbcc.
- LOCATE searches from 1 when its start is `''`, 0 or a negative
  coordinate, and truncates a fraction: `LOCATE X IN A,''`, `IN A,0` and
  `IN B<-1>` search all of A or B, and `IN C,1.5` from 1
  (`tests/tafc/locate-starts.b`). jbcc stopped with "LOCATE start must be
  a positive integer" or "LOCATE positions start at one".
- TRIM with a trim string longer than one character trims its first
  character: `TRIM(X, '}}', 'T')` trims `}` (`tests/tafc/trim-string.b`);
  jbcc stopped with "TRIM requires a single trim byte".
- An FMT pattern after L or R needs no parentheses: `FMT('123456',
  'R###/###')` is `123/456` and `FMT('12', 'R###/###')` is `   / 12`
  (`tests/tafc/fmt-masks.b`). `R#10` stays a fill and a width.
- More masks from T24's `X 'text'` typos (`tests/tafc/fmt-typos.b`): a
  mask of digits leaves text and `''` as they are, and two digits round a
  number to the first one's places (`FMT(1.5, '24')` is `1.50`); L, R or T
  before text that is no FMT code gives that text (`'LIMIT'` is `IMIT`,
  `'RT.SC.DOC.STATUS'` is `.SC.DOC.STATUS`). Not followed: longer digit
  masks scale the number (`FMT(7, '100200')` is `70000.0`); jbcc still
  reports them.
- Empty and text operands where T24 code passes them
  (`tests/tafc/text-operands.b`), each of which jbcc stopped at: FOR
  starts at 0 from `''` or text, and a text bound is 0; ON truncates a
  fraction (`ON 2.7` is `ON 2`) and takes text as 0, out of range; DEL at
  a `''` or text position deletes nothing; FINDSTR with occurrence `''` or
  0 finds nothing; DROUND gives text, and `''`, back as it is; CHANGE with
  an empty occurrence count changes every occurrence; LOCALDATE of `''` is
  that of 0; OCONV of a date past 9999 writes the year's last four digits
  (`OCONV("20091224", 'D-')` is `11-25-6975`, of year 56975). LOCATE holds
  its start in 32 bits: `X<1, 99999999999>` starts at 1215752191
  (`tests/tafc/locate-starts.b`). ON GOSUB out of range traps in TAFC
  (COMPUTED_LESS, COMPUTED_MORE) with a message that names the first or
  last label; jbcc warns and takes that label, as before. ON GOTO out of
  range goes on at the next statement in TAFC, and since the deep dive
  in jbcc too (`tests/tafc/on-goto-range.b`).
- ENCRYPT with JBASE_SECUREHASH_SHA256 (32) gives the SHA-256 digest of
  the value, ignoring the key, and its Base64 form with the BASE64 mask
  (`tests/tafc/encrypt-sha256.b`); jbcc required a backend.
- An FMT fill mask of width 0 (`'L%0'`, as T24 builds `'L%' :
  decimals`) gives the value as it is (`tests/tafc/fmt-masks.b`).
- Units that declare a named COMMON block with fewer or more members
  share the members they have, by position; a member only a larger
  declaration has starts as `0` (`tests/tafc/common-members.b`). jbcc
  rejected the program ("incompatible COMMON layout"); it now sizes each
  block for its largest declaration. Ranks must still agree.
- What jbcc still rejects in R19's unit tests is mostly what TAFC rejects
  too: a string followed by `@VM` or `FM` without `:` (`""@VM`), and
  text after the final `END`, are syntax errors in TAFC.
- Under prime, numbers with blanks around them compare as numbers:
  `" 10100002401" = "10100002401"` and `"20160113    " = "20160113"`
  hold, `" " = ""` does not (`tests/tafc/compare-blanks.b`); jbcc
  compared their bytes.
- DYNTOXML, XMLTODYN and XMLTOXML (`tests/tafc/xml-transforms.b`). TAFC
  transforms with Xalan, whose library `libTAFCxml.so` needs
  `libcurl.so.4`: the image lacks it, so the probe was recorded with a
  local image that adds Debian's `libcurl4`. DYNTOXML writes
  `<?xml version="1.0" encoding ="ASCII"?><array>` and a
  `<data attribute="f" value="v" subvalue="s">` element for each subvalue,
  escaping `& < > " '`, and leaves out an empty one unless it ends the
  array or follows another subvalue. XMLTODYN reads that form back, and
  needs the XML declaration (else `Invalid XML document`, status -1);
  a missing value or subvalue is 1. A stylesheet's result starts
  `<?xml version="1.0" encoding="UTF-8"?>` with no line break, or is plain
  text for `method="text"`; XMLTOXML without one gives
  `Invalid XML StyleSheet`. jbcc loads libxml2 and libxslt when a program
  first transforms (`dlopen`), so programs link without them; without
  them it stops as before. Not followed: Xalan's own error messages (a
  malformed stylesheet gives `Xalan fatal error: ...`; jbcc gives
  `Invalid XML StyleSheet`), and XMLTODYN with data elements out of order
  (TAFC loses some).
- FMT masks from T24 code (`tests/tafc/fmt-masks.b`): a width before the
  justification of a numeric mask (`'16R2,'` pads as `'R2,#16'`), the
  precision after the separator (`'25R,2'`), text justified in the width,
  `''` as 0 under R and `''` under L, a fill character before the
  justification (`'40=L'`, `'18.L'`; `''` fills the width), a one-digit
  mask rounding to that many places, and a mask that starts with no FMT
  code (`'|'`, `'@ID'`, `INTEREST`, `Q4`) giving `''`: T24 writes
  `X '|'` for `X : '|'`. Not followed: `'R2,2'` gives `2`, `'200'` and
  `'1-2'` other text, `'R2Q'` `Q` and `'R%'` the last character; jbcc
  still reports these masks.
- Past the end of its list, REMOVE sets the variable to `''` and the
  mark to 0, under prime and jbase (`tests/tafc/remove-end.b`). jbcc left
  the variable unchanged, so a T24 loop `WHILE X:POS` never ended once a
  list's last element was taken.
- An empty substring start or length, or INS position, is 0
  (`tests/tafc/empty-positions.b`): `S['',3]` is `S[1,3]`, `S[2,'']` is
  `''`, and `INS X BEFORE R<''>` inserts a first field. Text that is not
  a number there varies in TAFC (`S['x',3]` is `S[1,3]`, `S['3x',2]` is
  `''`, and INS before `R<'x'>` wrote thousands of field marks); jbcc
  still stops.

## 4. Fixes in implemented functions

- [x] `OSREAD` converts LF to `@FM`, keeps CR and drops one trailing LF.
      For example `a LF b CR LF c` reads as `61 FE 62 0D FE 63`.
      `WRITESEQ` writes marks unchanged plus LF, and `READSEQ` strips the
      LF.
- [x] Support embedded NUL: `LEN(CHAR(0):'A')` is 2 and
      `SEQ(CHAR(0))` is 0. The guide's SEEK and CHECKSUM blocks depend on
      it.
- [x] `CHAR(n)` takes n modulo 256: `CHAR(256)` is `00`, `CHAR(300)` is
      `,` and `CHAR(-1)` is `FF`.
- [x] `BITOR`, `BITAND` and `BITXOR` return unsigned 32-bit values:
      `BITOR(-1,0)` and `BITXOR(-1,0)` give 4294967295. `BITNOT`
      unsigned is confirmed; move it out of "provisional".
- [x] `FIELD` and `GROUP`: a position of 0 or below means 1, a count of 0
      means 1, and an empty delimiter returns the whole string.
- [x] `FIELD` and `GROUP` with a multi-byte delimiter: one field splits
      on the whole delimiter (`FIELD('123:-456',':-',2)` gives `456`).
      With a count above 1, TAFC starts one byte after the delimiter:
      `FIELD('123:-456:-789',':-',2,2)` gives `-456:-789` and
      `FIELD('ab12ab34ab','ab',2,2)` gives `b12ab34`. Reproduce this and
      document it as a reference quirk.
      Not reproduced: more probes (`FIELD('a--b----c--','--',2,2)` is
      `-b`, `FIELD(S,'--',4,9)` is `---c--`, and the delimited
      assignment forms) follow no consistent rule, so jbcc keeps
      whole-delimiter matching and LANGUAGE-GAPS lists the difference.
- [x] `INDEX(s, '', n)` returns 1, matches do not overlap
      (`INDEX('aaa','aa',2)` is 0) and a fractional occurrence truncates.
- [x] `COUNT('abc','')` is 3, `COUNT('aaa','aa')` is 1 and
      `DCOUNT('aaa','aa')` is 2.
- [x] `EREPLACE(s, '', r)` returns s unchanged.
      `EREPLACE('AAA','A','B',2)` gives `BBA`, and with start 2 (or
      occurrence 0, start 2) it gives `ABB`.
- [x] `ISCNTRL`, `ISPRINT` and the other character tests return 0 for
      the system marks and for bytes above 127. `ISCNTRL(@FM)` is 0,
      `ISCNTRL(CR:LF)` is 1 and `ISPRINT(CHAR(200))` is 0.
- [x] `MCP` turns `CHAR(255)` into `_`, and every other byte outside 32
      to 126 except FE, FD and FC into `.`. `MCPx` uses x for all of
      them.
- [x] FMT and OCONV masks: `&x` sets x as the fill character.
      `R2,&$#15` gives `$$$$$123,456.78`, `R2,C&*$#15` gives
      `**$123,456.78CR` and `R2,&0#15` gives `00000123,456.78`. The
      guide's comments show blanks, which is wrong.
- [x] `TIMEDIFF(ts1, ts2, mask)` returns ts2 − ts1, so every field has
      the sign of ts2 − ts1. The guide's prose says the opposite. Close
      the provisional sign item.
- [x] `CacheStats(bucket, CACHE_SIZE)` gives 2 for two small items; jbcc
      gives 12 (bytes). Probe more sizes to see what it counts.
- [x] `@(-1)` is `ESC[H ESC[J` under vt100; jbcc gives `ESC[2J ESC[H`.
- [x] `@TTY` is empty without a terminal; jbcc gives `phantom`. Kept on
      purpose: T24 tests `@TTY = 'phantom'` for a background job.
- [x] Leave the 32-bit overflow alone: TAFC's 100-year `CHANGETIMESTAMP`
      gives 1990 and 1987 dates, and jbcc's dates are right. Note it in
      the README.

Done for section 4 (2026-11-27):

- OSREAD maps LF to `@FM`. TAFC also lets a program open a file it already
  has open (OSOPEN after OPENSEQ, two OPENSEQs); jbcc's `flock` locks now
  allow that within one process and still report another process's lock.
- CHAR modulo 256 (`CHAR(1.5)` is CHAR(1)); a result of 0 still needs NUL
  support, which waits for a value-model change (strings are
  NUL-terminated), as do `LEN(CHAR(0):'A')` and NUL bytes from files.
- FMT `&x` fill; TIMEDIFF sign and masks 2-7, counting from timestamp1
  (TAFC gives `-1^-30` one way and `1^29` the other).
- CacheStats CACHE_SIZE counts items, the purge limit counts items, and
  CacheClear drops the bucket (`tests/snippets/cache.b` now matches TAFC).
- Not copied, listed in LANGUAGE-GAPS: pre-1970 timestamp truncation, and
  the 2038 overflow. Spaced comparison chains now follow TAFC: `2 < 3 > 0`
  is the extraction `2<3>` with an implicit format, and `2 < 3 >= 0` is
  `2<3> = 0` (`tests/tafc/comparison-chains.b`); jbcc compared before.
- `@TTY` without a terminal is `''`, as in TAFC (`tests/tafc/at-tty.b`);
  a unit test (`JBC_UTF`) still gives `phantom`, which T24 tests for.
- Still open: `@(-1)` and the `@(-n)` table (with section 6), and the
  `fmt-numeric-g` lines where TAFC prints `345,600.00` for a scaled mask
  and `Error in Range Test.` for range masks.

## 5. Settled LANGUAGE-GAPS items

- [x] `MCPN{x}`: each byte outside 32 to 126 becomes x followed by two
      hex digits, with `.` as the default x (`a.FEb.01.C8_`). x itself is
      not escaped, so the conversion is lossy. `MCNP{x}` reverses it, and
      a short trailing `x4` gives `CHAR(4)`.
- [x] Invalid conversion mask: print `Unknown conversion code.`, return
      `''` and set STATUS to 1, for OCONV and ICONV.
  - `OCONV('abc','D')` returns `abc` with STATUS 1.
  - `ICONV('31 FEB 2020','D')` rolls over to 2 March 2020 (19055) with
    STATUS 3.
  - `ICONV('12:99','MT')` gives 49140 with STATUS 3.
  - `ICONV('abc','MD2')` gives `''` with STATUS 1.
  - `OCONV('abc','MD2')` gives `abc` with STATUS 0.
- [x] `TIMEDIFF` masks 2 to 7: count months from the earlier timestamp
      and clamp to the end of the month (31 Jan + 1 month is 29 Feb
      2020). From 31 Jan 2020 00:00 to 1 Mar 2021 01:00 the masks give:

      | Mask | Result |
      |---|---|
      | 2 | `13^1^1^0^0^0` |
      | 3 | `13^0^1^1^…` |
      | 4 | `1^29^1^…` |
      | 5 | `1^4^1^1^…` |
      | 6 | `1^1^1^1^…` |
      | 7 | `1^1^0^1^1^…` |

      From 31 Jan 2020 02:00 to 2 Mar 2020 00:00, mask 2 gives
      `1^1^22^…`.
- [x] Fractional day counts in `D` and `DG` truncate toward zero:
      732.75 is 01 JAN 1970, -0.5 is day 0, and -732.75 is day -732.
- [x] A pattern mask with decimals formats the number first and then
      fills the `#` positions from the right:
  - `R2(##.##)` on 12.345 gives `2..35`.
  - `R2(#####)` gives `12.35`.
  - `R2(###-###)` on 1234.5 gives `234-.50`.
  - `L2(##.###)` gives `12..35`.
- [x] Move to "confirmed":
  - `@TIMEZONE` reads `JBASE_TIMEZONE`, then `TZ`.
  - `MOD(-7,3)` is -1 and `MOD(7,-3)` is 1.
  - CONVERT uses the first mapping for a repeated source byte.
- [x] Update LANGUAGE-GAPS.md and the README paragraphs for each item.

Done for section 5 (2026-11-27):

- MCPN/MCNP, invalid masks with STATUS 1, fractional days, pattern masks
  with decimals and TIMEDIFF masks 2-7 (done in section 4).
- Found on the way and done: MD, MR and ML conversions, which jbcc lacked
  and the corpus uses about 1,460 times (`'MD2'` alone over 500); TAFC's
  ICONV date forms (`tests/tafc/iconv-dates.b`); OCONV times past 24
  hours, negative counts and MTH; MX decoding up to the first bad pair.
- Open: year 10000.
- Done later (`tests/tafc/conversion-*.b`): STATUS after OCONV, ICONVS
  and OCONVS, and chained masks. The earlier probes read STATUS() in the
  same CRT as the conversion, which TAFC seems to evaluate first; read
  after an assignment, each mask family has a fixed rule (README). OCONV's
  L and R codes are length and range tests: `OCONV(X, 'R2,$#15')` is `''`
  with "Error in Range Test.", as the guide's FMT chapter says.

## 6. New statements and functions (guide only, not in the corpus)

None of these appears as a statement or call in the four corpora; all
of them translate.

Simple:

- [x] `OUT n`: writes `CHAR(n MOD 256)` with no newline (`OUT 321` writes
      `A`, `OUT -1` writes FF). A non-numeric value warns.
- [x] `GROUPSTORE from IN to USING start, replace{, delim}`. The guide's
      example reproduces exactly. replace 0 inserts and any nonzero value
      replaces one group with the whole of `from`. A start past the end
      pads with delimiters (`a-b-c--Z`), start 0 means 1, and the
      delimiter defaults to `@FM`.
- [x] `RQM` is the same as `SLEEP`.
- [x] `INPUTNULL c` affects only `INPUT @`; plain `INPUT` keeps `&` and
      `_` as typed. `INPUTNULL ''` restores `_`.
- [x] `LOCK n` / `UNLOCK {n}` for a single process: LOCK always takes
      THEN, and the same process can lock again.
- [x] `PROCREAD v`: ELSE outside jCL. `PROCWRITE`: no effect.
- [x] `PAUSE {n}` waits up to n seconds. `WAKE port` (also for the own
      `@USERNO`) cancels the next PAUSE.
- [x] `IN var {FOR ds} THEN/ELSE` reads one raw byte from stdin (`x`
      gives 120) and ignores the DATA stack. The timeout is in tenths of
      a second, and EOF without FOR is a fatal STDIN error.

`@` variables:

- [x] `@DAY` is the day of the month, `@MONTH` the month, and `@YEAR`
      the **two-digit** year.
- [x] `@UID` is the user id, `@LEVEL` is 0, `@DATA` is `''` and `@EOF` is
      `CHAR(4)`.
- [x] `@CODEPAGE`, `@LOCALE`, `@USER.THREAD` and `@CALLSTACK` are `''`
      (`@CALLSTACK` in a main program).

`SYSTEM(n)` (jbcc supports 0, 14, 17, 18, 19, 24 and 1036):

- [x] Terminal and locale:

      | Key | TAFC value |
      |---|---|
      | 2 | 80 (width) |
      | 3 | 24 (depth) |
      | 7 | `TERM` |
      | 35 | `C` (language) |
      | 37 | `,` (thousands separator) |
      | 38 | `.` (decimal separator) |
      | 39 | `$` (currency) |

- [x] Clock and program:

      | Key | TAFC value |
      |---|---|
      | 12 | milliseconds since midnight |
      | 40 | program name |
      | 41 | release, `201214.0` |
      | 1000 and 1001 | program path |
      | 1011 and 1012 | release directories |
      | 1017 | `UNIX` |
      | 1027 | PROC directory |

- [x] Decide each remaining key from the full table (`SYSTEM(1..60)` and
      `SYSTEM(1000..1060)` in one probe). Keep "unsupported" for keys
      that describe licensing or shared memory.

Terminal codes:

- [x] `@(-n)` from the vt100 terminfo table:

      | Code | Bytes |
      |---|---|
      | -5 | `ESC[5m` |
      | -6, -8, -14, -16 | `ESC[m SI` |
      | -9 | BS |
      | -10 | `ESC[A` |
      | -13 | `ESC[7m` |
      | -15 | `ESC[4m` |
      | -17 | `ESC[5i` |
      | -18 | `ESC[4i` |
      | -19 | `ESC[C` |
      | -20 | LF |

      Also `@(5)` is `CR ESC[5C` and `@(c,r)` is `ESC[r+1;c+1H`.

Files and processes:

- [x] `TRANS` and `XLATE(file, key, field, code)`:
  - X returns `''`.
  - C returns the key for a missing record or an empty field.
  - V prints error 202 and returns `''` with STATUS 0.
  - Field -1 returns the whole record with its marks unchanged.
  - A single field comes back with its marks lowered (VM→SM, SM→TM).
  - A multivalued key returns one result per value.
  - An unknown file prints `201W` and then fails as NOT_FILE_VAR.
- [x] `READL` and `READVL` take a shared lock (`RECORDLOCKED` is 1).
      `MATWRITEU` keeps the lock. After `DELETEU` the record is gone and
      shows as unlocked.
- [x] `SSELECTV f TO var` puts the sorted keys in var. `SSELECTN`
      crashes TAFC, so follow the guide for it.
- [x] `CHAIN 'prog (I'` runs prog without returning and passes COMMON.
      The child's `SENTENCE()` includes `(I`. Without `(I`, COMMON starts
      at 0. A `CHAIN` to a command that is not a jBC program returned to
      the caller in TAFC; probe this again before copying it.
- [x] `ENTER name` and `ENTER @var` run name from PATH and never return.
- [x] `EXECUTE … PASSDATA x RTNDATA y` with `COLLECTDATA` and `RTNDATA`
      in a jBC child passes data both ways (the parent got
      `back]world`). Done (`tests/tafc/execute-passdata.b`): a probe can
      now carry the programs it EXECUTEs after `* tafc-program: NAME`
      lines. COLLECTDATA repeats, the last RTNDATA wins, a child without
      RTNDATA returns `''` and nested EXECUTEs pass nothing. Found on the
      way: CAPTURING drops one final newline, and TAFC runs commands
      without a shell (kept as a difference).
- [x] `PASSLIST` and `RTNLIST` (`tests/tafc/execute-passlist.b`): TAFC
      shares the default select list with an EXECUTEd jBC program both
      ways, `PASSLIST L` gives the child L, and `RTNLIST variable` gets
      `''` even when the child leaves a list. jbcc does the same through
      two more files.
- [x] `PRINTERR code:@FM:args` prints the jbcmessages text
      (` ** Error [ 201 ] ** ` then `Unable to open file X`). An unknown
      id prints `!!! Error message X not found !!!`. Start with the
      message ids jbcc already raises.

Done for section 6 (2026-11-27): every item above except PASSDATA,
COLLECTDATA and RTNDATA, which need jbcc to run separately built jBC
programs as EXECUTE children, and SYSTEM(41), TAFC's release number, which
jbcc does not imitate. Notes:

- IN reads standard input, not the DATA queue (TAFC ignores DATA for IN).
- RECORDLOCKED gives 1 for a READL lock, as the guide's table says.
- TRANS lowers every mark one level, field marks included, for field -1.
- CHAIN to a command that is not a jBC program returned in TAFC; jbcc
  always ends the program, as the guide says.
- `tests/test_tafc_probes.py` makes the 45 probes part of `just test`;
  42 match TAFC and 3 are known differences.

## 7. Not to implement, or needs a backend

- Needs a backend: `CALLJ`, `CALLdotNET`, `JQL*`, `OPENINDEX`/`READPREV`,
  `OPENSER`/`GETX`/`SEND`/`SENDX`, `WRITEXML`, `Logger`, `SPOOLER`,
  `JBASETHREAD*`, `UDTEXECUTE`, `OBJEXCALLBACK`, `DEFCE`.
- Not in PB201214: `BITTEST` (the guide calls it "reserved"; TAFC parses
  it as an undimensioned array), a `BITSET` statement, `@HEADER.BREAK`,
  `@FOOTER.BREAK` and `@TERMTYPE` ("Unknown @ system constant").
- [x] Make jbcc reject these the same way, or report them as unsupported
      with the reason. Already the case: BITTEST is an unknown function, a
      BITSET statement and `@HEADER.BREAK`/`@FOOTER.BREAK` are unsupported,
      and the backend-bound statements name the missing backend. jbcc keeps
      `@TERMTYPE` (the guide documents it; it reads `TERM`).

## 8. Investigate later

- [x] Playground: decide whether the jbc-playground needs a UI control
      for the emulation mode (prime or jbase), or whether prime alone is
      enough. It depends on how many guide examples differ between the
      two; `EMU=jbase` runs of the guide show that list.

  Finding (2026-11-27): of the 382 guide blocks TAFC ran under both
  emulations, 35 give different output once clock-dependent blocks and
  TAFC's warning text are set aside. Most come from error handling: under
  jbase a division by zero or a runtime error enters TAFC's debugger and
  ends the program, where prime warns and continues. The others are the
  switches section 1 covers (CONVERT order, LOCATE, MATCH, COUNT) and
  command output. The guide is written for prime, as T24 runs, so the
  playground needs no emulation control now; jbcc's `--emulation jbase` and
  `translate(..., emulation='jbase')` are there if one is wanted later.
  Done with it: under jbase, jbcc now stops on a division by zero.

## 9. Guide fixes (jbc-language)

- [x] FMT and OCONV `&x` comments: the fill character is x.
- [x] TIMEDIFF prose: the result is Timestamp2 − Timestamp1.
- [x] LOCALDATE and LOCALTIME 100-year examples: say that TAFC
      PB201214 overflows them.
- [x] CONVERT, LOCATE and MATCH: say which form T24 uses under prime.

Done in jbc-lang/jbc-language#34 (2026-11-27), together with the ISCNTRL
example (a field mark is not a control character) and the OCONV example
that repeats the FMT `&x` mask. The CONVERT chapter already shows both
argument orders; the LOCATE chapter now says what `IN A<f>` searches under
each emulation.

## 10. Re-run

- [ ] After each group lands, rerun `just tafc-guide` and
      `just tafc-recorded`, and record the counts here.
  - Harness baseline (2026-11-27, jbcc 0.7.0): 222 same, 84 differ (20
    of them volatile), 114 jbcc-rejects, 41 jbcc-fails, 545
    tafc-rejects. `tests/tafc`: 2 of 34 match.
  - After section 1 (emulation, CONVERT, LOCATE, MATCH): 224 same, 82
    differ (19 volatile), 114 jbcc-rejects, 41 jbcc-fails; the `ifs` and
    `matches` blocks moved to same, none moved away. `tests/tafc`: 11 of
    39 match.
  - After section 2 and part of section 4 (number model, bit functions,
    INDEX, EREPLACE, ISCNTRL, MCP, FIELD positions): 228 same, 78 differ
    (19 volatile), 114 jbcc-rejects, 41 jbcc-fails; cos, tan, ereplace
    and iscntrl moved to same, none moved away. `tests/tafc`: 20 of 39.
  - After sections 3 to 6: 259 same, 85 differ (21 volatile), 86
    jbcc-rejects, 31 jbcc-fails; 35 blocks moved to same (CHAIN, ENTER,
    GROUPSTORE, OUT, LOCK, PROCREAD, PRINTERR, @-variables, COMMON,
    division by zero and others), none moved away. `tests/tafc`: 42 of 45,
    and the other 3 are known differences.
  - After the emulation rules, conversions and PASSDATA (2026-11-27):
    265 same, 82 differ (22 volatile), 84 jbcc-rejects, 31 jbcc-fails.
    `tests/tafc`: 54 of 58, and the other 4 are known differences.
  - After byte 0 support (2026-11-27): 268 same, 80 differ (21
    volatile), 84 jbcc-rejects, 30 jbcc-fails. `tests/tafc`: 59 of 62,
    and the other 3 are known differences.
  - With jbcc 0.13.0 and the baked-in TAFC image (2026-11-30): 322 same,
    75 differ (22 volatile), 28 jbcc-rejects, 37 jbcc-fails. After batch
    20 (TAFC-PROBES.md): 337 same, 72 differ (22 volatile), 19
    jbcc-rejects, 34 jbcc-fails. `tests/tafc`: 138 of 138 match.
  - After batch 21 (runtime errors): 357 same, 49 differ (20 volatile),
    19 jbcc-rejects, 37 jbcc-fails. `tests/tafc`: 142 of 142 match.
  - The earlier scratch run, without start-up retries, had 216 same and
    47 jbcc-fails; the difference was TAFC start-up failures.

## 11. Byte 0 in strings

NUL-BYTES.md has the design: a byte length in the buffer header, known
only for buffers made by code that knows about NUL bytes, so the runtime
is converted one function at a time. It replaces the earlier
recommendation of a new value type, which would change all 318 runtime
functions at once.

- [x] Design (NUL-BYTES.md).
- [x] Stage 1: foundation (header length, `jbc_size`, pointer set).
- [x] Stage 2: CHAR, concatenation, LEN, SEQ, substrings, comparisons,
      output, MX; `char-bytes.b` matches TAFC.
- [x] Stage 3: dynamic arrays and the search functions.
- [x] Stage 4: EXECUTE data and files (`tests/tafc/nul-io.b`); INPUT
      and KEYIN keep their error, since the harness runs TAFC without
      input to probe them.
- [x] Stage 5: not needed. TAFC PB201214 rejects a NUL byte in a string
      literal as a syntax error, as jbcc does; `CHAR(0)` is never folded
      into a C literal.

## 12. Probe batches

TAFC-PROBES.md plans probes in the order the corpora use the language most
and the probes test it least, and records what each batch found.
