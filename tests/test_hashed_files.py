"""jBASE files on disk through the record statements: the hashed types
J4, JR, J3 and JP, and UD directories.

tests/hashed/j4, jr, j3 and jp hold scenarios: operations (`*.ops`)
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
from jfiles import j3, j4, jp, jr  # noqa: E402

HASHED = ROOT / 'tests/hashed'
STAMP = 1800000000  # the time TAFC's clock gave when it made the listings
MODELS = {'j4': j4, 'jr': jr, 'j3': j3, 'jp': jp}
FRAME = {'j4': 4096, 'jr': 4096, 'j3': 1024, 'jp': 4096}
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
        for name in (
            'ops',
            'statements',
            'failures',
            'create',
            'ud',
            'hold',
            'locked',
            'wait',
            'busy',
            'status',
            'deleted',
        )
    }


def create(kind, path, params='-', method='-'):
    """The file CREATE-FILE makes for a scenario's first line."""
    if kind != 'jr' and params == '-':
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
    assert run.stdout == 'write error 24576 13\nno record 128\nselect 0\n'


@pytest.mark.parametrize('kind', MODELS)
def test_damaged_file(programs, tmp_path, kind):
    path = tmp_path / 'DAMAGED'
    create(kind, path)
    replay(kind, ['W 1 65 10'], path)
    with open(path, 'r+b') as f:
        f.truncate(FRAME[kind] + 100)
    run = subprocess.run(
        [programs['failures'], path], capture_output=True, text=True, env=ENV
    )
    assert (run.returncode, run.stderr) == (0, '')
    assert run.stdout == (
        'write error 32768 22\nread error 32768 22\nselect 32768\n'
    )


@pytest.mark.parametrize('kind', MODELS)
def test_file_with_a_damaged_group(programs, tmp_path, kind):
    path = tmp_path / 'DAMAGED'
    create(kind, path)
    replay(kind, ['W 1 65 10', 'W 2 65 10'], path)
    data = path.read_bytes()
    at = data.index(b'1\xff' + b'A' * 10)
    path.write_bytes(data[: at + 1] + b'A' + data[at + 2 :])
    run = subprocess.run(
        [programs['failures'], path], capture_output=True, text=True, env=ENV
    )
    assert (run.returncode, run.stderr) == (0, '')
    assert run.stdout == (
        'write error 32768 2007\nread error 32768 2007\nselect 32768\n'
    )


def test_short_jr_file_is_not_opened(programs, tmp_path):
    path = tmp_path / 'SHORT'
    create('jr', path)
    with open(path, 'r+b') as f:
        f.truncate(4000)
    run = subprocess.run(
        [programs['failures'], path], capture_output=True, text=True, env=ENV
    )
    assert (run.returncode, run.stdout) == (0, 'no file\n')


def test_other_files_are_not_opened(programs, tmp_path):
    (tmp_path / 'TEXT').write_text('JBC__HS4 is not all a file needs\n')
    for name in ('TEXT', 'ABSENT'):
        run = subprocess.run(
            [programs['failures'], name],
            capture_output=True,
            text=True,
            env=ENV,
            cwd=tmp_path,
        )
        assert (run.returncode, run.stdout) == (0, 'no file\n')


def files_made(directory):
    """Every file under a directory as `sha256 size path`, the form of the
    lists recorded from TAFC."""
    return sorted(
        '%s %d %s'
        % (
            hashlib.sha256(path.read_bytes()).hexdigest(),
            path.stat().st_size,
            path.relative_to(directory),
        )
        for path in directory.rglob('*')
        if path.is_file()
    )


