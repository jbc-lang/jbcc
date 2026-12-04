# TAFC deep dive: reading the runtime's disassembly

Goal: use the disassembly of TAFC PB201214's libraries in
`../jbc-internals/asm` to find behaviour jbcc has not been checked
against. The probes (TAFC-PROBES.md) test what T24 uses and what we
thought of; the disassembly shows what the runtime tells apart, so it can
say which cases exist.

The disassembly is never the oracle. A reading of it gives a case to
probe, and only a probe run in TAFC (`just tafc-probe` on hpz) settles
what TAFC does. Nothing here changes jbcc without a recorded probe.

## What is there

`../jbc-internals/asm/lib/<library>/asm/` holds, for each `libTAFC*` library,
`index.tsv` (address, section, file, symbol), one listing per function in
`functions/`, `symbols.txt` and `data-sections.txt` (the strings).

`libTAFCfrmwrk` is the jBC runtime: 3,549 functions, with one entry point
for each statement or function, named `JLib<group><NAME>_<signature>`,
such as `JLibESYSTEM_BBI`, `JLibGCONVERTF_BBBBB` (OCONV) and
`JLibELOCATE_IBBBIIIIB`. There are 271 distinct operation names. Many are
internal (`MATHADD`, `STORE`, `FORINIT`), so the names alone do not show
what jbcc lacks.

The other libraries (jQL, SQL, the agent, the file drivers) are outside
what jbcc implements. `libTAFCxml` is small and may be worth a look for
DYNTOXML, XMLTODYN and XMLTOXML.

## Method

1. Pick a function whose input is a code or a number: the cases are then
   a finite list.
2. Read the cases off the listing. Where the function compares one
   register against constants, `tools/tafc_deep_dive/dispatch.py` walks
   the compare tree for every value in a range and groups the values by
   the code they reach:

   ```sh
   python3 tools/tafc_deep_dive/dispatch.py \
     ../jbc-internals/asm/libTAFCfrmwrk/asm/functions/JLibESYSTEM_BBI.s edx 8a88c
   ```

   The largest group is the default; every other value is a case.
3. Write a scratch probe that prints each case, outside the repository,
   and run it in TAFC and jbcc on hpz.
4. Sort the differences: environment (host, time, terminal), a kept
   difference, or a fault in jbcc. A fault gets a probe in `tests/tafc`
   and a fix, as in TAFC-PROBES.md. A change of jbcc's default behaviour
   is asked about first.
5. Record the function here: the cases, what was probed and what is left.

## Plan

- [x] 1. `SYSTEM(n)`: the numbers TAFC answers (below). jbcc changed to
      answer 0 where TAFC does.
- [x] 2. OCONV and ICONV: the conversion codes TAFC has a handler for,
      each run in TAFC and jbcc (below). The plain faults are fixed, each
      with a recorded probe; the unknown codes are counted, none added.
- [x] 3. FMT: the mask characters (below). The elements T24 uses are
      fixed; the ones it does not use were added on request.
- [x] 4. The `@` variables (below). jbcc agrees on every name it has;
      the eight names TAFC knows that no release uses were added on
      request.
      The `@(-n)` cursor codes were probed earlier
      (`tests/tafc/at-minus-codes.b`).
- [x] 5. The runtime error messages (below): the ids the runtime names,
      each reachable one raised in TAFC and jbcc. Three differences are
      changed to TAFC's behaviour.
- [x] 6. Statement options read as flags or small integers (below):
      LOCATE's order codes, the STATUS statement and FILEINFO, IOCTL
      commands and the bit functions. Five gaps that T24 code meets are
      closed.
- [x] 7. Limits (below): PRECISION, FOR steps, CALL and GOSUB depth,
      CHAR, STR, SPACE, DTX, XTD and RND at their edges. One difference,
      FOR with a step below 1 under prime, is changed to TAFC's.
- [x] 8. The XML functions (below). DYNTOXML's empty elements and
      XMLTODYN without a stylesheet follow TAFC now.
- [x] 9. The file commands, from the `bin` programs (below): their other
      names and their options follow TAFC now.

## 1. SYSTEM(n)

`JLibESYSTEM_BBI` compares its argument in a tree that starts at `8a88c`.
Walking it for -1 to 3000 gives these numbers their own code; every other
number, and any number below 1, takes the default, which stores 0:

    1-21, 23-27, 30, 35, 37-41, 43, 44, 47, 49, 50, 52, 100, 101,
    1000-1005, 1007-1041, 2021, 2090

2 to 6 share one path, as do 18, 21 and 101, and 50, 1015 and 1020.

A scratch probe printed `SYSTEM(n)` for each of them and for some
defaults in TAFC (Docker on hpz, 2026-12-03, no terminal):

| n | TAFC | Note |
|---|---|---|
| any other, below 1 | `0` | never an error |
| 1, 5, 8-11, 13, 14, 16, 20, 23, 25, 27, 30, 43, 47 | `0` | |
| 2, 3 | `80`, `24` | width and depth |
| 4, 6 | `19`, `7` | |
| 7 | `vt100` | terminal type |
| 12 | milliseconds since midnight | |
| 15, 17, 19, 49, 50 | `''` | |
| 18, 21, 24, 101 | `1` | 18 is the port |
| 26 | `?` | the INPUT prompt |
| 35, 37, 38, 39 | `C`, `,`, `.`, `$` | locale |
| 40 | the program's name | |
| 41 | `201214.0` | |
| 44 | `99` | |
| 52 | the host name | |
| 100 | `jBC main() version 201214.0` and the build time | |
| 1000, 1001 | `./` and the program's name | |
| 1002 | the work directory (`.../tmp/jBASEWORK`) | |
| 1003, 1004, 1005 | terminfo names and values: booleans, numbers, keys | two fields of values |
| 1007 | seconds since 1970 | |
| 1008, 1009, 1015, 1020, 1029, 1039, 2090 | `''` | |
| 1010 | repeated `132`, `64`, `64`, `0`, `0` | |
| 1011, 1012 | `TAFC_HOME`'s parent and the release directory | |
| 1013 | four memory figures | |
| 1014, 1022, 1025, 1035, 2021 | `0` | |
| 1016 | ten fields of `0` and two value marks | |
| 1017 | `UNIX` | |
| 1018 | `16` | |
| 1019 | `uname`: system, node, `release.version`, machine | |
| 1021 | `201214.0`, `0.0`, `''`, the copyright line | |
| 1023 | `2` | |
| 1024, 1036 | `0` and `0` | two fields |
| 1026 | `154,816` | a size, with a thousands comma |
| 1027 | the PROC directory | |
| 1028 | `default` | |
| 1030, 1040, 1041 | `1` | |
| 1031 | two numbers | |
| 1032 | `4096` | |
| 1033 | `2` and `2` | |
| 1034 | sixteen hex digits | an address |
| 1037 | `43` | |
| 1038 | `1`, `0`, `11` | |

