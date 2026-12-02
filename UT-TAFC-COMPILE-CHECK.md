# Unit tests: TAFC compile check

Every unit test `.b` source in `tests/`, to be compiled by TAFC PB201214 (Docker
image tafc-106034) and jbcc side by side, comparing only whether each compiles.
Nothing runs, so tests that read files, a terminal or standard input are as
safe to check as the others.

Left out:

- `tests/corpus/`: T24 component calls that need the T24 corpora and catalogue;
- `tests/tafc/`: the TAFC probes, already run in the TAFC container and matched
  against recorded TAFC output (`just tafc-recorded`);
- `tests/programs/testcase/`: TAFJ unit tests (TUT, `*.tut` and their
  `SAMPLE.*` routines), which TAFC does not have.

Generated on 2026-12-02 from `main` after jbcc 0.15.0. The jbcc column is
jbcc translating the file alone with `-I tests/includes` (for a multi-file
test, the main program with its companions); the files were not run.

## Summary

| Expected | Files |
|---|---:|
| jbcc compiles; TAFC should compile | 680 |
| multi-file; jbcc compiles with companions; TAFC should compile each file | 35 |
| multi-file; jbcc rejects with companions | 2 |
| subroutine or function of a multi-file test in its folder | 40 |
| subroutine or function; TAFC compiles it alone, jbcc only with a main program | 53 |
| jbcc rejects; TAFC result to be checked | 287 |
| **total** | **1097** |

## Results on 2026-12-02

`just tafc-compile` (the `compile` command of
`tools/tafc_crosscheck/crosscheck.py`) ran TAFC's `jcompile -c` and jbcc on
each of the 1,097 files alone. jbcc compiled with the `jbcc` command's
defaults: an unassigned read is a warning, as in TAFC, and `--tafj-syntax`
is off even where the test asks for it, since TAFC has no such mode. The 40
tests that need `--tafj-syntax` (a reserved word as a variable name, for
example) are rejected by both.

| Result | Files |
|---|---:|
| both accept | 777 |
| both reject | 242 |
| only TAFC rejects | 72 |
| only jbcc rejects | 5 |
| TAFC timed out | 1 |

Only TAFC rejects (72):

| Files | Construct | TAFC's error |
|---:|---|---|
| 45 | empty parentheses: `SUBROUTINE DONE()`, `FUNCTION LOCAL()`, `CALL DONE()`, `CALL @Name()` | syntax error near `)` |
| 7 | `THEN` or `ELSE` after `WRITE` (3), `RECORDLOCKU` (2), `CLOSESEQ` (2) | syntax error near `THEN` or `ELSE` |
| 4 | `MATREAD`/`MATREADU A FROM 'name', id SETTING n ON ERROR` (2); `OSBREAD`/`OSBWRITE ... SETTING s ON ERROR` (2) | syntax error near `,` or `SETTING` |
| 1 | `TRANSACTION START THEN ... ELSE ...` | syntax error near `START` |
| 2 | a statement on the `CASE` line without `;`: `CASE 1 CRT 'default'` | syntax error |
| 2 | `CONVERT(@VM, 'x', INMAT(B))` in `tests/io/inmat.b`, `inmat-shape.b` | Invalid argument count (1) for CONVERT() |
| 3 | `DATEGREGORIANTOLOCALE`, `DATELOCALETOGREGORIAN`, `DYNTOXMLEXT` | not functions in PB201214: taken as undimensioned arrays |
| 2 | `XMLTODYN` and `DYNTOXML` with two arguments | the C compiler: the macro needs three |
| 1 | `@TERM_TYPE`, `@TERMTYPE` | Unknown @ system constant |
| 1 | `$INSERT MissingFile` inside an inactive `#ifdef` branch | jpp looks for the file all the same |
| 1 | `$INSERT I_VALUE; * comment` | jpp takes the comment as part of the file name |
| 2 | a `COMMON` matrix used with the wrong number of subscripts | the C compiler rejects the generated code |
| 1 | `SUBROUTINE "SUMMARY"(Value)` | the C compiler rejects the generated code |

Only jbcc rejects (5), each a check of jbcc's own, which its test expects:

| File | jbcc's error |
|---|---|
| `tests/io/clearselect/clearselect.b` (`CLEARSELECT 12`) | select list number must be between 0 and 11 |
| `tests/routines/callc-subroutine-exists-requires-two-arguments/main_1.b`, `main_2.b` | `CALLC JBASESubroutineExist` with one or three arguments |
| `tests/routines/dim-rejects-a-common-matrix-rank-change.b` (`COMMON /X/ A(2,3)` then `DIM A(11)`) | incompatible COMMON matrix dimensions |
| `tests/routines/forward-matrix-errors-use-reference-location/forward-variant-2.b` (`CRT A(1,1)` then `DIM A(2)`) | expected 1 subscripts for 'A' |

`jcompile` did not finish in 120 seconds on
`tests/routines/quoted-direct-target-preserves-whitespace-and-punctuation/main-variant-2.b`
(an unterminated quoted routine name), which jbcc rejects.

## `--tafc-strict` on 2026-12-02

jbcc keeps taking the 72 by default, and `--tafc-strict` refuses them as
TAFC does (README.md, "Syntax as jbccom takes it"). The rules come from about 250
further one-construct compiles by TAFC around each row of the table above,
which changed three of them:

- `OSBREAD` and `OSBWRITE` are refused for the missing `AT`, not for
  `SETTING`;
- `MATREAD A FROM 'name', id` is refused for the file that is not a
  variable, as `READ`, `READU`, `WRITE`, `WRITEU` and `MATWRITE` are;
- `$INSERT I_VALUE ;* comment`, with a space before the `;`, compiles: T24
  writes it so in about 2,000 R13 units. Only a `;` right after the name
  is taken as part of it.

`just tafc-compile` now compiles jbcc with `--tafc-strict`. With the 45
sources of `tests/programs/tafc-strict/` there are 1,142 files:

| Result | Files |
|---|---:|
| both accept | 789 |
| both reject | 347 |
| only TAFC rejects | 0 |
| only jbcc rejects | 5 |
| TAFC timed out | 1 |

The T24 R13 corpus, which TAFC compiled, is the check against a rule that
refuses too much: 19,535 units translate with and without `--tafc-strict`.

Two constructs TAFC refuses are left alone, seen only in these probes:
`CASE X Y++` and `READV R FROM Name : 'x', Id, 1`.

## Run check on 2026-12-02

The TAFC runner takes multi-file tests now (TAFC-CROSSCHECK.md): a program
runs with the subroutines, functions and include files next to it that it
names. `just tafc-probe` on `tests/snippets` and on every folder of
`tests/io`, `tests/programs` and `tests/routines`, each program built and
run by TAFC and by jbcc:

| Folder | Programs | Same output | Differ | jbcc fails | TAFC rejects | jbcc rejects |
|---|---:|---:|---:|---:|---:|---:|
| `tests/snippets` | 205 | 155 | 27 | 0 | 23 | 0 |
| `tests/io` | 179 | 96 | 40 | 9 | 33 | 1 |
| `tests/programs` | 515 | 239 | 36 | 16 | 222 | 2 |
| `tests/routines` | 142 | 57 | 18 | 2 | 46 | 19 |

88 of the programs outside `tests/snippets` ran with companion files: 35
print the same, 9 differ, TAFC rejects 40 (most for the empty parentheses
of `SUBROUTINE NAME()`), jbcc rejects 3 and fails 1.

The 155 matching snippets have TAFC's output recorded as
`NAME.tafc.stdout` (TAFC-PROBES.md, "Snippet sweep on 2026-12-02"). The
other folders are a first count only: their tests run under pytest with
files, arguments, input or environment that the probe run does not give
them, so a difference there is not yet a finding, and nothing was recorded.

## Program sweep on 2026-12-02

The programs of `tests/io`, `tests/programs` and `tests/routines` that
print something else under TAFC, or that jbcc stops in, were gone through
one by one, as the snippets were (TAFC-PROBES.md, batch 26). A fresh count
before the sweep had 124 of them (98 differ, 26 where jbcc fails); the
table above is an older count. After it:

| Folder | Programs | Same output | Differ | jbcc fails | TAFC rejects | jbcc rejects |
|---|---:|---:|---:|---:|---:|---:|
| `tests/io` | 179 | 99 | 39 | 7 | 33 | 1 |
| `tests/programs` | 520 | 238 | 39 | 16 | 225 | 2 |
| `tests/routines` | 142 | 64 | 12 | 1 | 46 | 19 |

Twelve programs match now, and two that matched differ in this run only
because TAFC's answer changes from run to run. What a difference was
found to be decides where it went: a jbcc difference that a TAFC probe
confirmed was fixed and the probe recorded in `tests/tafc`; the rest stay,
for the reason given.

Fixed, and matching now:

| Program | Cause |
|---|---|
| `io/create-null-handle`, `io/seq-create` | CREATE of `''` takes ELSE; a second pending handle opens the file made meanwhile; WEOFSEQ on READONLY does nothing; SETTING is left alone |
| `io/nobuf-errors` | NOBUF on an open handle takes THEN; a pending one stops with NOT_FILE_VAR |
| `io/osdelete-missing` | OSDELETE gives 128 and the system's error, and runs on without ON ERROR |
| `io/release-on-error-…` | RELEASE with ON ERROR leaves `STATUS()` -1 |
| `io/write-lists` | WRITELIST leaves SETTING alone |
| `programs/executable-math-and-exit`, `routines/callonexit-…/exit_1` to `exit_5` | CALLONEXIT returns the number of names and passes the whole text |

The same probes changed READSEQ, READBLK, WRITESEQ, WRITEBLK, SEEK, FLUSH,
OPENSEQ, OSOPEN, OPENDEV, OSREAD and OSWRITE, whose tests need files the
probe run does not give them and are compared under pytest only
(CHANGELOG.md, "Unreleased").

The 114 that remain, by cause:

| Cause | Programs | Count |
|---|---|---:|
| An invalid operand: jbcc stops with its own diagnostic or goes on with 0, where TAFC reports another error, reads a stale number or prints odd bytes | `io`: `block-io-operand-diagnostics/invalid_1`–`4`, `cursor_1`, `fileinfo-unsupported-key`, `input-length-diagnostics/input_1`, `ioctl-unsupported-command`, `readt_1`, `readt_2`, `readv`, `report_3`, `rewind_1`, `rewind_2`, `rewind_4`, `timed-input-diagnostics/input-variant-2`, `timeout_2`, `weof_1`–`3`, `writet_1`, `writet_2`, `writev_1`–`4`; `programs`: `insert-nonnumeric-index`, `change-variant-2`, `div_1`, `division-by-zero`, `hex_1`, `date_11`, `date_13`, `indexed-jump-range`, `latin1-…/encoding_1`–`5`, `ln_1`, `readxml`, `readxmlu`, `rnd_2`, `rnd_4`, `rnd_5`, `spaces_5`; `routines`: `forward-matrix-errors-…/forward`, `local-dimension-errors/bad_3`, `runtime-common-dimension-errors/bad_3`, `indirect-call-diagnostics/main_1`, `main_2`, `main_4`, `indirect-matrix-call-…/main_1`, `empty-mat-actual-…/main` | 54 |
| The test's files, input, terminal, clock or host, which the probe run does not give | `io`: `chdir`, `data-queued-input`, `echo-controls-…`, `fileinfo-sequential-handle`, `host-info`, `input-negative-one-…` (2), `input-underscore-…`, `keyin-…` (2), `putenv`, `timezone`; `programs`: `account-…` (2), `banner`, `date-and-time`, `invalid-port-number-…`, `pid-…`, `port-number-…`, `snake`, `tafc-strict/accepts/in-else-of-if`, `timedate-midnight`, `timestamp-clock`, `unique-key`, `userstats-…` (2), `who-…`; `routines`: `parasentence-main`, `sentence-function-…/caller` | 29 |
| A printer: jbcc needs `JBCC_PRINT_DIR`, TAFC its spooler | `io`: `footing-printer-page`, `hush-terminal-input-and-printer`, `lptrhigh-print-destination`, `print-units`, `report_1`, `report_2` | 6 |
| A backend jbcc does not have | `programs`: `cipher-diagnostics/decrypt-5`, `encrypt-5`, `itype-missing-backend`, `jbasecoredump-missing-backend`, `transactions_1`–`5`, `license` | 10 |
| A difference that is kept (below) | `io`: `flush-sequential-file`, `oswrite-regular-files`; `programs`: `capturing`, `execute-large-stdout-and-stderr`, `execute-variant-2`, `duplicate-package`, `increment-…/step`, `jump-discards-step-…`, `return-to-bypasses-for-…`, `life`, `case-assignment-without-semicolon`, `lit-equates-…/main`; `routines`: `conditional-calls/main`, `forward-matrix-declarations-…/main`, `local-dimensions-per-invocation/main` | 15 |

The kept differences:

- EXECUTE: TAFC runs the command without a shell and gives RETURNING two
  values; jbcc runs a shell (`capturing`, `execute-…`,
  `flush-sequential-file`).
