# Changelog

## 0.18.0 (2026-12-04)

### Added

Found by reading the disassembly of TAFC PB201214's `bin` programs
(jbc-internals' `asm/bin`) and probing what it showed
(`tests/tafc/file-command-*.b`, TAFC-DEEP-DIVE.md section 9):

- `EXECUTE "CREATE.FILE ..."`, `create.file`, `CLEAR.FILE`, `clear.file`,
  `DELETE.FILE` and `delete.file` run the file commands, as in TAFC,
  where they are names of the same programs. They went to the shell,
  which had no such command; R19 runs them 83 times.
- The options of the file commands: words that start with `-` before the
  others and the last word from its `(` are options of CREATE-FILE and
  DELETE-FILE, and a `(` that starts another word is dropped with the `)`
  at its end. jbcc took them as names or sizes and gave a format error.
  `CREATE-FILE -S` is silent, `CREATE-FILE ... (I)` asks for an account
  and makes the file in its user's home directory, and `DELETE-FILE -r`
  or `(R)` deletes each word's file alone. CLEAR-FILE takes no options,
  as in TAFC: it only drops a `(` that its words start with and a `)` at
  their end.

## 0.17.0 (2026-12-04)

### Added

- In the browser (`jbcc.browser`, the playground), `@(col, row)` and the
  one-argument `@(n)` codes, `SYSTEM()`, `SLEEP`, `MSLEEP` and `RQM` are
  taken; they were refused as unavailable. The cursor codes are the vt100
  ones written natively. `SYSTEM(2)` and `SYSTEM(3)` read `COLUMNS` and
  `LINES`, `SYSTEM(14)` counts the bytes of standard input not yet read
  and `SYSTEM(24)` is 0, since the input is a byte stream that echoes
  nothing. `KEYIN`, `IN`, `ECHO` and timed `INPUT` stay unavailable there
  (`tests/programs/browser-terminal.b`).

## 0.16.0 (2026-12-03)

### Behaviour changes

- RECORDLOCKED gives 3 for a file the process holds with FILELOCK, as
  TAFC PB201214 does (observed 2026-12-03). It gave 2.

Found by reading TAFC's runtime in disassembly and probing what it showed
(TAFC-DEEP-DIVE.md):

- `SYSTEM(n)` of a number TAFC PB201214 has no answer for is 0, as there,
  and so is `SYSTEM` of text that is not a number; jbcc stopped with
  "unsupported SYSTEM key". `SYSTEM(21)` and `SYSTEM(101)` are the port,
  `SYSTEM(44)` is 99 and 15, 49, 50, 1008, 1009, 1015 and 1020 are empty.
  The numbers TAFC answers from its process, terminal or installation
  and jbcc has nothing for still stop (README, "SYSTEM")
  (`tests/tafc/system-unknown-keys.b`).
- ICONV with a D code reads five digits as `YYDDD`, a year and a day of
  that year: `ICONV('12345', 'D')` is 16416, 10 December 2012; jbcc gave
  `''` with STATUS() 1. In `YYYYDDD` and `YYDDD` day 000 is the day before
  the year, and a day past the year's end is no date:
  `ICONV('2012367', 'D')` is `''` with STATUS() 1, where jbcc gave 16438,
  and `ICONV('2012000', 'D')` is 16071, where jbcc gave `''`
  (`tests/tafc/iconv-year-day.b`).
- A D code with an `I` after its year width and separator (`DI`, `D2I`,
  `D/I`, `DI/`) converts in OCONV as ICONV with `D` does:
  `OCONV('1/2/68', 'DI')` is 2 and `OCONV('abc', 'DI')` `''` with
  STATUS() 1; jbcc gave the value back
  (`tests/tafc/conversion-date-input-code.b`).
- ICONV with MX makes a byte of every two, hex digits or not, and leaves
  STATUS() alone: `ICONV('1G', 'MX')` is a blank. jbcc stopped at the
  first pair that was not hex, gave `''` with STATUS() 1 when there was
  none, and set STATUS() 0 otherwise. `MX0C` is `MX`, in OCONV and ICONV;
  jbcc did not know it (`tests/tafc/conversion-hex-input.b`).
- ICONV takes the G, L and R codes, which do what they do in OCONV; jbcc
  warned of an unknown code and gave `''`. A G code sets STATUS() 1 when
  the text ends before the first group it wants, in OCONV too, where
  jbcc left STATUS() alone (`tests/tafc/conversion-tests-input.b`).
- OCONV with an MT code leaves STATUS() alone for text that starts with
  digits, such as `12abc`, and for a lone sign or point; jbcc set 1
  (`tests/tafc/conversion-time-status.b`).
- FMT's `T` option cuts the decimals where the mask would round:
  `FMT(1234.567, 'R2T')` is `1234.56`, as T24 formats share counts with
  `'R6T'`. jbcc gave the text `T`. The options `Z`, `T`, `C`, `D` and `E`
  may be lower case (`'Rc#9'` in R19), the last of several credit
  indicators wins where jbcc gave the mask's text back, and the precision
  may follow any option (`'R$2'`), not only the comma
  (`tests/tafc/fmt-options.b`).
- FMT with `Z` leaves nothing of a zero: `FMT(0, 'R2$Z')` is `''`, where
  jbcc gave `$`, and `'R2ZC'` gives `''`, where jbcc gave two blanks. `$`
  comes before `E`'s bracket: `FMT(-7, 'R2$E')` is `$<7.00>`; jbcc gave
  `<$7.00>`. `FMT(X, 'T')` is X; jbcc gave `''`.
- FMT sets STATUS(): 0 for a format mask or an MD, MR or ML code, 1 for
  any other mask, which then converts as OCONV does. jbcc left STATUS()
  alone (`tests/tafc/fmt-status.b`).
- The `MCXB` and `MCBX` codes, hex digits to binary digits and back, which
  T24 R19 uses with ICONV; jbcc warned of an unknown code and gave `''`
  (`tests/tafc/conversion-hex-binary.b`).

- An `ELSE` after a WRITE, CLOSESEQ, OSCLOSE, RECORDLOCKU or an IN without
  FOR, inside a one-line `THEN` arm, belongs to the statement around it, as
  in TAFC PB201214, where these statements take no `ELSE`. jbcc gave it to
  the inner statement, so `IF A THEN WRITE R ON F, K ELSE WRITE R ON G, K`
  wrote nothing when A was false; it now writes to G. The `ELSE` may start
  the next line, as in T24's `XT.MATCH.MAP`. A `THEN` or `ELSE` after
  these statements anywhere else is still jbcc's own extension
  (`tests/tafc/else-after-armless-statement.b`).

Found by running the snippets that differed from TAFC PB201214 one by one
(TAFC-PROBES.md, "Snippet sweep on 2026-12-02";
`tests/tafc/snippet-sweep-functions.b`, `fmt-scaling-precision.b`,
`matbuild-element-zero.b`, `readlist-position.b`):

- The scaling digit m of a FMT mask moves the decimal point m less the
  PRECISION places to the left, not m places: under the default PRECISION
  `FMT(123456, 'R22')` is `12345600.00` and `FMT(123456, 'R26')`
  `1234.56`; jbcc gave `1234.56` and `0.12`.
- MATBUILD under prime puts a non-empty element 0 after the elements it
  was asked for, as MATWRITE does; an empty USING string is a field mark;
  a position past the ends is the end, where jbcc stopped with "position
  out of bounds"; a start past the end leaves the variable alone, in
  MATBUILD and in MATPARSE, whose SETTING it leaves too.
- MATBUILD with an end position and MATWRITE drop the delimiters the text
  ends with, as MATBUILD without an end did: `MATBUILD R FROM M, 1, 3` of
  `''`, `x`, `''` is `^x`, and MATWRITE of a cleared matrix writes `''`
  (`tests/tafc/matbuild-trailing-ends.b`). jbcc kept the trailing empty
  elements.
- `MAT A = x` makes element 0 `''`; jbcc left it alone. With element 0
  now part of MATBUILD, T24's `MAT R.NEW = ''` followed by a test of the
  built record against `''` depends on it
  (`tests/tafc/matrix-element-zero-cleared.b`).
- READLIST gives its variable the whole list with its position, so the
  text has the keys READNEXT already took; it leaves SETTING alone;
  `FROM n` reads numbered list n; and after SELECT of a file it takes
  ELSE, as that makes no list to read, where jbcc gave the keys.
- SELECT and SSELECT give SETTING 0 on success; jbcc gave `''`.
- PWR, SQRT, EXP, LN and the trigonometric functions round as TAFC does,
  the double times 10^PRECISION to a whole number: `PWR(2, 31.5)` is
  `3037000499.9761`, where jbcc gave `3037000499.976`.
- SOUNDEX drops a code that repeats the one before it, whatever stands
  between the two letters, and does not count the first letter's code:
  Jackson is `J25` (was `J222`), Lloyd `L43` (was `L3`).
- MAKETIMESTAMP, LOCALDATE and LOCALTIME drop fractions:
  `MAKETIMESTAMP(732, 1.9, 'UTC')` is 1, and a date with a fraction is
  no longer an error. Before 1970 they divide towards zero:
  `LOCALDATE(-1, 'UTC')` is 732 and `LOCALTIME(-1, 'UTC')` -1.
- `BITLOAD(value)` and `BITSET(0)` return 0; jbcc returned the old table
  and 1.
- DTX of a number whose double is past the signed 64-bit range is 0.
- `@(column, row)` keeps the low 32 bits of a coordinate:
  `@(4294967301,0)` is column 5.

Found by running the programs of `tests/io`, `tests/programs` and
`tests/routines` that differed from TAFC PB201214 (TAFC-PROBES.md, batch
26; `tests/tafc/sequential-status.b`, `sequential-arms.b`,
`os-file-status.b`, `seek-offsets.b`, `callonexit*.b` and the
`*-pending.b` probes):

- The sequential and OS file statements leave their SETTING variable
  alone when they work; jbcc gave it 0. This holds for OPENSEQ, OPENDEV,
  OSOPEN, CREATE, READSEQ, READBLK, WRITESEQ, WRITEBLK, WEOFSEQ, FLUSH,
  NOBUF, SEEK, DELETESEQ, OSREAD, OSWRITE, OSDELETE, OSBREAD, OSBWRITE,
  TTYGET, TTYSET and WRITELIST. A program that prints the variable after a
  success without assigning it first now gets the unassigned-variable
  warning.
- READSEQ and READBLK at the end of the file keep the variable's value
  and give SETTING 32768 with `STATUS()` 1; jbcc cleared the variable and
  gave 128. READBLK takes THEN with the bytes that are left when they
  are fewer than it asked for; jbcc took ELSE.
- WRITESEQ to a READONLY handle takes ELSE even when the statement has
  ON ERROR, with 24576 in SETTING and the system's error 13 in
  `STATUS()`. WEOFSEQ on a READONLY handle does nothing and takes THEN;
  jbcc took ON ERROR or ELSE with 24576.
- SEEK, WRITEBLK and NOBUF leave `STATUS()` as it was.
- SEEK takes THEN for every numeric offset: a fraction is cut off, a
  position before the start leaves the file where it is and an offset too
  large for the host is the end of the file; jbcc took ELSE with 32768.
- SEEK, NOBUF, READBLK and WRITEBLK on a handle whose file OPENSEQ did
  not find stop with NOT_FILE_VAR, as READSEQ and FLUSH did; jbcc took
  ELSE with 128. NOBUF on an open handle always takes THEN; after a read
  jbcc took ELSE with 32768 or stopped.
- CREATE on a pending handle whose file another handle has made opens the
  file and takes THEN; jbcc took ELSE. CREATE of an empty value or of an
  open handle takes ELSE; for the empty value jbcc stopped with "CREATE
  requires an OPENSEQ handle".
- OPENSEQ, OPENDEV and OSOPEN leave `STATUS()` 0 for a missing file (was
  128) and the system's error 9 for a directory (was 32768).
- OSDELETE that fails gives SETTING 128 for a missing file and 32768
  otherwise, leaves the system's error number in `STATUS()` and, without
  ON ERROR, runs on; jbcc gave 1 to both and stopped with "OSDELETE
  failed". DELETESEQ of a missing file leaves `STATUS()` 2.
- OSWRITE writes byte 128 as it is, where jbcc wrote byte 0, and ends the
  file with a newline: `OSWRITE 'x' TO F` writes `x` and a newline, and a
  field mark the text ends with becomes that newline. OSREAD drops the
  final newline, so the text reads back as written.
- RELEASE with ON ERROR of a variable that holds no file sets `STATUS()`
  to -1; jbcc gave 128.
- CALLONEXIT returns the number of names registered so far, where jbcc
  returned 0 for success and an error number otherwise; the subroutine
  receives the whole text, its name first, where jbcc passed the text
  after the first value mark. A name without a linked subroutine is
  counted and passed over, and names registered while the subroutines
  run are counted from 1 again and not called.

- `ON n GOTO` with a selector out of range continues at the next
  statement with no message, as TAFC PB201214 does in both emulations;
  jbcc warned and jumped to the first or last label. `ON n GOSUB` is
  unchanged: it warns and takes that label, where TAFC stops in its
  debugger (`tests/tafc/on-goto-range.b`).
- EXECUTE, PERFORM or CHAIN of an empty or blank command ends the program
  with TAFC's PERFORM_NULL message on standard error and status 7; jbcc
  went on (`tests/tafc/execute-null.b`).
- CLOSE of a variable that holds no file does nothing, and takes its
  ON ERROR clause when it has one; jbcc stopped with "CLOSE requires an
  open record file" (`tests/tafc/close-not-file.b`).

- LOCATE takes any order as TAFC PB201214 does: `A` or `D` orders the
  list, `R` or `N` after it compares right-justified or numerically and
  anything else by bytes, so `BY 'A'` and `BY 'AS'`, which T24 uses, mean
  `AL`; an order that starts otherwise is none. jbcc stopped with
  "unsupported LOCATE order" (`tests/tafc/locate-order-codes-prime.b`).
- `FILEINFO(F, key)` with a key other than 0 returns the STATUS
  statement's fields, as in TAFC, and stops with NOT_FILE_VAR for a
  variable that holds no file. Key 2 returned a path and other keys
  stopped; `FILEINFO(F, 2)<20>` is the path now
  (`tests/tafc/status-fields.b`, `fileinfo-not-file.b`).
- The STATUS statement returns 31 attributes: 24 to 26, 28 and 29 are 0,
  27 repeats the path of attribute 20 (it was empty), 30 is the user's
  name, and a sequential file has 0 in 22 and 23.
- READSEQ takes at most 1,024 bytes and leaves the rest of a longer line
  for the next read, as TAFC does; jbcc dropped the rest of the line
  (`tests/tafc/sequential-record-size.b`).

- Under prime, a FOR whose step has a whole part of 0 (`STEP 0`,
  `STEP 0.5`, `STEP -0.25`) runs no iteration and leaves the loop variable
  as it was, as TAFC PB201214 does; jbcc ran the fractional loop and
  looped for ever at step 0. A step of 1 or more keeps its fraction, and
  jbase is unchanged (`tests/tafc/for-small-steps.b`).

- XMLTODYN without a stylesheet reads its document as TAFC PB201214
  does, by scanning the text (`tests/tafc/xmltodyn-strict.b`). A document
  with no `<data` is "Invalid XML document" (jbcc gave `''`); a position
  that is not `attribute="n" value="n" subvalue="n"` in that order and in
  double quotes is "Malformed XML record" (jbcc read any order and
  quotes, and a missing number as 1); an entity other than the five named
  ones is "Invalid special character" (jbcc decoded numeric ones and kept
  unknown ones); the text stops at the first `<`; two elements at one
  position join; the root element may have any name. An element at a
  position before the last one is "Malformed XML record"; jbcc put it in
  place, and TAFC runs out of memory there.

- DYNTOXML without a stylesheet writes an empty element only where it
  ends its group, as TAFC PB201214 does: `'a' : @SM : '' : @SM : 'c'` has
  no element for the empty subvalue 2, which jbcc wrote, and
  `'a' : @VM : '' : @FM : 'z'` has one for the empty value 2, which jbcc
  left out (`tests/tafc/dyntoxml-empties.b`).

### Added

- `OPEN` opens J4, JR, J3 and JP files on disk, and the record statements
  read and write them in TAFC PB201214's format, so jbcc and TAFC can use
  the same files. A name is looked up in the working
  directory and in `JEDIFILEPATH`; `OPEN 'DICT', name` opens `name]D`. An
  `OPEN` of such a file took ELSE before.
- `OPEN` of a directory gives a UD file: a file for each record, with line
  feeds for field marks. It took ELSE before.
- `EXECUTE "CREATE-FILE ..."` makes J4, JR, J3, JP and UD files, with
  TAFC's output and bytes, and `CLEAR-FILE` and `DELETE-FILE` empty and
  remove them. The runtime runs the three commands; before, the shell
  found no such command.
- A name without a data section opens through the Q pointer in its
  dictionary, so a dictionary made alone opens by its name.
- The statements lock what TAFC locks, so processes of jbcc and of TAFC
  can read and write one file at the same time. READU, READL, READVU,
  MATREADU, RECORDLOCKU and FILELOCK hold between processes: with LOCKED
  they take that clause, and without it they wait. RECORDLOCKED gives
  -1, -2 and -3 for another process's locks.
- `STATUS ... FROM` of such a file gives TAFC's 30 attributes, and
  `FILEINFO` the same.
- J4-JR-REIMPLEMENTATION.md lists the design decisions, the locks and
  what is left out: encrypted files, secondary indexes
  (`tests/test_hashed_files.py`, `just tafc-files`).
- The `@` names TAFC PB201214 knows and T24 does not use: `@CR`, `@LF`,
  `@TAB`, `@ESC`, `@FF`, `@USER.RETURN.CODE`, `@APPLICATION.ID` and
  `@USER.TYPE` (`tests/tafc/at-rare-names.b`). jbcc rejected them as
  unsupported system variables.
- The FMT elements TAFC PB201214 reads and T24 does not use
  (`tests/tafc/fmt-rare-elements.b`, `fmt-patterns.b`, `fmt-pound.b`):
  the `U` and `Q`
  justifications and the justification in lower case; the options `F`,
  the pound sign, `<`, `B` and `P`; a fill character before `T` and before options;
  digits with options and no justification (`'10D'`); `%n` and `*n`
  slots, a backslash and groups in parentheses in a pattern; a pattern
  after options, a width or digits; `T` before a pattern; and text after
  the options as the result. jbcc gave the mask's text for most of them.
  Two results that jbcc had change with them: a blank value under `L` or
  `T` with decimals in a width of two digits is blank, where jbcc gave 0
  (`FMT('', '12L2')`), and `'L(#3)(#4)'` and `'L#3\\##2'` follow the
  group and backslash rules.
- IOCTL commands 60 (`JIOCTL_COMMAND_SEQ_NO_DELIMITER`) and 62
  (`JIOCTL_COMMAND_SEQ_CHANGE_RECORDSIZE`) on a sequential file, which T24
  uses to read and write files without line ends: after 60, WRITESEQ adds
  no newline and READSEQ reads the record size whatever the bytes are; 62
  sets that size (`tests/tafc/sequential-no-delimiter.b`,
  `sequential-record-size.b`).
- The built-in `JBC.h` names IOCTL commands 60, 61, 63 and 74.
- `--tafc-strict` also refuses `THEN` or `ELSE` after an IN without FOR,
  and an `IN ... FOR` with neither, and no longer refuses an `ELSE` on a
  WRITE's line that belongs to the IF around it.
- `tools/check_corpus.py` checks the C of up to 32 units in one cc run,
  each unit's names kept from the others (`tools/c_batch.py`), and falls
  back to one unit per run for a batch cc rejects. The R07, R10, R12, R13
  and R19 scans write the same reports as before, in 3 min 39 s together
  instead of 7 min 51 s with 8 workers. `--c-batch UNITS` sets the
  number; `--c-batch 1` checks every unit alone.

### Changed

- In a unit test (`tools/run_tuts.py`), a READ, READU or MATREAD of a file
  the target never opened takes ELSE again, and CLOSESEQ of one, or of a
  file OPENSEQ did not find, does nothing. Since 0.14.0 they stopped with
  NOT_FILE_VAR or "CLOSESEQ failed" there as in a compiled program, where
  TAFC stops too, and 52 R19 unit tests that had passed ended in an
  error. Compiled programs are unchanged.
- In a unit test, a matrix the test gives to `UTF.addParam` or
  `UTF.addStubCommonChange` and dimensions afterwards is the matrix the
  target gets. The DIM moves the elements, and the test runtime kept
  their old place, so the target read freed memory: R19's
  `AC.GET.LOCKED.AMOUNT_1` and `AVAIL.FUNDS.TIDY.UP_1` crashed on Linux
  and passed by chance on macOS (`tests/programs/testcase/redim.tut`).
  Compiled programs are unchanged.
- `tools/check_corpus.py` and `tools/run_tuts.py` no longer give GCC a
  precompiled runtime header that Clang wrote into the same cache: where
  cc had been Clang and was then GCC, every unit ended in a C diagnostic
  ("-pch: No such file or directory").
- The runtime compiles with GCC 15 again: SEEK's check of a position past
  the file system's range, added after 0.15.0, was a comparison GCC
  rejects under `-Werror` where `off_t` is 64 bits wide.
- The runtime compiles with GCC 15 under `-Wall -Wextra -Werror`, as
  jbcc's tests and corpus tools build it: GCC 15 (Ubuntu 26.04) rejected
  seven `snprintf` calls whose buffers only fitted the values they are
  given (`-Wformat-truncation`). Dates and times are written as before.
- DYNTOXML, XMLTODYN and XMLTOXML find libxml2 2.14 and later, which is
  `libxml2.so.16` (Ubuntu 26.04); only `libxml2.so.2` was tried, so they
  stopped with "requires an XML backend". libxml2 is now taken through
  libxslt, so the two are always the pair the system built together.

## 0.15.0 (2026-12-01)

### Behaviour changes

Found by the new random differential tester and matched to TAFC PB201214
(TAFC-PROBES.md batch 23, `tests/tafc/fuzz-batch-1.b`,
`tests/tafc/precision-integers.b`, `tests/tafc/substring-lengths.b`):

- A number used as a substring position, count, field number or character
  code is rounded to the PRECISION before it is truncated, as are MOD's
  operands; INT still truncates. This changes results only under low
  PRECISION, such as `S[1.5]` under PRECISION 0.
- A substring length of -k stops k - 1 characters short of the end:
  `'ABCDEFGH'[3, -2]` is `CDEFG`; jbcc read every negative length as -1.
- NEG of a dynamic array multiplies it by -1 element by element; MCT
  starts a word only after a space (`A.b.c`); FMT with a width of 0 leaves
  the value; EXTRACT with a text position gives ''; ICONVS and OCONVS with
  an empty mask return the value instead of stopping; SUM, MINIMUM,
  MAXIMUM and ABSS take numbers with blanks round them under prime; XTD
  reads a signed leading hexadecimal number in 32 bits.

- Dividing by a number that is 0 at the PRECISION, such as `12 /
  '0.000001'` at the default PRECISION 4, never ended; it is a division by
  zero, which gives 0 with a warning under prime, as in TAFC
  (`tests/tafc/no-stops.b`).
- A number past 64 bits used as a count, position or character code no
  longer stops the program: it is the most negative integer, as in TAFC,
  so STR and SPACE give '' and CHAR byte 0. INT of such a number, or of
  `'.5'`, keeps the text's sign and digits; CHAR of text is byte 0.

- REPLACE, INSERT and DELETE positions follow TAFC (TAFC-PROBES.md W2,
  `tests/tafc/replace-positions.b` and three position grids): `<f,0,s>`
  reads the field as subvalues alone; field 0 builds the element as in an
  empty field 1 and puts it first, in assignment too; INSERT `<0,0,s>` is
  `<1,1,s>` and pads subvalues past the last field; a position past 64
  bits is 0; DELETE rounds its positions at the PRECISION.

- The result of a division (and of DIV, SADD, SSUB, SMUL and SDIV), and
  arithmetic on it, used as a count or position rounds to the nearest
  integer, as TAFC PB201214 takes it, where other numbers truncate:
  `SPACE((80 - LEN(T)) / 2)` gives one blank more for a title of odd
  length, `STR('x', 7 / 2)` is xxxx (TAFC-PROBES.md W12,
  `tests/tafc/float-positions.b`).

- MOD and REM by 0 give the dividend back as it is, text and blanks
  included, as TAFC PB201214 does: `MOD('a.b.c', 0)` is a.b.c, not 0
  (`tests/tafc/zero-divisors.b`). Division by zero stays 0: TAFC's
  `0.0nan` and `0.0inf` values, which depend on whether each operand holds
  a whole number, a decimal or text, are a deliberate discrepancy
  (TAFC-PROBES.md W3).

- FOLD folds as TAFC PB201214 does (TAFC-PROBES.md W4,
  `tests/tafc/fold-lines.b`): the whole text is one line, a field mark in
  it an ordinary byte; the rest keeps its blanks once it fits; a break
  drops the blanks around it and an empty rest is still a line.
  `FOLD(5:@FM:'':@FM:7, 1)` is 5, four marks and 7, not 5]]7.

