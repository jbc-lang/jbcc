"""Several units' C in one cc run (tools/c_batch.py, check_corpus --c-batch)."""

import json
import subprocess
import sys

import pytest
from compiler_support import ROOT

sys.path.insert(0, str(ROOT / 'tools'))
import c_batch  # noqa: E402

HEADER = (
    b'typedef struct { int value; } variable;\nint hook(const char *name);\n'
)
HEADER_NAMES = c_batch.identifiers(HEADER)
UNIT = b"""void routine_61_arity_1(variable *arg0);
int hook(const char *name)
{
    return name[0] == '{';
}
#define EMPTY_1 (&(variable){0})
struct frame_0 {
    variable v0;
};
static int body_0(struct frame_0 *frame, int entry)
{
    if (entry) routine_61_arity_1(&frame->v0);
#ifdef FEATURE
    routine_61_arity_1(EMPTY_1);
#endif
    return 0;
}
void routine_62(variable *arg0)
{
    struct frame_0 frame = {*arg0};
    body_0(&frame, 0);
}
"""


def cc(*units):
    """cc's exit status for the units joined after the header."""
    names = [c_batch.declared(unit, HEADER_NAMES) for unit in units]
    assert all(names)
    return subprocess.run(
        ['cc', '-std=c99', '-Wall', '-Wextra', '-Werror', '-pedantic']
        + ['-fsyntax-only', '-x', 'c', '-'],
        input=HEADER + c_batch.join(list(zip(units, names))),
        capture_output=True,
    ).returncode


def test_declared_finds_a_units_names_and_macros():
    assert c_batch.declared(UNIT, HEADER_NAMES) == (
        [b'routine_61_arity_1', b'hook', b'frame_0', b'body_0', b'routine_62'],
        [b'hook'],
        [b'EMPTY_1'],
    )


@pytest.mark.parametrize(
    'unit',
    [
        b'int main(void)\n{\n    return 0;\n}\n',
        b'enum { ONE };\n',
        b'#include <stdio.h>\n',
        b'#undef EMPTY_1\n',
        b'  int indented;\n',
        b'int one, two;\n',
        b'int one; int two;\n',
        b'void (*callback)(void);\n',
        b'#define hook other\n',
        b'typedef int variable;\n',
        b'void f(void)\n{\nint first_column;\n}\n',
        b'void f(void)\n{\n',
    ],
)
def test_declared_leaves_a_unit_it_cannot_read_alone(unit):
    assert c_batch.declared(unit, HEADER_NAMES) is None


def test_units_that_declare_one_name_differently_pass_together():
    other = UNIT.replace(
        b'routine_61_arity_1(variable *arg0)', b'routine_61_arity_1(int arg0)'
    ).replace(
        b'routine_61_arity_1(&frame->v0)',
        b'routine_61_arity_1(frame->v0.value)',
    )
    assert other != UNIT
    assert cc(UNIT, other, UNIT) == 0


@pytest.mark.parametrize(
    'before, after',
    [
        # What the unit before it declared is not this unit's to use.
        (b'void routine_61_arity_1(variable *arg0);\n', b''),
        (b'struct frame_0 {\n    variable v0;\n};\n', b''),
        (
            b'#ifdef FEATURE\n    routine_61_arity_1(EMPTY_1);\n#endif\n',
            b'    routine_61_arity_1(EMPTY_1);\n',
        ),
        # A hook is still checked against the header's declaration.
        (b'int hook(const char *name)', b'char hook(const char *name)'),
        (b'    return 0;\n', b'    return 0\n'),
    ],
)
def test_a_unit_that_fails_alone_fails_its_batch(before, after):
    assert UNIT.count(before) == 1
    faulty = UNIT.replace(before, after)
    if b'#define EMPTY_1' in faulty and b'#ifdef' not in faulty:
        faulty = faulty.replace(b'#define EMPTY_1 (&(variable){0})\n', b'')
    assert cc(faulty) != 0
    assert cc(UNIT, faulty, UNIT) != 0


def test_corpus_check_in_batches_reports_what_it_reports_unit_by_unit(tmp_path):
    sources = {
        'CALLS.TWO': 'SUBROUTINE CALLS.TWO(A)\nCALL TARGET(A, 1)\nRETURN\nEND\n',
        'CALLS.ONE': 'SUBROUTINE CALLS.ONE(A)\nCALL TARGET(A)\nRETURN\nEND\n',
        'CALLS.MAT': 'SUBROUTINE CALLS.MAT\nDIM M(2)\nCALL TARGET(MAT M)\nRETURN\nEND\n',
        'TARGET': 'SUBROUTINE TARGET(A)\nA = 1\nRETURN\nEND\n',
        'PROGRAM.ONE': 'CRT "one"\n',
        'PROGRAM.TWO': 'OPENSEQ "x" TO F ELSE CRT "none"\n',
        'REJECTED': 'CRT (\n',
    }
    for name, source in sources.items():
        (tmp_path / name).write_text(source)
    command = [sys.executable, ROOT / 'tools/check_corpus.py', tmp_path]
    alone = subprocess.run(
        command + ['--c-batch', '1'], capture_output=True, text=True, check=True
    )
    batched = subprocess.run(
        command + ['--c-batch', '4'], capture_output=True, text=True, check=True
    )
    default = subprocess.run(
        command, capture_output=True, text=True, check=True
    )
    assert batched.stdout == alone.stdout == default.stdout
    assert default.stderr == alone.stderr
    counts = json.loads(alone.stdout)['counts']
    assert counts == {'translated': 6, 'rejected': 1}
    assert batched.stderr == alone.stderr + (
        'C batches: 3 cc runs for 6 units; 4 passed in a batch, '
        '2 not batchable, 0 batches rejected.\n'
    )
