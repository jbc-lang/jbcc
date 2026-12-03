"""jBASE hashed files (J4 and JR) on disk through the record statements.

tests/hashed/j4 and tests/hashed/jr hold scenarios: operations (`*.ops`)
and the listing TAFC PB201214 printed after applying them (`*.list`,
observed reference runs). jbcc applies each scenario with tests/hashed/ops.b,
the program TAFC ran, and must print TAFC's listing and leave the bytes the
jfiles models leave, which are TAFC's bytes for every scenario
(jfiles/README.md). `just tafc-files` runs the same scenarios against TAFC
itself.
"""

import hashlib
import os
import subprocess
import sys

import pytest
from compiler_support import C_FLAGS, CLI, ROOT

sys.path.insert(0, str(ROOT / 'jfiles/src'))
from jfiles import j4, jr  # noqa: E402

HASHED = ROOT / 'tests/hashed'
STAMP = 1800000000  # the time TAFC's clock gave when it made the listings
MODELS = {'j4': j4, 'jr': jr}
SCENARIOS = [
    (kind, path.stem)
    for kind in MODELS
    for path in sorted((HASHED / kind).glob('*.ops'))
]
ENV = dict(os.environ, JBCC_FILE_TIME=str(STAMP))
ENV.pop('JEDIFILEPATH', None)


def build(source, directory, runtime):
    directory.mkdir(parents=True, exist_ok=True)
    c_file = directory / 'generated.c'
    subprocess.run([CLI, source, '-o', c_file], check=True)
    inputs = runtime.compiler_inputs(c_file) if runtime else [c_file]
    binary = directory / 'program'
    subprocess.run(['cc', *C_FLAGS, *inputs, '-lm', '-o', binary], check=True)
    return binary


@pytest.fixture(scope='module')
def programs(tmp_path_factory, precompiled_runtime):
    work = tmp_path_factory.mktemp('hashed')
    return {
        name: build(HASHED / (name + '.b'), work / name, precompiled_runtime)
        for name in ('ops', 'statements', 'failures', 'create')
    }


def create(kind, path, params='-', method='-'):
    """The file CREATE-FILE makes for a scenario's first line."""
    if kind == 'j4' and params == '-':
        params = '3'
    model = MODELS[kind]
    model.create_from(str(path), params, STAMP)
    if method != '-':
        with open(path, 'r+b') as f:
            f.seek(model.HASH_BYTE)
            f.write(bytes([int(method)]))


def replay(kind, lines, path):
    file = MODELS[kind].open(str(path), writable=True, clock=lambda: STAMP)
    for line in lines:
        op = line.split(' ')
        if op[0] == 'W':
            file.write(op[1].encode(), bytes([int(op[2])]) * int(op[3]))
        elif op[0] == 'D':
            file.delete(op[1].encode())
        elif op[0] == 'C':
            file.clear()
    file.close()


@pytest.mark.parametrize('kind,name', SCENARIOS)
def test_scenario_matches_tafc(programs, tmp_path, kind, name):
    scenario = HASHED / kind / (name + '.ops')
    lines = scenario.read_text().splitlines()
    _, params, method = lines[0].split()
    mine, model = tmp_path / 'mine', tmp_path / 'model'
    create(kind, mine, params, method)
    create(kind, model, params, method)
    run = subprocess.run(
        [programs['ops'], mine, scenario], capture_output=True, env=ENV
    )
    replay(kind, lines[1:], model)
    assert (run.returncode, run.stderr) == (0, b'')
    assert run.stdout == (HASHED / kind / (name + '.list')).read_bytes()
    assert mine.read_bytes() == model.read_bytes()


@pytest.mark.parametrize('kind', MODELS)
@pytest.mark.parametrize('name', ['threshold', 'regrow'])
def test_reads_file_made_by_tafc(programs, tmp_path, kind, name):
    fixtures = ROOT / 'jfiles/tests/fixtures' / kind
    empty = tmp_path / 'none.ops'
    empty.write_text('')
    run = subprocess.run(
        [programs['ops'], fixtures / name, empty], capture_output=True, env=ENV
    )
    assert (run.returncode, run.stderr) == (0, b'')
    assert run.stdout == (fixtures / (name + '.list')).read_bytes()


STATEMENTS = """missing 2
Ada^London^3
no 3
London
Bob^Rome
9000 2
Ada London 3
A^1
sections apart
Bob
key 1
key 2
key big
2
{type}
empty
Bob^Rome
"""