- The EXTRACT function reads an empty position as 0 and rounds a position
  at the PRECISION before truncating it, as `X<...>` does (TAFC-PROBES.md
  W5): `EXTRACT(@FM:'y', 2, '')` is y, and under PRECISION 0
  `EXTRACT(X, 1.5)` is `X<2>`.

- INT keeps numeric text's sign and digits as written, as TAFC PB201214
  does: `INT('+3.7')` is +3, `INT('007')` 007, `INT('-01.9')` -01, while
  `INT(-0.4)` is 0. DROUND returns a number written with a plus sign as it
  is and takes a lone minus as 0 (TAFC-PROBES.md W6,
  `tests/tafc/int-as-written.b`).

- DROUND's places follow TAFC PB201214: text, a negative count or one
  past 99 keep the default four (`DROUND('3.14159', -1)` is 3.1416, was
  3), and signs, digits and points that make no number, such as
  `'1.2.3'`, are 0 (`tests/tafc/dround-arguments.b`).

- EQS, NES, LTS, LES, GTS and GES take an empty element as 0, as TAFC
  PB201214 does: `EQS('', '-0')` is 1 and `GTS('', ' ')` is 1, as '0' sorts
  after a blank (TAFC-PROBES.md W7, `tests/tafc/element-comparisons.b`).

