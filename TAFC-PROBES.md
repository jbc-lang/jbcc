# TAFC probes

Goal: check jbcc against TAFC PB201214, the reference runtime, where
pre-component T24 leans on the language most. Each probe is a small jBC
program written for the purpose, run in TAFC and in jbcc; its recorded
TAFC output is a test (`just tafc-recorded`). The corpora have no unit
tests before R19, and passing strict C99 shows only that each unit
translates; probes show what it does.

The file was R12-PROBES.md: batches 1 to 17 were chosen by R12's usage
counts (R12-CORPUS.md), and later ones by R07, R10 and R13 counts, jbcc's
own tests, programs jbcc would not compile, the jBC guide's examples and
TAFC's runtime errors. Each batch below says where it came from.

## Method

1. Count what R12 uses, against what `tests/tafc` probes:

   ```sh
   just usage-count ../t24-extract/201201-R12/BP --top 40
   just usage-count ../t24-extract/201201-R12/BP > /tmp/r12-usage.json
   ```

   `tools/count_usage.py` lexes each unit with jbcc's lexer, without
   expanding includes, and counts statements, intrinsic functions,
   operators, the literal codes of OCONV, ICONV and FMT, and LOCATE forms.
   The counts come from tokens, so they measure scale, not exact use.
2. Take the most used and least probed area as the next batch.
3. Write probes from scratch in `tests/tafc/`: the corpus only says what
   to test, and no corpus code is copied. Each probe covers edge cases:
   `''`, numbers held as text, marks, positions 0, -1 and past the end.
   A construct that may not compile in TAFC goes in a scratch probe
   first, so that one syntax error does not cost a whole probe.
4. `just tafc-probe PATHS`; fix each difference in jbcc, with the probe
   as its test; `just tafc-probe --record PATHS`.
5. `just test`, `just tafc-recorded`, and the R12 scan when the
   translator or runtime changed. A change to the output of an existing
   program goes under "Behaviour changes" in CHANGELOG.md.

## Coverage

`just coverage > /tmp/coverage.md` (tools/probe_coverage.py) counts the
statements, functions, operators and OCONV/ICONV/FMT code classes R07,
R10, R12 and R13 use, and which of them TAFC has confirmed: a recorded
probe, a TAFC_OBSERVED program or a guide block the same in both uses it.
It gives the share of items and of uses covered and lists the uncovered
items by uses. Covered means run in TAFC at least once, not every edge.

On 2026-11-30, after batch 22: statements 113 of 144 (78.5%), functions
126 of 141 (89.4%), operators 41 of 42, code classes 24 of 35 (68.6%);
by uses 99.5% or more in each table. The largest gaps: PRINTER (393
uses), GO (172), the tape statements, TRANSTART/TRANSEND/TRANSABORT,
ITYPE, INDICES, ASCII and EBCDIC, the MB and ML codes and `FMT D`.

## Random differential testing

`just tafc-fuzz --seed N --programs 200` (tools/tafc_crosscheck/fuzz.py)
generates programs of random expressions, the builtins and operators T24
uses put to awkward values ('', numbers held as text, signs, blanks,
1E3, numbers past 64 bits, marks), and runs them in TAFC and jbcc in one
batch. Every expression, and every expression inside it, prints on its
own line, so a difference is reported at the innermost expression where
it starts. It leaves out the clock, RND, I/O and side effects (TAFC
evaluates operands right to left); KNOWN in the script lists differences
kept on purpose, such as text where TAFC reads a stale number. With
`--functions A,B` every top-level expression uses those functions, to
work through one group. The report
is `.cache/tafc/fuzz/report.txt`; the same seed gives the same programs.

On 2026-11-30 the first runs found 5.9% of about 3,500 expressions
different; after batch 23, 2.7% on a fresh seed.

## Where a batch comes from

- The random differential tester (batch 23 on): its report groups the
  differences by function, and each group becomes a probe.
- Corpus usage (step 1 above): the area the T24 releases use most and the
  probes test least. R12 first, then R07, R10 and R13, whose counts
  (sections below) found what R12 did not use.
- jbcc's own tests: running its snippets and programs through TAFC
  (`just tafc-probe tests/snippets`) shows where jbcc decided something
  TAFC does differently, or stops where TAFC runs on (batch 18).
- What jbcc refuses: programs jbcc rejects that TAFC compiles (batch 19).
- The jBC guide: `just tafc-guide` runs every code block in both; its
  differ, jbcc-rejects and jbcc-fails lists feed a batch (20, 21).

Each candidate gets a scratch probe first. What TAFC does decides it;
what jbcc cannot match (random values, a backend jbcc lacks) is listed
as kept, and the rest is fixed and recorded.

## Usage on 2026-11-29

18,794 units. "Probe uses" counts the probes before batch 1.

| Area | R12 uses | Units | Probe uses |
|---|---:|---:|---:|
| `NOT(` | 35,490 | 6,873 | 0 |
| `EQ` / `NE` / `AND` / `OR` | 54,675 / 37,020 / 48,288 / 23,139 | | 0 / 1 / 2 / 0 |
| `+=` / `:=` / `-=` | 56,152 / 18,504 / 3,322 | | 7 / 4 / 0 |
| `X[...]` substrings | 35,823 | | 18 |
| FIELD / DCOUNT / INDEX / COUNT | 20,682 / 17,604 / 6,798 / 5,351 | 4,647 / 5,118 / 3,231 / 1,701 | 24 / 12 / 9 / 15 |
| FMT, a width mask (`30L`, `2'0'R`) | 5,121 | | 6 |
| OCONV `D` / `MD` / `MT` codes | 1,217 / 869 / 502 | | 31 / 12 / 10 |
| ICONV `D` / `MD` codes | 685 / 767 | | 202 / 17 |
| INS / DEL / REMOVE statements | 6,994 / 4,470 / 6,747 | 1,156 / 1,253 / 3,266 | 5 / 3 / 3 |
| RAISE / LOWER / INSERT / DELETE | 2,836 / 2,352 / 1,510 / 784 | | 1 / 1 / 2 / 1 |
| SPACE / SUM / STR / ABS / NUM / TRIM | 4,146 / 2,288 / 1,442 / 3,066 / 2,216 / 1,419 | | 0 / 0 / 4 / 5 / 6 / 5 |
| READ / WRITE / OPEN / CLEARFILE | 4,641 / 2,632 / 1,663 / 1,508 | 1,771 / 1,244 / 749 / 182 | 4 / 6 / 3 / 0 |

Already well probed: LOCATE, ICONV dates, MATPARSE, MATBUILD, FIELD
positions, COMMON, CHANGE, MCP and MCU, EXECUTE, DIM. Control flow
(CASE, GOSUB, LOOP) is heavily used but has no data-dependent edges for
TAFC to settle; jbcc's own tests cover it.

## Batches

