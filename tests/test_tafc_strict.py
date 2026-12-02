"""--tafc-strict: jbcc refuses what TAFC PB201214's jcompile refuses.

Each source in tests/programs/tafc-strict was compiled alone by TAFC
(`just tafc-compile`, observed reference runs; UT-TAFC-COMPILE-CHECK.md):
TAFC rejects those in rejects/ and takes those in accepts/. jbcc takes them
all by default.
"""

import subprocess
import sys
from importlib import import_module

import pytest
from compiler_support import CLI, ROOT

# The sources are compiled alone, as jcompile -c compiles them: a lone
# subroutine, or a program whose CALL has no routine to link.
sys.path.insert(0, str(ROOT / 'src'))
compiler = import_module('jbcc.compiler')

SOURCES = ROOT / 'tests/programs/tafc-strict'
REJECTS = sorted((SOURCES / 'rejects').glob('*.b'))
ACCEPTS = sorted((SOURCES / 'accepts').glob('*.b'))


def compile_alone(source, **options):
    return compiler.compile_unit(
        source,
        [source.parent],
        separate_external_arities=True,
        defer_unassigned_reads=True,
        **options,
    )


@pytest.mark.parametrize('source', REJECTS, ids=[p.stem for p in REJECTS])
def test_tafc_strict_rejects(source):
    compile_alone(source)
    with pytest.raises(compiler.Diagnostic) as error:
        compile_alone(source, tafc_strict=True)
    message = str(error.value)
    assert message.startswith(f'{source}:'), message
    assert 'TAFC rejects ' in message, message
    assert message.endswith('(--tafc-strict)'), message


@pytest.mark.parametrize('source', ACCEPTS, ids=[p.stem for p in ACCEPTS])
def test_tafc_strict_accepts(source):
    compile_alone(source)
    compile_alone(source, tafc_strict=True)


def test_tafc_strict_option(tmp_path):
    source = SOURCES / 'rejects/write-else.b'
    command = [CLI, source, '-o', tmp_path / 'program.c']
    assert subprocess.run(command, capture_output=True).returncode == 0
    strict = subprocess.run(
        [*command, '--tafc-strict'], capture_output=True, text=True
    )
    assert strict.returncode == 1
    assert strict.stderr == (
        f'{source}:2:21: TAFC rejects ELSE after WRITE (--tafc-strict)\n'
    )
    both = subprocess.run(
        [*command, '--tafc-strict', '--tafj-syntax'],
        capture_output=True,
        text=True,
    )
    assert both.returncode == 2
    assert 'cannot be used together' in both.stderr
