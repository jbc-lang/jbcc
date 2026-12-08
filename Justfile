set positional-arguments

# List available recipes.
default:
    @just --list

# The TypeScript sources bun fmt formats (style in bunfig.toml).
ts_sources := "'src/**/*.ts' 'tools/**/*.ts' 'tests/**/*.ts' 'bin/*.ts' 'jfiles/**/*.ts'"

# Sort imports, drop unused imports and format the Python sources; format
# the TypeScript sources.
format:
    uvx ruff check --select I,F401,F811,F821,F841 --fix jbcc .
    uvx ruff format jbcc .
    bun fmt {{ts_sources}}

# Check import order, unused and undefined names, and the Python and
# TypeScript formatting.
check:
    uvx ruff check --select I,F401,F811,F821,F841 jbcc .
    uvx ruff format --check jbcc .
    bun fmt --check {{ts_sources}}

# Run the compiler and native execution tests with pytest.
test *args:
    uvx --from 'pytest>=9,<10' pytest "$@"

# Run the same tests in parallel, optionally selecting tests with pytest flags.
test-parallel jobs="auto" *args:
    @jobs="$1"; shift; uvx --from 'pytest>=9,<10' --with pytest-xdist pytest -n "$jobs" "$@"

# Run the tests with the whole runtime compiled into every program, as jbcc -o and --exe build it.
test-embedded jobs="auto" *args:
    @jobs="$1"; shift; uvx --from 'pytest>=9,<10' --with pytest-xdist pytest -n "$jobs" --embedded-runtime "$@"

# Run the TypeScript port's Bun suites (tests/*.test.ts) in parallel.
ts-test *args:
    bun test --parallel --concurrent --timeout 60000 "$@"

# Run the Bun suites with the whole runtime compiled into every program.
ts-test-embedded *args:
    JBCC_EMBEDDED_RUNTIME=1 bun test --parallel --concurrent --timeout 60000 "$@"

# Type-check the TypeScript port.
ts-check:
    bunx tsc --noEmit -p .

# Replay the recorded stores (tools/port/README.md) through the TypeScript
# compiler: every store, or the ones named.
port-replay *args:
    bun tools/port/replay.ts "$@"

# The check for every commit of the realignment (TS-ALIGNMENT.md): types,
# the Bun suites and a full replay.
ts-gate:
    bunx tsc --noEmit -p .
    bun test --parallel --concurrent --timeout 60000
    bun tools/port/replay.ts

# Build the @jbcc/c npm package in build/npm, pack it and run it outside the checkout.
npm-package:
    bun tools/npm/build.ts
    cd build/npm && npm pack
    tools/npm/smoke.sh "build/npm/jbcc-c-$(bun -p 'require("./package.json").version').tgz"

# Build the @jbcc/files npm package in build/npm-files, pack it and run it outside the checkout.
npm-files-package:
    bun tools/npm/build-files.ts
    cd build/npm-files && npm pack
    tools/npm/smoke-files.sh "build/npm-files/jbcc-files-$(bun -p 'require("./jfiles/package.json").version').tgz"

# Compare the TypeScript jfiles with the Python one on the fixtures and random writes.
jfiles-diff rounds="40":
    bun tools/port/jfiles-diff.ts "$1"

# Show the package version in pyproject.toml.
version:
    @uv version --short

# Bump the package version in pyproject.toml.
bump part="patch":
    uv version --frozen --bump "$1"

# Build the PyPI source distribution and wheel.
dist directory="dist":
    uv build --no-sources --out-dir "$1"

# Check the source distribution and wheel for the current version.
check-dist directory="dist":
    @version=$(uv version --short); uvx twine check --strict "$1/jbcc-$version.tar.gz" "$1/jbcc-$version-py3-none-any.whl"

# Push the version tag to start the release workflow.
publish:
    #!/usr/bin/env sh
    set -eu
    if [ "$(git branch --show-current)" != main ] || [ -n "$(git status --porcelain --untracked-files=no)" ]; then
        echo 'Publish from a clean main branch.' >&2
        exit 1
    fi
    git fetch origin main
    if [ "$(git rev-parse HEAD)" != "$(git rev-parse origin/main)" ]; then
        echo 'Sync main with origin before publishing.' >&2
        exit 1
    fi
    version=$(uv version --short)
    tag="v$version"
    if git show-ref --verify --quiet "refs/tags/$tag"; then
        if [ "$(git rev-parse "refs/tags/$tag^{commit}")" != "$(git rev-parse HEAD)" ]; then
            echo "Tag $tag already points to another commit." >&2
            exit 1
        fi
    else
        git tag -a "$tag" -m "Release jbcc $version"
    fi
    git push origin "refs/tags/$tag"

# Run the jfiles tests.
jfiles-test *args:
    uvx --from 'pytest>=9,<10' pytest jfiles "$@"

# Copy the jfiles format models and test fixtures from a jbc-internals checkout.
jfiles-sync internals="../jbc-internals":
    python3 jfiles/sync.py "$1"
    uvx ruff check --select I,F401,F811,F821,F841 --fix jfiles
    uvx ruff format jfiles