What the numbers mean is not established here, only what TAFC returned.

### jbcc against it

Before this work jbcc answered 0-3, 7, 11, 12, 14, 17-19, 24-26, 32,
35-41, 43, 47, 91, 600, 1013, 1017, 1019, 1021, 1025, 1027, 1029, 1036,
1039, 2003, 2021 and 2090, and refused any other number with
"unsupported SYSTEM key".

Run side by side on the numbers jbcc answers:

| n | TAFC | jbcc | Kind |
|---|---|---|---|
| 17 | `''`, after an EXECUTE too | the last command's exit status | open, see below |
| 18 | `1` | the process id | documented: jbcc's port comes from `JBCPORTNO` |
| 19 | `''` | the login name | environment: no login in the container |
| 24 | `1` | `0` | to probe: echo with no terminal |
| 1013 | memory figures | four zeros | environment |
| 1019 | `Linux node release.version machine` | `Linux node release` | to probe: jbcc leaves out the version and the machine |
| 1021 | TEMENOS copyright line | jbcc's own line | kept |
| 1027 | the PROC directory | `''` | environment |

The rest agree.

### Done (2026-12-03, `tests/tafc/system-unknown-keys.b`)

Decided by Alexander: answer 0 as TAFC does.

- A number TAFC does not test for, below 1 or not, and text that is not a
  number, gives 0. The numbers TAFC tests for and answers 0 anyway (5,
  8-10, 13, 16, 20, 23, 27, 30, 1014, 1022, 1035) need no code of their
  own.
- 21 and 101 are the port, as 18 is; 44 is 99; 15, 49, 50, 1008, 1009,
  1015 and 1020 are `''`.
- The numbers TAFC answers from its process, terminal or installation
  are still refused: 4, 6, 52, 100, 1000-1005, 1007, 1010-1012, 1016,
  1018, 1023, 1024, 1026, 1028, 1030-1034, 1037, 1038, 1040, 1041. 4 and
  6 gave 19 and 7 in one run and 20 and 4 in the next, so they are not
  fixed values.

### Open

- 17 is `''` in TAFC before any EXECUTE and after `EXECUTE 'true'`, where
  `@SYSTEM.RETURN.CODE` is 0. jbcc gives the last command's exit status
  for both, which README calls provisional. The scratch probe's failing
  command did not fail as written, so what `@SYSTEM.RETURN.CODE` holds
  after a failure is not known. Not changed: T24 reads both after jQL
  commands, which this probe did not run.
- 24 and 1019 need probes of their own before any change.
- TAFC truncates the number: `SYSTEM(2.9)` is the width. jbcc compares the
  value, so 2.9 is 0 there. Not probed further.

## 2. OCONV and ICONV

OCONV's entry point, `JLibGCONVERTF_BBBBB`, hands the code to
`JLibGConvRun`, which compiles it (`ConvControlBlock::Compile`, 3,228
lines) and runs it. The compiler and the handlers are in `libTAFCjql`,
not in the runtime library, and each handler has a name, so the list of
conversions is the list of `RunConv_*` symbols, 111 of them:

    ACorri ACorro C Call Call_FillCommonPICK Dalpha DAW DD DDalt DGi DGo
    DI DJ DM DMA DMalt DMAuc Dnumeric DQ DSimpleDateFormat DW DWA DWAuc
    DY DYMDi DYMDo FileName Format G Itype L Ln Lnn MCA MCA64i MCA64o
    MCAB MCABS MCAX MCB MCBA MCBX MCC MCDR MCDX MCL MCN MCnA MCnB MCnN
    MCNP MCP MCPN MCPN_ICU MCPU MCRD MCT MCU MCUAi MCUAo MCXA MCXB MCXD
    MK MPi MPiAlt MPo MPoAlt MTi MTo NULL NumericInput NumericInput_ICU
    P R S SyntaxError T Transi Transo U0004 U0016 U01A9 U02E7 U047F
    U0FF0 U0FF1 U10E0 U11A9 U20E0 U21A9 U247F U3060 U30E0 U31A4i U31A4o
    U31A9 U31AC U407A U447F U50BB U51AA U547F U60BB U70E0 U80E0 Un2D5
    Un30C Un319 UserCode WorldTimeStamp

Which code text reaches which handler is in `Compile` and was not read;
the code texts below are guesses from the names, each confirmed only by
TAFC giving it a result of its own.

A scratch probe per code ran `OCONV(V, CODE)` and `ICONV(V, CODE)` with
STATUS() for six values (`Hello World 12.5`, `65`, `4A`, `12345`,
`1.2.3`, `''`) in TAFC and jbcc on hpz, 92 codes, on 2026-12-03. One
program per code: TAFC itself stops on some.

**The same in both, 24 codes:** MCA, MCN, MCB, MC/A, MC/N, MC/B, MCL,
MCU, MCT, MCP, MCPN, MCPU, MB, MO, MCC;a;b, MT, MTS, MTH, MTHS, R1,5,
MD2, MR2, ML2 and an unknown code (`ZZ`).

**Codes jbcc has, with a difference**, as that first probe showed them.
Its STATUS() columns were wrong for most rows: the program did not set
STATUS() before each conversion, so a code that leaves it alone showed
the value the line before had left. The second round set STATUS() to 1
and then to 0 before each call, and the table below is what held:

| Code | Case | TAFC | jbcc before | Now |
|---|---|---|---|---|
| `D` and its forms | ICONV of five digits | `YYDDD`: `12345` is 16416 | `''`, STATUS 1 | fixed |
| `D` and its forms | ICONV of seven digits, day past the year's end or 000 | `''` STATUS 1; 000 is the day before the year | a date; `''` for 000 | fixed |
| `DI`, `D2I`, `D/I`, `DI/` | OCONV | converts as ICONV D | returns the value | fixed |
| `MX` | ICONV of text that is not hex | a byte from every pair, STATUS left alone | `''`, STATUS 1 | fixed |
| `MX` | ICONV, STATUS | left alone | set to 0 | fixed |
| `MX0C` | both | as `MX` | unknown code | fixed |
| `G` | ICONV | as OCONV | unknown code | fixed |
| `G` | STATUS | 1 when the text ends before the first group wanted, else left alone | left alone | fixed |
| `L`, `R` | ICONV | as OCONV | unknown code | fixed |
| `MT` codes | OCONV of `12abc`, `1.2.3`, a lone sign or point | STATUS left alone | STATUS 1 | fixed |
| `DG` | ICONV of anything | a number that changes between runs, STATUS 1 | `''`, STATUS 1 | kept: TAFC's value is not a result |
| `MCDX`, `MCXD` | text that is not a number | the digits it read and then bytes of an earlier message (`Unknown co`) | the leading number | kept: memory TAFC did not set |
| `MCNP` | `1.2.3` | `1`, a byte, `3` | `1` and two bytes | open |

`MX` in OCONV, and `L`, were right already: the STATUS difference the
first probe showed was carry-over.

How ICONV MX counts a byte that is not a hex digit, worked out from 31
pairs (`tests/tafc/conversion-hex-input.b`): a digit is its value, `a` to
`f` are 10 to 15, and any other byte is its code less 55, which is right
for `A` to `F`; the two are combined as 16 times the first plus the
second, modulo 256. So `G1` is byte 1, `1G` a blank and `xx` byte 81.

The probes, recorded from TAFC on hpz on 2026-12-03:
`tests/tafc/iconv-year-day.b`, `conversion-date-input-code.b`,
`conversion-hex-input.b`, `conversion-tests-input.b`,
`conversion-time-status.b`.

Seen on the way and left alone:

- `OCONV('..', 'G1.2')` is `''` in TAFC and `.` in jbcc: two empty groups
  at the end of the text. The rule is not known.
- A letter after a part code is ignored by TAFC: `OCONV(12345, 'DJI')` is
  291, as `DJ` gives. jbcc returns the value.
- `ICONV('1/2/68', 'DEI')` is 32 in TAFC, day first; jbcc reads an `E`
  only at the end of the code and gives 2.
- `ICONV('65', '3R')` is `65` with STATUS 0 in TAFC, and `''` with
  STATUS 1 for text; jbcc gives `''` for both.
- `P(2N)` was in the first table by mistake: jbcc has no P code in OCONV
  at all, so it belongs to the unknown codes below. TAFC gives the value
  when it matches the pattern (`65` for `P(2N)` and `P(0N)`).

**Codes jbcc reports as unknown** (a warning, `''` and STATUS 1) that
TAFC answers:

- `T1,3`: the text from position 1 for 3 characters (`Hel`).
- `S;x;y`: substitution.
- `C;1;2`: concatenation.
- `MK`, `MK2`: metric scaling (`12345` gives `*` with `MK2`).
- `MP`, `MP2`: packed decimal.
- `MCAX`, `MCXA`, `MCAB`, `MCABS`, `MCBA`, `MCBX`, `MCXB`: text to and
  from hex and binary digits (`65` gives `00110110 00110101` with MCAB).
- `MCDR`, `MCRD`: decimal to and from Roman numerals.
- `MCA64`, `MCUA`.
- `W`, `WTS`: a time stamp (`65` gives `19700101 12:01 AM`).
- The user exits: U0004, U0016, U01A9, U02E7, U047F, U0FF0, U0FF1, U10E0,
  U11A9, U20E0, U21A9, U247F, U3060, U30E0, U31A4, U31A9, U31AC, U447F,
  U50BB, U51AA, U547F, U60BB, U70E0, U80E0.

**TAFC stops:** `MCAB` and `MCXB` of `''` end in "Unable to allocate -1
bytes ... ConvRuntime.cpp:1382" and a segmentation violation; `U407A`
never returned (the probe timed out).

Not run: the A and F correlatives, `Call`, `Itype`, `FileName` and
`Transi`/`Transo` (file translation), which need files or dictionaries.

### Use in the corpora

Literal codes in OCONV and ICONV calls, all five releases (about 21,000
calls with a literal code; codes built at run time are not counted):

| Code | Calls |
|---|---|
| `MCXB` with ICONV | 9, all in R19 |
| `MCBX` with ICONV | 2, both in R19 |
| T text, `S`, `C`, `MK`, `MP`, `MCAX`, `MCXA`, `MCAB`, `MCABS`, `MCBA`, Roman numerals, `MCA64`, `MCUA`, `W`, `P`, the user exits | none |

For the codes fixed above: `DI` with OCONV 2 to 7 per release and with
ICONV 1 or 2, `G` with OCONV 7 to 73, `MX` 1 to 3 each way, `DG` with
OCONV 17 in R19.

What TAFC gave for the seven hex and binary codes on 16 values is in the
scratch output, not recorded. `MCXB` writes each pair of hex digits as
eight binary digits, bytes separated by a blank (`4142` gives
`01000001 01000010`), and `MCBX` the reverse without blanks; both give
the same in OCONV and ICONV. Text that is not hex gives `''` for `MCXB`
(`G1`) and a wrong-looking group for an odd count (`414` gives
`00000100 00010100`); `MCXB` of `''` crashes TAFC.

### Open

- `MCXB` and `MCBX` are added (Alexander, 2026-12-03), from their
  handlers, `RunConv_MCXB` and `RunConv_MCBX`, and a recorded probe
  (`tests/tafc/conversion-hex-binary.b`). MCBX could not be worked out
  from results alone: it reads the digits from the right, a blank means
  different things after four, eight or other counts of digits, and a
  byte that is neither drops what was converted so far. Reading the 183
  lines of the handler gave the rule, and the probe's 37 values then
  agreed at the first run. `SYSTEM(17)` stays as it is (same day).