- `OSWRITE value APPEND TO path`: TAFC replaces the file, jbcc appends, as
  the guide says (`oswrite-regular-files`).
- The order of evaluation inside one expression: TAFC evaluates the right
  operand first and reads a variable when it is used, so `N - N++` with N
  at 4 is 1 and `N + (IF N THEN BUMP(N) ELSE 0)` reads N after BUMP has
  changed it; jbcc goes from left to right (`increment-…/step`,
  `conditional-calls`, `local-dimensions-per-invocation`).
- `EQUATE name LIT "text"`: TAFC does not replace equated names inside
  the text; jbcc does, as T24's `CONV.DR.DEL` expects (`lit-equates-…`).
- `CASE X Y = 2` where Y has not appeared before: TAFC reads Y as a
  format mask, the condition being `FMT(X, Y) = 2`; jbcc reads `CASE X`
  and the statement `Y = 2` (`case-assignment-without-semicolon`).
- A jump into a FOR loop with a STEP: jbcc stops at NEXT with its own
  diagnostic; TAFC goes on, without end in `jump-discards-step-…`
  (`return-to-bypasses-for-…` is the other).
- A matrix used before its DIM has run, and a zero subscript of a
  two-dimensional matrix; both stop in TAFC
  (`forward-matrix-declarations-…`, `life`).
- `$PACKAGE`: TAFC runs nothing after the line (`duplicate-package`).

`change-variant-2` and `spaces_5` matched in the count before the sweep:
TAFC reads a stale number there and answers differently from run to run,
and one run of this kind printed 7 GB.

The sections below are the list as written before the first run.

## What the check needs

- A compile-only mode in `tools/tafc_crosscheck/crosscheck.py`: run TAFC's
  compiler and jbcc on each file and compare accept or reject, without
  running either.
- Multi-file tests: the TAFC runner takes one source today (with
  subroutines split out of the same file). It must take a main program and
  its companion files, compile each into the same TAFC account and, for a
  later run check, catalogue the subroutines before running the main
  program. TAFC compiles each file on its own, so for the compile check alone
  the companions are separate compiles; jbcc gets the group.
- Subroutines and functions without a main program in their folder (used
  by tests that assemble files from several folders): TAFC compiles them
  alone; on the jbcc side they need a stub main program or a translate mode
  for a lone subroutine.
- `$INSERT` files from `tests/includes` on TAFC's include path (column
  Inserts).
- Where jbcc rejects a test on purpose (its diagnostics), TAFC may accept it:
  TAFC resolves `CALL` at run time, so an unknown subroutine is no compile
  error there, and some checks are jbcc's own. Each such case is either a
  jbcc check to keep, with a reason, or one to relax to TAFC's rule.

## Tests by folder

### `tests/includes` (1)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `uses-jbc-h.b` | program | compiles |  | JBC.h |  |

### `tests/io` (120)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `assign-system-resets-blocked-record-lock-counter.b` | program | compiles |  |  |  |
| `block-io.b` | program | compiles |  |  |  |
| `break-key-controls-terminal-interrupts.b` | program | compiles |  |  |  |
| `chdir.b` | program | compiles |  |  |  |
| `check-deleted-lists.b` | program | compiles |  |  |  |
| `cleardata-queued-input.b` | program | rejects |  |  | 'CLEARDATA' is a reserved word and cannot be a name |
| `clearfile-locked-dispatch-preserves-records.b` | program | compiles |  |  |  |
| `clearfile.b` | program | compiles |  |  |  |
| `clearselect.b` | program | compiles |  |  |  |
| `close.b` | program | compiles |  |  |  |
| `create-null-handle.b` | program | compiles |  |  |  |
| `data-queued-input.b` | program | compiles |  |  |  |
| `delete-lists.b` | program | compiles |  |  |  |
| `delete-locked.b` | program | compiles |  |  |  |
| `delete-records.b` | program | compiles |  |  |  |
| `delete.b` | program | compiles |  |  |  |
| `deletelist-missing-store.b` | program | compiles |  |  |  |
| `deleteseq.b` | program | compiles |  |  |  |
| `display-screen-formatting.b` | program | rejects |  |  | 'DISPLAY' is a reserved word and cannot be a name |
| `display-unassigned.b` | program | compiles |  |  |  |
| `ebcdic.b` | program | compiles |  |  |  |
| `echo-controls-terminal-input-and-system24.b` | program | compiles |  |  |  |
| `file-lock.b` | program | compiles |  |  |  |
| `file-select.b` | program | compiles |  |  |  |
| `file-status-probe.b` | subroutine | subroutine |  |  | expected one main program among the input files |
| `file-status.b` | program | compiles |  |  |  |
| `fileinfo-memory-handle.b` | program | compiles |  |  |  |
| `fileinfo-sequential-handle.b` | program | compiles |  |  |  |
| `fileinfo-unsupported-key.b` | program | compiles |  |  |  |
| `flush-null-handle.b` | program | compiles |  |  |  |
| `flush-sequential-file.b` | program | compiles |  |  |  |
| `footing-printer-page.b` | program | compiles |  |  |  |
| `footing-terminal-pause.b` | program | compiles |  |  |  |
| `getenv.b` | program | compiles |  |  |  |
| `heading-terminal-pause.b` | program | compiles |  |  |  |
| `host-info.b` | program | compiles |  |  |  |
| `hush-nonnumeric-operand.b` | program | compiles |  |  |  |
| `hush-terminal-input-and-printer.b` | program | compiles |  |  |  |
| `inmat-requires-a-matrix-argument.b` | program | rejects |  |  | expected a dimensioned array 'X' |
| `inmat-shape.b` | subroutine | subroutine |  |  | expected one main program among the input files |
| `inmat.b` | program | rejects |  |  | unknown subroutine 'SHAPE' |
| `input-limit.b` | program | compiles |  |  |  |
| `input-negative-one-detects-terminal-typeahead.b` | program | compiles |  |  |  |
| `input-negative-one-polls-an-empty-open-pipe.b` | program | compiles |  |  |  |
| `input-negative-one-polls-without-consuming-bytes.b` | program | compiles |  |  |  |
| `input-positioned.b` | program | compiles |  |  |  |
| `input-terminal-echo.b` | program | compiles |  |  |  |
| `input-timeout.b` | program | compiles |  |  |  |
| `input-underscore-discards-excess-in-queue-and-pipe.b` | program | compiles |  |  |  |
| `input-underscore-rings-bell-and-waits-for-enter.b` | program | compiles |  |  |  |
| `input.b` | program | compiles |  |  |  |
| `ioctl-memory-filename.b` | program | compiles |  |  |  |
| `ioctl-sequential-filename.b` | program | compiles |  |  |  |
| `ioctl-unsupported-command.b` | program | compiles |  |  |  |
| `keyin-reads-unedited-terminal-byte-and-restores-mode.b` | program | compiles |  |  |  |
| `keyin-shares-queued-and-piped-input.b` | program | compiles |  |  |  |
| `last-file-status.b` | program | rejects |  |  | unknown subroutine 'PROBE' |
| `lptrhigh-print-destination.b` | program | compiles |  |  |  |
| `matread.b` | program | compiles |  |  |  |
| `matreadu.b` | program | compiles |  |  |  |
| `matwrite.b` | program | compiles |  |  |  |
| `nobuf-errors.b` | program | compiles |  |  |  |
| `nobuf-sequential-file.b` | program | compiles |  |  |  |
| `open-sections.b` | program | compiles |  |  |  |
| `opendev-lock-and-fifo.b` | program | compiles |  |  |  |
| `opendev-missing-branch.b` | program | rejects |  |  | expected THEN or ELSE |
| `opendev-regular-file.b` | program | compiles |  |  |  |
| `openpath.b` | program | rejects |  |  | 'OPENPATH' is a reserved word and cannot be a name |
| `openseq-external-lock-and-fifo.b` | program | compiles |  |  |  |
| `osbread-errors.b` | program | compiles |  |  |  |
| `osbread-offsets.b` | program | rejects |  |  | 'AT' is a reserved word and cannot be a name |
| `osbwrite-errors.b` | program | compiles |  |  |  |
| `osbwrite-offsets.b` | program | rejects |  |  | 'AT' is a reserved word and cannot be a name |
| `osclose-invalid-handle.b` | program | compiles |  |  |  |
| `osdelete-invalid-clause.b` | program | rejects |  |  | expected 'ERROR' |
| `osdelete-missing.b` | program | compiles |  |  |  |
| `osdelete-path-resolution.b` | program | compiles |  |  |  |
| `osopen-access-modes.b` | program | compiles |  |  |  |
| `osread-regular-file.b` | program | compiles |  |  |  |
| `osread-unhandled-error.b` | program | compiles |  |  |  |
| `oswrite-lock-errors.b` | program | compiles |  |  |  |
| `oswrite-regular-files.b` | program | compiles |  |  |  |
| `print-units.b` | program | compiles |  |  |  |
| `putenv.b` | program | compiles |  |  |  |
| `read-lists.b` | program | compiles |  |  |  |
| `read-setting-uses-record-status-and-branch-order.b` | program | compiles |  |  |  |
| `readu-unhandled-fixture-conflict.b` | program | compiles |  |  |  |
| `readu.b` | program | multi | reopen.b |  |  |
| `readv.b` | program | compiles |  |  |  |
| `readvu.b` | program | compiles |  |  |  |
| `recordlocku-reserves-key-and-reports-contention.b` | program | compiles |  |  |  |
| `recordlocku-unhandled-contention-reports-call-site.b` | program | compiles |  |  |  |
| `records.b` | program | compiles |  |  |  |
| `release-on-error-reports-invalid-files-and-preserves-foreign-locks.b` | program | compiles |  |  |  |
| `reopen.b` | subroutine | companion |  |  | expected one main program among the input files |
| `seek.b` | program | compiles |  |  |  |
| `select.b` | program | compiles |  |  |  |
| `seq-create.b` | program | compiles |  |  |  |
| `sequential-file-status.b` | program | compiles |  |  |  |
| `sequential.b` | program | compiles |  |  |  |
| `sselect.b` | program | rejects |  |  | 'STATUS' is a reserved word and cannot be a name |
| `status-empty-descriptor.b` | program | compiles |  |  |  |
| `status-wrong-argument-count.b` | program | rejects |  |  | wrong argument count for 'STATUS' |
| `system14-input-queue.b` | program | compiles |  |  |  |
| `timediff-month-mask.b` | program | compiles |  |  |  |
| `timeout-sequential-file.b` | program | compiles |  |  |  |
| `timeout-terminal-handle.b` | program | compiles |  |  |  |
| `timezone.b` | program | compiles |  |  |  |
| `ttyget-errors.b` | program | compiles |  |  |  |
| `ttyget-missing-from.b` | program | rejects |  |  | expected 'FROM' |
| `ttyget-settings.b` | program | compiles |  |  |  |
| `ttyset-errors.b` | program | compiles |  |  |  |
| `ttyset-invalid-on.b` | program | rejects |  |  | expected 'ON' |
| `ttyset-round-trip.b` | program | compiles |  |  |  |
| `write-error.b` | program | compiles |  |  |  |
| `write-lists.b` | program | compiles |  |  |  |
| `writelist-missing-directory.b` | program | compiles |  |  |  |
| `writeu-unhandled-failure.b` | program | compiles |  |  |  |
| `writeu.b` | program | compiles |  |  |  |
| `writev.b` | program | compiles |  |  |  |

### `tests/io/assign-system-diagnostics` (1)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `assign-system_1.b` | program | compiles |  |  |  |

### `tests/io/block-io-operand-diagnostics` (4)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `invalid_1.b` | program | compiles |  |  |  |
| `invalid_2.b` | program | compiles |  |  |  |
| `invalid_3.b` | program | compiles |  |  |  |
| `invalid_4.b` | program | compiles |  |  |  |

### `tests/io/clearfile` (1)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `clearfile.b` | program | compiles |  |  |  |

### `tests/io/clearselect` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `clearselect-variant-2.b` | program | compiles |  |  |  |
| `clearselect.b` | program | rejects |  |  | select list number must be between 0 and 11 |

### `tests/io/close-by-reference-retires-local-cleanup` (3)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `closer.b` | subroutine | companion |  |  | expected one main program among the input files |
| `main.b` | program | multi | opener.b, closer.b |  |  |
| `opener.b` | subroutine | companion |  |  | expected one main program among the input files |

### `tests/io/cursor-coordinate-diagnostics` (3)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `cursor_1.b` | program | compiles |  |  |  |
| `cursor_2.b` | program | compiles |  |  |  |
| `cursor_3.b` | program | compiles |  |  |  |

### `tests/io/input-length-diagnostics` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `input_1.b` | program | compiles |  |  |  |
| `input_2.b` | program | compiles |  |  |  |

### `tests/io/inputclear-discards-only-terminal-typeahead` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `input_1.b` | program | compiles |  |  |  |
| `input_2.b` | program | compiles |  |  |  |

