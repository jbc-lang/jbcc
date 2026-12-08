# Differential harness for the TypeScript port

The acceptance criterion of [TS-REWRITE.md](../../TS-REWRITE.md) is that
the TypeScript compiler gives the same output as the Python one for every
input the tests and the corpus scans give it. This directory records those
inputs and outputs once, from Python, and replays them through either
compiler.

## Recording

A reference run puts `tools/port/site` on `PYTHONPATH` and names a store
in `JBCC_RECORD`. Its `sitecustomize.py` loads `recorder.py`, which wraps
`main`, `compile_program` and `compile_unit` in every Python process that
imports `jbcc.compiler`: the `jbcc` script, pytest itself, the tools, and
`python -c` in tests. Each outermost call becomes a job (`jobs.py`
describes the format): its arguments, every file the compiler read or
probed, the answers of its `source_filter` and `include_resolver`
callbacks, and its outputs, including stderr. Recording changes nothing
the compiler does.

```sh
# the test suite (about 1,850 jobs, 27 MB, 40 s)
JBCC_RECORD=$PWD/.cache/port/tests PYTHONPATH=$PWD/tools/port/site \
  uvx --from 'pytest>=9,<10' --with pytest-xdist pytest -n auto -q -p no:cacheprovider

# the corpus scans of README.md (R07, R10, R12, R13, R13 strict, R19)
tools/port/record-corpora.sh            # or: tools/port/record-corpora.sh r07 r13
```

Stores live under `.cache/port/` and are never committed: the corpus
stores hold T24 sources. All of them together take about 9 GB. The
recorder stops when the stores beside the one it writes pass
`JBCC_RECORD_LIMIT_GB` (default 10) or the disk has less than 50 GB free;
a recording replaces its store, so re-recording one corpus stays within
the budget.

## Replaying

```sh
bun tools/port/replay.ts                      # every store under .cache/port
bun tools/port/replay.ts --fast               # tests, and a sixteenth of each corpus store
bun tools/port/replay.ts .cache/port/r19      # one store
just ts-gate                                  # types, the Bun suites and a full replay
```

The stores are the reference: they were recorded once from the Python
compiler, and replaying them needs no Python. The replay compares only
what TS-ALIGNMENT.md keeps fixed:

- the C: a unit's rendering and the C fragments the tools link it with
  (prototypes, runtime features, indirect calls, UTF targets, exit
  callbacks, empty arguments), and a program's source;
- the diagnostics and warnings, by text, and exit statuses.

It leaves out the compiler's internals (tokens' lexer kinds, call kinds,
a unit's routine and package tokens), the CLI's usage and help text, and
the class names and messages of errors that are not diagnostics. So
renaming or restructuring the compiler, or replacing its command-line
parser, does not change a verdict. Each recorded option is translated to
its TypeScript name in one place (`unitOptions` and `programOptions` in
`replay.ts`); the type checker carries renames through it.

Each job ends as:

- `same`: the compared outputs equal the recorded ones;
- `differs`: they do not; the first differing field is printed;
- `miss`: the replay needed a file, probe or callback answer the job did
  not record (a recording gap, or a compiler that took a different path);
- `crash`: the compiler threw something it should not.

A job that ran `--run` or `--exe` compares the C it would have built and
the compiler's own stderr; the build and the program's run are not
replayed.

`--job NAME` replays one job, `--kind main|compile_program|compile_unit`
one kind, `--show N` prints the first N failures.

### Filled summaries

The first recordings rendered a unit's empty arguments without
signatures, which raised `KeyError` for every unit that omits an argument
in a call, so about 39,500 compile_unit jobs kept no C. `replay.py --fill`
replayed those jobs through the Python compiler once, rendering with the
signatures the unit's own calls imply (`own_signatures` in `jobs.py`), and
wrote their summaries into the jobs (marked `"filled": true`; the job
names, which hashed the original contents, were kept). The fill wrote
hashes only, no blobs.

`replay.py` is the Python side of the recording and the fill; it is not
part of the realignment's checks.

## jfiles

`jfiles-diff.ts` (`just jfiles-diff`) compares the TypeScript jfiles
(`jfiles/src/*.ts`) with the Python package while both exist: every
command on every TAFC fixture, and the files both models leave after the
same random writes, deletes and clears, byte for byte.