- `MCNP` of `1.2.3`, and the four cases under "Seen on the way".
- Read `ConvControlBlock::Compile` for the code texts of the handlers
  that the guesses above did not reach: Dalpha, Dnumeric, DAW, DYMD,
  DSimpleDateFormat, Ln, Lnn, the `MCn` forms, Un2D5, Un30C and Un319.

## 3. FMT

`JLibGFORMAT_BBBBB` is 98 lines: it builds a `ConvControlBlock`, compiles
the mask and executes it, as OCONV does. The mask is read by
`FormatString::CompileFormat` in `libTAFCjql` (859 lines), which
dispatches on the mask's bytes through two jump tables in the data
section. `tools/tafc_deep_dive/jumptable.py` decodes such a table from
the library file: it reads the 32-bit offsets at the table's address and
groups the bytes by target
(`jumptable.py LIB 1e75dc 0x9f 0x24` for the options).

What `CompileFormat` reads, in order:

1. A width of digits. Two digits with nothing before a letter are the
   decimals and the scaling instead (`10D` is one decimal and a `DB`).
2. A fill character: any byte that is not a letter, or one in quotes.
3. A justification, from the table at `1e7534`: `L`, `R`, `T`, `U`, `Q`
   (then an optional `R` or `L`), each also in lower case. Any other
   letter ends the format.
4. Options, from the table at `1e75dc`, in any order: digits (the
   decimals and the scaling, once), `,`, `$` `F` `f` and the pound sign,
   `Z` `z`, `T` `t`, `P` `p`, `N`, `M`, `D` `d`, `C` `c`, `B` `b`, `E` `e`
   `<`, and `&` with the byte after it.
5. The pattern: `#`, `%`, `*` with a count, `(`, `\`, and text.

Five scratch probes ran each element with 6 to 8 values in TAFC and jbcc
on hpz (2026-12-03): 1,129 results. jbcc agreed on the width, the fill,
`L`, `R`, `T` with a width, the options `,` `$` `Z` `N` `M` `D` `C` `E`
`&x` and the plain patterns.

### Fixed (`tests/tafc/fmt-options.b`, `fmt-status.b`)

| Element | TAFC | jbcc before |
|---|---|---|
| `T` option | cuts the decimals: `R2T` of 1234.567 is `1234.56`; alone it changes nothing | the text `T` |
| lower-case `z` `t` `c` `d` `e` | as upper case; `m` and `n` are not read | the letter |
| two credit indicators | the last wins | the mask's text |
| decimals after an option | `R$2`, `RZ2`, `RC2`, `R$26` | only after `,` |
| `Z` with `$` or a credit indicator, zero | `''` | `$`, two blanks, `DB` |
| `$` with `E` | `$<7.00>` | `<$7.00>` |
| `T` alone | the value | `''` |
| STATUS() | 0 for a format, 1 for another mask before it converts | left alone |

### Use in the corpora

Literal masks in `FMT`, `FMTS` and after a value (`X 'mask'`), about
32,500 over the five releases; the elements jbcc lacked:

| Element | Calls |
|---|---|
| `T` option | 38: `FMT(X, 'R6T')` on share counts, 7 or 8 in each release |
| lower-case option | 1: `'Rc#9'` in R19 |
| `U`, `Q`, `F`, `B`, `<`, `P`, `\`, several `%` or `*`, text after `)` | none |

### Added on request (2026-12-03, `tests/tafc/fmt-rare-elements.b`, `fmt-patterns.b`)

T24 uses none of these. Two more sweeps (2,777 results with the first)
gave the rules; jbcc now agrees on all but the cases under "Left".

- `U` after a width justifies to the left and never cuts or wraps: `10U`
  of `Hello World` is the text. `Q` and `QR` are `R`, `QL` is `L`. The
  justification may be in lower case; after `Q` only an upper-case `R` or
  `L` is read.
- `F`, `f` and the pound sign (byte 163, or its two UTF-8 bytes) are a
  second `$` (`R2F$` gives `$$1234.57`; `tests/tafc/fmt-pound.b`), `<` is `E`,
  `B` and `b` add `DB` after a negative value and two blanks after
  another, and `P` and `p` change nothing in any value probed.
- A fill character between the width and `T` (`10*T`, which still pads
  with blanks) and before options (`12*R2$,`).
- Digits and options with no justification (`10D`, `2,`, `22C`): the
  digits format the number as they do alone and the options mark it.
- A blank value under `L`, `T`, `U` and `Q` with decimals is `''` with no
  width, blank in a width of two digits and 0 in a width of one
  (`12L2` and `4L2`). Under `Q` it is so without decimals too (`4Q` gives
  `   0`). Under `R` it is 0.
- Patterns: `%n` and `*n` are slots with their own padding, also several
  in one pattern and with no letter before them; `\` before a byte makes
  it text; the first parenthesis opens a group and is not text, the one
  that closes the group ends the pattern (`L(#3) #3-#4` gives three
  characters, `L#3(#2)` five) and parentheses inside the group are text;
  `#0` is no slot.
- A pattern after options (`R2,#3-#4`), after a width (`10R#5`,
  `10*R#3-#2`) and after digits (`10**R`, `4#3`): the value is formatted
  by what stands before the pattern and a width justifies the result.
- `T` before a pattern cuts the value into runs of as many characters as
  the pattern has slots; each run fills the pattern and text marks join
  them. TAFC counts the runs by the pattern's whole length, so text in
  the pattern loses the end of the value.
- Text after the options is the result: `R1,5` gives `5`, `R2$,ab` `ab`.
- `FMT(X, 'U')` is X with STATUS() 1 and `FMT(X, 'Q')` is `''`.

### Left

- A width, a justification and a pattern with no decimals (`10R#5`,
  `10L#5`, `10U#5`, `4R#5`) give the right result in TAFC and spoil the
  variable passed: its length becomes twice the width and 1, and it holds
  the value, a NUL, bytes left from earlier calls and the result
  (`1234567` becomes 21 bytes, `31323334353637 00 6C64 2020202020
  3334353637 00`). A copy made before the call keeps the value. With
  decimals (`10R2#5`) or without the width (`R#5`) the variable is left
  alone. It is a fault in TAFC's formatter, which works in the
  variable's buffer, and what it leaves depends on earlier calls, so
  jbcc does not copy it: the variable keeps its value.