- [x] 1. Truth of text, comparisons, precedence, rare operators (#102).
      `string-truth-prime.b`, `string-truth-jbase.b`,
      `compare-text-numbers.b`, `logic-precedence.b`, `rare-operators.b`.
  - Fixed: a sign, a point or a sign and a point with no digits (`.`,
    `-`, `+`, `-.`, `+.`) is false in a condition under both
    emulations; prime also skips blanks around it. Under jbase
    `NUM('-.')` is 1.
  - Fixed: `**` and `^` read text operands as the other arithmetic
    does (`'' ** 2` is 0, text warns and is 0); jbcc stopped.
  - Matched: comparisons of numbers held as text, the precedence of
    AND, OR, `:`, MATCHES and arithmetic, and `><`, `=>`, `=<`, `#>`,
    `#<`, `&`, `!`, `++`, `--`, `/=`, `*=`.
  - Left: TAFC rejects `(A <= B) : (A >= B)` in one statement, reading
    `>=` as `GT =`; jbcc accepts it.
- [x] 2. FMT masks and conversion codes. `fmt-t24-masks.b`,
      `fmt-number-text.b`, `md-mt-codes-t24.b`, `mt-input.b`,
      `oconv-iconv-dates-t24.b`; the conversion probes show STATUS()
      after each conversion with STATUS() 0 and then 1 before it, since
      a conversion that succeeds may leave STATUS() alone. Fixed:
  - FMT formats `''`: blank in a width (`'30L'` gives 30 blanks), 0 to a
    precision (`'R6'` gives `0.000000`).
  - A width before R wraps a longer value into blocks cut from the right,
    the first one padded (`FMT('123', "2'0'R")` is `01`, `23`); comma
    masks with a width (`'6R0,'`) wrap too. L cut from the left already.
  - FMT and MD keep a number as written: leading zeros stay, also under
    commas (`'0001234'` with `R0,` is `0,001,234`, with MD2 `00012.34`),
    a minus sign stays on zero (`-0.00`), `+5` is text, and prime skips
    blanks before the number but not after it. `$` comes before the
    minus sign; a `#` width keeps the end of a longer result under R.
  - Two-digit masks (`'30'`, `'29'`, 22 uses): a whole number's digits
    shift by the precision less the second digit, then round to the
    first (`FMT(5, '30')` is `50000.000`).
  - T pads with blanks whatever the fill character.
  - Plain `MD`: OCONV gives the number as written, ICONV rounds it as
    MD0. ICONV MD skips blanks on both sides under prime.
  - OCONV MT: blanks before the number skipped; `MT.` and `MT/` write
    as MT; AM and PM go on past a day (90000 is `13:00PM`).
  - ICONV MT, any MT code: up to three digit groups split by any
    separator, a lone group as MM, HMM or HMMSS (`12` is 720), AM and
    PM in capitals (`12:00AM` is 0, `13:00PM` 25:00), no range checks
    and no STATUS() change on success. The old STATUS() 3 for `12:99`
    was left over from an earlier conversion.
  - Dates: prime skips blanks before a day number; `DE` is D; any
    separator works (`D#17` writes `12#31#1967`) and what follows it is
    ignored; ICONV reads six digits as YYMMDD (`311211` is 11 DEC
    1931).
  - Guide-based expectations in `tests/snippets/fmt*.stdout` corrected
    to TAFC's output.
- [x] 3. Dynamic arrays and substrings. `dynamic-array-edits.b`,
      `substrings-t24.b`. Fixed:
  - DEL takes trailing zero positions as DELETE does: `DEL A<2,0,0>`
    deletes field 2; it deleted nothing.
  - `INS 'x' BEFORE A<0>` on `''` gives `x` and a field mark.
  - `X[s,n]` with a negative length runs to the end (`[2,-1]` of
    abcdef is bcdef); LEFT with a negative length stays `''`.
  - Assigning `T[s,n]`: a start of 0 inserts at the front, and a start
    past the end pads with blanks (`T[10,2] = 'XY'` on abcdef gives
    abcdef, three blanks, XY), also when the value is `''`.
  - Matched: INSERT and DELETE at 0, -1 and past the end, `<-1>`
    appends, RAISE, LOWER, `+=`, `-=` and `:=` on `''` and text.
  - Left out: `T[-1] = 'XY'` gives abcdefeXY and `T[-2,-1] = 'XY'`
    abcdXYdef in TAFC; a text start such as `S['a', 2]` acts as 2.
- [x] 4. Functions. `functions-t24.b`, `search-counts-t24.b`,
      `sum-levels.b`. Fixed:
  - Counts, lengths and positions (SPACE, STR, LEFT, RIGHT, SUBSTRINGS,
    INDEX occurrences, substring bounds, `@(x,y)`, EXIT) read text as
    arithmetic does: prime skips blanks around them, and other text
    warns and is 0, where jbcc stopped. `SPACE(' 4')` is four blanks.
  - NEG skips blanks under prime; `NEG(' 4')` is -4.
  - SUM leaves out an empty total with its mark only when the mark is
    two or more levels above the one summed (1\2^^3 gives 3^3,
    1\2]]3 gives 3]0]3).
  - MAXIMUM and MINIMUM ignore a last empty element, give `''` when
    every element is text, and return the element as written at any
    PRECISION (the guide's rounded `-3.903` was wrong).
  - `DCOUNT(X, '')` is the length plus one.
  - Tests that expected jbcc to stop on a text count were checked in
    TAFC and now expect the warning; the guide-based expectations of
    `tests/snippets/extrema.stdout` follow TAFC.
  - Matched: ABS, STR, NUM, ALPHA, TRIM, TRIMF, TRIMB with options,
    UPCASE, DOWNCASE, SQUOTE, DQUOTE, QUOTE, SUBSTRINGS, SORT, INDEX
    and COUNT with overlaps, empty strings and occurrences 0 and -1.
  - Left: `SPACES` with empty elements and `Text[1] += 1` work in TAFC
    and are errors in jbcc; `INPUT X, 'x'` gives 1 in TAFC.
- [x] 5. File I/O. `file-io-t24.b`, `matread-excess.b`. Matched: OPEN
      of a missing file, READ, READV (field 0 and past the end), WRITEV,
      MATREAD and MATWRITE of short and missing records, READU and
      RELEASE with RECORDLOCKED, DELETE, CLEARFILE, SELECT and READNEXT,
      with their ELSE paths. Fixed:
  - Under prime, MATREAD keeps the fields past the last element in
    element 0, and MATWRITE writes element 0 after the rest; jbcc joined
    them to the last element (jbase still does).
  - `MAT A = x` leaves the zero subscripts alone (element 0 itself
    becomes `''`: batch 25).
  - Element 0 starts unassigned (`UNASSIGNED(A(0))` is 1) but reads as
    `''` without a NULL USED warning, as TAFC has it.
  - Expectations that relied on the old element 0 were corrected:
    `tests/snippets/matrices`, `remove`, `local-dim` and `assigned` now
    match TAFC's output; `mat_copy_shapes` and the routine tests read
    zero subscripts of two-dimensional matrices, which TAFC rejects
    (ARRAY_SUBS), so their output is jbcc's own.

## R13 usage on 2026-11-30

`just usage-count` on `201307-R13/T24.BP` (19,460 units) and
`SENSITIVE.BP` (81) ranks the same areas as R12: no statement, function,
operator or code grew by a quarter or more. The used and unprobed ones:

| Area | R13 uses | Probe uses |
|---|---:|---:|
| FIND / FINDSTR | 582 / 466 | 0 / 2 |
| PRINT, HEADING, PAGE, PRINTER, HUSH | 10,572 / 190 / 159 / 90 / 80 | 0 |
| REUSE, SUMMATION, MULS, EQS, ADDS, NES, TRIMS | 125 / 52 / 50 / 47 / 26 / 23 / 32 | 0 |
| CLEARSELECT, READLIST, WRITELIST, GETLIST, SSELECT | 140 / 59 / 48 / 20 / 22 | 0 |
| MATREADU, OPENPATH, READT | 69 / 35 / 15 | 0 |

TIMEDATE, TIME, SLEEP and RND give no fixed output to record.

- [x] 6. Multivalue functions and FIND. `multivalue-functions.b`,
      `find-t24.b`. Fixed:
  - REUSE works on dynamic arrays at every level: a side that runs out of
    elements repeats its last one, and an empty element of it takes the
    last nonempty one (`ADDS(REUSE(5:@VM:''), 1:@VM:1:@VM:1)` is
    `6]6]6`); it worked on single values only. CATS and SPLICE too.
  - EQS and the other comparisons compare every pair, a missing or empty
    element as `''` (`EQS('', '')` is 1); a pair with an empty element
    gave `''`.
  - ANDS and ORS take `''` as false; MODS takes it as 0 and gives the
    dividend for a zero divisor.
  - Under prime, ADDS, SUBS, MULS and DIVS take text as 0 and a zero
    divisor as 0 without a warning, as do `/` and `*` with REUSE; the
    tests that expected a warning were rerun in TAFC.
  - FIND and FINDSTR never find `''`; a target with marks matches across
    elements (FIND from an element start to a mark, FINDSTR from inside
    one); FINDSTR counts every match in an element, overlapping ones too
    (`'aa'` twice in `aaa`); FIND takes an occurrence below 1 as 1, while
    FINDSTR finds nothing.
  - Matched: SUMMATION, TRIMS, SPLICE, IFS, LENS, NUMS, COUNTS,
    SUBSTRINGS, FIELDS, CATS, NOTS, uneven lists at each level.
  - Left: FIND with a text occurrence gave 1 in one TAFC run and nothing
    in another, so the probe leaves it out.
- [x] 7. Output. `heading-pages.b`, `heading-only.b`, with the HEADING
      options T24 uses (`'L'`, `'N'`, `'P'`, `'PL'`, `'PLLL'`). Fixed:
  - A paged screen clears itself (`@(-1)`) at each page and at the first
    heading, where jbcc wrote a form feed.
  - A heading always ends with a newline, also after `'L'` or when it
    writes nothing (`"'N'"`); a footing ends without one, and the newline
    that ends a page's last row is dropped, so the next page starts on
    that row.
  - A new heading fills the page out first, also HEADINGN, which jbcc
    took as no eject; PAGE without a footing does not. `HEADING ''` ends
    the heading without a new page, and the next heading starts at page
    1. A program with a footing ends with it and a cleared screen.
  - `'P'` and `^` right-justify the page number in four columns, `'PN'`
    left-justifies it, `'PP'` takes two.
  - Matched: PRINT with commas (a tab), PRINT with a trailing colon,
    `PRINT , x`, HUSH ON and OFF, CRT on a paged screen.
  - Left: PRINTER ON sends PRINT to TAFC's spooler, which fails in the
    container, and jbcc needs JBCC_PRINT_DIR; print jobs keep their form
    feeds and banner newlines. After `FOOTING ''` TAFC fills one row less
    of the last page and clears it at the end; `'C'`, `'D'` and `'T'` are
    left out, as the screen width and the clock vary.
- [x] 8. Lists. `select-lists.b`; the probe runner gives jbcc a
      `JBCC_LIST_DIR` for saved lists. Fixed:
  - STATUS() is 0 after READ, READU, READV, MATREAD and MATREADU of a
    missing record, with 128 only in SETTING; OPEN of a missing file sets
    it to 2.
  - `@SELECTED` and `SYSTEM(11)` count the keys left in the default list:
    SSELECT and FORMLIST set it, each READNEXT takes one off, SELECT of a
    file leaves 0, READLIST and CLEARSELECT reset it.
  - READNEXT gives a field's first value as the key and the value after
    it to a second variable; an empty last field is no key.
  - READLIST takes ELSE with no keys left and leaves its variable alone;
    its SETTING is `''`, FORMLIST's is 0. `CLEARSELECT ALL` clears every
    list; jbcc read ALL as a variable.
  - Matched: SELECT and SSELECT to the default list and to a variable,
    CLEARSELECT of a variable, WRITELIST, GETLIST, DELETELIST, MATREADU.
  - Left: READLIST after READNEXT gave the whole list, the rest or
    nothing in different TAFC runs; jbcc gives the rest. SSELECT to a
    numbered list crashed TAFC. `WRITELIST x TO ''` is jbcc's own default
    list.

## R10 usage on 2026-11-30

`just usage-count ../t24-extract/201001-R10` (17,336 units) ranks the
same areas as R12 and R13; only HUSH grew (111 uses against 78), and it
matches. What the three releases have left unprobed is the exact codes:
the probes covered each class of code, not the spellings T24 uses most.

- [x] 9. The 134 FMT, OCONV and ICONV codes R10, R12 and R13 use 60 times
      or more, each on typical values. `t24-codes.b`; dates without a year
      show as month and day with a check that the year is the current one,
      so the record does not age. Fixed:
  - ICONV D splits numbers at any character that is not a digit or a
    letter (`12:30` is 30 December this year, `12:30:45` 30 December
    1945); a month number alone, after any separators, is its first day
    this year (`5`, `-5`, `/5` are 1 May; `5-` and `-13` are `''`); a day
    past 31 is `''` (`12.34`), where jbcc rolled it into the next month.
  - OCONV `D2 E` takes the blank as its separator (`31 12 67`), and
    `D2E-` is D2 (`31 DEC 67`); jbcc returned the number.
  - ICONV MT reads a lone run of more than six digits as HHMMSS from its
    first six (`20260102` is 20:26:01).
  - Matched: the other 128 codes, among them `D-`, `MTS`, `MD2`, `2'0'R`,
    `30L`, `6R0,`, `DE`, `D4/E`, `R#12`, `L#44`, `11R,Z`, `MD2Z`, `MCN`
    and `MTS:`.

## Snippet sweep on 2026-11-30

`tests/snippets` holds 205 programs, many written from the guide. Run
through TAFC with `python3 tools/tafc_crosscheck/crosscheck.py probe
tests/snippets/*.b`: 129 matched, 47 differed and TAFC rejected 29 (jbcc
extensions, or syntax TAFC does not take). The differences are taken in
order of T24 use.

- [x] 10. FOR loops. `for-step.b`. Fixed: under prime the counter ends at
      its last value and a loop that does not run leaves it alone; NEXT
      reads the STEP again, as the limit already was. jbase keeps the
      classic loop. Left: a fractional STEP (`STEP 0.5`) made TAFC skip
      the loop.
- [x] 11. Fields and array positions. `field-columns.b`,
      `delimited-assignment.b`, `zero-positions.b`. Fixed:
  - COL1() and COL2() after FIELDS and with an empty delimiter; a longer
    delimiter with a count above 1 splits on its first byte.
  - A delimited substring assignment uses the delimiter's first byte and
    closes a field past the end, or an empty last field, with a delimiter.
  - A 0 position after the field selects the field in EXTRACT, DELETE and
    DEL, inserts a field in INSERT, and is 1 in an assignment and REPLACE.
  - DEL rewinds REMOVE; DIV takes text and '' as 0 and a zero divisor as 0;
    COMPARE 'R' pads the shorter string below a blank.
  - Snippets `compare`, `div`, `delete-array`, `extract-array`,
    `strings`, `bracket-fields`, `delimited-bracket-assignment`,
    `field-positions` and `group-field-positions` now match TAFC.
  - Left: COL1() and COL2() in the same expression as the FIELD read the
    columns before it in TAFC; jbcc reads them after. DIV(7, 0) prints
    `0.0inf` in TAFC; jbcc gives 0.
- [x] 12. Literals and string functions. `literals-and-trim.b`. Fixed:
  number literals with a point keep their spelling; under prime TRIM F, E
  and D, TRIMFS and TRIMBS trim blanks only; SPLICE joins every pair;
  COUNTS gives '' for an empty last element; SEQS, CHARS, STRS and CHAR of
  ''. Snippets `trim`, `trim-array-ends`, `splice`, `splice-reuse`,
  `counts-delimiters`, `array-character-functions` and the three
  `period-label` ones now match TAFC. Left: MATBUILD and MATPARSE with
  element 0 of a two-dimensional matrix, and REUSE of a power, which TAFC
  does not broadcast.
- [x] 13. The rest of the sweep. `sort-selecte.b`. Fixed: SORT splits at
      FM, VM and SM only; SELECTE copies the default list from its start.
      Left, as rare in T24 or TAFC's own faults: evaluation order inside
      one expression (COL1(), REMOVE with its delimiter variable); EXECUTE
      of shell commands, which TAFC runs without a shell; FOLD, SOUNDEX,
      the bit functions, the two-digit FMT mask with commas, DTX and XTD
      past 32 bits, SSUB and SDIV precision arguments, PWR of a huge
      exponent, MAKETIMESTAMP with a fraction, `@()` past 32 bits, NUL
      bytes in SORT; and the snippets on which TAFC crashed
      (`float-arithmetic`, `single-index-substring-assignment`).
      TAFC rejects 29 snippets: jbcc's extensions or syntax it does not
      take.
- [x] 14. Group 1: keywords T24 uses that no probe had.
      `group1-functions.b`, `group1-files.b`. Matched: MATCHES with a
      parenthesized pattern, UNASSIGNED, ASSIGNED, LOWCASE, the word
      operators with parenthesized operands, BREAK, CLOSE, INMAT after
      MATREAD and MATPARSE, FILEINFO(F, 0), READVU, WRITEU, DEFFUN with a
      FUNCTION. Fixed: STOP and ABORT statuses and messages, PRINTERR 200,
      202 and 203, INMAT after a missing record. Left: ASCII and EBCDIC
      do not link in TAFC; FOLD; FILEINFO(F, 1), system details; a READ
      after CLOSE traps in TAFC. LOCKED was already probed
      (`file-io-t24.b`).
- [x] 15. Group 2: the clock and the environment. `system-clock-t24.b`.
      The SYSTEM keys T24 reads most (12, 1017, 1021, 1029, 1039, 47,
      1036, 0, 91, 41, 3, 2, 25, 2021, 2003, 11, 1013) by value or shape,
      DATE, TIME, TIMEDATE and SYSTEM(12) by range and format, RND by
      range, GETENV and PUTENV. Fixed: RND of 0, '' and a negative bound;
      SYSTEM 41, 1013 and 1036. Left: the port (@USERNO, SYSTEM(18)), the
      user (@WHO, @LOGNAME), @SENTENCE and SYSTEM(1027), which depend on
      the installation.
  - Found: TAFC evaluates the operands of `:`, arithmetic, comparisons,
    function arguments and CRT lists from right to left; AND from left
    to right. jbcc goes left to right, so an expression whose operands
    have side effects (REMOVE, PUTENV then GETENV, COL1() after FIELD, a
    DEFFUN function) gives another result:
    `REMOVE(L, D) : REMOVE(L, D)` is `ba` in TAFC.
  - Left as it is, measured on 2026-11-30: no statement in R07, R10, R12,
    R13 or R19 (about 22 million) has two side-effecting calls side by
    side (REMOVE, PUTENV, RND or a DEFFUN function), a REMOVE whose
    delimiter variable the statement also reads, COL1() or COL2() beside
    a FIELD or GROUP, or STATUS() beside an ICONV or OCONV. The only
    candidates were pure DEFFUN functions in R19 (`CHARX(13) : CHARX(10)`,
    SEQX), which give the same result in any order. T24 puts such calls in
    statements of their own, so jbcc keeps left to right.
- [x] 16. jbccom's reserved words. jbcc accepted 29 snippets TAFC's
      compiler rejects; 15 of them used a keyword as a name, which jbcc
      allowed when an assignment followed. jbccom's lexer (jbc_lexer.l,
      `key_lookup`, in ../jbc-extract) returns a keyword for every word in
      its table, whatever follows, and TAFC rejects even `DATE = 5`. Only
      one unit of R07, R10, R12 and R13 (about 70,000) used one, EBS.TESTING
      (`ALL = 'N'`), which TAFC rejects too. Fixed: the 453 words are not
      names, `--tafj-syntax` keeps the leniency for R19 and the unit
      tests. That exposed a real gap: jbccom's `resultant ':'` lets a colon
      end any expression, so `EXECUTE 'CATALOG ':F: PASSLIST L` passes L;
      jbcc had read PASSLIST as a variable. `trailing-colon.b`. jbcc's
      tests that check the leniency keep it with
      `* jbcc-options: --tafj-syntax`.
