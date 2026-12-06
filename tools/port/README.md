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
python3 tools/port/replay.py .cache/port/tests     # Python: proves the store is complete
bun tools/port/replay.ts .cache/port/tests         # TypeScript: the acceptance check
```

Each job ends as:

- `same`: the replayed outputs equal the recorded ones;
- `differs`: they do not; the first differing field is printed;
- `miss`: the replay needed a file, probe or callback answer the job did
  not record (a recording gap, or a compiler that took a different path);
- `crash` (TypeScript only): the compiler threw something it should not.

A job that ran `--run` or `--exe` compares the C it would have built and
the compiler's own stderr; the build and the program's run are not
replayed.

`--job NAME` replays one job, `--kind main|compile_program|compile_unit`
one kind, `--show N` prints the first N failures.