# Show the jfiles version, or bump it (patch, minor or major).
jfiles-version part="":
    @cd jfiles && if [ -n "$1" ]; then uv version --frozen --bump "$1"; else uv version --short; fi

# Build the jfiles source distribution and wheel.
jfiles-dist directory="dist":
    cd jfiles && uv build --no-sources --out-dir "$1"

# Push the jfiles version tag to start its release workflow.
jfiles-publish:
    #!/usr/bin/env sh
    set -eu
    if [ "$(git branch --show-current)" != main ] || [ -n "$(git status --porcelain --untracked-files=no)" ]; then
        echo 'Publish from a clean main branch.' >&2
        exit 1
    fi
    git fetch origin main
    if [ "$(git rev-parse HEAD)" != "$(git rev-parse origin/main)" ]; then
        echo 'Sync main with origin before publishing.' >&2
        exit 1
    fi
    version=$(cd jfiles && uv version --short)
    tag="jfiles-v$version"
    if git show-ref --verify --quiet "refs/tags/$tag"; then
        if [ "$(git rev-parse "refs/tags/$tag^{commit}")" != "$(git rev-parse HEAD)" ]; then
            echo "Tag $tag already points to another commit." >&2
            exit 1
        fi
    else
        git tag -a "$tag" -m "Release jfiles $version"
    fi
    git push origin "refs/tags/$tag"

# Build a native executable from one or more sources.
build output +sources:
    @out="$1"; shift; ./jbcc --exe -o "$out" "$@"

# Translate one or more sources into a standalone C file.
emit-c output +sources:
    @out="$1"; shift; ./jbcc -o "$out" "$@"

# Compile and run a program in a temporary directory.
run +sources:
    @./jbcc --run "$@"

# Run the terminal animation. Press Enter to stop.
banner: (run "tests/programs/banner.b")

# Print the quine's source by executing it.
quine: (run "tests/programs/quine.b")

# Run the two-source T24-style routine example.
routine: (run "tests/routines/caller.b" "tests/routines/get.status.b")

# Scan a local source corpus and write JSON to stdout.
corpus directory jobs="8":
    @python3 tools/check_corpus.py "$1" -j "$2"

# Build and run R19's unit tests (*.tut) with their targets and write a JSON report (TUT.md).
tut report *args:
    @report="$1"; shift; python3 tools/run_tuts.py ../t24-extract/201809-R19 \
        --t24-catalog ../t24-extract/catalog.sqlite -I .cache/PB201214/include \
        --t24-domain-inserts .cache/domain-inserts/201809-R19 -o "$report" "$@"

# Compare two `just tut` reports; fails when a test that passed in the first doesn't pass in the second.
tut-compare baseline report:
    @python3 tools/compare_tut_reports.py "$1" "$2"

# Unpack the PB201214 jBC headers (JBC.h, jportB.h, jimiB.h) from a jbc-extract checkout.
tafc-headers extract="../jbc-extract":
    #!/usr/bin/env sh
    set -eu
    mkdir -p .cache
    tar -xzf "$1/TAFC_PB201214_LINUX_ELF_AS6_106034.tar.gz" -C .cache PB201214/include
    echo .cache/PB201214/include

# Run every jBC guide code block through jbcc and TAFC and classify the results.
tafc-guide *args:
    python3 tools/tafc_crosscheck/crosscheck.py "$@" guide

# Random differential testing against TAFC: generated expressions, run in both (tools/tafc_crosscheck/fuzz.py).
tafc-fuzz *args:
    python3 tools/tafc_crosscheck/fuzz.py "$@"

# Run probe files or directories through jbcc and TAFC side by side (--record saves TAFC stdout).
tafc-probe +args:
    python3 tools/tafc_crosscheck/crosscheck.py probe "$@"

# Apply the scenarios of tests/hashed to J4, JR, J3 and JP files with TAFC and jbcc, alone and in turn, then the file commands and UD; compare the files (Linux with Docker: hpz).
tafc-files *args:
    python3 tools/tafc_files/crosscheck.py "$@"

# Compile each unit test source alone with TAFC and jbcc; compare accept or reject (UT-TAFC-COMPILE-CHECK.md).
tafc-compile *args:
    python3 tools/tafc_crosscheck/crosscheck.py compile "$@"

# Count a corpus folder's jBC usage against the probes' (TAFC-PROBES.md).
usage-count corpus *args:
    python3 tools/count_usage.py "$@"

# How much of the jBC T24 R07 to R13 use TAFC has confirmed (probes, TAFC_OBSERVED, guide blocks).
coverage *args:
    python3 tools/probe_coverage.py "$@"

# Compare jbcc with the recorded TAFC stdout of the probes in tests/tafc (no Docker).
tafc-recorded *paths="tests/tafc":
    python3 tools/tafc_crosscheck/crosscheck.py recorded "$@"