- After `Q` a lower-case letter is text with odd results: `10ql` gives
  nine blanks and `l`, `10ql2` eight and `ll`. jbcc gives `Rl`.
- `5T#3`, a width with `T` and a pattern, and three digits with options
  (`100D`), where TAFC makes `''` a 0 again.
- `10U2#5` of `''` is blank in TAFC and `0.00` in jbcc.

### Open

- `RunConv_Format` (960 lines) was not read: the probes covered what the
  compiler accepts, not every path of the formatter.

## 4. The `@` variables

`JLibEATFUNC_BI` in `libTAFCfrmwrk` is not the cursor function: it
returns the `@` variable whose number the compiler passes. It jumps
through a table of 102 entries (`jumptable.py LIB 10fdfc 0x66 0`). The
names are not in the runtime. They are in the compiler, `jbccom`, in one
table with the reserved words, which `tools/tafc_deep_dive/wordtable.py`
prints (`wordtable.py jbccom PARASENTENCE`; the binary is
`/opt/PB201214/bin/jbccom` in the image). A name with a dot is stored
with `_`, and the compiler rejects the `_` spelling in source.

| Number | Names | In the runtime |
| --- | --- | --- |
| negative | `AM` `FM` (-1), `FALSE` (-2), `SM` `SVM` (-3), `TM` (-4), `TRUE` (-5), `VM` (-6), `IM` `RM` (-7), `TAB` (-8), `ESC` (-9), `CR` (-10), `LF` (-11), `FF` (-12) | none: the compiler writes the constant |
| 0, 1, 2 | `DAY`, `MONTH`, `YEAR` | local time |
| 5 | `SYS.BELL` | |
| 6 | `UDTNO`, `USERNO`, `USER.NO` | port number |
| 7 | `WHO` | |
| 8 | `ACCOUNT`, `LOGNAME` | |
| 9 | `SYSTEM.RETURN.CODE` | |
| 10 | `USER.RETURN.CODE` | kept in common |
| 11 | `LEVEL` | |
| 12 | `COMMAND`, `PARASENTENCE` | |
| 13 | `PATH` | working directory |
| 14 | `APPLICATION.ID` | kept in common |
| 15 | `TTY`, `USER.TYPE` | |
| 16 | `SELECTED` | |
| 17 | `LPTRHIGH` | |
| 18, 19, 20 | `ID`, `RECORD`, `FILENAME` | kept in common |
| 21 | `TERM.TYPE` | |
| 22 | `UID` | |
| 23 | `DATA` | |
| 24 | `EOF` | |
| 27, 28, 29 | `LOCALE`, `CODEPAGE`, `TIMEZONE` | |
| 30 | `CALLSTACK` | |
| 31 | `PID` | |
| 32, 33, 34 | `USER.ROOT`, `USER.THREAD`, `USERSTATS` | |

`DATE`, `TIME` and `SENTENCE` are reserved words, so they are not in the
`@` part of the table; the runtime's cases 100 and 101 build a date and
a time and are probably theirs. Numbers 25 and 26 have a case (a value
kept in common) but no name: `HEADER_BREAK` and `FOOTER_BREAK` are
strings in `jbccom`, and it rejects `@HEADER.BREAK` and `@FOOTER.BREAK`.
Numbers 3, 4 and 35 to 99 give `''`.

### jbcc against it

Scratch probes of every name, run in TAFC and jbcc on hpz: all the names
jbcc has give what TAFC gives (the constants byte for byte, the rest as
far as a container without a terminal shows). `@PARASENTENCE` equals
`@COMMAND`, `@LOGNAME` equals `@ACCOUNT` and `@UDTNO` equals `@USERNO`
in both. Nothing was changed.

### Added on request (2026-12-03, `tests/tafc/at-rare-names.b`)

No release from R07 to R19 uses any of these eight.

| Name | TAFC and jbcc |
| --- | --- |
| `@CR`, `@LF`, `@TAB`, `@ESC`, `@FF` | `CHAR(13)`, `CHAR(10)`, `CHAR(9)`, `CHAR(27)`, `CHAR(12)` |
| `@USER.RETURN.CODE` | `0` at start; assigned and read back, also across CALL |
| `@APPLICATION.ID` | `''` at start; assigned and read back, also across CALL |
| `@USER.TYPE` | `@TTY`: it shares its number |

### Open

- `@USER.TYPE` against `@TTY` on a real terminal was not probed.
- Which statement sets `@USER.RETURN.CODE` besides an assignment was not
  looked for.

## 5. The runtime error messages

TAFC keeps its messages in the hashed file `/opt/PB201214/jbcmessages`:
491 records, the id as the key. A record is the text with codes between
`^`: `^LINENO^`, `^SOURCENAME^` and `^VARNAME^` are filled in,
`^NEWLINE^` breaks the line, `^STDERR^` sends it to standard error, and
the last code says what happens next: `^WARNING^` (go on),
`^DEBUGQUIT^` or `^DEBUGCONTINUE^` (enter the debugger, which ends a
program without a terminal with status 99), `^EXITn^` (end with status
n), `^RETURN_0^` and `^RETURN_NULL^` (the prime forms of DIVIDE_ZERO and
ZERO_USED).

56 of the ids are strings in `libTAFCfrmwrk` (a few more are built, as
`DIVIDE_ZERO` plus `_PRIME`). The rest belong to the shell, jQL, the
file drivers and the tools.

### Already covered by recorded probes

DIVIDE_ZERO, NON_NUMERIC, ZERO_USED, 200 to 203, ARRAY_SUBS,
NOT_FILE_VAR, STDIN, WRITE_ERROR and TAPE_NOATT
(`tests/tafc/runtime-errors*.b` and others).

### Probed now (scratch, TAFC and jbcc on hpz)