### `tests/io/keyin-function-diagnostics` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `keyin_1.b` | program | rejects |  |  | wrong argument count for 'KEYIN' |
| `keyin_2.b` | program | rejects |  |  | wrong argument count for 'IN' |

### `tests/io/matread` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `matread-variant-2.b` | program | compiles |  |  |  |
| `matread.b` | program | rejects |  |  | expected a dimensioned array 'A' |

### `tests/io/matwrite` (1)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `matwrite.b` | program | compiles |  |  |  |

### `tests/io/read-setting-requires-destination-and-conditional-arm` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `read-setting_1.b` | program | rejects |  |  | expected a name |
| `read-setting_2.b` | program | rejects |  |  | expected THEN or ELSE |

### `tests/io/readt-invalid-channel` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `readt_1.b` | program | compiles |  |  |  |
| `readt_2.b` | program | compiles |  |  |  |

### `tests/io/readv` (1)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `readv.b` | program | compiles |  |  |  |

### `tests/io/readvu-diagnostics` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `readvu_1.b` | program | compiles |  |  |  |
| `readvu_2.b` | program | compiles |  |  |  |

### `tests/io/report-diagnostics` (6)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `report_1.b` | program | compiles |  |  |  |
| `report_2.b` | program | compiles |  |  |  |
| `report_3.b` | program | compiles |  |  |  |
| `report_4.b` | program | compiles |  |  |  |
| `report_5.b` | program | compiles |  |  |  |
| `report_6.b` | program | compiles |  |  |  |

### `tests/io/rewind-invalid-channel` (4)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `rewind_1.b` | program | compiles |  |  |  |
| `rewind_2.b` | program | compiles |  |  |  |
| `rewind_3.b` | program | compiles |  |  |  |
| `rewind_4.b` | program | compiles |  |  |  |

### `tests/io/seek-empty-operands` (3)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `invalid_1.b` | program | compiles |  |  |  |
| `invalid_2.b` | program | compiles |  |  |  |
| `invalid_3.b` | program | compiles |  |  |  |

### `tests/io/sselect-diagnostics` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `sselect-variant-2.b` | program | compiles |  |  |  |
| `sselect.b` | program | compiles |  |  |  |

### `tests/io/timed-input-diagnostics` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `input-variant-2.b` | program | compiles |  |  |  |
| `input.b` | program | rejects |  |  | expected THEN or ELSE |

### `tests/io/timeout-diagnostics` (6)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `timeout_1.b` | program | compiles |  |  |  |
| `timeout_2.b` | program | compiles |  |  |  |
| `timeout_3.b` | program | compiles |  |  |  |
| `timeout_4.b` | program | compiles |  |  |  |
| `timeout_5.b` | program | compiles |  |  |  |
| `timeout_6.b` | program | compiles |  |  |  |

### `tests/io/weof-invalid-channel` (3)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `weof_1.b` | program | compiles |  |  |  |
| `weof_2.b` | program | compiles |  |  |  |
| `weof_3.b` | program | compiles |  |  |  |

### `tests/io/write-on-error-diagnostics` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `write-variant-2.b` | program | compiles |  |  |  |
| `write.b` | program | rejects |  |  | expected 'ERROR' |

### `tests/io/writet-diagnostics` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `writet_1.b` | program | compiles |  |  |  |
| `writet_2.b` | program | compiles |  |  |  |

### `tests/io/writev-field-number-diagnostics` (4)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `writev_1.b` | program | compiles |  |  |  |
| `writev_2.b` | program | compiles |  |  |  |
| `writev_3.b` | program | compiles |  |  |  |
| `writev_4.b` | program | compiles |  |  |  |

### `tests/programs` (100)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `abss-diagnostics.b` | program | compiles |  |  |  |
| `account-defaults-to-posix-user-name.b` | program | compiles |  |  |  |
| `account-path-uses-working-directory.b` | program | compiles |  |  |  |
| `banner.b` | program | compiles |  |  |  |
| `callj-missing-backend.b` | program | rejects |  |  | 'CALLJ' is a reserved word and cannot be a name |
| `callj-missing-setting.b` | program | rejects |  |  | expected 'SETTING' |
| `capture-from-pipe.b` | program | compiles |  |  |  |
| `capturing.b` | program | compiles |  |  |  |
| `clear-unassigned-local.b` | program | compiles |  |  |  |
| `compare-invalid-justification.b` | program | compiles |  |  |  |
| `compound-division-by-zero.b` | program | compiles |  |  |  |
| `concat-missing-left.b` | program | rejects |  |  | expected a variable, integer, string or parenthesized expression |
| `conditional-missing-else.b` | program | rejects |  |  | expected 'ELSE' |
| `continue-outside-loop.b` | program | compiles |  |  |  |
| `date-and-time.b` | program | compiles |  |  |  |
| `debug-missing-backend.b` | program | rejects |  |  | 'DEBUG' is a reserved word and cannot be a name |
| `deferred-compound-assignment.b` | program | compiles |  |  |  |
| `deferred-convert-target.b` | program | compiles |  |  |  |
| `deferred-reads-still-reject-unknown-functions.b` | program | rejects |  |  | unknown variable or unsupported function 'Missing' |
| `deferred-scalar-read-warns-and-fails-only-when-reached.b` | program | compiles |  |  |  |
| `division-by-zero.b` | program | compiles |  |  |  |
| `divs-substitutes-zero-for-zero-divisors.b` | program | compiles |  |  |  |
| `divs.b` | program | compiles |  |  |  |
| `duplicate-package.b` | program | compiles |  |  |  |
| `eqs-reuse-array.b` | program | compiles |  |  |  |
| `exec-rejects-duplicate-returning-clause.b` | program | rejects |  |  | duplicate RETURNING clause |
| `executable-math-and-exit.b` | program | compiles |  |  |  |
| `execute-large-stdout-and-stderr.b` | program | compiles |  |  |  |
| `execute.b` | program | rejects |  |  | 'EXECUTE' is a reserved word and cannot be a name |
| `expression-reads-after-conditional-assignment-are-checked-at-runtime.b` | program | compiles |  |  |  |
| `factorial.b` | program | compiles |  |  |  |
| `fibonacci.b` | program | compiles |  |  |  |
| `fizzbuzz.b` | program | compiles |  |  |  |
| `formlist-invalid-number.b` | program | compiles |  |  |  |
| `gosub-loop-control.b` | program | compiles |  |  |  |
| `hanoi.b` | program | compiles |  |  |  |
| `hello.b` | program | compiles |  |  |  |
| `iconvs-empty-mask.b` | program | compiles |  |  |  |
| `implicit-format-reports-uninitialized-mask-at-read.b` | program | compiles |  |  |  |
| `indexed-jump-range.b` | program | compiles |  |  |  |
| `indices-requires-variable.b` | program | rejects |  |  | expected a name |
| `infix-division-reuse.b` | program | compiles |  |  |  |
| `infix-reuse-requires-scalar.b` | program | compiles |  |  |  |
| `invalid-port-number-reports-call-site.b` | program | compiles |  |  |  |
| `itype-missing-backend.b` | program | compiles |  |  |  |
| `jbasecoredump-missing-backend.b` | program | compiles |  |  |  |
| `jump-discards-step-when-reentering-a-completed-for.b` | program | compiles |  |  |  |
| `les-reuse-array.b` | program | compiles |  |  |  |
| `life.b` | program | compiles |  |  |  |
| `locate-duplicate-start.b` | program | compiles |  |  |  |
| `locate-zero-subvalue.b` | program | compiles |  |  |  |
| `loop-scalar-read.b` | program | compiles |  |  |  |
| `matbuild-missing-array.b` | program | rejects |  |  | expected a dimensioned array 'Missing' |
| `matparse-missing-array.b` | program | rejects |  |  | expected a dimensioned array 'Missing' |
| `maze.b` | program | compiles |  |  |  |
| `mismatched-next.b` | program | compiles |  |  |  |
| `msleep.b` | program | compiles |  |  |  |
| `neg-substitutes-zero.b` | program | compiles |  |  |  |
| `negs-warns-for-nonnumeric-elements.b` | program | compiles |  |  |  |
| `next-after-jump-requires-assigned-counter.b` | program | compiles |  |  |  |
| `oconvs-empty-mask.b` | program | compiles |  |  |  |
| `pid-uses-native-process-id-with-port-override.b` | program | compiles |  |  |  |
| `polish-calc.b` | program | compiles |  |  |  |
| `port-number-defaults-to-process-id.b` | program | compiles |  |  |  |
| `quine.b` | program | compiles |  |  |  |
| `quine2.b` | program | compiles |  |  |  |
| `randomize-wrong-argument-count.b` | program | rejects |  |  | expected ')' |
| `return-to-bypasses-for-header-with-explicit-step.b` | program | compiles |  |  |  |
| `return-to-without-caller.b` | program | compiles |  |  |  |
| `rule110.b` | program | compiles |  |  |  |
| `scalar-reads-after-case-are-checked-at-runtime.b` | program | compiles |  |  |  |
| `scalar-reads-after-for-are-checked-at-runtime.b` | program | compiles |  |  |  |
| `seq-reads-block-bytes.b` | program | compiles |  |  |  |
| `seq-wrong-argument-count.b` | program | rejects |  |  | wrong argument count for 'SEQ' |
| `sieve.b` | program | compiles |  |  |  |
| `sleep.b` | program | compiles |  |  |  |
| `snake.b` | program | compiles |  |  |  |
| `spaced-concatenating-assignment-requires-initial-value.b` | program | compiles |  |  |  |
| `splice-reuse-array.b` | program | compiles |  |  |  |
| `stop-missing-message-argument.b` | program | rejects |  |  | expected a variable, integer, string or parenthesized expression |
| `stray-end-after-final-end.b` | program | compiles |  |  |  |
| `substring-nonnumeric-index.b` | program | compiles |  |  |  |
| `suffix-nonnumeric-length.b` | program | compiles |  |  |  |
| `sum-overflow.b` | program | compiles |  |  |  |
| `terminal-type-aliases-follow-term.b` | program | compiles |  |  |  |
| `text-after-final-end.b` | program | rejects |  |  | unexpected text after final END |
| `timedate-midnight.b` | program | compiles |  |  |  |
| `timestamp-clock.b` | program | compiles |  |  |  |
| `transaction-dialect.b` | program | compiles |  |  |  |
| `transaction-start-missing-arm.b` | program | rejects |  |  | expected THEN or ELSE |
| `transtart-missing-arm.b` | program | rejects |  |  | expected THEN or ELSE |
| `tty-name-with-terminal-and-redirected-input.b` | program | compiles |  |  |  |
| `unique-key.b` | program | compiles |  |  |  |
| `user-root-limit-counts-bytes.b` | program | compiles |  |  |  |
| `userstats-delete-and-clearfile-counters.b` | program | compiles |  |  |  |
| `userstats-execute-and-input-counters.b` | program | compiles |  |  |  |
| `userstats-open-and-read-counters.b` | program | compiles |  |  |  |
| `userstats-reports-invalid-port-at-reference.b` | program | compiles |  |  |  |
| `utf8-and-latin1-round-trip-all-nonzero-bytes.b` | program | compiles |  |  |  |
| `who-defaults-to-posix-user-name.b` | program | compiles |  |  |  |

### `tests/programs/abs-diagnostics` (1)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `abs-variant-2.b` | program | rejects |  |  | wrong argument count for 'ABS' |

### `tests/programs/account-aliases-use-startup-account-name` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `main.b` | program | multi | show.account.b |  |  |
| `show.account.b` | subroutine | companion |  |  | expected one main program among the input files |

### `tests/programs/adds-diagnostics` (3)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `adds_1.b` | program | compiles |  |  |  |
| `adds_2.b` | program | compiles |  |  |  |
| `adds_3.b` | program | compiles |  |  |  |

### `tests/programs/array-diagnostics` (13)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `del-nonnumeric-index.b` | program | compiles |  |  |  |
| `del_1.b` | program | compiles |  |  |  |
| `del_2.b` | program | rejects |  |  | expected dynamic-array indices after DEL target |
| `del_3.b` | program | rejects |  |  | expected one to three dynamic-array indices |
| `delete-nonnumeric-index.b` | program | compiles |  |  |  |
| `extract-nonnumeric-index.b` | program | compiles |  |  |  |
| `ins-nonnumeric-index.b` | program | compiles |  |  |  |
| `ins_1.b` | program | rejects |  |  | expected 'BEFORE' |
| `ins_2.b` | program | rejects |  |  | expected dynamic-array indices after INS target |
| `ins_3.b` | program | rejects |  |  | expected one to three dynamic-array indices |
| `insert-nonnumeric-index.b` | program | compiles |  |  |  |
| `insert_1.b` | program | rejects |  |  | expected ';' |
| `insert_2.b` | program | rejects |  |  | expected ')' |

### `tests/programs/ascii-and-ebcdic-argument-counts` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `invalid_1.b` | program | rejects |  |  | wrong argument count for 'ASCII' |
| `invalid_2.b` | program | rejects |  |  | wrong argument count for 'EBCDIC' |