@pytest.mark.parametrize('name', ['create', 'ud'])
def test_program_matches_tafc(programs, tmp_path, name):
    """The output and the files of TAFC PB201214 for the same program
    (observed reference runs: `just tafc-files --record`). `create` runs
    the CREATE-FILE, CLEAR-FILE and DELETE-FILE commands of
    create.commands, and `ud` the record statements on a UD file."""
    arguments = [HASHED / 'create.commands'] if name == 'create' else []
    run = subprocess.run(
        [programs[name], *arguments],
        capture_output=True,
        env=ENV,
        cwd=tmp_path,
    )
    assert (run.returncode, run.stderr) == (0, b'')
    assert run.stdout == (HASHED / (name + '.tafc.stdout')).read_bytes()
    expected = (HASHED / (name + '.tafc.files')).read_text().splitlines()
    assert files_made(tmp_path) == sorted(expected)


def test_ud_record_is_a_text_file(compiler):
    """Line feeds are field marks and one at the end is dropped; a
    directory without `.jbase_header` is a UD file too (TAFC PB201214,
    observed 2026-12-03 in the tafc-106034 image)."""
    folder = compiler.work / 'NOTES'
    folder.mkdir()
    (folder / 'a').write_bytes(b'x\ny')
    (folder / 'b').write_bytes(b'\n\nq\n\n')
    (folder / 'c]2fd').write_bytes(b'slash\n')
    source = compiler.work / 'notes.b'
    source.write_text(
        """    OPEN "NOTES" TO F ELSE CRT "no file" ; STOP
    SSELECT F
    LOOP
        READNEXT K ELSE EXIT
        READ R FROM F, K ELSE R = "?"
        CRT K:"=":OCONV(R, "MX")
    REPEAT
"""
    )
    run = compiler.run_native(source, cwd=compiler.work, env=ENV)
    assert (run.returncode, run.stderr) == (0, b'')
    assert run.stdout.decode() == 'a=78FE79\nb=FEFE71FE\nc/d=736C617368\n'


def test_q_pointer_opens_another_file(compiler):
    """A name without a data section opens through the dictionary record
    of that name: the dictionary itself for "Q", and the file named in the
    third field when there is one (TAFC PB201214, observed 2026-12-03)."""
    source = compiler.work / 'pointer.b'
    source.write_text(
        """    EXECUTE "CREATE-FILE STOCK 1 1" CAPTURING C
    EXECUTE "CREATE-FILE DICT ALIAS 1" CAPTURING C
    OPEN "STOCK" TO F ELSE CRT "no file" ; STOP
    WRITE "nuts" TO F, "7"
    OPEN "ALIAS" TO A ELSE CRT "no alias" ; STOP
    READ R FROM A, "ALIAS" ELSE R = "?"
    CRT R
    OPEN "DICT", "ALIAS" TO D ELSE CRT "no dictionary" ; STOP
    WRITE "Q":@FM:@FM:"STOCK" TO D, "ALIAS"
    OPEN "ALIAS" TO A ELSE CRT "no alias" ; STOP
    READ R FROM A, "7" ELSE R = "?"
    CRT R
    WRITE "Qx" TO D, "ALIAS"
    OPEN "ALIAS" TO A THEN CRT "opens" ELSE CRT "no alias"
"""
    )
    run = compiler.run_native(source, cwd=compiler.work, env=ENV)
    assert (run.returncode, run.stderr) == (0, b'')
    assert run.stdout.decode() == 'Q\nnuts\nno alias\n'


