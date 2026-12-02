"""jbcc against the output TAFC PB201214 printed for each probe in tests/tafc.

The recorded output comes from `just tafc-probe --record` (observed reference
runs; TAFC-CROSSCHECK.md). This test needs no Docker: it builds each probe
with jbcc, under the emulation and jbcc options the probe names, and compares
its stdout with TAFC's, without the warnings TAFC prints on stdout.
"""

import importlib.util
import os
import subprocess

import pytest
from compiler_support import CLI, ROOT

spec = importlib.util.spec_from_file_location(
    'crosscheck', ROOT / 'tools/tafc_crosscheck/crosscheck.py'
)
assert spec is not None and spec.loader is not None
crosscheck = importlib.util.module_from_spec(spec)
spec.loader.exec_module(crosscheck)

PROBES = sorted((ROOT / 'tests/tafc').glob('*.b'))
# The snippets TAFC ran with the same output as jbcc
# (`just tafc-probe --record-same tests/snippets`).
RECORDED_SNIPPETS = sorted((ROOT / 'tests/snippets').glob('*.tafc.stdout'))

# Differences kept on purpose; LANGUAGE-GAPS.md gives the reasons.
KNOWN_DIFFERENCES = {}


@pytest.mark.parametrize('probe', PROBES, ids=[p.name for p in PROBES])
def test_probe_matches_tafc(compiler, probe):
    if probe.name in KNOWN_DIFFERENCES:
        pytest.skip(KNOWN_DIFFERENCES[probe.name])
    data = crosscheck.assemble(probe)
    options = crosscheck.OPTIONS_RE.search(data)
    extra = options.group(1).decode().split() if options else []
    emulation = crosscheck.emulation_of(data)
    main, companions = crosscheck.split_programs(data)
    for name, source in companions:
        (compiler.work / (name + '.b')).write_bytes(source)
        subprocess.run(
            [
                CLI,
                '--emulation',
                emulation,
                *extra,
                '--exe',
                name + '.b',
                '-o',
                name,
            ],
            cwd=compiler.work,
            check=True,
        )
    source = compiler.work / probe.name
    source.write_bytes(main)
    subroutines = []
    for name, sub_source in crosscheck.subroutines_of(data):
        subroutines.append(compiler.work / (name + '.b'))
        subroutines[-1].write_bytes(sub_source)
    binary = compiler.work / 'probe'
    subprocess.run(
        [
            CLI,
            '--emulation',
            emulation,
            *extra,
            '--exe',
            source,
            *subroutines,
            '-o',
            binary,
        ],
        check=True,
    )
    env = {k: v for k, v in os.environ.items() if k not in ('COLUMNS', 'LINES')}
    env['TERM'] = 'vt100'
    # Named saved lists, as TAFC keeps them in its &SAVEDLISTS& file.
    (compiler.work / 'lists').mkdir(exist_ok=True)
    env['JBCC_LIST_DIR'] = str(compiler.work / 'lists')
    run = subprocess.run(
        [binary],
        cwd=compiler.work,
        env=env,
        input=crosscheck.stdin_of(data) or b"",
        capture_output=True,
        timeout=30,
    )
    expected = crosscheck.without_tafc_warnings(
        crosscheck.normalize(probe.with_suffix('.tafc.stdout').read_bytes())
    )
    assert crosscheck.normalize(run.stdout) == expected


@pytest.mark.parametrize(
    'recorded', RECORDED_SNIPPETS, ids=[p.name for p in RECORDED_SNIPPETS]
)
def test_snippet_expects_what_tafc_printed(recorded):
    """A snippet's expected output, which tests/test_snippets.py compares
    jbcc with, is the output TAFC printed for it."""
    expected = recorded.with_name(
        recorded.name.removesuffix('.tafc.stdout') + '.stdout'
    )
    assert crosscheck.normalize(
        expected.read_bytes()
    ) == crosscheck.without_tafc_warnings(
        crosscheck.normalize(recorded.read_bytes())
    )