| Id | Condition | TAFC | jbcc |
| --- | --- | --- | --- |
| NOT_FILE | READ, WRITE, DELETE, CLEARFILE on a variable that holds no file | message with `Var`, status 99 | same |
| (none) | `SELECT F`, F a number | goes on | same |
| ARRAY_MISM | `MAT A = MAT B` of different sizes | no message: copies what fits | same |
| MATCH_ERROR | MATCHES with a bad pattern (`'1Q'`, `'XYZ'`, `'1A]'`) | no message: 0 | same |
| (none) | RETURN with no GOSUB in a program | ends the program | same |
| (none) | EXECUTE of a missing program | system's message on standard error, goes on | same |
| SUBROUTINE_CALL_FAIL | CALL of a missing subroutine | message, status 99 | compile-time error, or status 1 for `CALL @name` (kept, TAFC-PROBES.md) |
| COMPUTED_LESS, COMPUTED_MORE | `ON n GOSUB` out of range | message, status 99 | warning, takes the first or last label (kept, TAFC-CROSSCHECK.md) |
| (none) | `ON n GOTO` out of range | **no message: goes on at the next statement** | was: warning, jumps to the first or last label |
| PERFORM_NULL | `EXECUTE ''` or `EXECUTE ' '` | **message on standard error, ends with status 7** | was: goes on |
| (none) | `CLOSE F`, F a number, `''` or unassigned | **does nothing** | was: stops, "CLOSE requires an open record file" |
| STACK_FULL | nested GOSUB | 512 levels; the 513th stops with status 99 | no limit |

ON takes the whole part of the selector (2.9 is 2, 0.5 is 0) and under
prime takes text as 0; both as jbcc. Under jbase a text selector traps
with NON_NUMERIC.

### Changed (2026-12-03)

Alexander chose TAFC's behaviour for all three:

1. `ON n GOTO` out of range goes on at the next statement, with no
   message (`tests/tafc/on-goto-range.b`, `on-goto-range-jbase.b`). ON
   GOSUB is as before: TAFC stops in the debugger and its message names
   the label it would take; jbcc warns and takes it.
2. An empty or blank command in EXECUTE, PERFORM or CHAIN ends the
   program with PERFORM_NULL on standard error and status 7
   (`tests/tafc/execute-null*.b`).
3. CLOSE of a variable that holds no file does nothing; with ON ERROR
   the clause is taken (`tests/tafc/close-not-file.b`).

### Not reached

ARRAY_NOT_ARRAY (the compiler rejects the source first),
SUBROUTINE_PARM_ERROR, SUBROUTINE_MAT_ERROR, SUBROUTINE_OVF and
CALL_ARGS (jbcc checks calls when it links), INDEX_VAR_ERROR, and the
I/O failures (READ_ERROR, DELETE_ERROR, CLEAR_ERROR, SELECT_ERROR,
RELEASE_ERROR, the lock errors), which need a failing file system.

## 6. Order codes, file status and IOCTL commands

Scratch probes run in TAFC and jbcc on hpz; the counts are of literal
uses in the five releases (R07 to R19).

### LOCATE ... BY order

`JLibELOCATE_IBBBIIIIB` and `JLibELocatePrime_IBBBIIIIB` compare the
order's characters with `A`, `D`, `N` and `R` only. Probed in both
emulations:

- The first character is `A` or `D`, in upper case: the list is ordered.
  A second character `R` or `N` gives the right-justified (numeric)
  comparison; anything else, or nothing, gives the left-justified one.
  Later characters are ignored. So `A`, `AS`, `AX` and `ALX` are `AL`,
  and `DA` is `DL`.
- Anything else (`''`, `al`, `X`, `R`, `RA`) is no order: a plain search.

jbcc takes `AL`, `AR`, `AN`, `DL`, `DR`, `DN` and `''`, and stops with
"unsupported LOCATE order" at any other. T24 has `BY "A"` (30 uses) and
`BY 'AS'` (10 uses).

### The STATUS statement

TAFC returns 31 fields for every kind of file.

| Field | Hashed (J4) | Sequential | Directory | jbcc |
| --- | --- | --- | --- | --- |
| 1 to 4 | 0 | 0, also after a read and at the end | 0 | sequential: offset, end flag, error flag, bytes left (the guide) |
| 5 | `100644` | `100644` | set | sequential: `644`, without the file type |
| 6 | file size | file size | set | size |
| 20 | full path | the name as opened | set | memory file: its name; sequential: full path |
| 21 | `J4` | `SEQ` | `UD` | `MEMORY`, `SEQ` |
| 22, 23 | modulo, separation | 0 | 0 | `''` |
| 24 to 26 | 0 | 0 | 0 | `''` |
| 27 | full path | same as 20 | the name as opened (`.`) | `''` |
| 28, 29 | 0 | 0 | 1 | none |
| 30 | user name | user name | set | none |
| 31 | `''` | `''` | 0 | none |

T24 reads fields 21 (57 uses in R19), 20 (25), 27 (12, as the file's
path), 6, 22, 11, 2, 23, 3, 1 and 26. `SETTING` leaves its variable
as it was after a sequential STATUS in TAFC; jbcc stores 0.

### FILEINFO

`FILEINFO(F, 0)` is 1 for an open file. Every other key, from -1 to 20,
returns the STATUS fields (30 of them: the empty last one is dropped).
jbcc returns a path for key 2 (the UniVerse meaning, marked provisional)
and stops at any other key. T24 uses key 0 (89 uses), key 2 (5) and
key 1 (3, reading field 20 as the path).

### IOCTL on a sequential file

| Command | TAFC | jbcc |
| --- | --- | --- |
| 60 `JIOCTL_COMMAND_SEQ_NO_DELIMITER` | 1; WRITESEQ then adds no line end, READSEQ reads up to the record size, or all that is left | 0, no effect |
| 62 `JIOCTL_COMMAND_SEQ_CHANGE_RECORDSIZE` | 1 (also for 0 and text); with 60, READSEQ reads that many bytes; alone it changes nothing seen | 0 |
| 61 `JIOCTL_COMMAND_SEQ_CHANGE_DELIMITER` | 1; READSEQ ends a line at the given character | 0 |
| 63 `JIOCTL_COMMAND_SEQ_CHANGE_PADCHAR` | 1 | 0 |
| 74 `JIOCTL_COMMAND_SETCODEPAGE` | 1 | 0 |
| 9 `JIOCTL_COMMAND_CONVERT` | 0 | 0 |
| 10 `JIOCTL_COMMAND_FILESTATUS` | 1 and a status record | 0 |
| 50 to 53 | 1 and memory contents (a fault in TAFC) | 0 |
| others up to 80 | 0 | 0 |