### `tests/programs/assignment-predicates-on-arguments` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `caller.b` | program | multi | init.b |  |  |
| `init.b` | subroutine | companion |  |  | expected one main program among the input files |

### `tests/programs/assignment-probe-does-not-initialize` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `probe_1.b` | program | compiles |  |  |  |
| `probe_3.b` | program | compiles |  |  |  |

### `tests/programs/bitxor-diagnostics` (3)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `bitxor-variant-2.b` | program | rejects |  |  | wrong argument count for 'BITXOR' |
| `bitxor_1.b` | program | compiles |  |  |  |
| `bitxor_2.b` | program | compiles |  |  |  |

### `tests/programs/calendar-conversions-require-a-backend-when-reached` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `dategregoriantolocale.b` | program | compiles |  |  |  |
| `datelocaletogregorian.b` | program | compiles |  |  |  |

### `tests/programs/case-assignment-diagnostics-exclude-unreachable-and-sibling-arms` (3)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `case_1.b` | program | compiles |  |  |  |
| `case_2.b` | program | compiles |  |  |  |
| `case_3.b` | program | compiles |  |  |  |

### `tests/programs/catalogue-diagnostics` (7)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `asin-domain.b` | program | compiles |  |  |  |
| `bitcheck-zero.b` | program | compiles |  |  |  |
| `bitset-range.b` | program | compiles |  |  |  |
| `changetimestamp-fraction.b` | program | compiles |  |  |  |
| `chars-range.b` | program | compiles |  |  |  |
| `fadd-null.b` | program | compiles |  |  |  |
| `fdiv-zero.b` | program | compiles |  |  |  |

### `tests/programs/change-diagnostics` (3)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `change-variant-2.b` | program | compiles |  |  |  |
| `change_1.b` | program | compiles |  |  |  |
| `change_2.b` | program | rejects |  |  | wrong argument count for 'CHANGE' |

### `tests/programs/char-byte-range-diagnostics` (1)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `char_3.b` | program | compiles |  |  |  |

### `tests/programs/checksum-argument-diagnostics` (3)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `checksum-variant-2.b` | program | compiles |  |  |  |
| `checksum_1.b` | program | rejects |  |  | wrong argument count for 'CHECKSUM' |
| `checksum_2.b` | program | rejects |  |  | wrong argument count for 'CHECKSUM' |

### `tests/programs/cipher-diagnostics` (4)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `crypt_1.b` | program | rejects |  |  | wrong argument count for 'ENCRYPT' |
| `crypt_2.b` | program | rejects |  |  | wrong argument count for 'DECRYPT' |
| `decrypt-5.b` | program | compiles |  |  |  |
| `encrypt-5.b` | program | compiles |  |  |  |

### `tests/programs/col-positions-require-no-arguments` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `field-positions_1.b` | program | rejects |  |  | wrong argument count for 'COL1' |
| `field-positions_2.b` | program | rejects |  |  | wrong argument count for 'COL2' |

### `tests/programs/comparison-signs-keep-reference-spacing-rules` (3)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `compare_1.b` | program | rejects |  |  | expected a variable, integer, string or parenthesized expression |
| `compare_2.b` | program | rejects |  |  | expected a variable, integer, string or parenthesized expression |
| `compare_3.b` | program | rejects |  |  | expected a variable, integer, string or parenthesized expression |

### `tests/programs/compound-assignment-checks-conditionally-assigned-target` (3)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `compound_1.b` | program | compiles |  |  |  |
| `compound_2.b` | program | compiles |  |  |  |
| `compound_3.b` | program | compiles |  |  |  |

### `tests/programs/counts-requires-two-arguments` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `counts_1.b` | program | rejects |  |  | wrong argument count for 'COUNTS' |
| `counts_2.b` | program | rejects |  |  | wrong argument count for 'COUNTS' |

### `tests/programs/default-source-encoding-reports-invalid-utf8-in-an-include` (1)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `main.b` | program | rejects |  | I_SHARED | invalid UTF-8 at byte 0x96 |

### `tests/programs/defc-declarations-and-runtime-diagnostics` (4)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `foreign_1.b` | program | compiles |  | native.h |  |
| `foreign_2.b` | program | compiles |  | native.h |  |
| `foreign_3.b` | program | compiles |  | native.h |  |
| `foreign_4.b` | program | compiles |  | native.h |  |

### `tests/programs/defc-rejects-invalid-types-and-argument-counts` (3)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `foreign_1.b` | program | rejects |  |  | expected a DEFC argument type |
| `foreign_2.b` | program | rejects |  |  | too few arguments for DEFC 'Native' |
| `foreign_3.b` | program | rejects |  |  | too many arguments for DEFC 'Native' |

### `tests/programs/delimited-bracket-assignment-diagnostics` (3)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `fields_1.b` | program | compiles |  |  |  |
| `fields_3.b` | program | compiles |  |  |  |
| `fields_4.b` | program | compiles |  |  |  |

### `tests/programs/diagnostics-preserve-existing-output` (100)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `invalid_1.b` | program | rejects |  |  | unterminated IF |
| `invalid_10.b` | program | rejects |  |  | expected THEN or ELSE |
| `invalid_100.b` | program | rejects |  |  | unexpected 'ON' |
| `invalid_101.b` | program | rejects |  |  | wrong argument count for 'DATE' |
| `invalid_102.b` | program | rejects |  |  | wrong argument count for 'TIME' |
| `invalid_103.b` | program | rejects |  |  | wrong argument count for 'TIMEDATE' |
| `invalid_104.b` | program | rejects |  |  | unexpected '=' |
| `invalid_105.b` | program | rejects |  |  | unterminated LOOP |
| `invalid_106.b` | program | compiles |  |  |  |
| `invalid_11.b` | program | rejects |  |  | expected a variable, integer, string or parenthesized expression |
| `invalid_12.b` | program | rejects |  |  | expected THEN or ELSE |
| `invalid_13.b` | program | rejects |  |  | expected THEN or ELSE |
| `invalid_14.b` | program | rejects |  |  | expected THEN or ELSE |
| `invalid_15.b` | program | rejects |  |  | expected THEN or ELSE |
| `invalid_16.b` | program | rejects |  |  | unexpected '1' |
| `invalid_17.b` | program | compiles |  |  |  |
| `invalid_18.b` | program | rejects |  |  | unexpected 'ELSE' |
| `invalid_2.b` | program | rejects |  |  | expected CASE clause |
| `invalid_20.b` | program | rejects |  |  | expected a program name |
| `invalid_21.b` | function | subroutine |  |  | RETURN TO is not allowed in a FUNCTION |
| `invalid_22.b` | program | rejects |  |  | unexpected 'two' |
| `invalid_23.b` | program | rejects |  |  | unsupported statement 'N' |
| `invalid_24.b` | program | rejects |  |  | unsupported statement 'N' |
| `invalid_25.b` | program | rejects |  |  | 'GO' is a reserved word and cannot be a name |
| `invalid_26.b` | program | compiles |  |  |  |
| `invalid_27.b` | program | rejects |  |  | expected a variable, integer, string or parenthesized expression |
| `invalid_28.b` | program | rejects |  |  | unknown variable or unsupported function 'UNKNOWN.FUNCTION' |
| `invalid_3.b` | program | rejects |  |  | expected 'CASE' |
| `invalid_30.b` | program | rejects |  |  | expected '=' |
| `invalid_31.b` | program | rejects |  |  | expected '=' |
| `invalid_32.b` | program | rejects |  |  | expected 'ID' |
| `invalid_33.b` | program | rejects |  |  | expected @ID, @RECORD or @FILENAME as a record read destination |
| `invalid_34.b` | program | rejects |  |  | wrong argument count for 'RND' |
| `invalid_35.b` | program | rejects |  |  | wrong argument count for 'DROUND' |
| `invalid_36.b` | program | rejects |  |  | wrong argument count for 'ADDS' |
| `invalid_37.b` | program | rejects |  |  | wrong argument count for 'SUBS' |
| `invalid_38.b` | program | rejects |  |  | wrong argument count for 'MULS' |
| `invalid_4.b` | program | rejects |  |  | expected CASE clause |
| `invalid_41.b` | program | rejects |  |  | wrong argument count for 'SDIV' |
| `invalid_42.b` | program | rejects |  |  | wrong argument count for 'SDIV' |
| `invalid_43.b` | program | rejects |  |  | wrong argument count for 'DIVS' |
| `invalid_44.b` | program | rejects |  |  | wrong argument count for 'CATS' |
| `invalid_45.b` | program | rejects |  |  | wrong argument count for 'COMPARE' |
| `invalid_46.b` | program | rejects |  |  | wrong argument count for 'NES' |
| `invalid_47.b` | program | rejects |  |  | wrong argument count for 'EQS' |
| `invalid_48.b` | program | rejects |  |  | wrong argument count for 'NUM' |
| `invalid_49.b` | program | rejects |  |  | wrong argument count for 'NUM' |
| `invalid_50.b` | program | rejects |  |  | wrong argument count for 'ICONV' |
| `invalid_51.b` | program | rejects |  |  | wrong argument count for 'FIELDS' |
| `invalid_52.b` | program | rejects |  |  | wrong argument count for 'GROUP' |
| `invalid_53.b` | program | rejects |  |  | wrong argument count for 'GROUP' |
| `invalid_54.b` | program | rejects |  |  | wrong argument count for 'STR' |
| `invalid_55.b` | program | rejects |  |  | wrong argument count for 'BYTELEN' |
| `invalid_56.b` | program | rejects |  |  | wrong argument count for 'UTF8' |
| `invalid_57.b` | program | rejects |  |  | wrong argument count for 'LATIN1' |
| `invalid_58.b` | program | rejects |  |  | wrong argument count for 'LENDP' |
| `invalid_59.b` | program | rejects |  |  | wrong argument count for 'LENDP' |
| `invalid_60.b` | program | rejects |  |  | wrong argument count for 'ITYPE' |
| `invalid_61.b` | program | rejects |  |  | wrong argument count for 'ITYPE' |
| `invalid_62.b` | program | rejects |  |  | expected ';' |
| `invalid_63.b` | program | rejects |  |  | wrong argument count for 'DQUOTE' |
| `invalid_64.b` | program | rejects |  |  | wrong argument count for 'SQUOTE' |
| `invalid_65.b` | program | rejects |  |  | wrong argument count for 'LN' |
| `invalid_66.b` | program | rejects |  |  | wrong argument count for 'EXP' |
| `invalid_67.b` | program | rejects |  |  | wrong argument count for 'SQRT' |
| `invalid_68.b` | program | rejects |  |  | wrong argument count for 'PWR' |
| `invalid_69.b` | program | rejects |  |  | wrong argument count for 'SUMMATION' |
| `invalid_7.b` | program | rejects |  |  | unfinished comma continuation |
| `invalid_70.b` | program | rejects |  |  | wrong argument count for 'TRIMS' |
| `invalid_71.b` | program | rejects |  |  | wrong argument count for 'TRIMBS' |
| `invalid_72.b` | program | rejects |  |  | wrong argument count for 'TRIMFS' |
| `invalid_73.b` | program | rejects |  |  | wrong argument count for 'REM' |
| `invalid_74.b` | program | rejects |  |  | wrong argument count for 'MOD' |
| `invalid_75.b` | program | rejects |  |  | wrong argument count for 'LEFT' |
| `invalid_76.b` | program | rejects |  |  | wrong argument count for 'RIGHT' |
| `invalid_77.b` | program | rejects |  |  | wrong argument count for 'DELETE' |
| `invalid_78.b` | program | rejects |  |  | wrong argument count for 'DELETE' |
| `invalid_79.b` | program | rejects |  |  | wrong argument count for 'EXTRACT' |
| `invalid_8.b` | program | rejects |  |  | expected call argument |
| `invalid_80.b` | program | rejects |  |  | wrong argument count for 'EXTRACT' |
| `invalid_81.b` | program | rejects |  |  | wrong argument count for 'MINIMUM' |
| `invalid_82.b` | program | rejects |  |  | wrong argument count for 'MAXIMUM' |
| `invalid_83.b` | program | rejects |  |  | wrong argument count for 'SUBSTRINGS' |
| `invalid_84.b` | program | rejects |  |  | wrong argument count for 'SPLICE' |
| `invalid_85.b` | program | rejects |  |  | wrong argument count for 'TRIMF' |
| `invalid_86.b` | program | rejects |  |  | wrong argument count for 'TRIMB' |
| `invalid_87.b` | program | rejects |  |  | wrong argument count for 'ALPHA' |
| `invalid_88.b` | program | rejects |  |  | wrong argument count for 'ALPHA' |
| `invalid_89.b` | program | rejects |  |  | wrong argument count for 'ISALPHA' |
| `invalid_9.b` | program | rejects |  |  | expected ')' |
| `invalid_90.b` | program | rejects |  |  | wrong argument count for 'ISDIGIT' |
| `invalid_91.b` | program | rejects |  |  | wrong argument count for 'NEG' |
| `invalid_92.b` | program | rejects |  |  | wrong argument count for 'NEG' |
| `invalid_93.b` | program | rejects |  |  | wrong argument count for 'UPCASE' |
| `invalid_94.b` | program | rejects |  |  | wrong argument count for 'LOWCASE' |
| `invalid_95.b` | program | rejects |  |  | expected a name |
| `invalid_96.b` | program | rejects |  |  | wrong argument count for 'PUTENV' |
| `invalid_97.b` | program | rejects |  |  | expected closing '>' for dynamic-array assignment |
| `invalid_98.b` | program | rejects |  |  | expected one to three dynamic-array indices |
| `invalid_99.b` | program | rejects |  |  | expected a name |