- [x] 17. jbccom's other checks, each from `jbc_parser.y` and a TAFC
      run: constant division by zero (jbccom folds number literals: `1 / 0`,
      `1 / (2 - 2)` and `1 ** -1 / 0` are refused, `X / 0`, `1 / '0'`,
      MOD and DIV are not); SELECT of an expression (`opt_select_fdsc` is
      `ident_options`); HUSH alone; a tape channel after TO (`on_from` is ON
      or FROM, and R13 has `READT X FROM U`); a label after `;`; REM as a
      comment at the start of a continued line; `@COMPANYNO`, `@SYS_BELL`,
      `@USER_NO`, the only @ names jbcc knows that TAFC does not (T24
      uses `@SYS.BELL` and `@USER.NO`, which TAFC knows). The option
      `--keyword-names` became `--tafj-syntax`, which covers them all but
      the constant division and REM. Snippets that divided by `0` to force
      a runtime error now divide by `'0'`, which TAFC accepts.
- [x] 18. Where jbcc stopped and TAFC runs on. The sweep of jbcc's own
      programs found 82 that stopped with a jbcc error where TAFC ran to the
      end; 58 needed no backend. `math-domains.b`, `fmt-odd-masks.b`.
      Fixed all but: RND with a text or huge bound and DTX('junk'), whose
      TAFC values change from run to run or are garbage, LN('abc') and FOLD
      with a text width, which gave other values in another TAFC run, and
      `PRINT ON 128`, which needs TAFC's spooler. 53 of the programs are now
      in `TAFC_OBSERVED` with TAFC's output; their error tests are gone.