- Conversions of text follow TAFC PB201214 (TAFC-PROBES.md W8,
  `tests/tafc/conversion-text.b`): ICONV MT takes any byte but a digit, A
  or P as a separator (`'1E3'` is 1:03) and A or P as AM or PM; MD, MR, ML
  and FMT drop commas before the point of a number (`OCONV('1,234', 'MD2')`
  is 12.34) and take blanks alone as 0 for MR and FMT, '' for MD, ML and
  FMT L without a width; MCT capitalises a word's first letter wherever it
  is (`3Rd`); date and time codes take blanks or a leading byte 0 as 0 and
  DWA upper-cases text.

- Dates before year 1 no longer stop the program: OCONV runs the proleptic
  Gregorian calendar on and writes the year before Christ as TAFC PB201214
  does (`OCONV(-1000000, 'D4')` is 02 FEB 00771,
  `tests/tafc/dates-before-year-1.b`).

- CONVERT deletes a byte listed more than once when any of its places has
  no replacement, as TAFC PB201214 does: `CONVERT('aba', 'xy', 'abc')` is
  yc, was xyc (TAFC-PROBES.md W9, `tests/tafc/convert-repeats.b`).

- ABS and ABSS give 0 for text that starts with a byte below '0' (a blank,
  sign, point, quote or $), as TAFC PB201214 does: `ABS('$5')` is 0, while
  `ABS('12abc')` stays 12abc (TAFC-PROBES.md W10, `tests/tafc/abs-text.b`).