### `tests/programs/div-requires-nonzero-numeric-operands` (3)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `div_1.b` | program | compiles |  |  |  |
| `div_2.b` | program | compiles |  |  |  |
| `div_3.b` | program | compiles |  |  |  |

### `tests/programs/divs-diagnostics` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `divs_1.b` | program | compiles |  |  |  |
| `divs_2.b` | program | compiles |  |  |  |

### `tests/programs/dround-diagnostics` (4)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `dround_1.b` | program | compiles |  |  |  |
| `dround_2.b` | program | compiles |  |  |  |
| `dround_3.b` | program | compiles |  |  |  |
| `dround_4.b` | program | compiles |  |  |  |

### `tests/programs/ereplace-diagnostics` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `ereplace-variant-2.b` | program | compiles |  |  |  |
| `ereplace.b` | program | rejects |  |  | wrong argument count for 'EREPLACE' |

### `tests/programs/execute-child-program` (3)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `child.b` | program | compiles |  |  |  |
| `main.b` | program | rejects |  |  | unknown subroutine 'RUN.CHILD' |
| `sub.b` | subroutine | subroutine |  |  | expected one main program among the input files |

### `tests/programs/execute-command-diagnostics` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `command_1.b` | program | compiles |  |  |  |
| `command_2.b` | program | compiles |  |  |  |

### `tests/programs/execute-result-diagnostics` (4)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `execute-variant-2.b` | program | compiles |  |  |  |
| `execute_1.b` | program | rejects |  |  | duplicate RETURNING clause |
| `execute_2.b` | program | rejects |  |  | duplicate CAPTURING clause |
| `execute_3.b` | program | rejects |  |  | duplicate RTNLIST clause |

### `tests/programs/execute-rtnlist-forms` (6)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `select_1.b` | program | rejects |  |  | 'RTNLIST' is a reserved word and cannot be a name |
| `select_2.b` | program | rejects |  |  | 'RTNLIST' is a reserved word and cannot be a name |
| `select_3.b` | program | rejects |  |  | 'RTNLIST' is a reserved word and cannot be a name |
| `select_4.b` | program | rejects |  |  | 'RTNLIST' is a reserved word and cannot be a name |
| `select_5.b` | program | rejects |  |  | 'RTNLIST' is a reserved word and cannot be a name |
| `select_6.b` | program | rejects |  |  | 'RTNLIST' is a reserved word and cannot be a name |

### `tests/programs/exp-diagnostics` (3)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `exp_1.b` | program | compiles |  |  |  |
| `exp_2.b` | program | compiles |  |  |  |
| `exp_3.b` | program | compiles |  |  |  |

### `tests/programs/find-diagnostics` (5)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `find-variant-2_1.b` | program | compiles |  |  |  |
| `find-variant-2_2.b` | program | compiles |  |  |  |
| `find_1.b` | program | rejects |  |  | FIND accepts at most three SETTING variables |
| `find_2.b` | program | rejects |  |  | FINDSTR accepts at most three SETTING variables |
| `find_3.b` | program | rejects |  |  | expected THEN or ELSE |

### `tests/programs/fmt-diagnostics` (6)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `fmt_1.b` | program | compiles |  |  |  |
| `fmt_2.b` | program | compiles |  |  |  |
| `fmt_3.b` | program | compiles |  |  |  |
| `fmt_4.b` | program | compiles |  |  |  |
| `fmt_5.b` | program | compiles |  |  |  |
| `fmt_6.b` | program | compiles |  |  |  |

### `tests/programs/fmts-invalid-mask` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `fmts_1.b` | program | compiles |  |  |  |
| `fmts_2.b` | program | compiles |  |  |  |

### `tests/programs/fold-invalid-width` (3)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `fold_1.b` | program | compiles |  |  |  |
| `fold_2.b` | program | compiles |  |  |  |
| `fold_3.b` | program | compiles |  |  |  |

### `tests/programs/for-reads-check-values-from-earlier-iterations` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `iteration_1.b` | program | compiles |  |  |  |
| `iteration_2.b` | program | compiles |  |  |  |

### `tests/programs/for-reads-without-an-initializer-are-compile-errors` (3)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `iteration_1.b` | program | compiles |  |  |  |
| `iteration_2.b` | program | compiles |  |  |  |
| `iteration_3.b` | program | compiles |  |  |  |

### `tests/programs/hexadecimal-conversion-diagnostics` (4)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `hex-variant-2_1.b` | program | rejects |  |  | wrong argument count for 'DTX' |
| `hex-variant-2_2.b` | program | rejects |  |  | wrong argument count for 'XTD' |
| `hex_1.b` | program | compiles |  |  |  |
| `hex_2.b` | program | compiles |  |  |  |

### `tests/programs/iconv-diagnostics` (13)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `date_1.b` | program | compiles |  |  |  |
| `date_10.b` | program | compiles |  |  |  |
| `date_11.b` | program | compiles |  |  |  |
| `date_12.b` | program | compiles |  |  |  |
| `date_13.b` | program | compiles |  |  |  |
| `date_2.b` | program | compiles |  |  |  |
| `date_3.b` | program | compiles |  |  |  |
| `date_4.b` | program | compiles |  |  |  |
| `date_5.b` | program | compiles |  |  |  |
| `date_6.b` | program | compiles |  |  |  |
| `date_7.b` | program | compiles |  |  |  |
| `date_8.b` | program | compiles |  |  |  |
| `date_9.b` | program | compiles |  |  |  |

### `tests/programs/increment-and-decrement-diagnostics` (5)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `step-variant-2.b` | program | compiles |  |  |  |
| `step_1.b` | program | compiles |  |  |  |
| `step_2.b` | program | compiles |  |  |  |
| `step_3.b` | program | rejects |  |  | expected a name |
| `step_4.b` | program | rejects |  |  | increment and decrement require a variable or matrix element |

### `tests/programs/increment-and-decrement-expression-values` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `show-steps.b` | subroutine | subroutine |  |  | expected one main program among the input files |
| `step.b` | program | rejects |  |  | unknown subroutine 'SHOW.STEPS' |

### `tests/programs/index-diagnostics` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `index-variant-2.b` | program | compiles |  |  |  |
| `index.b` | program | rejects |  |  | wrong argument count for 'INDEX' |

### `tests/programs/indexed-jump-selector` (4)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `dispatch-variant-2_1.b` | program | compiles |  |  |  |
| `dispatch-variant-2_2.b` | program | compiles |  |  |  |
| `dispatch.b` | program | multi | pick.b |  |  |
| `pick.b` | function | companion |  |  | expected one main program among the input files |

### `tests/programs/indices-requires-backend-only-when-a-query-is-reached` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `indices_1.b` | program | compiles |  |  |  |
| `indices_2.b` | program | compiles |  |  |  |

### `tests/programs/infix-reuse-division-reports-invalid-operands` (3)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `reuse_1.b` | program | compiles |  |  |  |
| `reuse_2.b` | program | compiles |  |  |  |
| `reuse_3.b` | program | compiles |  |  |  |

### `tests/programs/insert-locations` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `main-variant-2.b` | program | rejects |  | I_BROKEN | include file 'I_BROKEN' not found |
| `main.b` | program | rejects |  | I_BROKEN | include file 'I_BROKEN' not found |

### `tests/programs/integer-limits` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `numbers_1.b` | program | compiles |  |  |  |
| `numbers_2.b` | program | compiles |  |  |  |

### `tests/programs/invalid-precision` (4)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `bad_1.b` | program | compiles |  |  |  |
| `bad_2.b` | program | compiles |  |  |  |
| `bad_3.b` | program | compiles |  |  |  |
| `bad_4.b` | program | compiles |  |  |  |

### `tests/programs/jbasecoredump-requires-an-application-snapshot-backend` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `snapshot_1.b` | program | rejects |  |  | wrong argument count for 'JBASECOREDUMP' |
| `snapshot_2.b` | program | rejects |  |  | wrong argument count for 'JBASECOREDUMP' |

### `tests/programs/latin1-rejects-malformed-and-unrepresentable-utf8` (5)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `encoding_1.b` | program | compiles |  |  |  |
| `encoding_2.b` | program | compiles |  |  |  |
| `encoding_3.b` | program | compiles |  |  |  |
| `encoding_4.b` | program | compiles |  |  |  |
| `encoding_5.b` | program | compiles |  |  |  |

### `tests/programs/left-right-require-numeric-length` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `length_1.b` | program | compiles |  |  |  |
| `length_2.b` | program | compiles |  |  |  |

### `tests/programs/lit-equate-diagnostic-points-inside-definition` (1)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `main.b` | program | compiles |  | I_INVALID |  |

### `tests/programs/lit-equates-expand-quoted-source` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `main.b` | program | rejects |  | I_LITERALS | unknown subroutine 'SHOW' |
| `show.b` | subroutine | subroutine |  |  | expected one main program among the input files |

### `tests/programs/ln-diagnostics` (5)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `ln_1.b` | program | compiles |  |  |  |
| `ln_2.b` | program | compiles |  |  |  |
| `ln_3.b` | program | compiles |  |  |  |
| `ln_4.b` | program | compiles |  |  |  |
| `ln_5.b` | program | compiles |  |  |  |

### `tests/programs/locate-diagnostics` (3)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `main_1.b` | program | compiles |  |  |  |
| `main_2.b` | program | compiles |  |  |  |
| `main_3.b` | program | compiles |  |  |  |

### `tests/programs/loop-exit-control-flow-diagnostics` (4)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `exit-variant-2_1.b` | program | compiles |  |  |  |
| `exit-variant-2_2.b` | program | compiles |  |  |  |
| `exit_1.b` | program | compiles |  |  |  |
| `exit_2.b` | program | compiles |  |  |  |

### `tests/programs/map-coloring` (1)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `map-coloring.b` | program | compiles |  |  |  |

### `tests/programs/matchfield-invalid-field` (3)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `matchfield_1.b` | program | compiles |  |  |  |
| `matchfield_2.b` | program | compiles |  |  |  |
| `matchfield_3.b` | program | compiles |  |  |  |

### `tests/programs/mod-requires-numeric-operands` (3)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `mod_1.b` | program | compiles |  |  |  |
| `mod_2.b` | program | compiles |  |  |  |
| `mod_3.b` | program | compiles |  |  |  |

### `tests/programs/muls-diagnostics` (3)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `muls_1.b` | program | compiles |  |  |  |
| `muls_2.b` | program | compiles |  |  |  |
| `muls_3.b` | program | compiles |  |  |  |

### `tests/programs/oconv-diagnostics` (7)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `date_1.b` | program | compiles |  |  |  |
| `date_2.b` | program | compiles |  |  |  |
| `date_3.b` | program | compiles |  |  |  |
| `date_4.b` | program | compiles |  |  |  |
| `date_5.b` | program | compiles |  |  |  |
| `date_6.b` | program | compiles |  |  |  |
| `date_7.b` | program | compiles |  |  |  |

### `tests/programs/period-label-diagnostics` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `period_1.b` | program | rejects |  |  | duplicate label |
| `period_2.b` | program | rejects |  |  | expected an assignment, CRT or IF |

### `tests/programs/port-number-aliases-use-startup-environment` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `main.b` | program | multi-rejects | show.port.b |  | unknown @ system constant '@USER_NO' |
| `show.port.b` | subroutine | companion |  |  | unknown @ system constant '@USER_NO' |

### `tests/programs/power-domain-and-diagnostics` (3)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `power_2.b` | program | compiles |  |  |  |
| `power_3.b` | program | compiles |  |  |  |
| `power_4.b` | program | compiles |  |  |  |

### `tests/programs/preprocessor-conditional-diagnostics` (1)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `main.b` | program | rejects |  | I_BAD | include file 'I_BAD' not found |

### `tests/programs/preprocessor-conditionals-and-include-guards` (1)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `guarded.b` | program | compiles |  | I_GUARDED, MissingFile |  |

### `tests/programs/readxml-requires-a-backend-when-reached` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `readxml.b` | program | compiles |  |  |  |
| `readxmlu.b` | program | compiles |  |  |  |

### `tests/programs/remove-checks-conditionally-assigned-source` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `expression-first.b` | program | compiles |  |  |  |
| `statement-first.b` | program | compiles |  |  |  |

