# R12 probes plan

Goal: check jbcc against TAFC PB201214 where pre-component T24 leans on
the language most. R12 (R12-CORPUS.md) has no unit tests, and passing
strict C99 shows only that each unit translates; TAFC probes show what
it does.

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
- [ ] 2. FMT masks as T24 writes them (`2'0'R`, `30L`, `6R0,`, `19R`,
      `R#12`, text longer than the width) and the conversion codes in
      use: OCONV `D-`, `MD`, `MD0`, `MD6`, `MTS`, `D2/E`, `D4/E`; ICONV
      `DE`, `MD`, `MD6`.
- [ ] 3. Dynamic arrays: INS, DEL, REMOVE, `+=`, `-=`, `:=`, RAISE,
      LOWER, INSERT and DELETE at 0, -1 and past the end; substrings
      `X[...]` and assignment to them.
- [ ] 4. Little-probed functions: SPACE, SUM, STR, ABS, NUM, TRIM,
      UPCASE, TRIMF, TRIMB, MAXIMUM, MINIMUM, SQUOTE, NEG, ALPHA,
      SUBSTRINGS, SORT; INDEX, COUNT and DCOUNT edges.
- [ ] 5. File I/O: READ, WRITE, READU and RELEASE, DELETE, CLEARFILE,
      SELECT and READNEXT, MATREAD, READV, with their ELSE and LOCKED
      paths. The probes create their files in the TAFC image.