- [x] 19. Programs jbcc refused to compile that TAFC compiles.
      `tafc-compiles.b`, `reuse-scalars.b`, `array-operators.b`.
  - Fixed: ASSIGNED and UNASSIGNED of any expression (`ASSIGNED(2)` is
    1); REUSE of a value outside a REUSE operation (`REUSE(2) + 3` is 5);
    `Text[1] += 1` and the other compound assignments to a substring,
    text in it being 0; MATREAD with a LOCKED clause, which never runs;
    a second `$PACKAGE`; `EQU X TO` with nothing after it and `EQU X TO
    2,` at the end of the source; `INPUT X _`; a list number past 10
    (TAFC warns AMEND_CONSTANT at runtime). DEL, `++`, `--` and REMOVE of
    an unassigned variable warn at runtime unless
    `--reject-unassigned-reads` is given.
  - Found: `+ - * /`, unary minus, MOD and REM work element by element
    on a dynamic array, as ADDS does under prime, and REUSE works with
    `+` and `-` too; jbcc took the array as text and warned. Fixed.
  - Kept: `CLEARSELECT 12`, where TAFC crashes. `2 ^ A` gave 4 for
    A = `1]2` after A took part in other operators but 1 for a literal
    array; jbcc gives 1.

- [x] 20. The jBC guide's code blocks through TAFC and jbcc 0.13.0 (`just
      tafc-guide`, TAFC-CROSSCHECK.md section 10). `source-lines.b`,
      `data-stack.b`, `heading-quotes.b`, `compare-precision.b`,
      `matrix-shapes.b`, `not-a-file.b`.
  - Fixed: a line of dots is a label and dots after `;` an empty
    statement; a line with an unknown `$` directive ends the source;
    `@DATA` takes the DATA queue; SYSTEM(26) is the prompt; `@(-128)`;
    PRINTERR of '' prints nothing; HEADING options only in single
    quotes; PWR of a negative base with a fraction is `0.0nan`; from
    PRECISION 16 comparisons take every digit; fewer subscripts than
    dimensions take 1 and a local DIM can change the number of
    dimensions; a file statement on a variable that holds no file takes
    ON ERROR with 32768 and STATUS() -1; SELECT takes ON ERROR; SSELECT
    sorts a dynamic array; MSLEEP and SLEEP show what was printed first;
    `INPUT @(x,y):X,50,'_..':_` compiles.
  - Kept: TAFC prints its own errors (ARRAY_SUBS, NOT_FILE_VAR, STDIN
    without a terminal) on stdout and enters its debugger; jbcc reports
    the location on stderr. PWR digits past double precision differ, as
    TAFC's are not the closest. Blocks that need files, EXECUTE commands,
    tapes, Java, .NET or the spooler.

- [x] 21. Runtime errors TAFC reports itself. `runtime-errors.b`,
      `runtime-errors-array.b`, `runtime-errors-sequential.b`,
      `runtime-errors-input.b`.
  - Fixed: NOT_FILE_VAR (with `Var name` for record files), ARRAY_SUBS
    and STDIN go to stdout in TAFC's words and end with status 99, or 6
    for STDIN; READ and MATREAD without ON ERROR stop instead of taking
    ELSE; a pending sequential handle holds no file for READSEQ, WEOFSEQ,
    FLUSH, CLOSESEQ and STATUS; CLOSESEQ takes ON ERROR; INPUT @(x,y)
    writes its cursor move only to a terminal, as it does the prompt.
  - Kept: TAFC keeps a copy of a sequential handle open after CLOSESEQ of
    the original; jbcc closes the file for every copy. OPENSEQ EXISTING
    of a missing file stops in TAFC with OPEN_ERROR at the OPENSEQ; jbcc
    stops at the next statement with NOT_FILE_VAR. A CALL to a
    subroutine that is not there (SUBROUTINE_CALL_FAIL) is a compile-time
    error in jbcc. CLOSESEQ or OSCLOSE of a variable that holds no file
    as the last statement of a program does nothing in TAFC, which ends
    first; jbcc stops.

- [x] 22. The guide's six remaining runtime differences. `hex-codes.b`,
      `os-files.b`, `footing-only.b`, `closeseq-last.b`.
  - Fixed: FOOTING with nothing printed; OSWRITE's WRITE_ERROR and the
    system error number in `STATUS()` after OSREAD and OSWRITE; IOCTL
    with a command jbcc does not know; CLOSESEQ or OSCLOSE as the last
    statement (TAFC reports it when the next statement starts). Found on
    the way: MCD and MCX, TAFC's short MCDX and MCXD, which jbcc did not
    know, and ICONV turning the hexadecimal codes round.
  - Kept: PWR's digits past double precision. TAFC's `PWR(2, 31.5)` is
    3037000499.97605001714..., off from the true 3037000499.97604969...
    in the eighth decimal, and matches neither a correctly rounded double
    nor decimal arithmetic at any precision, so there is no rule to copy;
    jbcc gives the closest value. OCONV with a code TAFC does not know:
    its `STATUS()` depends on the code and the value (`OCONV('qwerty',
    'qwerty')` is 0, `OCONV('x', 'qwerty')` 1), some letters print
    correlative parser messages, and MCD of text gives garbage.

- [x] 23. The first findings of the random differential tester.
      `fuzz-batch-1.b`, `precision-integers.b`, `substring-lengths.b`.
  - Fixed: a number used as a position, count or code is rounded to the
    PRECISION and then truncated (under PRECISION 0, S[1.5] is S[2] and
    STR('x', 1.5) is xx; INT still truncates); CHAR and MOD round their
    operands the same way; a substring length of -k stops k - 1
    characters short of the end; NEG of a dynamic array multiplies by -1;
    MCT starts words after spaces only; a FMT width of 0 leaves the value;
    EXTRACT with a text position gives ''; ICONVS and OCONVS with an empty
    mask return the value; SUM, MINIMUM, MAXIMUM and ABSS read numbers
    with blanks round them under prime; XTD reads a signed leading hex
    number in 32 bits.
  - Kept: text where a number is expected as a substring position, STR
    count or CHAR code: TAFC reads a stale number, which changes from run
    to run.
  - Open: the work list below.
- [x] 24. Whose ELSE it is after a statement that takes none in TAFC.
      `else-after-armless-statement.b`.
  - Fixed: an ELSE after WRITE, CLOSESEQ, OSCLOSE, RECORDLOCKU or IN
    without FOR, in a one-line THEN arm, belongs to the statement around
    it (`IF A THEN WRITE R ON F, K ELSE WRITE R ON G, K`, on one line or
    two); jbcc gave it to the inner statement. R13's `XT.MATCH.MAP` has
    it twice; nothing in R19 does.
  - Kept: THEN and ELSE after these statements anywhere else, which
    TAFC refuses (`--tafc-strict` refuses them too).
- [x] 25. The 27 snippets that differed, one by one ("Snippet sweep on
      2026-12-02" below). `snippet-sweep-functions.b`,
      `fmt-scaling-precision.b`, `matbuild-element-zero.b`,
      `readlist-position.b`, `matrix-element-zero-cleared.b`,
      `matbuild-trailing-ends.b`, `matbuild-trailing-ends-jbase.b`.
  - Fixed, lists: READLIST gives its variable the whole list with its
    position (the text has the keys READNEXT took, a READNEXT from the
    variable goes on after them) and leaves SETTING alone; `FROM n` reads
    numbered list n; SELECT of a file makes no list for READLIST, which
    takes ELSE while READNEXT goes on. The three runs that batch 4 saw
    disagree were this: the text is whole, the position is not at the
    start. SELECT and SSELECT give SETTING 0.
  - Fixed, matrices: MATBUILD under prime appends a non-empty element 0;
    an empty USING string is a field mark; positions past the ends are
    the ends; a start past the end leaves the variable, and in MATPARSE
    the SETTING variable, alone. MATBUILD and MATWRITE drop the
    delimiters the text ends with under both emulations, with or without
    an end position; WRITE keeps them. `MAT A = x` makes element 0 `''`
    whatever x is, in a local and in a COMMON matrix (batch 5 read it as
    left alone: its element 0 was empty before). The unit tests showed
    the last two: with element 0 in MATBUILD, 15 R19 tests failed whose
    targets clear `R.NEW` with MAT and test the built record against
    `''`, because a COMMON matrix starts with 0 in element 0.
  - Fixed, numbers: the FMT scaling digit m shifts the point by m less
    the PRECISION (the first PRECISION statement of the program, 4
    without one); math functions round the double times 10^PRECISION;
    DTX of a number whose double is past the signed 64-bit range is 0;
    `@()` keeps the low 32 bits of a coordinate, and 0 of one past 64
    bits; MAKETIMESTAMP, LOCALDATE and LOCALTIME drop fractions and
    divide towards zero before 1970.
  - Fixed, text: SOUNDEX drops a code equal to the one before it across
    any letters and does not count the first letter's code; `BITLOAD(x)`
    and the bit functions of bit 0 return 0.
  - Kept: the operands of `:` and of a PRINT list are evaluated from the
    right in TAFC, from the left in jbcc, which shows when two of them
    change the same thing (`BITSET(1):BITRESET(1)`, a function that
    changes its argument). READLIST of an empty list, or of one read to
    its end but not past it, takes THEN in TAFC. A number with more
    decimals than the PRECISION as an operand (`'1.23454999999' * 1`,
    `999.999 / 1`), a numeric literal of more than 15 digits assigned to
    a variable, and the 15-digit number a variable keeps after its first
    numeric use. An S-function precision of 32767 or more, where TAFC
    prints garbage. Negative MATBUILD and MATPARSE positions other than
    -1, which jbcc still reports. `IN X FOR n` at the end of stdin: a
    STDIN error in TAFC, ELSE in jbcc. `READLIST R FROM list.variable`
    clears R in TAFC.
  - TAFC's own faults, each now a snippet of its own without a
    recording: FCMP always ends in a segmentation violation (`fcmp.b`),
    SCMP when the answer is -1 (`scmp.b`), SORT of text with an item
    mark (`sort-item-mark.b`), `Text[-1] := x`
    (`substring-append-negative.b`), REMOVE from an expression
    (`remove-from-expression.b`); `PWR(-1, n)` with a huge odd n is 1
    (`power-odd-exponent.b`).
- [x] 26. The programs of `tests/io`, `tests/programs` and
      `tests/routines` that differed (UT-TAFC-COMPILE-CHECK.md, "Program
      sweep on 2026-12-02"). `sequential-status.b`, `sequential-arms.b`,
      `os-file-status.b`, `seek-offsets.b`, `seek-pending.b`,
      `nobuf-pending.b`, `readblk-pending.b`, `writeblk-pending.b`,
      `callonexit.b`, `callonexit-in-callback.b`, `callonexit-stop.b`,
      `callonexit-exit.b`, `callonexit-abort.b`.
  - Fixed, SETTING: the sequential and OS file statements leave it alone
    when they work (OPENSEQ, OPENDEV, OSOPEN, CREATE, READSEQ, READBLK,
    WRITESEQ, WRITEBLK, WEOFSEQ, FLUSH, NOBUF, SEEK, DELETESEQ, OSREAD,
    OSWRITE, OSDELETE, OSBREAD, TTYGET, TTYSET, WRITELIST). jbcc gave 0.
    OSBWRITE with SETTING is a segmentation violation in TAFC; jbcc
    leaves the variable alone there too.
  - Fixed, the end of a file: READSEQ and READBLK take ELSE, keep the
    variable, give SETTING 32768 and leave `STATUS()` 1. READBLK takes
    THEN with what is left of a short block.
  - Fixed, READONLY: WRITESEQ takes ELSE (ON ERROR is not taken) with
    SETTING 24576 and `STATUS()` 13; WRITEBLK takes ELSE with 24576 and
    leaves `STATUS()` alone; WEOFSEQ does nothing and takes THEN.
  - Fixed, `STATUS()`: SEEK, WRITEBLK and NOBUF leave it as it was. A
    missing file leaves 0 after OPENSEQ, OPENDEV and OSOPEN and 2 after
    DELETESEQ, OSDELETE and OSREAD; a directory leaves 9 after OPENSEQ
    and OSOPEN and 21 after OSDELETE; RELEASE with ON ERROR of a
    variable without a file leaves -1.
  - Fixed, SEEK: THEN for every numeric offset. A fraction is cut off, a
    position before the start leaves the file where it is, one past the
    end or too large reads nothing. An origin other than 0, 1 or 2 takes
    ELSE with 32768.
  - Fixed, pending handles: SEEK, NOBUF, READBLK and WRITEBLK stop with
    NOT_FILE_VAR. CREATE on a second pending handle of a file made
    meanwhile opens it and takes THEN; CREATE of `''` or of an open
    handle takes ELSE and leaves SETTING alone.
  - Fixed, OSDELETE: SETTING 128 or 32768, ON ERROR when there, and the
    program runs on without it.
  - Fixed, OSWRITE: bytes 128 and 0 are written as they are, and the
    file ends with a newline (`'a'` is `61 0a`, `'a':CHAR(13)` is
    `61 0d 0a`, `'a':@FM` is `61 0a`, `''` is an empty file).
  - Fixed, CALLONEXIT: the result is the number of names registered so
    far; a name registers once; `''` registers nothing; a missing name
    is counted and passed over; the subroutine receives the whole text
    with its name; names registered in a callback are counted from 1 and
    not called.
  - Kept, jbcc's own answer where TAFC faults or reads rubbish: SEEK
    with an offset that is not a number (TAFC takes THEN and reads
    nothing; jbcc takes ELSE) or with `''` (the start of the file in
    TAFC; a diagnostic in jbcc); DELETESEQ of a directory (DELETE_ERROR
    in TAFC; ELSE with 32768 in jbcc); `OSOPEN EXISTING` of a missing
    file (OPEN_ERROR in TAFC; ELSE in jbcc); a subroutine without a
    parameter named to CALLONEXIT (SUBROUTINE_PARM_ERROR at the end in
    TAFC; passed over in jbcc); LATIN1 of text that is not UTF-8 or does
    not fit ISO-8859-1 (bytes in TAFC: C2 gives 02, the euro sign AC, FE
    7E; a diagnostic in jbcc).
  - Kept, a READSEQ after a refused WRITEBLK reads the rest of the file
    as one line in TAFC, and a READSEQ from a WRITEONLY handle reads the
    line; jbcc reads line by line and takes ELSE with 24576.
  - Kept, TTYGET and TTYSET: TAFC PB201214 takes THEN for any open
    handle, a regular file included, gives TTYGET's variable `''` and
    takes THEN for TTYSET settings jbcc refuses; jbcc reads and sets the
    terminal as the guide describes.
  - Kept, `EQUATE name LIT "text"`: TAFC does not replace equated names
    inside the text (`EQUATE TWO TO 2` and `EQUATE X LIT "TWO + 1"` make
    X 1, TWO being an unassigned variable there). jbcc replaces them, as
    T24's `CONV.DR.DEL` expects of `'AGENCY':FM:EB.AG.NOSTRO.ACCT.NO`.
  - Kept, `OSWRITE value APPEND TO path`: TAFC replaces the file; jbcc
    appends, as the guide says.
  - Kept, `CASE X Y = 2` where Y has not appeared before: TAFC reads Y
    as a format mask, the condition being `FMT(X, Y) = 2`; jbcc reads
    `CASE X` and the statement `Y = 2`. Where Y is a known variable both
    read the mask.
  - Kept, `WRITELIST x ON '0'`: TAFC leaves no list; jbcc writes list 0.
  - Kept, CLOSESEQ with THEN or ELSE: a syntax error in TAFC, jbcc's own
    extension (`--tafc-strict` refuses it).
  - Kept, the order of evaluation: TAFC evaluates the right operand of an
    operator first and reads a plain variable when the operator runs.
    With N at 4, `N - N++` is 1 (0 in jbcc) and `N++ + N++ * 2` is 13
    (14); with N at 2, `N--:':':--N:':':N` is `1:0:0` (`2:0:0`); with A
    at 1, `(A + 10) + (A++ * 2)` is 14 (13); with N at 1 and a function
    that adds 1 to its argument, `N + BUMP(N)` is 4 (3). jbcc goes from
    left to right.
  - Kept, matrices: a zero subscript of a two-dimensional matrix
    (`G(0,1)`, `G(1,0)`, `G(0,0)`) is ARRAY_SUBS in TAFC, which has
    element 0 of a vector only; a matrix used before its DIM has run is
    ARRAY_NOT_ARRAY, as is a COMMON matrix used above its COMMON line.
    jbcc runs them. A DIM later in the source that a GOSUB has run is
    fine in both.
  - Kept, a jump into a FOR with STEP that skips the header: jbcc stops
    at NEXT with its own diagnostic; TAFC goes on.
  - Kept, `$PACKAGE`: TAFC PB201214 runs the statements before the line
    and nothing after it, without an error.

## Work list

What the random differential tester found and is still open, from fresh
seeds 11 and 12 (200 programs each, about 3,700 expressions per seed,
2.6 to 2.7% different). Each item gives an example as `expression`:
TAFC / jbcc.

An item is done when a probe for it is recorded in `tests/tafc/`, jbcc
matches it, and the item's group shows no difference outside KNOWN on two
fresh seeds of 200 programs; or when TAFC's result turns out to be
garbage (a stale number, uninitialised bytes) and the case is added to
KNOWN in `tools/tafc_crosscheck/fuzz.py` with its reason. The list is
done when three fresh seeds of 200 programs show no difference outside
KNOWN.

Tester:

- [x] W0. Stops by jbcc have a group of their own, "jbcc stops", since a
      stop is jbcc's problem even where TAFC's value is garbage; KNOWN
      covers values only. `--functions REPLACE,INSERT,DELETE` makes every
      top-level expression use those functions (30 programs then give
      about 120 differences for them). KNOWN adds TAFC's garbage from DTX
      of text or arrays and from the hexadecimal conversions (MX, MCD,
      MCDX, MCX, MCXD) of what they cannot read.

Runtime:

- [x] W1. jbcc stops or crashes where TAFC runs on (`no-stops.b`).
      The "crash" of `2[1.5]` was a hang elsewhere in its program:
      dividing by a number that is 0 at the PRECISION (`12 / '0.000001'`
      at the default 4) never ended in jbcc's long division; it is now a
      division by zero, 0 under prime, as in TAFC. A number past 64 bits
      used as a count, position or code is the most negative integer, as
      in TAFC: STR and SPACE give '', CHAR byte 0. INT with no whole
      digits or past 64 bits keeps the text's sign and digits (`INT('.5')`
      is ''). CHAR of text is byte 0 (TAFC's value is garbage, KNOWN).
      Moved to W3: with a PRECISION statement anywhere in the program,
      TAFC reads divisors at that PRECISION even after a lower one.
      A date past 64 bits stops jbcc; TAFC crashes there (KNOWN).
- [x] W2. REPLACE, INSERT and DELETE positions (`replace-positions.b`
      and three 240-case grids, `replace-grid.b`, `insert-grid.b`,
      `delete-grid.b`). `<f,0,s>` with s not 0 reads the field as
      subvalues alone (`<1,0,1>` of a]b is all of it); field 0 builds the
      element as in an empty field 1 and prepends it (`<0,3,2>` = N of a is
      ]]\Na), for assignment too; INSERT `<0,0,s>` is `<1,1,s>`, and past
      the last field, or at -1, `<f,0,s>` pads subvalues; INSERT into ''
      at -1 is the value alone; a literal position past 64 bits is 0;
      DELETE rounds positions at the PRECISION, so '.5' is 0. Text or an
      array as a position, and a position past 64 bits from arithmetic,
      give TAFC garbage (KNOWN, now judged from TAFC's value of the
      argument, at any depth). Left to W12: positions that come from
      division.
- [x] W12. Floating-point results as counts and positions
      (`float-positions.b`, `banner-frame.b`). TAFC keeps the result of `/`,
      DIV, SADD, SSUB, SMUL and SDIV as a double, and so it stays through
      `+`, `-`, `*`, ABS, assignment and an empty FMT or OCONV mask, but not
      concatenation, TRIM or INT. As a count or position it rounds half up,
      where a decimal or text truncates: `SPACE((80 - LEN('Title')) / 2)` is
      38 spaces, `STR('x', 7 / 2)` xxxx, `FIELD('a.b.c.d', '.', 5 / 2)` c;
      `SPACE(5 * 0.5)` stays 2. jbcc marks such values in a set of text
      addresses, as it does buffers that hold byte 0, and positions round
      them. tests/programs/banner.b now draws TAFC's frame. Kept:
      `'2.999999' * 1` acts as 3 in TAFC (a tolerance near whole numbers),
      and under PRECISION 4 `3 - 0.000001` prints 3 but is 2 as a position,
      as TAFC keeps the exact value; jbcc keeps the rounded one.
- [x] W3. Zero, empty and text divisors (`zero-divisors.b`). Fixed: MOD
      and REM by 0 give the dividend back as it is (`MOD('a.b.c', 0)` is
      a.b.c, `REM(' 12 ', 0)` is ' 12 ', `MOD('-0', 0)` is 0).
      Deliberate discrepancy, not reproduced: `/`, `/=`, DIV, SDIV, DIVS
      and MOD or REM by '' give 0, 0.0nan or 0.0inf in TAFC depending on
      whether each operand holds a whole number, a decimal or text, not on
      its value: 7 / 0 and '7' / 0 are 0.0nan, 7 / 0.0, 7.5 / 0, '7' / '0'
      and 7 / '0' are 0, '0' / '0' is 0.0nan, '7.5' / '0' is 0.0inf,
      SDIV(0, '0') is 0 but SDIV('0', 0) is 0.0nan. TAFC keeps the string
      as the value (`X + 1` is 0.0nan, `IF X` is true). jbcc has no such
      per-variable kind and gives 0 with a warning; a computed zero
      divisor (`1 / (0.00001 + 0)`, or a divisor the PRECISION truncates
      to 0) is division by zero too. The fuzz tester skips TAFC's 0.0nan
      and 0.0inf.
      Left as is: `MOD(5:@VM:6, 0:@VM:4)` is 5]6 in TAFC, 5]2 in jbcc
      (an array divisor read whole); `SDIV('5.', '')` is 0 in TAFC.
- [x] W4. FOLD (`fold-lines.b`, 17 texts at widths 0 to 6 and ''). Fixed:
      TAFC folds the whole text as one line, a field mark being an
      ordinary byte (`FOLD(5:@FM:'':@FM:7, '')` is 5, four marks and 7,
      not 5]]7); the rest is the last line as it is once it fits, blanks
      included (`FOLD('   7', 10)` keeps its blanks); a line breaks at its
      last blank past the first byte, without the blanks before it, or is
      cut at the width; blanks after a break are skipped and an empty rest
      is a line (`FOLD('abc  ', 3)` is abc and '').
- [x] W5. Text where a count or position is expected
      (`extract-empty-positions.b`, `precision-positions.b`). Text and
      arrays as counts or positions are stale numbers in TAFC, not a rule:
      the same `X<2, 1, T>` with T = 'x' is '' in one program and y in
      another, and `FIELD(..., T)` differs between a literal and a
      variable. The fuzz tester already counts them as known. Fixed: the
      EXTRACT function reads '' as 0, as `X<2, ''>` does (`EXTRACT(@FM:'y',
      2, '')` is y, not ''), and rounds a position at the PRECISION before
      truncating it (under PRECISION 0 `EXTRACT(X, 1.5)` is X<2>).
- [x] W6. INT and DROUND of numeric text (`int-as-written.b`). Fixed: INT
      keeps the text's sign and digits before the point as written
      (`INT('+3.7')` is +3, `INT('007.5')` 007, `INT('-01.9')` -01); a
      number written as jbcc writes one truncates as a number, so
      `INT('-0.4')` is 0 where `INT('-0.0')` is -0. DROUND takes text with
      a plus sign as text (`DROUND('+3.7', 0)` is +3.7), and signs, digits and
      points that make no number (`'1.2.3'`, `'-'`) as 0; its places are
      four for text, a negative count or one past 99, 0 for ''
      (`dround-arguments.b`). Left as is: INT of a value between -1 and 0
      is 0 in TAFC from a literal, arithmetic or a concatenation, but -0
      from FIELD, NEGS, MOD or OCONV (`INT(OCONV(-1, 'MD2,'))`); jbcc
      gives 0, and the fuzz tester counts -0 against 0 for INT as known.
- [x] W7. Element comparisons (`element-comparisons.b`, 15 values each
      way through EQS, LTS, GTS and =, LT, GT). Fixed: the element
      functions take an empty element as 0, then compare as the operators
      do, so `NES('':@FM:'x', '-0')` is 0]1, `LTS('':@FM:'x', ' ')` 0]0
      ('0' sorts after a blank) and `GTS(-1, MINIMUM('ABC def'))` 0. The
      operators already matched: they compare '' as text.
      Left as is: `GTS(OCONVS('99999999999999999999', 'MD3-'), '')` is 0
      in TAFC (a number past 64 bits); TAFC compares a 0.0nan as false
      (W3).
- [x] W8. Conversions (`conversion-text.b`, `dates-before-year-1.b`).
      Fixed: ICONV MT takes any byte but a digit, A or P as a separator,
      two in a row leaving an empty group (`'1E3'` is 3780, `'1::2'`
      3602), and A or P as AM or PM (`'1:30P'` is 13:30); MD, MR, ML and
      FMT drop commas before the point of a number (`OCONV('1,234', 'MD2')`
      12.34; '1, 2' and '1.2,3' stay text) and take blanks alone as 0 for
      MR and FMT (`OCONVS(' ', 'MR2,$')` $0.00, `FMTS(' ', '5R2')` ' 0.00')
      but '' for MD, ML and FMT L without a width (`FMT('', 'L2')` too);
      MCT capitalises each blank-separated word's first letter wherever it
      is (12abc: 12Abc); date and time codes take blanks or a leading byte
      0 as 0 (`OCONV(CHAR(0), 'MTH')` 12:00AM, `OCONV(' ', 'DW')` 7) and
      blanks after a date number are skipped; DWA upper-cases text. Dates
      before year 1 follow the proleptic Gregorian calendar, with the year
      before Christ in five digits where four are read (D4 02 FEB 00771,
      D2 771, D4/ and DY its first four digits, DG -0771020), DJ counting
      days as in the year before Christ, and DWA SUNDAY for any day before
      1968. Left as is: `OCONV(X, 'DA')` is '' in TAFC; the STATUS of
      `ICONV('a1', 'MT')` is 1 or 0 from one program to another.
- [x] W9. CONVERT with marks and repeated bytes (`convert-repeats.b`).
      Marks already matched (the fuzz example printed marks away). Fixed:
      a byte listed twice takes its first replacement unless one of its
      places has none, which deletes it: `CONVERT('a b  c', '1E3', ' 12 ')`
      is 12, `CONVERT('aba', 'xy', 'abc')` yc; the statement form too.
- [x] W10. ABS and ABSS of text (`abs-text.b`). Fixed: text that is not
      a number is 0 when its first byte is below '0' (a blank, sign,
      point, quote or $: `ABSS(SQUOTE('-1'))` is 0, `ABS('$5')` 0) and stays
      as it is otherwise (`'12abc'`, `'_x'`, `'@'`). Left as is: ABSS of an
      array of byte 0 elements is 0]0 in TAFC, 0 in jbcc.
- [x] W11. INDEX with an empty search (`index-empty.b`). Fixed: it is 1
      for any occurrence, negative, 0, text or past the end, and any
      source, '' included.
- [x] W13. Conversion differences the conversion fuzz run found after W8
      (`conversion-input.b`). Fixed: ICONV D reads three digits alone as a
      day of this year, 000 to the year's length (`'007'` 7 January,
      `'100'` 10 April), a year of one digit as no date (`'1/2/3'` and
      `1:@VM:2:@VM:3` give ''; marks separate like /); OCONV MT of text
      that starts with digits reads them as seconds (`'12abc'` 00:00:12,
      `' 7x'` still 0); ICONV MD and MR of blanks are 0; a minus sign
      stays on zero under MD, MR and ML (`OCONV('-0', 'MD2')` -0.00, MD0
      -0); FMT with a one-digit mask takes blanks as 0 and drops commas
      (`FMTS(' ', '8')` 0.00000000; the fuzz mask `'8''0''R'` is the
      literal '8'); a division's result rounds as a date or time where
      text truncates (`OCONV(3 / 2, 'D')` 02 JAN 1968); a lone point or
      sign is day 0, and but for + 0 to MD and MR (`OCONV('-', 'MD3-')`
      0.000-); a date past 64 bits comes back as it is with STATUS 1
      instead of stopping; OCONV MT skips blanks after the number and
      ICONV MD of a lone point is 0. Left as is: OCONV of a blank-padded
      FMTS result as DW (`FMTS('-2.5', '12R2Z')`: 4 / 5); `ICONVS('4159', 'D2/')` is 16961
      where ICONV gives ''; a 1.5 literal rounding as a time or date in
      some fuzz programs (stale); ICONV MX of text that is not hex pairs,
      which TAFC decodes pair by pair with arithmetic that does not fit
      `.` (`'-1'` is a, `'1.5'` 07): the fuzz tester now counts it as
      garbage (it read ICONV MX as decimal before); dates past about
      10^9 days, where TAFC itself crashes and jbcc stops.

## Closing check

Three fresh seeds after W13 (201 to 203, 200 programs each) gave 5, 4 and
5 differences. Fixed: math operands at the PRECISION (`math-operands.b`),
positions below -1 read '' (`negative-positions.b`), ABS of arrays
(`abs-text.b`), MOD and REM blanks and arrays divided by ''
(`zero-divisors.b`). The fuzz tester counts a 0.0nan on either side as the
W3 discrepancy. Left as is: MULS of a 21-digit number by 0.000001 is exact
in TAFC where `*` gives 0; `MATCHFIELD(('a':@FM:'b'), '0X', 1.5)` is ''.

Three more seeds after those fixes (301 to 303) gave 3, 2 and 4
differences. Fixed: a floating-point value (a SADD result) is read whole as
a math operand where a literal rounds (`SQRT(SADD('x', '0.000001'))` is
0.001). Left as is, most of them numbers past 64 bits:
`REM('99999999999999999999', 1.5)` 0 / 1, `MOD('99999999999999999999',
'')` the dividend / 0, a 21-digit number divided by 3.14159 (TAFC's 21
digits are off from the exact quotient), FMTS 'R2C' of a 20-digit number
plus text; `INSERT('1', -1, '-1', ''; 1)` 1] / 1]1; `OCONV('.5',
'R1,10')` .5 / ''; `FMT('-', 'R2D')` 0.00 / -.
Then fixed (`range-fractions.b`): R range tests take the integer part,
truncated toward zero, so `OCONV('.5', 'R1,10')` is '' and `OCONV('.5',
'R0,1')` .5; FMT with a precision takes a lone point as 0 and a lone minus
as -0. `INSERT('1', -1; '1')` is 1] only for two equal literals, which TAFC
shares as one constant (variables give 1]1); the fuzz tester counts it as
known.

Seeds 401 to 403 after that gave 0, 5 and 3 differences. Left as is: a
fractional day or time from OCONVS rounding in some programs where it
truncates in others (`OCONVS('2.5', 'D2-')` 01-03-68 / 01-02-68; the same
stale behaviour as W13's 1.5); TAFC's floating-point division at the
PRECISION (`'3.14159' / SDIV(NEGS('.5'), ' 12 ')` -75.39816 /
-75.398159396) and an SDIV result compared with 0.000001; a date of a
21-digit arithmetic result; `NOTS(CHAR(-1))`; NUM of a `R(###-###)` FMT of
a blank.

## Snippet sweep on 2026-12-02

After the work list, `just tafc-probe --record-same tests/snippets`: 155 of
the 205 programs matched, 27 differed and TAFC rejected 23. Batch 25 went
through the 27. Now 177 of 214 match, 14 differ and TAFC rejects 23. The
177 have their TAFC output next to them as `NAME.tafc.stdout`, and
`tests/test_tafc_probes.py` checks that each snippet's expected output is
that output.

TAFC rejects 18 for a reserved word used as a name or for `@COMPANYNO`
and `@SYS_BELL` (`--tafj-syntax`), and `for-body-guards.b`,
`label-comments.b`, `inline-equate.b`, `hush.b` and `writet.b` for other
syntax it does not take.

What became of the 27:

| Snippet | Cause | Now |
|---|---|---|
| `array_select` | SELECT SETTING is 0 | fixed, matches |
| `bit-table` | `BITLOAD(x)` and bit 0 return 0; several bit calls in one PRINT list ran from the right | fixed, one call per statement, matches |
| `cursor-position` | `@()` coordinates are 32 bits | fixed, matches |
| `default-readlist` | READLIST leaves SETTING alone; the harness kept a blank line where TAFC's warning was | fixed, matches |
| `fmt-numeric-g` | FMT scaling digit against the PRECISION | fixed, matches |
| `hexadecimal-conversion` | DTX past 64 bits is 0 | fixed, matches |
| `matbuild`, `matparse` | element 0, positions past the ends, a start past the end | fixed, match |
| `soundex` | repeated codes | fixed, matches |
| `timestamps` | fractions and times before 1970 | fixed, matches |
| `power`, `precision`, `reuse-multiply` | math functions round as TAFC does | fixed; the rest moved to `power-odd-exponent`, `precision-literal`, `reuse-power` |
| `float-arithmetic` | FCMP crashes TAFC | FCMP moved to `fcmp`; matches |
| `string-arithmetic`, `sdiv`, `smul` | SCMP of -1 crashes TAFC; precision 32767 and more; cached numbers | rewritten around them, match; `scmp` holds the crash |
| `sort` | SORT with an item mark crashes TAFC | another mark, matches; `sort-item-mark` holds the crash |
| `single-index-substring-assignment` | `Text[-1] := x` crashes TAFC | matches; `substring-append-negative` holds the crash |
| `remove-expression` | REMOVE from an expression crashes TAFC | matches; `remove-from-expression` holds the crash |
| `selecte` | `SELECTE TO "2"` is AMEND_CONSTANT in TAFC | matches; `selecte-numbered` is jbcc's own |
| `execute-returning`, `system-return-code` | TAFC runs EXECUTE without a shell | jbcc's own |
| `forward-fixed-matrix` | a matrix used before its DIM | jbcc's own |
| `mat_copy_shapes` | element (0,0) of a two-dimensional matrix, ARRAY_SUBS in TAFC | jbcc's own |
| `nul-locate-sort` | NUL bytes end a string in TAFC | jbcc's own |
| `package-directives` | `$PACKAGE` | jbcc's own |

The 14 that differ are the last six rows and the eight snippets that hold
a TAFC fault or a kept difference: `fcmp`, `scmp`, `sort-item-mark`,
`substring-append-negative`, `remove-from-expression`,
`power-odd-exponent`, `precision-literal` and `selecte-numbered`.

Two probes change from run to run in TAFC and are compared with their
recordings only: `functions-t24.b` (SPACE and STR with text for a count
read a stale number, and a run can end in a segmentation violation or
1 GB of output) and `no-stops.b` (a stale number after a division by
zero).

## Next

- The work list above, then fresh seeds for what it does not cover.