On a file that OPENSEQ has not created yet, every command gives 0 after
the TAPE_NOATT warning, in both. T24 uses command 60 (18 uses), 62 (12),
9 (10, on record files), 74 (4) and 100 (7). jbcc's built-in `JBC.h` has
no name for 60, 61, 63 or 74; T24 brings its own `JBC.h`.

### The bit functions

BITAND, BITOR, BITXOR and BITNOT agree for whole numbers, fractions,
`''` and negative numbers, up to 32 bits. They differ only where TAFC's
result is noise: `BITAND(9223372036854775807, 9223372036854775807)` is
2048 in TAFC. BITSET, BITRESET, BITCHECK, BITCHANGE and BITLOAD were
covered before (`tests/tafc/snippet-sweep-functions.b`).

### Changed (2026-12-03)

Alexander chose TAFC's behaviour for all five:

1. LOCATE takes any order as TAFC reads it
   (`tests/tafc/locate-order-codes-prime.b`, `-jbase.b`).
2. `FILEINFO(F, key)` for a key other than 0 returns the STATUS fields,
   and stops with NOT_FILE_VAR for a variable that holds no file
   (`status-fields.b`, `fileinfo-not-file.b`). Key 2 no longer returns
   a path.
3. STATUS returns 31 fields: 0 in 24 to 26, 28 and 29, the path of field
   20 in 27, the user in 30; a sequential file has 0 in 22 and 23
   (`status-fields.b`, `status-fields-record.b`). Fields 1 to 4 and 20 of
   a sequential file stay as the guide has them, and a memory file's 21
   to 23 are its own.
4. IOCTL commands 60 and 62 on a sequential file
   (`sequential-no-delimiter.b`, `sequential-record-size.b`). Probing
   them showed that READSEQ takes at most the record size, 1,024 bytes,
   and gives the rest of a longer line at the next read; jbcc dropped
   the rest, which the README marked provisional. That is fixed with it.
5. The built-in `JBC.h` names commands 60, 61, 63 and 74.

Seen and left: after `READBLK X FROM F, 3` a READSEQ without delimiters
returned 3 bytes in TAFC where the record size was 4, as if READBLK set
the size. IOCTL of a closed sequential handle traps in TAFC with
INV_TAPE_CHANNEL; jbcc warns with TAPE_NOATT and gives 0.

### Not probed

IOCTL on record files (commands 9, 10, 11, 15, 24): jbcc's record files
are in memory. `IOCTL(F, 100, X)` on a sequential file was probed in one
expression with its result, which TAFC evaluates right to left, so that
line shows nothing.

## 7. Limits

Scratch probes run in TAFC and jbcc on hpz. The arithmetic limits were
covered before (`tests/tafc/precision-*.b`, `big-integers.b`,
`string-math*.b`), so this looked at the rest.

| What | TAFC | jbcc |
| --- | --- | --- |
| `PRECISION n`, n from 0 to 32 | every value is taken; `1/3` has n places | same |
| GOSUB depth | 512; the 513th stops with STACK_FULL | no limit (kept) |
| CALL depth | between 1,025 and 1,100 levels, then SUBROUTINE_OVF | no limit (kept) |
| `CHAR(n)` | n modulo 256 (`CHAR(256)` is `CHAR(0)`, `CHAR(-1)` is `CHAR(255)`); a fraction is cut; `''` is 0 | same |
| `SEQ('')`, `SEQ('AB')` | 0, 65 | same |
| `STR(s, n)`, `SPACE(n)` | n below 1 or `''` gives `''`; a fraction is cut; 1,000,000 characters work | same |
| `DTX(n)` | 32 bits: -1 is `FFFFFFFF`, 4294967296 and above is 0; `''` is 0; a fraction is cut | same |
| `XTD(s)` | either case; over 32 bits gives -1; `''` and `G` give 0; `1G` is 1; `0x10` is 16 | same |
| `RND(n)` | 0 to n-1; 0 for 0, 1 and `''`; `RND(2.9)` is 0 or 1; `RND(-10)` is not -9 to 0 | same |
| `RND(100000000000)` | gives values above 2^31 | stays below 2^31 |
| `CHAR('x')`, `STR('ab', 'x')` | noise: `CHAR(128)`, a string of 8,413,552 characters | 0, `''` |

### FOR with a step below 1

Under prime, TAFC runs no iteration and leaves the loop variable
unassigned when the whole part of the step is 0: `STEP 0`, `STEP 0.5`,
`STEP 0.99`, `STEP -0.5`, a variable holding 0 or 0.25. A step of 1 or
more keeps its fraction: `FOR I = 1 TO 4 STEP 1.5` gives 1, 2.5 and 4.
Under jbase a fractional step works and a step of 0 loops for ever.

jbcc agrees under jbase. Under prime it ran the fractional loop
(`FOR J = 1 TO 2 STEP 0.5` gave 1, 1.5 and 2) and looped for ever at
step 0. It already ran no iteration for an empty step
(`tests/tafc/for-empty-bounds.b`). No release has a literal step below
1; a step held in a variable cannot be counted.

### Changed (2026-12-03)

Alexander chose TAFC's behaviour: under prime jbcc runs no iteration for
a step whose whole part is 0 and leaves the variable as it was
(`tests/tafc/for-small-steps.b`, `for-small-steps-jbase.b`).

### Open

- The exact CALL depth was not narrowed further: it looks like a stack
  size, not a counter.

## 8. The XML functions

`libTAFCxml` holds two entry points, `JBASE_XML_Entry` and
`JBASE_Xalan_Transformer`, around Xerces and Xalan: it parses and applies
stylesheets. The conversion between a dynamic array and XML is in
`libTAFCfrmwrk`: `JLibXMLFUNC_BIBB` loads `libTAFCxml` with `dlopen`, and
`XMLTransformer::attributeToXML`, `subvalueToXML` and `toDynArray` write
and read the `<array><data ...>` document as text, with no XML parser.