def test_recursive_delete_leaves_a_directory(compiler):
    """DELETE-FILE -r of a directory: TAFC PB201214 walks into it and does
    not come back (observed 2026-12-04; its loop over the entries skips `.`
    without reading on). jbcc's own decision: the directory and what is in
    it stay, and the word is reported as no file."""
    source = compiler.work / 'recursive.b'
    source.write_text(
        """    EXECUTE "CREATE-FILE NOTES TYPE=UD" CAPTURING C
    EXECUTE "CREATE-FILE PLACE/STOCK 1 1" CAPTURING C
    EXECUTE "DELETE-FILE -r NOTES PLACE PLACE/STOCK" CAPTURING C RETURNING R
    CRT CHANGE(C, @FM, "|")
    CRT CHANGE(CHANGE(R, @FM, "|"), @VM, "]")
    OPEN "NOTES" TO F THEN CRT "NOTES opens"
    OPEN "PLACE/STOCK" TO F ELSE CRT "PLACE/STOCK is gone"
    OPEN "DICT", "PLACE/STOCK" TO F THEN CRT "its dictionary stays"
"""
    )
    run = compiler.run_native(source, cwd=compiler.work, env=ENV)
    assert (run.returncode, run.stderr) == (0, b'')
    assert run.stdout.decode() == (
        '[ 201 ] NOTES is not a file name|[ 201 ] PLACE is not a file name'
        '|FILE PLACE/STOCK DELETED\n'
        '201]NOTES]JEDI_FILEOP_NO_SUCH_FILE|201]PLACE]JEDI_FILEOP_NO_SUCH_FILE'
        '|JEDI_FILEOP_DELETEFILE_OK]PLACE/STOCK]JEDI_FILEOP_DELETEFILE_OK\n'
        'NOTES opens\nPLACE/STOCK is gone\nits dictionary stays\n'
    )


@pytest.mark.parametrize('type', ['J4', 'JR', 'J3', 'JP', 'UD'])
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


# Locks between processes. What TAFC PB201214 gives in these cases was
# observed on 2026-12-03; `just tafc-files` runs them with a TAFC process
# on one side and a jbcc process on the other.

LOCKED = {
    mode: (HASHED / f'locked.{mode}.stdout').read_text() for mode in 'ULF'
}
HOLDING = {'U': 'holding 2 0\n', 'L': 'holding 1 0\n', 'F': 'holding 3 3\n'}


def hold(programs, mode, path):
    holder = subprocess.Popen(
        [programs['hold'], mode, path],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
        env=ENV,
    )
    assert holder.stdout.readline() == HOLDING[mode]
    return holder


def let_go(holder):
    # A process that waited can have the record or the file by now.
    out, _ = holder.communicate('\n', timeout=30)
    assert out in ('released 0\n', 'released -2\n', 'released -3\n')
    assert holder.returncode == 0


@pytest.mark.parametrize('kind', MODELS)
@pytest.mark.parametrize('mode', LOCKED)
def test_lock_of_another_process(programs, tmp_path, kind, mode):
    path = tmp_path / 'SHARED'
    create(kind, path)
    holder = hold(programs, mode, path)
    try:
        run = subprocess.run(
            [programs['locked'], path],
            capture_output=True,
            text=True,
            env=ENV,
            timeout=30,
        )
    finally:
        let_go(holder)
    assert (run.returncode, run.stderr) == (0, '')
    assert run.stdout == LOCKED[mode]


@pytest.mark.parametrize('kind', MODELS)
@pytest.mark.parametrize('held,wanted', ['UU', 'LU', 'FU', 'UF', 'FF', 'FW'])
def test_statement_waits_for_another_process(
    programs, tmp_path, kind, held, wanted
):
    path = tmp_path / 'SHARED'
    create(kind, path)
    # FILELOCK holds up a write to a group that has a frame. The first
    # write to an empty JR file locks nothing in FILELOCK's range.
    replay(kind, ['W k1 65 10'], path)
    holder = hold(programs, held, path)
    waiter = subprocess.Popen(
        [programs['wait'], wanted, path],
        stdout=subprocess.PIPE,
        text=True,
        env=ENV,
    )
    try:
        with pytest.raises(subprocess.TimeoutExpired):
            waiter.wait(timeout=0.5)
    finally:
        let_go(holder)
    out, _ = waiter.communicate(timeout=30)
    assert waiter.returncode == 0
    assert out == (
        'waiting\ndone ' + {'U': '2', 'F': '3', 'W': '0'}[wanted] + '\n'
    )


