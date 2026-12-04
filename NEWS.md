# News

## 2026-12-04 · TAFC's file commands by all their names (0.18.0)

[jbcc 0.18.0](https://pypi.org/project/jbcc/0.18.0/) runs `CREATE.FILE`,
`CLEAR.FILE` and `DELETE.FILE`, and their lower-case forms, as the file
commands they are in TAFC, where they went to the shell before; T24 R19
runs them 83 times. The commands also take TAFC's options:
`CREATE-FILE -S` is silent, `CREATE-FILE ... (I)` makes the file in an
account's home directory, and `DELETE-FILE -r` deletes each named file
alone. Each rule comes from reading TAFC's own programs in disassembly
and probing what they showed.

## 2026-12-04 · Cursor control in the playground (0.17.0)

[jbcc 0.17.0](https://pypi.org/project/jbcc/0.17.0/) lets programs in the
browser draw on a screen. `@(col, row)` and the one-argument `@(n)` codes,
`SYSTEM()`, `SLEEP`, `MSLEEP` and `RQM` now translate for the playground,
which gains a terminal for its output: `SYSTEM(2)` and `SYSTEM(3)` give
its size and `SYSTEM(14)` counts the standard input not yet read. `KEYIN`,
`IN`, `ECHO` and timed `INPUT` stay unavailable there. Native programs
are unchanged.

## 2026-12-03 · jBASE files on disk (0.16.0)

[jbcc 0.16.0](https://pypi.org/project/jbcc/0.16.0/) reads, writes and
creates jBASE files: `OPEN` opens J4, JR, J3 and JP hashed files and UD
directories in TAFC PB201214's formats, the record statements work on
them, and `EXECUTE` runs `CREATE-FILE`, `CLEAR-FILE` and `DELETE-FILE`.
The statements take the locks TAFC takes, so processes of jbcc and of
TAFC can share one file: READU, READL and FILELOCK hold between them. The
playground and unit tests keep to in-memory files. The release also
follows TAFC in what a reading of its runtime in disassembly showed, each
point probed first: the `MCXB` and `MCBX` conversions, a strict XMLTODYN,
the 31 attributes of STATUS and FILEINFO, the rarely used `@` names such
as `@TAB` and `@CR`, and the FMT elements T24 does not use, among them
`U`, `Q`, the pound sign and patterns with groups. `--tafc-strict` refuses
what TAFC's jcompile refuses.

## 2026-12-01 · TAFC's runtime, case by case (0.15.0)

[jbcc 0.15.0](https://pypi.org/project/jbcc/0.15.0/) works through the
differences a new random differential tester, `just tafc-fuzz`, found
between jbcc and TAFC PB201214: thousands of generated expressions run on
both and every difference is traced to its innermost cause. Positions and
counts follow TAFC's rounding, including results of division; REPLACE,
INSERT and DELETE place fields as TAFC does; FOLD, CONVERT, INT, DROUND,
ABS, INDEX, MOD and the element comparisons take text and empty values as
TAFC does; and many conversions now match, from ICONV times and short
dates to commas and blanks in MD, MR and FMT, MCT and dates before year 1.
Programs that stopped on such values now run on, as in TAFC. TAFC's
`0.0nan` and `0.0inf` results of division by zero stay a documented
difference: jbcc gives 0.

## 2026-11-30 · INPUT in the browser (0.14.1)

[jbcc 0.14.1](https://pypi.org/project/jbcc/0.14.1/) makes the browser
build stop at the end of input as native jbcc and TAFC do, so the
playground gives the same output and status as a native run.

## 2026-11-30 · TAFC's runtime errors and the guide (0.14.0)

[jbcc 0.14.0](https://pypi.org/project/jbcc/0.14.0/) reports runtime
errors as TAFC PB201214 does: a file variable that holds no file, a
matrix subscript out of range and INPUT at the end of the input print
TAFC's NOT_FILE_VAR, ARRAY_SUBS and STDIN messages and end with its
statuses. Every code block of the jBC guide now runs through TAFC and
jbcc side by side: 361 give the same output, and of the rest, the ones
that can be compared without a backend jbcc lacks are listed as known
differences with their reasons. Lines of dots, `@DATA`, HEADING quotes,
exact comparisons from PRECISION 16, partial matrix subscripts and the
MCD and MCX codes follow TAFC too. `just coverage` shows that the jBC
T24 uses most has all been checked against TAFC, and corpus scans take
half the time. 146 probes match TAFC. The
[changelog](https://github.com/jbc-lang/jbcc/blob/main/CHANGELOG.md)
lists each change.

## 2026-11-30 · Runs on where TAFC runs on (0.13.0)

[jbcc 0.13.0](https://pypi.org/project/jbcc/0.13.0/) stops only where
TAFC PB201214 stops and compiles what it compiles. Arithmetic operators
work element by element on dynamic arrays, as TAFC's do:
`(1:@VM:2) + 10` is `11]2`. LN, EXP, SQRT and the other maths functions
print infinities and NaNs as TAFC does (`0.0inf`, `0.0nan`) instead of
stopping, and so do odd precisions, widths and FMT masks. ASSIGNED of an
expression, `Text[1] += 1`, MATREAD with LOCKED and a few other forms
compile now. 132 probes match TAFC, and 24,077 of R19's unit tests pass.
The [changelog](https://github.com/jbc-lang/jbcc/blob/main/CHANGELOG.md)
lists each change.

## 2026-11-30 · Syntax as jbccom takes it (0.12.0)

[jbcc 0.12.0](https://pypi.org/project/jbcc/0.12.0/) accepts what TAFC's
own compiler, jbccom, accepts, checked against its lexer and grammar: a
reserved word such as KEY or DATE is not a name, a division by a constant
0 is refused, and SELECT, HUSH, tape channels, labels, REM and three @
names follow jbccom. A colon can now end any expression, so T24's
`EXECUTE 'CATALOG ':F: PASSLIST L` passes its list. `--tafj-syntax`
keeps the old leniency for T24 R19, which was written for TAFJ; R19's unit
tests keep TAFJ's literals, SPLICE and long delimiters, and 24,053 of them
pass. RND takes 0, '' and negative bounds as TAFC does. The
[changelog](https://github.com/jbc-lang/jbcc/blob/main/CHANGELOG.md)
lists each change.

## 2026-11-30 · jbcc's own tests checked against TAFC (0.11.0)

[jbcc 0.11.0](https://pypi.org/project/jbcc/0.11.0/) runs jbcc's own 205
test snippets through TAFC PB201214 and follows it where they differed:
FOR counters under prime end at their last value, number literals keep
their spelling (`1.50` prints `1.50`), COL1() and COL2() follow FIELDS, a
0 position after the field takes the whole field, TRIM leaves tabs alone
under prime, SPLICE joins empty elements, SORT keeps text marks, and STOP
and ABORT print TAFC's messages and end with its statuses. 125 probes now
match TAFC, which runs from an image with the release baked in. The
[changelog](https://github.com/jbc-lang/jbcc/blob/main/CHANGELOG.md) lists
each behaviour change.

## 2026-11-30 · Paging, select lists and T24's codes (0.10.0)

[jbcc 0.10.0](https://pypi.org/project/jbcc/0.10.0/) carries on the TAFC
probes with what T24 R13 and R10 use most and earlier probes missed:
REUSE and the multivalue functions (EQS, ANDS, MODS and the rest), FIND
and FINDSTR, HEADING and FOOTING pages on the screen, select lists with
`@SELECTED` and READLIST, `STATUS()` after a missing record, and the 134
FMT, OCONV and ICONV codes T24 uses 60 times or more. 117 probes now match
TAFC PB201214. The
[changelog](https://github.com/jbc-lang/jbcc/blob/main/CHANGELOG.md) lists
each behaviour change, and
[TAFC-PROBES.md](https://github.com/jbc-lang/jbcc/blob/main/TAFC-PROBES.md)
the method and what is left.

## 2026-11-30 · Probed where T24 leans on the language (0.9.0)

[jbcc 0.9.0](https://pypi.org/project/jbcc/0.9.0/) adds the T24 R12 corpus
(18,789 units, all translated) and counts what it uses
(`just usage-count`), then probes TAFC where use is high and probes were
few: truth of text, comparisons and precedence, FMT masks, MD and MT
codes, dates, dynamic arrays and substrings, the intrinsic functions,
SUM, and MATREAD. Each fix follows a recorded TAFC run, so some programs
now print what TAFC prints instead of what jbcc printed before.

## 2026-11-27 · Checked against TAFC (0.8.1)

[jbcc 0.8.1](https://pypi.org/project/jbcc/0.8.1/), a fix to 0.8.0 for the
playground, is checked against a
real TAFC PB201214 runtime and follows it: 268 of the guide's examples now
print what TAFC prints. It adds `--emulation prime|jbase` (prime by
default, as T24 runs), byte 0 in strings, the MD masks, EXECUTE's
PASSDATA and PASSLIST, Base64 in ENCRYPT, and the guide statements T24
does not use. Arithmetic now follows TAFC's PRECISION 4 decimal model, and
errors TAFC continues past now warn and continue. The
[changelog](https://github.com/jbc-lang/jbcc/blob/main/CHANGELOG.md) lists
every change, and
[MISSING-BACKENDS.md](https://github.com/jbc-lang/jbcc/blob/main/MISSING-BACKENDS.md)
what still needs a backend.

## 2026-11-27 · Numeric FMT masks

[jbcc 0.7.0](https://pypi.org/project/jbcc/0.7.0/) completes the guide's
`FMT` masks: thousands separators, currency, credit indicators, scaling
and `Z`, as in `FMT(X, 'R2,C&*$#15')`. It adds the `G` group conversion,
and `FMT` and `OCONV` now accept each other's masks, as the guide's
tables describe. [LANGUAGE-GAPS.md](https://github.com/jbc-lang/jbcc/blob/main/LANGUAGE-GAPS.md)
lists what jbcc does not do yet.

## 2026-11-27 · MC conversions and FMT patterns

[jbcc 0.6.0](https://pypi.org/project/jbcc/0.6.0/) adds the `MC`
conversions of the guide's `OCONV` table to `FMT` and `OCONV` (`MCA`,
`MCN`, `MCL`, `MCU`, `MCT`, `MCC`, `MCDX`, `MCXD` and others) and `FMT`
pattern masks such as `R((###) ###-###)`. `MCP` now prints non-printable
bytes as `.`, as the guide shows, while field, value and subvalue marks
still print as `^`, `]` and `\`.

## 2026-11-27 · Guide functions and the JBC.h cache

[jbcc 0.5.0](https://pypi.org/project/jbcc/0.5.0/) implements 36 functions
that the guide describes but T24 never calls, such as `SOUNDEX`, `REGEXP`,
`IFS`, `CHANGETIMESTAMP`, `SADD` and the `BIT*` table, and the in-memory
cache that `JBC.h` declares. The guide's examples for them run as written,
including in the playground. It also adds the `MX` and `DG` masks.

## 2026-11-27 · T24 R19 corpus

[jbcc 0.4.0](https://pypi.org/project/jbcc/0.4.0/) translates the
componentised T24 R19 corpus to strict C99: 39,669 of its 39,675
production units, with component calls checked against the catalogued
declarations. It adds date and time zone functions, `MSLEEP`,
`CLEARCOMMON`, the `MCP` mask and a built-in `JBC.h` for the guide's
examples. R13, R10 and R07 still translate in full.

## 2026-11-26 · T24 R13 corpus

[jbcc 0.3.0](https://pypi.org/project/jbcc/0.3.0/) translates all 19,536
source units of the T24 R13 corpus to strict C99, alongside every unit of
R10 and R07. It adds `DELETESEQ`, `CHDIR`, `ISALNUM`, `BITAND` and
`BITNOT`, among other constructs the R13 sources use.

## 2026-11-25 · Playground link on PyPI

[jbcc 0.2.1](https://pypi.org/project/jbcc/0.2.1/) links to the
[jBC Playground](https://online.jbc-lang.org/) from its PyPI description.

## 2026-11-25 · Browser translation API

[jbcc 0.2.0](https://pypi.org/project/jbcc/0.2.0/) packages the
[Python API](README.md#browser-translation-api) for compiling jBC
projects in Pyodide. The native CLI is available through `uvx jbcc`.

## 2026-11-25 · jbcc is on PyPI

[jbcc 0.1.0](https://pypi.org/project/jbcc/0.1.0/) is available on PyPI. Run
a local jBC program from any directory with uv and a C99 compiler.

```sh
uvx jbcc --run hello.b
```