@pytest.mark.parametrize('kind', MODELS)
@pytest.mark.parametrize('search', [False, True])
def test_record_statements(programs, tmp_path, kind, search):
    """With search, the file is found through JEDIFILEPATH."""
    home = tmp_path / 'files'
    home.mkdir()
    create(kind, home / 'CUSTOMERS')
    create(kind, home / 'CUSTOMERS]D')
    elsewhere = tmp_path / 'elsewhere'
    elsewhere.mkdir()
    env = dict(ENV, JEDIFILEPATH='/nowhere:' + str(home)) if search else ENV
    run = subprocess.run(
        [programs['statements']],
        capture_output=True,
        text=True,
        env=env,
        cwd=elsewhere if search else home,
    )
    assert (run.returncode, run.stderr) == (0, '')
    assert run.stdout == STATEMENTS.format(type=kind.upper())
    file = MODELS[kind].open(str(home / 'CUSTOMERS'))
    assert sorted(file.records()) == [
        (b'2', b'Bob\xfeRome'),
        (b'big', b'x' * 9000),
    ]
    file.close()
    dictionary = MODELS[kind].open(str(home / 'CUSTOMERS]D'))
    assert dictionary.keys() == []
    dictionary.close()


@pytest.mark.parametrize('kind', MODELS)
def test_file_that_cannot_be_written(programs, tmp_path, kind):
    path = tmp_path / 'LOCKED'
    create(kind, path)
    path.chmod(0o444)
    run = subprocess.run(
        [programs['failures'], path], capture_output=True, text=True, env=ENV
    )
    assert (run.returncode, run.stderr) == (0, '')
    assert run.stdout == 'write error 24576 24576\nno record 128\nselect 0\n'


@pytest.mark.parametrize('kind', MODELS)
def test_damaged_file(programs, tmp_path, kind):
    path = tmp_path / 'DAMAGED'
    create(kind, path)
    replay(kind, ['W 1 65 10'], path)
    with open(path, 'r+b') as f:
        f.truncate(4096 + 100)
    run = subprocess.run(
        [programs['failures'], path], capture_output=True, text=True, env=ENV
    )
    assert (run.returncode, run.stderr) == (0, '')
    assert run.stdout == (
        'write error 2007 2007\nread error 2007 2007\nselect 2007\n'
    )


def test_other_files_are_not_opened(programs, tmp_path):
    (tmp_path / 'TEXT').write_text('JBC__HS4 is not all a file needs\n')
    (tmp_path / 'FOLDER').mkdir()
    for name in ('TEXT', 'FOLDER', 'ABSENT'):
        run = subprocess.run(
            [programs['failures'], name],
            capture_output=True,
            text=True,
            env=ENV,
            cwd=tmp_path,
        )
        assert (run.returncode, run.stdout) == (0, 'no file\n')


def test_create_file_matches_tafc(programs, tmp_path):
    """The output and the files of TAFC PB201214 for the same commands
    (observed reference run: `just tafc-files --record`)."""
    run = subprocess.run(
        [programs['create'], HASHED / 'create.commands'],
        capture_output=True,
        env=ENV,
        cwd=tmp_path,
    )
    assert (run.returncode, run.stderr) == (0, b'')
    assert run.stdout == (HASHED / 'create.tafc.stdout').read_bytes()
    made = [
        '%s %d %s'
        % (
            hashlib.sha256(path.read_bytes()).hexdigest(),
            path.stat().st_size,
            path.relative_to(tmp_path),
        )
        for path in tmp_path.rglob('*')
        if path.is_file()
    ]
    expected = (HASHED / 'create.tafc.files').read_text().splitlines()
    assert sorted(made) == sorted(expected)


@pytest.mark.parametrize('type', ['J4', 'JR'])
def test_created_file_takes_records(compiler, type):
    source = compiler.work / 'made.b'
    source.write_text(
        f"""    EXECUTE "CREATE-FILE STOCK 1 3 TYPE={type}"
    OPEN "STOCK" TO F ELSE CRT "no file" ; STOP
    OPEN "DICT", "STOCK" TO D ELSE CRT "no dictionary" ; STOP
    WRITE "nuts" TO F, "7"
    READ R FROM F, "7" ELSE R = "?"
    CRT R
    SELECT D
    READNEXT K THEN CRT "dictionary holds ":K ELSE CRT "empty dictionary"
"""
    )
    run = compiler.run_native(source, cwd=compiler.work, env=ENV)
    assert (run.returncode, run.stderr) == (0, b'')
    assert run.stdout.decode() == (
        f'[ 417 ] File STOCK]D created , type = {type}\n'
        f'[ 417 ] File STOCK created , type = {type}\n'
        'nuts\nempty dictionary\n'
    )
