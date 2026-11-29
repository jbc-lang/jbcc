# R12 corpus plan

Goal: jbcc translates every source unit of the R12 extract
(`../t24-extract/201201-R12`) to C that passes strict C99 checking, with
the documented command and a recorded baseline, as for R07, R10, R13 and
R19 (R13-CORPUS.md, R19-CORPUS.md).

## The extract

`201201-R12` is probably T24 R12 of January 2012 (the extract's
`201201_catalog.summary.json`: the newest release-tagged conversion
routines are `CONV.*.R12`, change histories stop in January 2012). It is
one flat folder, `BP/`, from a `BP.tar.Z`: 18,789 source units and 5,601
include fragments, 167 MB. It predates T24's component framework: no
`.component` or `.domain` files, no `$USING` and no `.tut` unit tests, so
it is plain jBC throughout, which makes it a good check of jbcc as a
pre-component compiler.

## Trial scan (2026-11-29, jbcc after #100)

```sh
python3 tools/check_corpus.py ../t24-extract/201201-R12 -I .cache/PB201214/include \
  -I ../t24-extract/201201-R12/BP --t24-catalog ../t24-extract/catalog.sqlite \
  -j 8 --source-encoding bytes --defer-unassigned-reads --quiet-next-warnings \
  --t24-source-fixes > /tmp/jbcc-r12.json
```

18,630 units failed C checking with one cause, 157 translated and 2 were
rejected:

| Kind | Units | Cause |
|---|---|---|
| jbcc regression | 18,630 | every unit with a named COMMON: the runtime declared `jbc_common_size` (#97), which only a linked program defines; the corpus checker renders each unit alone |
| Missing syntax | `WRITE.SC.VAL.EXTRACT` | `//` comments |
| Known fix not applied | `STEST.AZ.PD.DATES.CHK` | the `<.AZ.SLS.TYPE.I` source fix, limited to the R07 `GLOBUS.BP/` and R13 `T24.BP/` folders |

The R07, R10, R13 and R19 scans missed the regression: the R19 scan and
the unit-test runner link their programs, and the older scans had not
been run since #97.

## Steps

- [x] 1. Emit `JBC_COMMON_SIZES` only with the `jbc_common_size` a linked
  program defines (`compiler.link_parts`), so that a unit rendered alone
  sizes each COMMON block from its own declaration. A corpus-checker test
  renders a unit with a named COMMON alone.
- [x] 2. `//` starts a comment to the end of the line, outside a string,
  wherever it stands, as in TAFC PB201214: `Y = 6 // 3` assigns 6
  (`tests/tafc/slash-comments.b`).
- [x] 3. Apply the T24 source fixes to R12's `BP/` folder.
- [x] 4. Record the baseline and re-run the other releases. Full scans on
  2026-11-29 with 8 workers:

  | Release | Units passing strict C99 | Other | Wall time |
  |---|---:|---|---:|
  | R12 | 18,789 of 18,789 | 5,601 include fragments | 3 min 14 s |
  | R13 | 19,536 of 19,536 | 1 excluded, 5,837 include fragments | |
  | R10 | 17,336 of 17,336 | 5,138 include fragments | |
  | R07 | 15,030 of 15,030 | 3,322 include fragments, 10 C headers | |

## Next

- Run the R07, R10, R12 and R13 scans after compiler or runtime changes,
  not only the R19 scan and the unit tests: they render units alone,
  which is how the #97 regression showed.
- R12 has no unit tests, so translation is the whole check; its routines
  are candidates for TAFC probes of the statements pre-component T24
  leans on most.