- INDEX with an empty search is 1 whatever the occurrence, as TAFC PB201214
  gives it: `INDEX(X, '', -1)` is 1, was 0 (TAFC-PROBES.md W11,
  `tests/tafc/index-empty.b`).

- More conversions follow TAFC PB201214 (TAFC-PROBES.md W13,
  `tests/tafc/conversion-input.b`): ICONV D reads three digits alone as a
  day of this year (`ICONV('100', 'D')` is 10 April) and a one-digit year
  as no date (`'1/2/3'` gives ''); OCONV MT of text that starts with digits
  reads them as seconds (`'12abc'` is 00:00:12); ICONV MD and MR of blanks
  are 0; a minus sign stays on zero under MD, MR and ML (`OCONV('-0',
  'MD2')` is -0.00); FMT with a one-digit mask takes blanks as 0 and drops
  commas; a division's result rounds as a date or time (`OCONV(3 / 2, 'D')`
  is 02 JAN 1968) where text still truncates; a lone point or sign is day 0
  and, but for +, 0 to MD and MR; a date past 64 bits comes back as it is
  instead of stopping the program.

- From the work list's closing fuzz seeds (TAFC-PROBES.md, closing check):
  SQRT, LN, EXP, the trigonometric functions and PWR read their operands at
  the PRECISION (`SQRT('0.00004')` is 0 under the default precision,
  `tests/tafc/math-operands.b`); reading a position below -1 gives ''
  (`tests/tafc/negative-positions.b`); ABS of a dynamic array less than 0
  negates it as NEG does, and leaves another as it is; MOD and REM skip
  blanks around the dividend and take an array divided by '' element by
  element; OCONV R range tests take the value's integer part, truncated
  toward zero (`OCONV('10.5', 'R1,10')` is 10.5, `OCONV('.5', 'R1,10')` '');
  FMT with a precision takes a lone point as 0 and a lone minus as -0
  (`FMT('-', 'R2')` is -0.00, `tests/tafc/range-fractions.b`).

### Added

- `just tafc-fuzz` (`tools/tafc_crosscheck/fuzz.py`): random differential
  testing against TAFC, reporting each difference at the innermost
  expression where it starts.

### Changed

- The runtime has a header, `src/jbcc/jbc.h`, which declares what
  generated C uses of it; `jbc.c` includes it. Standalone C is still one
  file, with the header and the runtime in it and the same feature macros.
  The tools compile `jbc.c` once with every feature, and once more for
  unit tests (`JBC_UTF`), and each program after the header: the native
  tests, `run_tuts.py` and the corpus check no longer build a runtime per
  feature set from Clang's syntax tree, and work with any C compiler. The
  native tests run in 29 s instead of 33-36 s (all builds now share the
  object, not only those without feature macros), and a cold corpus check
  of 1,000 R10 units in 5.0 s instead of 8.9 s.
- The runtime collects at once after a sequential file opens, instead of
  in every program built with `JBC_SEQUENTIAL`; every program defines
  `jbc_common_size` and `jbc_find_exit_callback`.

## 0.14.1 (2026-11-30)

### Behaviour changes