### `tests/programs/remove-expression-diagnostics` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `bad_1.b` | program | compiles |  |  |  |
| `bad_2.b` | program | rejects |  |  | expected a name |

### `tests/programs/remove-shared-cursor` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `caller.b` | program | multi | take.b |  |  |
| `take.b` | subroutine | companion |  |  | expected one main program among the input files |

### `tests/programs/return-to-unwinds-subroutine` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `main.b` | program | rejects |  |  | unknown subroutine 'CHECK' |
| `sub.b` | subroutine | subroutine |  |  | expected one main program among the input files |

### `tests/programs/rnd-invalid-bound` (5)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `rnd_1.b` | program | compiles |  |  |  |
| `rnd_2.b` | program | compiles |  |  |  |
| `rnd_3.b` | program | compiles |  |  |  |
| `rnd_4.b` | program | compiles |  |  |  |
| `rnd_5.b` | program | compiles |  |  |  |

### `tests/programs/sdiv-diagnostics` (4)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `sdiv_2.b` | program | compiles |  |  |  |
| `sdiv_3.b` | program | compiles |  |  |  |
| `sdiv_4.b` | program | compiles |  |  |  |
| `sdiv_5.b` | program | compiles |  |  |  |

### `tests/programs/smul-diagnostics` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `smul_3.b` | program | compiles |  |  |  |
| `smul_4.b` | program | compiles |  |  |  |

### `tests/programs/source-encoding-preserves-legacy-and-utf8-literal-bytes` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `main.b` | program | multi-rejects | show.b |  | invalid UTF-8 at byte 0x91 |
| `show.b` | subroutine | companion |  |  | invalid UTF-8 at byte 0x80 |

### `tests/programs/source-nul-is-ignored-in-comments` (1)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `main.b` | program | compiles |  |  |  |

### `tests/programs/source-nul-reports-its-location-in-active-text` (1)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `main.b` | program | rejects |  | I_VALUE | include file 'I_VALUE' not found |

### `tests/programs/spaces-diagnostics` (6)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `spaces_1.b` | program | compiles |  |  |  |
| `spaces_2.b` | program | compiles |  |  |  |
| `spaces_3.b` | program | compiles |  |  |  |
| `spaces_4.b` | program | compiles |  |  |  |
| `spaces_5.b` | program | compiles |  |  |  |
| `spaces_6.b` | program | compiles |  |  |  |

### `tests/programs/sqrt-diagnostics` (4)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `sqrt_1.b` | program | compiles |  |  |  |
| `sqrt_2.b` | program | compiles |  |  |  |
| `sqrt_3.b` | program | compiles |  |  |  |
| `sqrt_4.b` | program | compiles |  |  |  |

### `tests/programs/stop-and-abort-from-main` (3)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `main_1.b` | program | compiles |  |  |  |
| `main_2.b` | program | compiles |  |  |  |
| `main_3.b` | program | compiles |  |  |  |

### `tests/programs/stop-and-abort-from-routine` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `finish_1.b` | subroutine | subroutine |  |  | expected one main program among the input files |
| `finish_2.b` | subroutine | subroutine |  |  | expected one main program among the input files |

### `tests/programs/str-repetition-diagnostics` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `repeat_1.b` | program | compiles |  |  |  |
| `repeat_2.b` | program | compiles |  |  |  |

### `tests/programs/string-mutations-check-conditionally-assigned-targets` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `mutate_1.b` | program | compiles |  |  |  |
| `mutate_2.b` | program | compiles |  |  |  |

### `tests/programs/subs-diagnostics` (4)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `subs_1.b` | program | compiles |  |  |  |
| `subs_2.b` | program | compiles |  |  |  |
| `subs_3.b` | program | compiles |  |  |  |
| `subs_4.b` | program | compiles |  |  |  |

### `tests/programs/substrings-requires-numeric-bounds` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `substrings_1.b` | program | compiles |  |  |  |
| `substrings_2.b` | program | compiles |  |  |  |

### `tests/programs/swap-diagnostics` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `swap-variant-2.b` | program | compiles |  |  |  |
| `swap.b` | program | rejects |  |  | wrong argument count for 'SWAP' |

### `tests/programs/transactions-report-missing-backend-at-the-call` (5)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `transactions_1.b` | program | compiles |  |  |  |
| `transactions_2.b` | program | compiles |  |  |  |
| `transactions_3.b` | program | compiles |  |  |  |
| `transactions_4.b` | program | compiles |  |  |  |
| `transactions_5.b` | program | compiles |  |  |  |

### `tests/programs/trim-diagnostics` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `trim_1.b` | program | compiles |  |  |  |
| `trim_2.b` | program | compiles |  |  |  |

### `tests/programs/user-root-is-shared-with-linked-routines-and-userstats` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `main.b` | program | multi | publish.b |  |  |
| `publish.b` | subroutine | companion |  |  | expected one main program among the input files |

### `tests/programs/userstats-native-snapshot-and-record-writes` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `main.b` | program | rejects |  |  | unknown subroutine 'SNAPSHOT' |
| `stats.b` | subroutine | subroutine |  |  | expected one main program among the input files |

### `tests/programs/validate-product-license-requires-a-backend-when-reached` (1)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `license.b` | program | compiles |  |  |  |

### `tests/programs/who-uses-startup-login-name` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `main.b` | program | multi | show.login.b |  |  |
| `show.login.b` | subroutine | companion |  |  | expected one main program among the input files |

### `tests/programs/xml-transform-argument-diagnostics` (5)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `xml_1.b` | program | rejects |  |  | expected ',' |
| `xml_2.b` | program | rejects |  |  | expected a name |
| `xml_3.b` | program | rejects |  |  | expected ')' |
| `xml_4.b` | program | rejects |  |  | expected ')' |
| `xml_5.b` | program | rejects |  |  | expected a name |

### `tests/programs/xml-transforms-require-a-backend-when-reached` (7)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `xml_1.b` | program | compiles |  |  |  |
| `xml_2.b` | program | compiles |  |  |  |
| `xml_3.b` | program | compiles |  |  |  |
| `xml_4.b` | program | compiles |  |  |  |
| `xml_5.b` | program | compiles |  |  |  |
| `xml_6.b` | program | compiles |  |  |  |
| `xml_7.b` | program | compiles |  |  |  |

### `tests/routines` (9)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `caller.b` | program | multi | get.status.b | I_STATUS |  |
| `dim-rejects-a-common-matrix-rank-change.b` | program | rejects |  |  | incompatible COMMON matrix dimensions |
| `function.caller.b` | program | rejects |  |  | unknown function 'DOUBLE.IT' |
| `get.sentence.b` | subroutine | subroutine |  |  | expected one main program among the input files |
| `get.status.b` | subroutine | companion |  | I_STATUS | expected one main program among the input files |
| `parasentence-main.b` | program | rejects |  |  | unknown subroutine 'SHOW.PARASENTENCE' |
| `repeated-local-dim-changes-rank.b` | program | compiles |  |  |  |
| `sentence-function-preserves-get-argument-cursor.b` | program | compiles |  |  |  |
| `show-parasentence.b` | subroutine | subroutine |  |  | expected one main program among the input files |

### `tests/routines/bad-routine-references` (19)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `main_1.b` | program | rejects |  |  | unknown subroutine 'CHECK' |
| `main_10.b` | program | rejects |  |  | unknown label '90' |
| `main_11.b` | program | rejects |  |  | unknown label 'missing' |
| `main_12.b` | program | rejects |  |  | expected a label |
| `main_13.b` | program | rejects |  |  | expected GOTO or GOSUB |
| `main_14.b` | program | rejects |  |  | expected a label |
| `main_15.b` | program | rejects |  |  | unexpected ':' |
| `main_16.b` | program | rejects |  |  | unknown label 'missing' |
| `main_17.b` | program | rejects |  |  | expected a label |
| `main_18.b` | program | rejects |  |  | duplicate label |
| `main_2.b` | program | rejects |  |  | unknown subroutine 'MISSING' |
| `main_3.b` | program | rejects |  |  | unknown subroutine '!CHECK' |
| `main_4.b` | program | rejects |  |  | expected a routine name immediately after '!' |
| `main_5.b` | program | rejects |  |  | unknown label 'missing' |
| `main_6.b` | program | rejects |  |  | unknown label 'missing' |
| `main_7.b` | program | rejects |  |  | unknown label 'missing' |
| `main_8.b` | program | rejects |  |  | unknown label 'missing' |
| `main_9.b` | program | rejects |  |  | expected a label |
| `sub.b` | subroutine | subroutine |  |  | expected one main program among the input files |

### `tests/routines/bang-subroutine-names` (3)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `bang.b` | subroutine | subroutine |  |  | expected one main program among the input files |
| `main.b` | program | rejects |  |  | unknown subroutine 'ADD.IT$' |
| `plain.b` | program | rejects |  |  | expected one main program among the input files |

### `tests/routines/call-aliases-and-expression-arguments` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `callee.b` | subroutine | subroutine |  |  | expected one main program among the input files |
| `caller.b` | program | rejects |  |  | unknown subroutine 'TWICE' |

### `tests/routines/call-expands-equates-in-arguments-and-indirect-targets` (3)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `direct.b` | subroutine | subroutine |  |  | expected one main program among the input files |
| `main.b` | program | rejects |  | I_NAMES | unknown subroutine 'WORK' |
| `prefixed.b` | subroutine | subroutine |  |  | expected one main program among the input files |

### `tests/routines/callc-subroutine-exists-checks-linked-subroutines` (4)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `compute.b` | function | subroutine |  |  | expected one main program among the input files |
| `main-variant-2.b` | program | compiles |  |  |  |
| `main.b` | program | compiles |  |  |  |
| `worker.b` | subroutine | subroutine |  |  | expected one main program among the input files |

### `tests/routines/callc-subroutine-exists-requires-two-arguments` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `main_1.b` | program | rejects |  |  | expected ',' |
| `main_2.b` | program | rejects |  |  | expected ')' |

### `tests/routines/callonexit-dispatches-linked-callbacks` (5)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `exit_1.b` | program | compiles |  |  |  |
| `exit_2.b` | program | compiles |  |  |  |
| `exit_3.b` | program | compiles |  |  |  |
| `exit_4.b` | program | compiles |  |  |  |
| `exit_5.b` | program | compiles |  |  |  |

### `tests/routines/clear-storage` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `main.b` | program | multi | reset.b |  |  |
| `reset.b` | subroutine | companion |  |  | expected one main program among the input files |

### `tests/routines/command-system-variable-uses-the-invocation-in-a-subroutine` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `caller.b` | program | compiles |  |  |  |
| `command.b` | subroutine | subroutine |  |  | expected one main program among the input files |

### `tests/routines/common-matrix-subscript-mismatches-report-when-reached` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `subscripts_1.b` | program | compiles |  |  |  |
| `subscripts_2.b` | program | compiles |  |  |  |

### `tests/routines/common-member-keeps-first-slot-when-dimensioned-later` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `main.b` | program | multi | update.b |  |  |
| `update.b` | subroutine | companion |  |  | expected one main program among the input files |

### `tests/routines/common-runtime-shape-across-routines` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `main.b` | program | rejects |  |  | unknown subroutine 'DIFFERENT' |
| `sub.b` | subroutine | subroutine |  |  | expected one main program among the input files |

### `tests/routines/common-scalar-dimensioned` (5)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `fill.linked.b` | subroutine | companion |  |  | expected one main program among the input files |
| `main.b` | program | multi | fill.linked.b, show.linked.b |  |  |
| `resize.b` | program | multi | fill.linked.b, resize.linked.b |  |  |
| `resize.linked.b` | subroutine | companion |  |  | expected one main program among the input files |
| `show.linked.b` | subroutine | companion |  |  | expected one main program among the input files |

### `tests/routines/common-storage` (3)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `caller.b` | program | rejects |  |  | unknown subroutine 'CHANGE' |
| `sub-variant-2.b` | subroutine | subroutine |  |  | expected one main program among the input files |
| `sub.b` | subroutine | subroutine |  |  | expected one main program among the input files |

### `tests/routines/concat-omitted-operand` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `main.b` | program | multi | show.b |  |  |
| `show.b` | subroutine | companion |  |  | expected one main program among the input files |

### `tests/routines/conditional-calls` (3)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `bump.b` | function | companion |  |  | expected one main program among the input files |
| `main.b` | program | multi | bump.b |  |  |
| `unassigned.b` | program | multi | bump.b |  |  |

### `tests/routines/conflicting-common-declarations` (4)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `conflict_1.b` | program | rejects |  |  | duplicate declaration of 'A' |
| `conflict_2.b` | program | rejects |  |  | duplicate declaration of 'A' |
| `conflict_3.b` | program | rejects |  |  | duplicate declaration of 'A' |
| `conflict_4.b` | program | rejects |  |  | duplicate declaration of 'A' |

### `tests/routines/deffun-call-as-statement-discards-return-and-updates-argument` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `function.b` | function | subroutine |  |  | expected one main program among the input files |
| `main.b` | program | rejects |  |  | unknown function 'Log.Event' |

