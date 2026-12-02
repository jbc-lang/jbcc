# Running jbcc work on hpz

`hpz` is a Linux workstation on the home LAN that takes runs off the Mac:
Ubuntu 26.04 x86_64, 8 cores and 16 threads (i7-10700), 30 GB of RAM.
Reach it with `ssh -T hpz`. The machine itself, and every tool installed
on it, is described in `../cloud-audit/hpz/README.md`; its install rules
apply to anything added there.

The Mac stays the place where jbcc is edited, committed and released.
hpz only runs things.

## When to use it

Measured on 2026-12-02 with jbcc 0.15.0, cold caches, Clang on both; the
reports were identical on the two machines.

| Run | Mac (M5, 10 jobs) | hpz (16 jobs) | Run it on |
|---|---:|---:|---|
| TAFC probes, `just tafc-probe tests/tafc` | 88 s | 20 s | hpz |
| Guide blocks, `just tafc-guide` | not timed | 89 s | hpz |
| `just test-parallel` | 38 s | 33 s | either |
| Full R19 corpus scan | 147 s | 148 s | either |
| `just tut`, first 4000 tests, cold | 180 s | 348 s | the Mac |
| `just tut`, first 4000 tests, warm | 125 s | 277 s | the Mac |

- Anything that runs TAFC in Docker (`just tafc-probe`, `tafc-guide`,
  `tafc-compile`, `tafc-fuzz`) goes to hpz: the `tafc-106034` image is
  amd64, native there and emulated on the Mac.
- A second long run goes to hpz while the Mac does the first, such as the
  TUT regression on the Mac with the corpus scan or the TAFC probes on
  hpz. A single TUT run is twice as fast on the Mac.
- Long unattended runs go to hpz in tmux, so that they survive a closed
  laptop.
- hpz slows down when all its cores stay busy for minutes (it reaches
  100 C and drops from 4.4 to about 3 GHz), so run one heavy job there at
  a time.

## The workspace

Everything lives in `~/jbcc-remote` on hpz and is disposable:

| Path | Holds |
|---|---|
| `~/jbcc-remote/jbcc` | a copy of the working tree, without `.git`; its own `.cache` |
| `~/jbcc-remote/t24-extract` | `201809-R19` and `catalog.sqlite`, copied once |
| `~/jbcc-remote/jbc-language` | a copy of the guide, without `.git`, for `just tafc-guide` |
| `~/jbcc-remote/bin/cc` | a wrapper that runs Clang |

- The layout matches the Mac's, so `../t24-extract` and the Justfile
  recipes work unchanged.
- Never edit or commit on hpz: the copy has no git history, and the next
  sync overwrites it.
- Put `~/jbcc-remote/bin` first on `PATH` for every run. jbcc's tools call
  `cc`, which is GCC 15 on hpz; the wrapper makes it Clang, as on the Mac.
  GCC also works but builds without the precompiled header, and a TUT run
  takes about twice as long with it.
- The corpus is proprietary (`../t24-extract/AGENTS.md`): it stays in that
  folder on hpz and goes nowhere else.
- `../jbc-internals` is not on hpz, so the TAFC image cannot be rebuilt
  there and `crosscheck.py --tarball` does not work. Reload the image from
  the Mac when it changes:

  ```sh
  docker save tafc-106034:latest | gzip -1 | ssh -T hpz 'gunzip | docker load'
  ```

## Sync, run, fetch

Send the working tree, uncommitted changes included (25 MB the first
time, then only what changed):

```sh
rsync -a --delete --exclude .git --exclude .cache --exclude dist \
  --exclude __pycache__ --exclude .pytest_cache --exclude .ruff_cache \
  --exclude node_modules ./ hpz:jbcc-remote/jbcc/
```

`just tafc-guide` reads the guide, so send it too when it has changed:

```sh
rsync -a --delete --exclude .git --exclude node_modules \
  ../jbc-language/ hpz:jbcc-remote/jbc-language/
```

Run a short command and read its output directly:

```sh
ssh -T hpz 'export PATH=$HOME/jbcc-remote/bin:$PATH; cd ~/jbcc-remote/jbcc &&
  just tafc-probe tests/tafc'
```

Run a long one in tmux, wait for it and fetch the report:

```sh
ssh -T hpz 'tmux new-session -d -s tut "cd ~/jbcc-remote/jbcc &&
  PATH=\$HOME/jbcc-remote/bin:\$PATH just tut ../tut.json > ../tut.log 2>&1"'
ssh -T hpz 'while tmux has-session -t tut 2>/dev/null; do sleep 10; done;
  tail -1 ~/jbcc-remote/tut.log'
rsync -a hpz:jbcc-remote/tut.json .cache/tut-reports/$(date +%F)-hpz.json
just tut-compare .cache/tut-reports/2026-11-29-baseline.json \
  .cache/tut-reports/$(date +%F)-hpz.json
```

- Write reports and logs to `~/jbcc-remote`, beside the tree, not into
  it: they name corpus files and must not travel back with a sync.
- Always pass `-T` and never leave ssh waiting on a background job
  without redirecting its output; start such jobs through tmux.
- `pkill -f` with a pattern that also appears in your own ssh command
  kills that ssh session; stop a run with `tmux kill-session -t NAME`.
- A probe recorded on hpz (`just tafc-probe --record ...`) writes its
  `.tafc.stdout` file there. Copy it back before the next sync deletes it:

  ```sh
  rsync -a hpz:jbcc-remote/jbcc/tests/tafc/ tests/tafc/
  ```

## Another corpus release

Only R19 is on hpz. Copy another release the first time a run needs it
(about 2 minutes per gigabyte over the Wi-Fi link):

```sh
rsync -a ../t24-extract/201307-R13 hpz:jbcc-remote/t24-extract/
```

## A second platform

hpz is also the Linux check for the runtime: Ubuntu 26.04 has GCC 15,
glibc and libxml2 2.14, none of which the Mac has. `just test-parallel`
passes there with Clang and, without the wrapper on `PATH`, with GCC 15.
Run it on hpz after a change to `src/jbcc/jbc.c` that touches libc,
`dlopen`, terminals or files.
