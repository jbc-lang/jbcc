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

`../jbc-internals/asm/<library>/asm/` holds, for each `libTAFC*` library,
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

- [x] 1. `SYSTEM(n)`: the numbers TAFC answers (below).
- [ ] 2. OCONV and ICONV: the conversion codes the dispatch accepts
      (`JLibGCONVERTF_BBBBB` and what it calls), against the code classes
      `just coverage` counts.
- [ ] 3. FMT: the mask characters (`JLibGFORMAT_BBBBB`).
- [ ] 4. `@(-n)` cursor codes (`ATFUNC`) and the `@` variables
      (`ASSIGNSYS`).
- [ ] 5. The runtime error messages: the ids in the data section against
      the ones jbcc's diagnostics name.
- [ ] 6. Statement options read as flags or small integers: LOCATE's
      order codes, STATUS and FILEINFO fields, IOCTL commands, BITFUNC.
- [ ] 7. Constants: precision limits, default sizes and buffer lengths
      that a probe showed but did not explain.
- [ ] 8. `libTAFCxml`, for the XML functions.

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

jbcc answers 0-3, 7, 11, 12, 14, 17-19, 24-26, 32, 35-41, 43, 47, 91,
600, 1013, 1017, 1019, 1021, 1025, 1027, 1029, 1036, 1039, 2003, 2021
and 2090, and refuses any other number with "unsupported SYSTEM key".

Run side by side on the numbers jbcc answers:

| n | TAFC | jbcc | Kind |
|---|---|---|---|
| 17 | `''` before any EXECUTE | `0` | to probe |
| 18 | `1` | the process id | documented: jbcc's port comes from `JBCPORTNO` |
| 19 | `''` | the login name | environment: no login in the container |
| 24 | `1` | `0` | to probe: echo with no terminal |
| 1013 | memory figures | four zeros | environment |
| 1019 | `Linux node release.version machine` | `Linux node release` | to probe: jbcc leaves out the version and the machine |
| 1021 | TEMENOS copyright line | jbcc's own line | kept |
| 1027 | the PROC directory | `''` | environment |

The rest agree.

### Open

- jbcc refuses a number TAFC does not know, and the 70 or so TAFC knows
  and jbcc does not; TAFC returns 0 for the first kind and never stops.
  Refusing is jbcc's rule for services it lacks (AGENTS.md), so this is a
  question for Alexander, not a fault: answer 0 for numbers TAFC does not
  know, and add the ones with a fixed answer (4 to 6, 8 to 10, 13, 15,
  16, 20, 21, 23, 27, 30, 44, 49, 50, 101, 1014, 1017's neighbours)?
- 17, 24 and 1019 need probes of their own before any change.