### `tests/routines/dim-keeps-common-matrix-dimensions` (5)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `shape_1.b` | program | compiles |  |  |  |
| `shape_2.b` | program | compiles |  |  |  |
| `shape_3.b` | program | compiles |  |  |  |
| `shape_4.b` | program | compiles |  |  |  |
| `shape_5.b` | program | compiles |  |  |  |

### `tests/routines/dim-reuses-named-and-unnamed-common-matrix-slots` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `main.b` | program | multi | update.b |  |  |
| `update.b` | subroutine | companion |  |  | expected one main program among the input files |

### `tests/routines/empty-actual-uses-local-storage-for-mat-formal` (3)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `load.b` | subroutine | subroutine |  |  | expected one main program among the input files |
| `main.b` | program | rejects |  |  | unknown subroutine 'LOAD.VALUES' |
| `scalar.b` | subroutine | subroutine |  |  | expected one main program among the input files |

### `tests/routines/empty-mat-actual-requires-dimension-before-use` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `load.b` | subroutine | subroutine |  |  | expected one main program among the input files |
| `main.b` | program | rejects |  |  | unknown subroutine 'LOAD.VALUES' |

### `tests/routines/exit-callbacks` (3)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `save.b` | subroutine | subroutine |  |  | expected one main program among the input files |
| `show.b` | subroutine | subroutine |  |  | expected one main program among the input files |
| `wrong.b` | subroutine | subroutine |  |  | expected one main program among the input files |

### `tests/routines/exit-status` (3)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `finish-invalid-value.b` | subroutine | subroutine |  |  | expected one main program among the input files |
| `finish.b` | subroutine | companion |  |  | expected one main program among the input files |
| `main.b` | program | multi | finish.b |  |  |

### `tests/routines/forward-matrix-declarations-follow-execution-order` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `check.b` | subroutine | companion |  |  | expected one main program among the input files |
| `main.b` | program | multi | check.b | I_ARRAYS |  |

### `tests/routines/forward-matrix-errors-use-reference-location` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `forward-variant-2.b` | program | rejects |  |  | expected 1 subscripts for 'A' |
| `forward.b` | program | compiles |  |  |  |

### `tests/routines/function-arguments-and-returns` (1)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `main.b` | program | rejects |  |  | unknown function 'INC' |

### `tests/routines/function-diagnostics` (4)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `main_1.b` | program | rejects |  |  | unknown function 'MISSING' |
| `main_2.b` | program | rejects |  |  | unknown function 'DOUBLE.IT' |
| `main_3.b` | program | rejects |  |  | unknown variable or unsupported function 'DOUBLE.IT' |
| `main_4.b` | program | rejects |  |  | unknown subroutine 'DOUBLE.IT' |

### `tests/routines/get-argument-failures-and-diagnostics` (3)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `args-variant-2.b` | program | compiles |  |  |  |
| `args-variant-3.b` | program | rejects |  |  | expected a variable, integer, string or parenthesized expression |
| `args.b` | program | compiles |  |  |  |

### `tests/routines/get-argument-preserves-argv-and-shares-cursor-across-routines` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `args.b` | program | rejects |  |  | unknown subroutine 'GET.MORE' |
| `next.b` | subroutine | subroutine |  |  | expected one main program among the input files |

### `tests/routines/indirect-call` (4)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `done.b` | subroutine | subroutine |  |  | expected one main program among the input files |
| `main.b` | program | multi | switch.b |  |  |
| `switch.b` | function | companion |  |  | expected one main program among the input files |
| `work.b` | subroutine | subroutine |  |  | expected one main program among the input files |

### `tests/routines/indirect-call-diagnostics` (5)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `main_1.b` | program | compiles |  |  |  |
| `main_2.b` | program | compiles |  |  |  |
| `main_3.b` | program | compiles |  |  |  |
| `main_4.b` | program | compiles |  |  |  |
| `update.b` | subroutine | subroutine |  |  | expected one main program among the input files |

### `tests/routines/indirect-call-through-matrix-element` (4)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `add.b` | subroutine | subroutine |  |  | expected one main program among the input files |
| `change.b` | function | subroutine |  |  | expected one main program among the input files |
| `main.b` | program | rejects |  |  | unknown function 'CHANGE.TARGET' |
| `report.b` | subroutine | subroutine |  |  | expected one main program among the input files |

### `tests/routines/indirect-matrix-call-uses-normal-matrix-diagnostics` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `main_1.b` | program | compiles |  |  |  |
| `main_2.b` | program | compiles |  |  |  |

### `tests/routines/invocation-sentence` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `caller_1.b` | program | rejects |  |  | unknown subroutine 'GET.SENTENCE' |
| `caller_2.b` | program | rejects |  |  | unknown subroutine 'GET.SENTENCE' |

### `tests/routines/local-dimension-errors` (5)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `bad_1.b` | program | compiles |  |  |  |
| `bad_2.b` | program | compiles |  |  |  |
| `bad_3.b` | program | compiles |  |  |  |
| `bad_4.b` | program | compiles |  |  |  |
| `bad_5.b` | program | compiles |  |  |  |

### `tests/routines/local-dimensions-per-invocation` (3)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `bump.b` | function | companion |  |  | expected one main program among the input files |
| `main.b` | program | multi | nested.b, bump.b |  |  |
| `nested.b` | subroutine | companion |  |  | expected one main program among the input files |

### `tests/routines/logical-calls` (3)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `bump.b` | function | companion |  |  | expected one main program among the input files |
| `main.b` | program | multi | bump.b |  |  |
| `unassigned.b` | program | multi | bump.b |  |  |

### `tests/routines/matbuild-diagnostics` (3)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `matbuild_1.b` | program | compiles |  |  |  |
| `matbuild_2.b` | program | compiles |  |  |  |
| `matbuild_3.b` | program | compiles |  |  |  |

### `tests/routines/matparse-diagnostics` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `matparse_1.b` | program | compiles |  |  |  |
| `matparse_2.b` | program | compiles |  |  |  |

### `tests/routines/matrix-assignment-diagnostics` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `main-variant-2.b` | program | compiles |  |  |  |
| `main.b` | program | compiles |  |  |  |

### `tests/routines/matrix-element-argument-and-bounds` (3)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `main-variant-2.b` | program | compiles |  |  |  |
| `main.b` | program | multi | put.b |  |  |
| `put.b` | subroutine | companion |  |  | expected one main program among the input files |

### `tests/routines/matrix-fill-evaluates-expression-once` (1)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `main.b` | program | rejects |  |  | unknown function 'BUMP' |

### `tests/routines/matrix-parameter-diagnostics` (8)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `main-variant-2.b` | program | rejects |  |  | unknown subroutine 'S' |
| `main_1.b` | program | rejects |  |  | unknown subroutine 'S' |
| `main_2.b` | program | rejects |  |  | unknown subroutine 'S' |
| `sub-variant-2_1.b` | subroutine | subroutine |  |  | expected one main program among the input files |
| `sub-variant-2_2.b` | subroutine | subroutine |  |  | expected one main program among the input files |
| `sub-variant-2_3.b` | subroutine | subroutine |  |  | expected one main program among the input files |
| `sub_1.b` | subroutine | subroutine |  |  | expected one main program among the input files |
| `sub_2.b` | subroutine | subroutine |  |  | expected one main program among the input files |

### `tests/routines/matrix-parameters` (3)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `edit.b` | function | companion |  |  | expected one main program among the input files |
| `main.b` | program | multi | relay.b, edit.b |  |  |
| `relay.b` | subroutine | companion |  |  | expected one main program among the input files |

### `tests/routines/multiline-call` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `callee.b` | subroutine | subroutine |  |  | expected one main program among the input files |
| `caller.b` | program | rejects |  |  | unknown subroutine 'MIX' |

### `tests/routines/ordered-array-comparisons` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `bump.b` | function | companion |  |  | expected one main program among the input files |
| `main.b` | program | multi | bump.b |  |  |

### `tests/routines/precision-scope` (3)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `change.b` | subroutine | companion |  |  | expected one main program among the input files |
| `local.b` | function | companion |  |  | expected one main program among the input files |
| `main.b` | program | multi | change.b, local.b |  |  |

### `tests/routines/quoted-and-punctuated-direct-routine-names` (4)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `dashed.b` | program | rejects |  |  | expected one main program among the input files |
| `main.b` | program | rejects |  |  | unknown subroutine '*ADD' |
| `quoted.b` | subroutine | subroutine |  |  | expected one main program among the input files |
| `star.b` | subroutine | subroutine |  |  | expected one main program among the input files |

### `tests/routines/quoted-direct-target-preserves-whitespace-and-punctuation` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `main-variant-2.b` | program | rejects |  |  | unterminated quoted routine name |
| `main.b` | program | rejects |  |  | unknown subroutine 'TWO WORDS;(AND PUNCTUATION)' |

### `tests/routines/record-context` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `main.b` | program | multi | seed.b |  |  |
| `seed.b` | subroutine | companion |  |  | expected one main program among the input files |

### `tests/routines/record-filename` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `main.b` | program | rejects |  |  | unknown subroutine 'SET.FILE.NAME' |
| `set-filename.b` | subroutine | subroutine |  |  | expected one main program among the input files |

### `tests/routines/record-id` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `main.b` | program | rejects |  |  | unknown subroutine 'SELECT.ID' |
| `select-id.b` | subroutine | subroutine |  |  | expected one main program among the input files |

### `tests/routines/repeated-common-matrix-keeps-first-dimensions` (3)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `bad-variant-2_1.b` | program | compiles |  |  |  |
| `bad-variant-2_2.b` | program | compiles |  |  |  |
| `bad.b` | program | compiles |  |  |  |

### `tests/routines/repeated-include-reuses-common-matrix-slots` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `check.b` | subroutine | companion |  |  | expected one main program among the input files |
| `main.b` | program | multi | check.b | shared.inc |  |

### `tests/routines/repeated-local-dim-resizes` (3)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `shape_1.b` | program | compiles |  |  |  |
| `shape_2.b` | program | compiles |  |  |  |
| `shape_3.b` | program | compiles |  |  |  |

### `tests/routines/repeated-local-dim-reuses-storage-from-either-path` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `main.b` | program | multi | store.b |  |  |
| `store.b` | subroutine | companion |  |  | expected one main program among the input files |

### `tests/routines/runtime-common-dimension-errors` (4)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `bad_1.b` | program | compiles |  |  |  |
| `bad_2.b` | program | compiles |  |  |  |
| `bad_3.b` | program | compiles |  |  |  |
| `bad_4.b` | program | compiles |  |  |  |

### `tests/routines/runtime-common-dimensions` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `change.b` | subroutine | companion |  |  | expected one main program among the input files |
| `main.b` | program | multi | change.b |  |  |

### `tests/routines/scalar-can-be-used-before-a-later-local-dim` (3)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `append.b` | subroutine | companion |  |  | expected one main program among the input files |
| `main-variant-2.b` | program | rejects |  |  | expected '(' |
| `main.b` | program | multi | append.b |  |  |

### `tests/routines/selected-list` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `main.b` | program | rejects |  |  | unknown subroutine 'REPLACE.LIST' |
| `replace-list.b` | subroutine | subroutine |  |  | expected one main program among the input files |

### `tests/routines/sentence-function-diagnostics` (3)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `sentence-variant-2_1.b` | program | compiles |  |  |  |
| `sentence-variant-2_2.b` | program | compiles |  |  |  |
| `sentence.b` | program | rejects |  |  | wrong argument count for 'SENTENCE' |

### `tests/routines/sentence-function-reads-invocation-in-a-subroutine` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `caller.b` | program | rejects |  |  | unknown subroutine 'SHOW.ARGS' |
| `show.b` | subroutine | subroutine |  |  | expected one main program among the input files |

### `tests/routines/sequential-lifetime` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `main.b` | program | multi | opener.b |  |  |
| `opener.b` | subroutine | companion |  |  | expected one main program among the input files |

### `tests/routines/seqx-resolves-as-external-function` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `main.b` | program | multi | seqx.b |  |  |
| `seqx.b` | function | companion |  |  | expected one main program among the input files |

### `tests/routines/splice-reuse` (2)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `bump.b` | function | companion |  |  | expected one main program among the input files |
| `main.b` | program | multi | bump.b |  |  |

### `tests/routines/startup-clock` (4)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `date-and-time.b` | subroutine | subroutine |  |  | expected one main program among the input files |
| `date-only.b` | subroutine | subroutine |  |  | expected one main program among the input files |
| `main.b` | program | rejects |  |  | unknown subroutine 'SHOW.START' |
| `time-only.b` | subroutine | subroutine |  |  | expected one main program among the input files |

### `tests/routines/stop-and-abort` (1)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `main.b` | program | rejects |  |  | unknown subroutine 'FINISH' |

### `tests/snippets` (205)