- In the browser (the playground's WASI build), INPUT with nothing left to
  read stops with TAFC's STDIN message and status 6, as natively since
  0.14.0; it gave ''.

## 0.14.0 (2026-11-30)

### Behaviour changes

Runtime errors as TAFC PB201214 reports them, and the jBC guide's last
runtime differences (TAFC-PROBES.md batches 21 and 22,
`tests/tafc/runtime-errors*.b`):

- A file statement without ON ERROR given a variable that holds no file
  prints TAFC's NOT_FILE_VAR message on stdout, with `Var` and the
  variable's name for record files, and ends with status 99; jbcc printed
  `WRITE failed` and the like on stderr and ended with 1, and READ and
  MATREAD took ELSE. Sequential statements on a pending handle (OPENSEQ
  took ELSE), other than WRITESEQ and CREATE, stop the same way.
- A matrix subscript out of range prints ARRAY_SUBS and ends with 99.
- INPUT and IN at the end of the input print STDIN and end with status 6;
  INPUT gave ''.
- An OSWRITE that cannot write, without ON ERROR, prints WRITE_ERROR with
  the system's error number and ends with 99; after OSREAD or OSWRITE
  cannot open a file, `STATUS()` is that number (2 for a missing file),
  not 128 (`tests/tafc/os-files.b`).
- IOCTL with a command jbcc has no backend for returns 0 instead of
  stopping. MCD and MCX work as MCDX and MCXD, which no longer stop on
  text, negative or fractional values; ICONV turns them round
  (`tests/tafc/hex-codes.b`).
- A program that prints nothing ends with its FOOTING; a CLOSESEQ of a
  variable that holds no file as the last statement does not stop.
- CLOSESEQ takes ON ERROR. INPUT `@(x,y)` writes its cursor move only when
  standard input is a terminal, as it does the prompt.

Programs that give other results, to match TAFC PB201214 on the jBC
guide's examples (TAFC-PROBES.md batch 20):

- A record or file statement (READ, WRITE, DELETE, MATREAD, MATWRITE,
  CLEARFILE, FILELOCK and the others) given a variable that holds no open
  file takes ON ERROR, sets SETTING to 32768 and `STATUS()` to -1; jbcc
  gave 128 and READ and MATWRITE skipped ON ERROR
  (`tests/tafc/not-a-file.b`).
- `@DATA` takes what DATA queued and empties the queue; it was ''.
  SYSTEM(26) is the INPUT prompt; jbcc stopped. SSELECT of a dynamic
  array sorts it into the list; jbcc failed (`tests/tafc/data-stack.b`).
- From PRECISION 16 comparisons take every digit
  (`tests/tafc/compare-precision.b`).
- HEADING and FOOTING read options only in single quotes: `"P"` is text
  (`tests/tafc/heading-quotes.b`).
- PWR and `^` of a negative base with a fractional exponent give `0.0nan`
  without a message; `@(-128)` ends attributes; PRINTERR of '' prints
  nothing; MSLEEP and SLEEP show what was printed before they pause.

### Changed

Programs jbcc refused to compile and now compiles, as TAFC does
(`tests/tafc/source-lines.b`, `tests/tafc/matrix-shapes.b`):

- A line of dots is a label named by its dots, and dots after `;` an
  empty statement. A line that starts with a `$` directive jpp does not
  know ends the source.
- A matrix element with fewer subscripts than dimensions takes the rest as
  1, and a local DIM can change the number of dimensions.
- SELECT takes ON ERROR, and INPUT takes fill characters after the length
  (`INPUT @(17,2):X,50,'_..':_`).

### Added

- `just coverage` (`tools/probe_coverage.py`) reports how much of the jBC
  that T24 R07 to R13 use TAFC has confirmed, through the recorded probes,
  the TAFC_OBSERVED programs and the guide blocks that match TAFC, and
  lists what is not covered by uses.
- The corpus checker compiles the runtime once per feature set and checks
  each unit against it, which takes the five corpus scans from 18 to 8
  minutes with the same results; `--no-runtime-object` checks the old way.
- TAFC-PROBES.md, renamed from R12-PROBES.md, logs every probe batch and
  says where each came from.

## 0.13.0 (2026-11-30)

### Behaviour changes

Programs that ran before and now give other results
(`tests/tafc/array-operators.b`):

- `+`, `-`, `*`, `/`, their assignment forms, `++`, `--`, unary minus, MOD
  and REM work element by element on a dynamic array, as ADDS does under
  prime, under both emulations: `(1:@VM:2) + 10` is `11]2`; jbcc warned
  and took the array as 0. REUSE works with `+` and `-` too, and
  `array / REUSE(0)` gives 0 without a warning.

Programs that stopped with a jbcc error and now run on, as TAFC PB201214
does (TAFC-PROBES.md batch 18, `tests/tafc/math-domains.b`,
`tests/tafc/fmt-odd-masks.b`):

- LN, EXP, SQRT, PWR and `^`, ASIN and ACOS take text as 0 and print an
  infinity as `0.0inf` and a NaN as `0.0nan`, as TAFC prints them:
  `LN(0)` is `0.0inf`, `LN(-1)` `0.0nan`, `0 ^ -2` `0.0inf`; `SQRT(-1)` is
  0. FADD and the other F functions take '' and text as 0, and FDIV by 0
  is 0; SDIV by 0 is `0.0nan`.
- A precision, occurrence, width or field number that is text, negative
  or a fraction no longer stops DROUND, SMUL, SDIV, CHANGE, EREPLACE, SWAP,
  FOLD, MATCHFIELD, PAGE or CHANGETIMESTAMP: a fraction truncates, text in
  an occurrence means all, and a width below 1 is 1. RND truncates a
  fractional bound and takes text or a bound past 32 bits as the whole
  range.
- COMPARE with a justification other than R compares left-aligned; an
  unknown TRIM mode leaves the text; ABSS keeps a text element; DTX of ''
  is 0; BITCHECK(0) and a bit number out of range give 0; SPACES keeps an
  empty element empty and holds a count in 32 bits.
- FMT with a mask it cannot read: a fill with no count is one column
  (`FMT(42, 'R%')` is 2), a width of 0 leaves the text, and characters it
  cannot read take the place of the result (`FMT(42, 'R2Q')` is Q).

### Changed

Programs jbcc refused to compile and now compiles, as TAFC PB201214 does
(TAFC-PROBES.md batch 19, `tests/tafc/tafc-compiles.b`,
`tests/tafc/reuse-scalars.b`):

- ASSIGNED and UNASSIGNED of any expression, REUSE of a value outside a
  REUSE operation, compound assignment to a substring (`Text[1] += 1`),
  MATREAD with a LOCKED clause, a second `$PACKAGE`, `EQU X TO` with
  nothing after it, `INPUT X _` and a select-list number past 10.
- DEL, `++`, `--` and REMOVE of an unassigned variable warn at runtime,
  as other reads do, unless `--reject-unassigned-reads` is given.

## 0.12.0 (2026-11-30)

### Behaviour changes

Programs that ran before and now give other results, each to match TAFC
PB201214 as its recorded probe shows (TAFC-PROBES.md batches 15 to 17):

- `RND(0)` and `RND('')` give 0, and a negative bound is taken by its
  magnitude; jbcc stopped. SYSTEM(1036) is the blocked lock count and a
  second 0 (`0^0`), SYSTEM(41) is the release and SYSTEM(1013) has TAFC's
  four memory figures, as zeros; jbcc stopped on 41 and 1013
  (`tests/tafc/system-clock-t24.b`).
- A word jbccom reserves (453, such as KEY, DATE, PROGRAM or ALL) is no
  longer a variable, matrix or parameter name, as in TAFC's jbccom;
  `--tafj-syntax` keeps the old leniency, which R19's TAFJ code needs.
  One unit of R07, R12 and R13 relied on it, `EBS.TESTING` with
  `ALL = 'N'`, which TAFC rejects too.
- A colon at the end of an expression ends it before a reserved word, as
  in jbccom's grammar: `EXECUTE 'X': PASSLIST L` passes the list L; jbcc
  read PASSLIST as a variable and dropped the clause (T24 EB.COMPILE;
  `tests/tafc/trailing-colon.b`).
- As in jbccom: a division by a constant 0 (`1 / 0`, `1 / (2 - 2)`) is
  refused when compiled; SELECT takes a variable; HUSH takes ON, OFF or an
  expression; WRITET's channel follows ON or FROM, not TO; a label starts a
  line; REM starts a comment only at the start of a statement, not of a
  continued line; `@COMPANYNO`, `@SYS_BELL` and `@USER_NO` are unknown
  (`@SYS.BELL` and `@USER.NO` are known).
  `--tafj-syntax` (the option above) accepts all of these but the first
  and the REM rule.

## 0.11.0 (2026-11-30)

### Behaviour changes

Programs that ran before and now give other results, each to match TAFC
PB201214 as its recorded probe shows (TAFC-PROBES.md, snippet sweep):

- Under prime, a FOR counter ends at its last value, not one step past the
  limit (`FOR I = 1 TO 3` leaves I at 3), and a FOR loop that does not run
  leaves its counter as it was; NEXT adds the STEP as it is then, so a body
  that changes the STEP changes the loop (`tests/tafc/for-step.b`).
- COL1() and COL2() follow FIELDS too, and with an empty delimiter COL2()
  is the length plus one; FIELD and GROUP with a delimiter of more than
  one byte and a count above 1 split on its first byte, as TAFC does
  (`FIELD('a::b::c', '::', 2, 2)` is `:b`) (`tests/tafc/field-columns.b`).
- Assigning to a delimited substring uses the first byte of the
  delimiter, and a field past the end or an empty last field gets a
  delimiter after the value (`E = ''; E['*', 3, 1] = 'v'` gives `**v*`)
  (`tests/tafc/delimited-assignment.b`).
- A 0 position after the field: EXTRACT, DELETE and DEL take the field
  (`DELETE(R, 1, 0, 1)` deletes field 1), INSERT inserts a field, and an
  assignment takes the 0 as 1, as REPLACE does. DEL rewinds REMOVE even
  when it deletes nothing. DIV takes `''` and text as 0, and a zero divisor
  gives 0, without a warning. `COMPARE(a, b, 'R')` ranks a longer string
  above a right-aligned shorter one (`COMPARE('x', ' x', 'R')` is -1)
  (`tests/tafc/zero-positions.b`).
- A number literal with a point keeps its spelling, as TAFC keeps it:
  `X = 1.50; CRT X` prints `1.50` and `.5` prints `.5`; it printed `1.5`
  and `0.5`. Integer literals still drop leading zeros.
- Under prime, TRIM modes F, E and D, TRIMFS and TRIMBS trim blanks only,
  not tabs. SPLICE joins every pair, empty elements and an empty separator
  too (`SPLICE('', '+', '')` is `+`). COUNTS gives `''` for an empty last
  element. SEQS, CHARS and STRS treat an empty element as SEQ, CHAR and STR
  do, and `CHAR('')` is byte 0 (`tests/tafc/literals-and-trim.b`).
- SORT splits at field, value and subvalue marks only; a text or item
  mark stays inside its element. SELECTE copies the default list from its
  start, not from where READNEXT has reached (`tests/tafc/sort-selecte.b`).
- STOP and ABORT end with status 0; ABORT ended with 1. A message
  identifier TAFC knows (200 to 203) prints its message on stdout and ends
  with the number less 150; any other is reported on stderr as
  `!!! Error message ... not found !!!`; jbcc wrote `ABORT [201] file` to
  stderr. PRINTERR 202 prints nothing and 200 and 203 print their messages.
  A MATREAD of a missing record leaves INMAT() as it was
  (`tests/tafc/group1-functions.b`, `tests/tafc/group1-files.b`).

## 0.10.0 (2026-11-30)

### Behaviour changes

Programs that ran before and now give other results, each to match TAFC
PB201214 as its recorded probe shows (TAFC-PROBES.md batches 6 to 9):

- REUSE works on dynamic arrays: a REUSE side that runs out of elements at
  any level repeats its last one, and an empty element of it takes the
  last nonempty one; it worked on single values only.
- EQS, NES, LTS, LES, GTS and GES compare every pair, with a missing or
  empty element as `''`; a pair with an empty element gave `''`.
- ANDS and ORS take an empty element as false; MODS takes it as 0 and
  gives the dividend for a zero divisor.
- Under prime, ADDS, SUBS, MULS and DIVS take text as 0 and a zero divisor
  as 0 without a warning.
- FIND and FINDSTR never find an empty target, match a target with marks
  across elements, and FINDSTR counts each match in an element, overlapping
  ones too; FIND takes an occurrence below 1 as 1.
- A paged screen (HEADING or FOOTING) starts each page by clearing the
  screen, as `@(-1)` does, where it wrote a form feed, and the first
  heading clears it too. A heading always ends with a newline; a footing
  ends without one, and the newline that ends the last row of a page is
  dropped. HEADING, HEADINGE and HEADINGN fill the page before a new one,
  `HEADING ''` ends the heading without a new page and the next heading
  starts at page 1, and a program with a footing ends with it and a
  cleared screen (`tests/tafc/heading-pages.b`, `heading-only.b`).
- `'P'` and `^` in a heading or footing right-justify the page number in
  four columns, `'PN'` left-justifies it, and `'PP'` takes two; `'P'` and
  `^` were not padded.
- A READ, READU, READV, MATREAD or MATREADU of a missing record leaves
  `STATUS()` 0, where it was 128; OPEN of a missing file sets it to 2
  (`tests/tafc/select-lists.b`).
- `@SELECTED` and `SYSTEM(11)` count the keys left in the default list:
  SSELECT and FORMLIST set them, each READNEXT takes one off, SELECT of a
  file leaves 0, and READLIST and CLEARSELECT reset them; they kept the
  count of the last WRITELIST to the default list.
- READNEXT gives a field's first value as the key and the value after it
  to a second variable; an empty last field is no key.
- READLIST from the default list takes ELSE when no keys are left and
  leaves its variable alone; its SETTING variable is `''`, and FORMLIST's
  is 0. `CLEARSELECT ALL` clears every numbered list; it cleared a
  variable named ALL.
- ICONV D splits numbers at any other character (`12:30` is 30 December),
  reads a month number alone as its first day this year (`5` is 1 May)
  and gives `''` for a day past 31, which it rolled forward; OCONV takes
  `D2 E` (blank separator) and `D2E-` (as D2); ICONV MT reads a run of
  more than six digits as HHMMSS from its first six
  (`tests/tafc/t24-codes.b`).

## 0.9.0 (2026-11-30)

### Behaviour changes

Programs that ran before and now give other results, each to match TAFC
PB201214 as its recorded probe shows (TAFC-CROSSCHECK.md):

- REMOVE past the end of its list sets the variable to `''`; it was left
  unchanged (`tests/tafc/remove-end.b`).
- MATBUILD leaves out trailing empty elements; they were kept
  (`tests/tafc/matbuild-trailing.b`).
- Under prime, numbers with blanks around them compare as numbers:
  `" 1" = "01"` holds; the bytes were compared (`tests/tafc/compare-blanks.b`).
- FOR from `''` or text starts its variable at `0`; it held `''` on the
  first pass (`tests/tafc/text-operands.b`).
- LOCATE holds its start in 32 bits: a start of 99999999999 is 1215752191
  (`tests/tafc/locate-starts.b`).
- A spaced `A < B > C` is the extraction `A<B>` with `C` as an implicit
  format, and `A < B >= C` is `A<B> = C`; both compared as a chain
  (`tests/tafc/comparison-chains.b`).
- `@TTY` without a terminal is `''`; it was `phantom`, which a T24 unit
  test still gets (`tests/tafc/at-tty.b`).
- A sign, a point or a sign and a point with no digits (`.`, `-`, `+`,
  `-.`, `+.`) is false in a condition; it was true. Under jbase
  `NUM('-.')` is 1 (`tests/tafc/string-truth-*.b`).
- `**` and `^` take `''` as 0 and other text as 0 with a warning, and
  carry on; they stopped the program (`tests/tafc/rare-operators.b`).
- FMT and MD keep a number as written: leading zeros and a minus sign on
  zero stay (`FMT('0050.5', 'R2')` is `0050.50`, `FMT(-0.001, 'R2')`
  `-0.00`), and `+5` is text; FMT formats `''` in a width or to a
  precision; a value longer than the width before R wraps from the
  right; two-digit masks such as `'30'` shift whole numbers by the
  precision; T ignores the fill character (`tests/tafc/fmt-*.b`).
- ICONV MT reads as TAFC does: `12` is 12 minutes (720), `12:00AM` is
  0, any separator splits the groups and a success leaves STATUS()
  alone; OCONV MTH goes on past a day; plain MD converts; dates skip
  leading blanks, take any separator and read YYMMDD
  (`tests/tafc/md-mt-codes-t24.b`, `mt-input.b`,
  `oconv-iconv-dates-t24.b`).
- A text count, length or position (SPACE, STR, LEFT, RIGHT,
  SUBSTRINGS, INDEX, substrings, `@(x,y)`, EXIT) warns and is 0, and the
  program carries on; jbcc stopped. Prime skips blanks around them and
  around NEG's operand (`tests/tafc/functions-t24.b`).
- `DEL A<2,0>` deletes field 2, as DELETE does; it deleted nothing.
  `X[2,-1]` runs to the end; assigning to `T[0,n]` inserts, and past the
  end pads with blanks (`tests/tafc/dynamic-array-edits.b`,
  `substrings-t24.b`).
- SUM keeps an empty total as 0 unless its mark is two levels up;
  MAXIMUM and MINIMUM ignore a trailing empty element, give `''` for
  text only and no longer round to PRECISION; `DCOUNT(X, '')` is the
  length plus one (`tests/tafc/sum-levels.b`, `search-counts-t24.b`).
- Under prime, MATREAD keeps the fields past the last element in element
  0 and MATWRITE writes them back; `MAT A = x` leaves element 0 alone;
  element 0 is unassigned but reads as `''` without a warning
  (`tests/tafc/matread-excess.b`).

### Added

- `//` outside a string starts a comment to the end of the line, wherever
  it stands, as in TAFC PB201214: `Y = 6 // 3` assigns 6
  (`tests/tafc/slash-comments.b`).

- The corpus checker covers the R12 extract (`R12-CORPUS.md`).

- ENCRYPT with JBASE_SECUREHASH_SHA256 and its Base64 form.

- DYNTOXML, XMLTODYN and XMLTOXML, with or without an XSLT stylesheet,
  as TAFC PB201214 gives them. jbcc loads libxml2 and libxslt when a
  program first transforms; DYNTOXMLEXT still requires a backend.

- T24 unit tests (`*.tut`) translate: `TESTCASE name` heads a program, and
  `UTF.method(...)` calls take scalars by reference and whole matrices.
  `tools/check_corpus.py --t24-tests` scans them (TUT.md).
- A UTF runtime: `UTF.runTest` calls the target routine with the test's
  parameters, and the assertions decide the test's verdict, printed as the
  last stderr line and given as the exit status.
- `tools/run_tuts.py` (`just tut`) builds each R19 unit test with its
  target, runs it and writes a JSON report.
- UTF stubs: routines a unit test's target calls answer from the test's
  `addStub` definitions, and data-access routines (`F.READ`, `CACHE.READ`,
  component table reads and writes) from its `setRecord` records. R19
  component property accessors are generated from the component
  definitions. Stubs cover conditions, recorded EASYQA calls, stopping
  calls, fixed dates and times, and routine names for component methods.
  Of the stubs that match a call, the most specific answers, then the
  newest; `reset` clears the stubs and the records. The records are
  in-memory files, so a target's own `OPEN`, `READ` and `WRITE` statements
  see them, and a DEFC function the runtime lacks answers from the stubs.
  Stubs match component methods declared `module method`, compare a
  MAT argument by its elements and answer `CALL @name` to a routine the
  program lacks; a property change on a matrix such as `RNew` sets it
  whole. `addStubCacheChange`, `setFilePointer`, `lockRecord`, `endsWith`
  and `addStubCommonChange` with a quoted name are supported. A routine
  the test does not stub runs as itself, three calls deep, unless the test
  calls `ignoreMissingStubs`, and so do the routines the test itself
  calls and, past that depth, routines that call nothing. A scalar for
  the target's MAT parameter is a matrix of its fields, a call that a
  used-up stub would match does nothing, and a DEFC function the test
  doesn't stub, such as `Logger`, does nothing. In a unit test, a
  negative or out-of-bounds matrix subscript names no stored element, a
  WRITE to a file never opened is lost, and TF.List and TF.ErrorHandling
  are the runtime's own, and a matrix used before its DIM runs is
  allocated, and a stub's condition takes a matcher. 23,901 of the 26,307
  tests pass.
- `jbcc --run main.b -- ARGUMENT ...` passes the arguments after `--` to the
  program, which reads them with `SENTENCE`. Without `--run`, arguments
  after `--` are an error.

### Changed

- A unit with a named COMMON checked alone, as the corpus checker does,
  compiles again: only a linked program sizes COMMON blocks through
  `jbc_common_size`.

- A read that jbcc cannot prove is assigned compiles with a warning and is
  checked at runtime by default, as TAFC PB201214 compiles it; the runtime
  warns and uses `''`. `--reject-unassigned-reads` keeps the compile-time
  error; `--defer-unassigned-reads` is still accepted.

- `tools/run_tuts.py` compiles each linked routine once into a cached
  object (`.cache/tut-objects`) and builds each test from its own part
  and those objects; `compiler.link_parts` gives a linked program in
  parts. The unit cache's key covers only what translation uses, and a
  program is built once instead of syntax-checked first. A full run takes
  23 min with empty caches and 18 min with them filled, down from 29,
  with the same results.
  `tools/compare_tut_reports.py` (`just tut-compare`) compares two runs.

- Units may declare a named COMMON block with fewer or more members, and
  share the ones they have by position, as in TAFC PB201214; each block
  is sized for its largest declaration.
- `tools/runtime_object.py` also precompiles the runtime header (a clang
  PCH), which `tools/run_tuts.py` uses for each program.

- Under prime, numbers with blanks around them compare as numbers, as
  in TAFC PB201214.
- A UTF stub of a data-access read with no return value of its own
  answers from the test's records when they hold the record, and when no
  stub matches a call exactly, a parameter a stub expects as '' takes a
  record.

- FOR, ON, DEL, DELETE, FIND, FINDSTR, DROUND, CHANGE, LOCALDATE, LOCATE
  and date OCONV take empty and text operands, and dates past 9999, as
  TAFC PB201214 does, where jbcc stopped (TAFC-CROSSCHECK.md), and so do
  LOCALTIME of `''` and FMT masks of width 0. In a unit test, a DELETE,
  CLOSE or STATUS of a file never opened does nothing or takes ELSE.
- A component table that the definitions don't declare, as
  EB.SystemTables's FileControl, reads and writes the T24 file its name
  spells (FILE.CONTROL, from the I_F.FILE.CONTROL insert), and a table
  file whose name starts like a company prefix (FILE.) keeps it.
  F.MATREAD answers from the test's records, and a stub expecting a file
  by its F. name matches the variable OPF opened.
- `tools/run_tuts.py` links a component method implemented by a FUNCTION
  of two or more arguments: its wrapper declared `DEFFUN NAME(, )`, which
  did not compile, so the method stayed a stub. Routines past the
  reference limit that call nothing run as themselves too, and generated
  sources in the cache are rewritten when the tools change them.

- The runtime's collector waits for a buffer per eight matrix elements and
  then checks pending values against a hash of the values matrices and
  live variables hold, instead of scanning them all for each value: T24
  programs with thousands of COMMON elements spent most of their time
  there. Programs with sequential files still collect at once.
- `tools/runtime_object.py` puts in the header the structs that generated
  code names and those they hold by value, so every feature set gets a
  precompiled runtime.

- `tools/run_tuts.py` keeps translated units on disk between tests and
  runs, compiles the runtime once per set of feature macros
  (`tools/runtime_object.py`, shared with the native tests), runs each
  worker's tests by module, and links each test once: a run with its
  caches filled takes about 60% of the time it took.

- A dynamic-array position below -1 appends, and a MAT parameter read
  with fewer subscripts than its matrix has takes the missing ones as 1,
  as in TAFC PB201214.
- LOCATE searches from 1 when its start is '', 0 or negative, TRIM with a
  longer trim string trims its first character, and an FMT `#` pattern
  needs no parentheses (`'R###/###'`), as in TAFC PB201214.
- FMT with a mask of digits leaves text as it is and rounds a number to
  the first digit's places (two digits), and L, R or T before text that is
  no FMT code gives that text, as TAFC PB201214 does with T24's typos.

- R19 component constants take bare text values (`= ALL.IDS`) and dotted
  names (`FileDataObject.messageFormat`), and a domain class's fields are
  constants of the components that use it, valued by position.
- Dynamic-array indices and matrix subscripts follow TAFC PB201214: text
  that is not a number is 0 in an index, a fraction truncates, `X<0>`
  reads `''` and assigned prepends, a later 0 means the whole element,
  and a matrix read takes a negative subscript as 1.
- `ABS('')` is 0, and `ABS` of text that is not a number returns it
  unchanged, as in TAFC.
- MATBUILD without an end leaves out trailing empty elements, as in TAFC.
- A local DIM run again resizes the matrix, a COMMON matrix keeps the
  dimensions it was first given, and DIM of a MAT parameter keeps the
  caller's matrix, as in TAFC; jbcc stopped at such a DIM.
- `INT` of text that is not a number keeps its leading sign and digits,
  a FIELD position or count that is not a positive number means 1, and an
  empty substring start, length or INS position is 0, as in TAFC.
- Following TAFC where jbcc stopped: FMT masks with a width before the
  justification, a fill character or one digit, and masks with no FMT
  code (`''`); text matrix subscripts as 0; unassigned elements in
  MATBUILD and MAT copies as `''`; MOD of text as 0; READNEXT from a
  dynamic array variable; and negative `@(x,y)` coordinates.
- REMOVE past the end of its list sets the variable to `''`, as in TAFC;
  jbcc left it unchanged.
- `DIM X(0)` and `DIM X('')` give 10 elements, and FOR takes an empty bound
  as 0 and an empty step as no iteration, as in TAFC.

- String literals longer than C99's 4,095-byte limit are emitted in
  pieces joined at run time.

## 0.8.1 (2026-11-27)

### Changed

- The browser (WASI) runtime no longer links the PASSDATA, RTNDATA and
  select-list exchange files. COLLECTDATA gives '' and RTNDATA is discarded
  there, as without an EXECUTE caller. 0.8.0 programs failed to load in
  the playground, whose sandbox does not grant the file calls that fopen
  imports.

## 0.8.0 (2026-11-27)

This release checks jbcc against a real TAFC PB201214 runtime and follows
it: 268 of the guide's examples now give TAFC's output, and
`tests/tafc/` holds 65 probes with TAFC's recorded output. Several
results change as a consequence; see Changed.

### Added

- `--emulation prime|jbase` (and `emulation=` in `jbcc.browser.translate`).
  The default is prime, the emulation T24 runs under.
- Strings can hold byte 0, as TAFC's can (NUL-BYTES.md): `CHAR(0)` and
  `CHAR(256)` work, and string, dynamic array and search functions, output,
  files, records, INPUT, KEYIN, DATA and EXECUTE data keep the byte.
- The masked decimal conversions MD, MR and ML for OCONV, ICONV and FMT,
  with the Z, comma, $, minus, C, D, E, P and T options.
- `EXECUTE ... PASSDATA expression RTNDATA variable` with the `COLLECTDATA`
  and `RTNDATA` statements, and `PASSLIST`. EXECUTE shares the default
  select list with the jbcc program it runs, as TAFC does.
- ENCRYPT and DECRYPT implement JBASE_CRYPT_XOR11 and JBASE_CRYPT_BASE64,
  and the Base64 mask bit.
- The guide statements OUT, GROUPSTORE, INPUTNULL, LOCK, UNLOCK, PROCREAD,
  PROCWRITE, RQM, PAUSE, WAKE, IN, CHAIN, ENTER, PRINTERR, READL, READVL,
  MATWRITEU, DELETEU, SELECTV, SSELECTV, SELECTN and SSELECTN; the TRANS
  and XLATE functions; the @DAY, @MONTH, @YEAR, @UID, @EOF, @LEVEL, @DATA,
  @CODEPAGE, @LOCALE, @USER.THREAD and @CALLSTACK variables.
- SYSTEM keys 1, 2, 3, 7, 12, 35 to 40 and 1017, and the keys T24 reads
  (11, 1019, 1021, and those TAFC reports as 0 or empty). `ASSIGN value TO
  SYSTEM(n)` keeps the value for any key.
- The `LOCATE(key, array{, f{, v}}; pos{; order})` function form.
- MCPN and MCNP; pattern masks with decimal places such as `R2(##.##)`;
  the MTH time mask.
- `@(-n)` codes up to -20 with TAFC's vt100 sequences, and `@(n)`.
- `tools/tafc_crosscheck/`, the `tafc-guide`, `tafc-probe` and
  `tafc-recorded` recipes, and `tests/test_tafc_probes.py`, which runs the
  TAFC probes in `just test`.
- MISSING-BACKENDS.md lists the features that need a service jbcc does not
  have.

### Changed

- Arithmetic follows TAFC's number model: exact decimals at PRECISION,
  which defaults to 4; operands round half away from zero, `*` and `/`
  truncate, and integers have no size limit. Comparisons and truth tests
  round the same way. The first PRECISION in a unit applies from its first
  line, and each subroutine runs at its own. Math functions round to
  PRECISION; FADD, FSUB, FMUL and FDIV print ten significant digits;
  DROUND defaults to four places; SADD, SSUB, SMUL and SDIV keep 14 places.
- Errors that TAFC reports and continues past now warn on stderr and
  continue: division by zero (0), a nonnumeric operand (0), an unassigned
  read (an empty string), an unknown conversion mask ('' with STATUS 1).
  Under `--emulation jbase`, a division by zero stops the program.
- Under prime emulation: CONVERT takes `CONVERT(from, to, text)`; LOCATE's
  last coordinate is the start; `BY 'AR'` and `'DR'` compare numbers
  numerically; MATCH patterns accept `...`, lower-case codes and ranges;
  empty and missing elements count as 0 in ADDS and the other element
  operations; COMMON starts at 0; NUM skips blanks around a number and
  rejects a lone sign or point. Under jbase, COUNT, COUNTS and DCOUNT count
  overlapping matches.
- Conversions: codes separated by value marks run in turn; STATUS() after
  each mask family is as TAFC sets it; ICONVS and OCONVS keep every
  element; OCONV's L and R codes are length and range tests, not FMT
  masks; ICONV reads TAFC's date forms and rolls over impossible days with
  STATUS 3; OCONV truncates fractional days and lets times pass 24 hours.
- CAPTURING drops one final newline; INPUT writes its prompt only when
  standard input is a terminal; OSREAD turns line feeds into field marks
  and keeps byte 0; READSEQ ends a line at byte 0.
- MATPARSE: one trailing delimiter adds no empty field, SETTING is 0 when
  fields are left over, `USING ''` splits into bytes.
- CHAR takes its argument modulo 256; FMT's `&x` sets the fill character;
  TIMEDIFF returns timestamp2 minus timestamp1 with masks 2 to 7; BITAND,
  BITOR, BITXOR and BITNOT return unsigned 32-bit values; INDEX finds an
  empty needle at 1; FIELD and GROUP read counts below 1 as 1; MCP shows
  byte 255 as `_`.
- CacheStats CACHE_SIZE and the purge limit count items, and CacheClear
  removes the bucket.
- A program can reopen a file it already has open through OPENSEQ or
  OSOPEN; RTNLIST no longer stops the program.

## 0.7.0 (2026-11-27)

### Added

- Numeric `FMT` masks: scaling, `Z`, `,`, the credit indicators `C`, `D`,
  `E`, `M` and `N`, `$` and `&x`, as in `FMT(X, 'R2,C&*$#15')`.
- The `G` group conversion for `OCONV` and `FMT`.
- `FMT` accepts `OCONV`'s `D` and `MT` masks, and `OCONV` accepts `FMT`'s
  format masks, as the guide's tables describe.

## 0.6.0 (2026-11-27)

### Added

- The `MC` conversions for `FMT` and `OCONV`: `MCA`, `MC/A`, `MCN`,
  `MC/N`, `MCB`, `MC/B`, `MCC;s1;s2`, `MCL`, `MCU`, `MCT`, `MCDX`, `MCXD`
  and `MCP` with a replacement character.
- `FMT` pattern masks: `L(...)`, `R(...)` and bare `#` patterns.

### Changed

- `MCP` turns non-printable bytes other than the three system marks into
  `.`, as the guide's `OCONV` table and example show.

## 0.5.0 (2026-11-27)

### Added

- The in-memory cache from `JBC.h`: `CachePut`, `CacheGet`, `CacheExists`,
  `CacheDelete`, `CacheClear`, `CacheClearAll`, `CacheKeyList`,
  `CacheBucketList`, `CacheStats`, `CacheClearStats`, `CacheSetOption` and
  `CacheGetOption`. A `DEFC` with the header's signature runs jbcc's
  runtime cache, also in the browser, and the built-in `JBC.h` declares
  them.
- Functions from the guide that the T24 corpora never call: `TAN`, `ASIN`,
  `ACOS`, `ATAN`, `FADD`, `FMUL`, `FDIV`, `FCMP`, `SADD`, `SSUB`, `SCMP`,
  `BITSET`, `BITRESET`, `BITCHANGE`, `BITCHECK`, `BITLOAD`, `ISCNTRL`,
  `ISGRAPH`, `ISPRINT`, `ISPUNCT`, `ISXDIGIT`, `ANDS`, `ORS`, `MODS`,
  `IFS`, `SEQS`, `CHARS`, `STRS`, `LENSDP`, `SOUNDEX`, `REGEXP` and
  `CHANGETIMESTAMP`, plus `DELENV`, `DIR`, `GETUSERNAME` and
  `GETUSERGROUP` outside the browser.
- The `MX` mask for `FMT`, `OCONV` and `ICONV` (bytes as hexadecimal),
  and `DG` for `ICONV` and `OCONV` (`YYYYMMDD`).

### Changed

- The built-in `JBC.h` note on stderr says "definitions" instead of
  "constants", since the header now declares functions.

## 0.4.0 (2026-11-27)

### Added

- Translate every catalogued production unit of the componentised T24
  R19 corpus to strict C99: 39,669 of 39,675, with 6 excluded because
  their generated inserts have no `.domain` class in the dump.
- Functions: `ISUPPER`, `ISLOWER`, `ISSPACE`, `NOTS`, `LENS`, `FSUB`,
  `GETCWD`, `MAKETIMESTAMP`, `LOCALDATE`, `LOCALTIME` and `TIMEDIFF`
  (masks 0 and 1).
- Statements: `MSLEEP` and `CLEARCOMMON`.
- `@TIMEZONE`, and `@COMPANYNO` as a writable session value that starts
  empty (provisional).
- The `MCP` mask for `FMT` and `OCONV` shows field, value and subvalue
  marks as `^`, `]` and `\`.
- `DYNTOXMLEXT`, `DATELOCALETOGREGORIAN` and `DATEGREGORIANTOLOCALE`
  parse and report a missing backend when reached.
- A built-in `JBC.h` with the constants the guide's examples use, used
  when no `JBC.h` is on the include paths, with a note on stderr;
  `--no-builtin-includes` turns it off.
- `ASSIGNED` and `UNASSIGNED` accept an R19 component call.
- The corpus checker reads R19 component declarations in full (hook
  interfaces, `published` members, methods without a body, matrix
  property rank, duplicate definitions) and adds the T24 testing flags
  `--t24-stub-members`, `--t24-stub-void-results`, `--t24-relax-access`,
  `--t24-exclude-test-framework` and `--t24-exclude-missing-domains`.
  The README section "T24 corpus flags" describes each one.

### Changed

- `jbcc --help` and `tools/check_corpus.py --help` group their options
  and describe each one in a block, with examples.
- A stray `END` after the final `END` is ignored with a warning, and a
  name inside its own `EQUATE` expansion stays a plain name, as the
  reference compiler does.
- `--defer-unassigned-reads` also covers the target of `CONVERT` and
  `CHANGE`.

## 0.3.0 (2026-11-26)

### Added

- Translate every source unit in the T24 R13 corpus, as well as R10 and
  R07, to strict C99.
- `DELETESEQ`, `CHDIR`, `ISALNUM`, `BITAND` and `BITNOT`.
- `READXML`, `READXMLU` and `VALIDATE_PRODUCT_LICENSE` parse and report
  a missing backend when reached.
- `ASSIGNED` and `UNASSIGNED` accept a dynamic-array extraction.
- A routine can `DIM` a scalar COMMON member; units that dimension it
  share its elements.
- The corpus checker applies source fixes to R13 and can exclude
  non-Temenos routines with `--t24-exclude-local-routines`.

### Changed

- The corpus documentation takes the PB201214 headers from the
  `jbc-extract` checkout through `just tafc-headers`.

## 0.2.1 (2026-11-25)

### Changed

- Link to the online jBC Playground from the PyPI description.

## 0.2.0 (2026-11-25)

### Added

- Include the browser translation API in the PyPI package. It supports
  multi-file projects and host-provided include resolution, and emits C
  for a WASI toolchain.

## 0.1.0 (2026-11-25)

### Added

- Published the first jbcc release on [PyPI](https://pypi.org/project/jbcc/0.1.0/).
  The wheel and source distribution include the C runtime and expose the
  `jbcc` command through `uvx jbcc`.