def test_write_does_not_wait_for_a_record_lock(programs, tmp_path):
    path = tmp_path / 'SHARED'
    create('j4', path)
    holder = hold(programs, 'U', path)
    try:
        run = subprocess.run(
            [programs['wait'], 'W', path],
            capture_output=True,
            text=True,
            env=ENV,
            timeout=30,
        )
    finally:
        let_go(holder)
    assert run.stdout == 'waiting\ndone -2\n'


@pytest.mark.parametrize('kind', MODELS)
@pytest.mark.parametrize('params', ['small', 'large'])
def test_processes_share_a_file(programs, tmp_path, kind, params):
    """Four processes write, delete and read their own keys of one file."""
    path = tmp_path / 'BUSY'
    sizes = {'j4': '3', 'jr': '-', 'j3': '3,4', 'jp': '3'}
    create(kind, path, sizes[kind] if params == 'small' else '-')
    count = 150
    names = ['a', 'b', 'c', 'd']
    running = [
        subprocess.Popen(
            [programs['busy'], path, name, str(count)],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            env=ENV,
        )
        for name in names
    ]
    for name, process in zip(names, running):
        out, err = process.communicate(timeout=300)
        assert (process.returncode, out, err) == (0, f'finished {name}\n', '')
    expected = {}
    for name in names:
        for i in range(1, count + 1):
            expected[f'{name}-{i}'.encode()] = name.encode() * (
                20 + i * 37 % 3000
            )
        for i in range(5, count + 1, 5):
            del expected[f'{name}-{i - 3}'.encode()]
    file = MODELS[kind].open(str(path))
    assert dict(file.records()) == expected
    file.close()
    run = subprocess.run(
        [programs['busy'], path, 'CHECK', str(count)],
        capture_output=True,
        text=True,
        env=ENV,
    )
    assert (
        run.stdout
        == f'checked {len(expected)} selected {len(expected)} bad 0\n'
    )


def test_status_of_a_file(programs, tmp_path):
    for kind, params in (('j4', '7,2'), ('jr', '-'), ('j3', '5'), ('jp', '5')):
        create(kind, tmp_path / kind.upper(), params)
    (tmp_path / 'UD').mkdir()
    run = subprocess.run(
        [programs['status']],
        capture_output=True,
        text=True,
        env=ENV,
        cwd=tmp_path,
    )
    assert (run.returncode, run.stderr) == (0, '')
    lines = run.stdout.splitlines()
    info = [line for line in lines if line.startswith('fileinfo ')]
    assert (
        info == ['fileinfo 1 30', 'fileinfo 1 30 22=3'] + ['fileinfo 1 30'] * 3
    )
    shown = dict(line.split(' ', 1) for line in lines)
    modulo = {
        'J4': '7|2',
        'JR': '3,7,19 31|1',
        'J3': '5|0',
        'JP': '5|1',
        'UD': '0|0',
    }
    for name, numbers in modulo.items():
        mode = '%o' % (tmp_path / name).stat().st_mode
        assert (
            shown[name] == f'31|{mode}|./{name}|{name}|{numbers}|./{name}|unset'
        )
    stat = (tmp_path / 'J4').stat()
    assert shown['numbers'] == (
        f'0|0|0|0|{stat.st_size}|{stat.st_nlink}|{stat.st_uid}|{stat.st_gid}'
        f'|{stat.st_ino}|{stat.st_dev}|0|0|0|0|0|0|0'
    )
    assert shown['empty'] == '[]'


@pytest.mark.parametrize('kind', MODELS)
def test_deleted_file_stays_open(programs, tmp_path, kind):
    create(kind, tmp_path / 'GONE')
    create(kind, tmp_path / 'GONE]D')
    run = subprocess.run(
        [programs['deleted']],
        capture_output=True,
        text=True,
        env=ENV,
        cwd=tmp_path,
    )
    assert (run.returncode, run.stderr) == (0, '')
    assert run.stdout == (
        'before one\nopenpath 1\nsystem 0\nafter one\nwritten two\nkeys 2\n'
        'opens again 0\nopenpath missing 128 2\n'
    )
    assert not (tmp_path / 'GONE').exists()