T24 calls DYNTOXML 24 times, XMLTODYN 17 and XMLTOXML 32, and passes a
stylesheet in all but one call (`XMLTODYN(xmlRequest, "", result)`).

jbcc had the three functions already (`tests/tafc/xml-transforms.b`);
these are the edges, from scratch probes in TAFC and jbcc on hpz.

### DYNTOXML without a stylesheet

Control characters, bytes above 127, marks below the subvalue mark and
`]]>` are written as they are, and `& < > " '` as entities, in both.

Fixed: which empty elements are written. TAFC writes an element for
every subvalue that is not empty, and for an empty one only where it ends
its group: a subvalue past the first before a value or field mark, a
value past the first before a field mark, and whatever ends the array.
jbcc wrote every empty subvalue past the first and no empty value before
a field mark (`tests/tafc/dyntoxml-empties.b`).

### XMLTODYN without a stylesheet

Changed to TAFC's reader (`tests/tafc/xmltodyn-strict.b`).
`XMLTransformer::toDynArray` is a scan of the text:

1. No `<?xml` anywhere, or no `<data`: "Invalid XML document".
2. At each `<data`, `sscanf` with
   `<data attribute="%d" value="%d" subvalue="%d">` reads one, two or
   three numbers. None is "Malformed XML record", which covers missing
   attributes, another order, single quotes and text for a number.
3. The element's text runs from the next `>` to the next `<`, and is
   empty when `/` stands before the `>`. No `>` or no `<` is "Malformed
   XML record". So CDATA, a comment or a nested element cuts the text.
4. In the text only `&amp;`, `&lt;`, `&gt;`, `&apos;` and `&quot;` are
   decoded; any other `&` is "Invalid special character".
5. The reader keeps the position of the element before and appends the
   marks for the step to this one, then the text. Two elements at one
   position join. A number that was not given keeps its level where it
   is.
6. The next `<data` is searched from the end of the text, so the name of
   the root, other elements, a missing `</array>` and text after it do
   not matter.

Kept difference: for a step backwards (attribute 3, then 1, or attribute
0) TAFC appends a negative number of marks, which fails in the allocator:
it crashed for attribute 0 and -1 and returned `^^` with code 0 for 3
then 1. jbcc returns "Malformed XML record" and -1.

### With a stylesheet

TAFC transforms with Xalan and jbcc with libxslt. The results agree for
text and plain XML output. They differ in:

- White space: with `indent="yes"` Xalan breaks lines without indenting
  and after the declaration; libxslt indents by two spaces. HTML output
  breaks lines in other places. With `omit-xml-declaration` libxslt ends
  the result with a newline and Xalan does not.
- Errors: TAFC returns Xalan's message ("Xalan fatal error: invalid
  document structure"); jbcc returns "Invalid XML document" or "Invalid
  XML StyleSheet". The result code is -1 in both.
- A stylesheet that is one literal element (`<a/>`): Xalan takes it as a
  simplified stylesheet; jbcc reports "Invalid XML StyleSheet".

### Open

- The white space and error text with a stylesheet follow the XSLT
  engine; matching Xalan there would mean writing its serializer.
- DYNTOXMLEXT, which R19 calls and PB201214 does not have, still stops.

## 9. The file commands (`asm/bin`)

`../jbc-internals/asm/bin/` holds TAFC's `bin` programs the same way,
with `aliases.tsv` for the names that are links to another program.
CREATE-FILE, CLEAR-FILE and DELETE-FILE are small jBC programs
(`create-file.b`, `clear-file.b`, `delete-file.b`) with C helpers
(`CreateFileSection`, `DeleteFile`, `DeleteSingleFile`). They parse the
command line and call `JediFileOp` in `libTAFCjbase`, which jbcc had
followed by observation (J4-JR-REIMPLEMENTATION.md). What they showed,
each point probed (`tests/tafc/file-command-*.b`):

1. Names: each program also answers to its lower case and to a full stop
   for the hyphen (`CREATE.FILE`, `clear.file`). Other spellings are not
   programs. jbcc took only the hyphenated names.
2. CREATE-FILE and DELETE-FILE parse with `JBASEParseCommandLine1`:
   leading `-` words and the last word from its `(` are options; another
   word that starts with `(` loses it and a `)` at its end.
3. CREATE-FILE: `S` among the `-` options leaves out the messages
   (RETURNING is empty, or the exit status and 0); `I` in brackets asks
   `Account Name ` and puts the file, by its last name part, in the
   account's directory: the user's home directory (`JBASEgetpwnam`),
   probed. The code reads the MD file first and follows a `D` or `Q`
   record there; not probed, as the image has no MD. An answer that is
   no account gives 201, `Unable to open file`. The code drops
   `JEDI_FILEOP_NO_CREATE_SPEC` from `JediFileOp` without a message; not
   met.
4. DELETE-FILE: `r` among the `-` options or `R` in brackets deletes each
   word with `JediOpen` and `JediDeleteFile`, one section, and prints
   `JEDI_FILEOP_DELETEFILE_OK` or `JEDI_FILEOP_NO_SUCH_FILE` for each.
   For a directory it reads the entries, and its loop skips `.` and `..`
   by jumping back without reading the next one, so it never ends: kept
   as a difference. `JEDI_FILEOP_DELETEFILE_FAIL` (with the error number)
   was not met.
5. CLEAR-FILE parses with `JBASEParseCommandLine3`, which has no options:
   it drops a `(` at the start of the words and a `)` at the end. The
   program also selects to a variable and writes a list after clearing,
   which looked like keeping the active select list; probed, the list
   stays as it was and RTNLIST gets none, as jbcc already did.

The other commands that T24 runs through EXECUTE (`COMO`, `SELECT`,
`SSELECT`, `HUSH`, `COPY`, `DELETE`, `CLEARSELECT`, `GET.LIST`,
`SAVE.LIST`) are in `asm/bin` too, except SELECT and SSELECT, which are
jQL in `libTAFCjql`. jbcc passes them to the shell; implementing them
would be a new line of work.