| File | Kind | Expected | Companions | Inserts | jbcc message |
|---|---|---|---|---|---|
| `abs.b` | program | compiles |  |  |  |
| `abss.b` | program | compiles |  |  |  |
| `adds.b` | program | compiles |  |  |  |
| `alpha.b` | program | compiles |  |  |  |
| `alternate-comparisons.b` | program | compiles |  |  |  |
| `arithmetic.b` | program | compiles |  |  |  |
| `array-character-functions.b` | program | compiles |  |  |  |
| `array_select.b` | program | compiles |  |  |  |
| `arrays.b` | program | compiles |  |  |  |
| `assigned.b` | program | compiles |  |  |  |
| `bare-numeric-labels.b` | program | compiles |  |  |  |
| `bit-table.b` | program | compiles |  |  |  |
| `bitand.b` | program | compiles |  |  |  |
| `bitor.b` | program | compiles |  |  |  |
| `bitxor.b` | program | compiles |  |  |  |
| `bracket-fields.b` | program | compiles |  |  |  |
| `branch-continuation.b` | program | compiles |  |  |  |
| `break.b` | program | rejects |  |  | 'BREAK' is a reserved word and cannot be a name |
| `bytelen.b` | program | compiles |  |  |  |
| `cache.b` | program | compiles |  | JBC.h |  |
| `case-conversion-bytes.b` | program | compiles |  |  |  |
| `case.b` | program | compiles |  |  |  |
| `cat-concatenation.b` | program | compiles |  |  |  |
| `cats.b` | program | compiles |  |  |  |
| `change.b` | program | rejects |  |  | 'CHANGE' is a reserved word and cannot be a name |
| `changetimestamp.b` | program | compiles |  |  |  |
| `char-byte-range.b` | program | compiles |  |  |  |
| `character-class-extended.b` | program | compiles |  |  |  |
| `character-class-predicates.b` | program | compiles |  |  |  |
| `checksum.b` | program | compiles |  |  |  |
| `clearcommon.b` | program | compiles |  |  |  |
| `coercion.b` | program | compiles |  |  |  |
| `companyno.b` | program | rejects |  |  | unknown @ system constant '@COMPANYNO' |
| `compare.b` | program | compiles |  |  |  |
| `comparison-array-selectors.b` | program | compiles |  |  |  |
| `compound-assignment.b` | program | rejects |  |  | 'PROGRAM' is a reserved word and cannot be a name |
| `conditional-expression.b` | program | compiles |  |  |  |
| `conditional.b` | program | compiles |  |  |  |
| `continue.b` | program | compiles |  |  |  |
| `convert.b` | program | compiles |  |  |  |
| `counts-delimiters.b` | program | compiles |  |  |  |
| `cursor-position.b` | program | compiles |  |  |  |
| `default-readlist.b` | program | compiles |  |  |  |
| `del.b` | program | compiles |  |  |  |
| `delete-array.b` | program | compiles |  |  |  |
| `delimited-bracket-assignment.b` | program | compiles |  |  |  |
| `dg-mx-masks.b` | program | compiles |  |  |  |
| `div.b` | program | compiles |  |  |  |
| `dround.b` | program | compiles |  |  |  |
| `element-functions.b` | program | compiles |  |  |  |
| `end-label-in-if.b` | program | compiles |  |  |  |
| `end-label.b` | program | compiles |  |  |  |
| `eqs.b` | program | compiles |  |  |  |
| `equate-self-reference.b` | program | compiles |  |  |  |
| `ereplace-occurrences.b` | program | compiles |  |  |  |
| `exec-capture.b` | program | rejects |  |  | 'EXEC' is a reserved word and cannot be a name |
| `execute-returning.b` | program | compiles |  |  |  |
| `exit.b` | program | compiles |  |  |  |
| `exp.b` | program | compiles |  |  |  |
| `explicit-line-continuation.b` | program | compiles |  |  |  |
| `expressions.b` | program | compiles |  |  |  |
| `extract-array.b` | program | compiles |  |  |  |
| `extrema.b` | program | compiles |  |  |  |
| `field-positions.b` | program | compiles |  |  |  |
| `fields.b` | program | compiles |  |  |  |
| `find.b` | program | compiles |  |  |  |
| `findstr.b` | program | compiles |  |  |  |
| `float-arithmetic.b` | program | compiles |  |  |  |
| `fmt-numeric-g.b` | program | compiles |  |  |  |
| `fmt-patterns.b` | program | compiles |  |  |  |
| `fmt-text.b` | program | compiles |  |  |  |
| `fmt.b` | program | compiles |  |  |  |
| `fmts.b` | program | compiles |  |  |  |
| `fold.b` | program | compiles |  |  |  |
| `for-body-guards.b` | program | rejects |  |  | 'UNTIL' is a reserved word and cannot be a name |
| `formlist.b` | program | compiles |  |  |  |
| `forward-fixed-matrix.b` | program | compiles |  |  |  |
| `go-aliases.b` | program | compiles |  |  |  |
| `gosub.b` | program | compiles |  |  |  |
| `group-field-positions.b` | program | compiles |  |  |  |
| `heading-page-break.b` | program | compiles |  |  |  |
| `heading.b` | program | compiles |  |  |  |
| `hexadecimal-conversion.b` | program | compiles |  |  |  |
| `hush.b` | program | rejects |  |  | HUSH requires ON, OFF or an expression |
| `iconv-date.b` | program | compiles |  |  |  |
| `iconvs.b` | program | compiles |  |  |  |
| `implicit-format-gosub.b` | program | compiles |  |  |  |
| `implicit-format.b` | program | rejects |  |  | 'THEN' is a reserved word and cannot be a name |
| `increment-decrement.b` | program | rejects |  |  | 'PROGRAM' is a reserved word and cannot be a name |
| `index.b` | program | compiles |  |  |  |
| `indexed-jump.b` | program | compiles |  |  |  |
| `inline-empty-arms.b` | program | compiles |  |  |  |
| `inline-equate.b` | program | rejects |  |  | 'EQU' is a reserved word and cannot be a name |
| `inline-if-next-target.b` | program | rejects |  |  | 'NEXT' is a reserved word and cannot be a name |
| `inline-if-next.b` | program | compiles |  |  |  |
| `ins.b` | program | compiles |  |  |  |
| `insert.b` | program | compiles |  |  |  |
| `jump-colons.b` | program | compiles |  |  |  |
| `jump-to-for-go-to-colon.b` | program | compiles |  |  |  |
| `jump-to-for-go.b` | program | compiles |  |  |  |
| `jump-to-for-gosub-colon.b` | program | compiles |  |  |  |
| `jump-to-for-gosub.b` | program | compiles |  |  |  |
| `jump-to-for-goto-colon.b` | program | compiles |  |  |  |
| `jump-to-for-goto.b` | program | compiles |  |  |  |
| `jump-to-for-on-go-to.b` | program | compiles |  |  |  |
| `jump-to-for-on-gosub.b` | program | compiles |  |  |  |
| `jump-to-for-on-goto.b` | program | compiles |  |  |  |
| `label-before-case.b` | program | compiles |  |  |  |
| `label-comments.b` | program | rejects |  |  | a label must start a line |
| `left-right.b` | program | compiles |  |  |  |
| `lendp-byte-length.b` | program | compiles |  |  |  |
| `ln.b` | program | compiles |  |  |  |
| `local-dim.b` | program | compiles |  |  |  |
| `locate.b` | program | compiles |  |  |  |
| `logical-arrays.b` | program | compiles |  |  |  |
| `logical.b` | program | compiles |  |  |  |
| `loops.b` | program | compiles |  |  |  |
| `mat_copy_shapes.b` | program | compiles |  |  |  |
| `matbuild.b` | program | compiles |  |  |  |
| `matches.b` | program | compiles |  |  |  |
| `matchfield.b` | program | compiles |  |  |  |
| `matparse.b` | program | compiles |  |  |  |
| `matrices.b` | program | compiles |  |  |  |
| `mc-masks.b` | program | compiles |  |  |  |
| `mcp-mask.b` | program | compiles |  |  |  |
| `mod.b` | program | compiles |  |  |  |
| `muls.b` | program | compiles |  |  |  |
| `neg.b` | program | compiles |  |  |  |
| `negs.b` | program | compiles |  |  |  |
| `nes.b` | program | compiles |  |  |  |
| `nested.labels.b` | program | compiles |  |  |  |
| `nul-locate-sort.b` | program | compiles |  |  |  |
| `num.b` | program | compiles |  |  |  |
| `numeric-common-name.b` | program | compiles |  |  |  |
| `nums.b` | program | compiles |  |  |  |
| `oconv_date.b` | program | compiles |  |  |  |
| `oconv_time.b` | program | compiles |  |  |  |
| `oconvs.b` | program | compiles |  |  |  |
| `omitted-concat-operand.b` | program | compiles |  |  |  |
| `output-commas.b` | program | compiles |  |  |  |
| `output.b` | program | compiles |  |  |  |
| `package-directives.b` | program | compiles |  |  |  |
| `percent-in-names.b` | program | compiles |  |  |  |
| `period-label-colon.b` | program | compiles |  |  |  |
| `period-label-inline.b` | program | compiles |  |  |  |
| `period-label.b` | program | compiles |  |  |  |
| `power.b` | program | compiles |  |  |  |
| `precision.b` | program | compiles |  |  |  |
| `preprocessor-define-replacement.b` | program | compiles |  |  |  |
| `program.b` | program | rejects |  |  | 'PROGRAM' is a reserved word and cannot be a name |
| `quote.b` | program | compiles |  |  |  |
| `raise-lower.b` | program | compiles |  |  |  |
| `randomize.b` | program | rejects |  |  | 'RANDOMIZE' is a reserved word and cannot be a name |
| `readnext-loop.b` | program | rejects |  |  | 'WHILE' is a reserved word and cannot be a name |
| `readt.b` | program | rejects |  |  | 'READT' is a reserved word and cannot be a name |
| `record-id.b` | program | compiles |  |  |  |
| `regexp.b` | program | compiles |  |  |  |
| `rem.b` | program | compiles |  |  |  |
| `remove-expression.b` | program | compiles |  |  |  |
| `remove.b` | program | compiles |  |  |  |
| `replace.b` | program | compiles |  |  |  |
| `return-to-for.b` | program | compiles |  |  |  |
| `return-to.b` | program | compiles |  |  |  |
| `reuse-multiply.b` | program | compiles |  |  |  |
| `rewind.b` | program | rejects |  |  | 'REWIND' is a reserved word and cannot be a name |
| `rnd.b` | program | compiles |  |  |  |
| `rot13.b` | program | compiles |  |  |  |
| `screen-clear.b` | program | compiles |  |  |  |
| `sdiv.b` | program | compiles |  |  |  |
| `selecte.b` | program | compiles |  |  |  |
| `selected.b` | program | compiles |  |  |  |
| `seq.b` | program | compiles |  |  |  |
| `single-index-substring-assignment.b` | program | compiles |  |  |  |
| `smul.b` | program | compiles |  |  |  |
| `sort.b` | program | compiles |  |  |  |
| `soundex.b` | program | compiles |  |  |  |
| `spaced-array-assignment.b` | program | rejects |  |  | 'KEY' is a reserved word and cannot be a name |
| `spaced-array-read.b` | program | rejects |  |  | 'OUT' is a reserved word and cannot be a name |
| `spaced-concat-assignment.b` | program | rejects |  |  | 'PROGRAM' is a reserved word and cannot be a name |
| `spaces.b` | program | compiles |  |  |  |
| `splice-reuse.b` | program | compiles |  |  |  |
| `splice.b` | program | compiles |  |  |  |
| `sqrt.b` | program | compiles |  |  |  |
| `stop.b` | program | compiles |  |  |  |
| `str-repetition.b` | program | compiles |  |  |  |
| `str.b` | program | compiles |  |  |  |
| `string-arithmetic.b` | program | compiles |  |  |  |
| `strings.b` | program | compiles |  |  |  |
| `subs.b` | program | compiles |  |  |  |
| `substrings.b` | program | compiles |  |  |  |
| `suffix.b` | program | compiles |  |  |  |
| `sum.b` | program | compiles |  |  |  |
| `summation.b` | program | compiles |  |  |  |
| `swap-function-and-statement.b` | program | compiles |  |  |  |
| `sys-bell.b` | program | rejects |  |  | unknown @ system constant '@SYS_BELL' |
| `system-booleans.b` | program | compiles |  |  |  |
| `system-return-code.b` | program | compiles |  |  |  |
| `text-mark.b` | program | compiles |  |  |  |
| `timestamps.b` | program | compiles |  |  |  |
| `trigonometry-inverse.b` | program | compiles |  |  |  |
| `trim-array-ends.b` | program | compiles |  |  |  |
| `trim.b` | program | compiles |  |  |  |
| `trims.b` | program | compiles |  |  |  |
| `weof.b` | program | rejects |  |  | 'WEOF' is a reserved word and cannot be a name |
| `writet.b` | program | rejects |  |  | expected THEN or ELSE |

Expected: `compiles`, `multi` and `rejects` as in the summary;
`companion` is a subroutine or function compiled with a multi-file test in
its folder, `subroutine` one used by tests that gather files from several
folders.
