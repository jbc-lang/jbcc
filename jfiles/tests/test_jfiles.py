"""jfiles against files made by TAFC.

`fixtures/KIND/NAME` is a file TAFC PB201214 made, and `NAME.list` is
what TAFC's SELECT and READ returned for it: for each record its key,
its length and its first and last byte.
"""

from pathlib import Path

import pytest

import jfiles
from jfiles import cli, j3, j4, jp, jr

FIXTURES = Path(__file__).parent / 'fixtures'
FILES = sorted(path for path in FIXTURES.glob('*/*') if not path.suffix)


def expected(path):
    for line in Path(str(path) + '.list').read_text().splitlines():
        key, length, first, last = line.split(' ')
        yield key.encode(), int(length), int(first), int(last)


def name(path):
    return '%s-%s' % (path.parent.name, path.name)


@pytest.mark.parametrize('path', FILES, ids=name)
def test_records_match_tafc(path):
    assert jfiles.kind(path) == path.parent.name.upper()
    file = jfiles.open(path)
    listed = [
        (key, len(body), body[0] if body else 0, body[-1] if body else 0)
        for key, body in file.records()
    ]
    assert listed == list(expected(path))
    for key, length, _, _ in expected(path):
        assert len(file.read(key)) == length
    assert file.read(b'no such key') is None
    file.close()


@pytest.mark.parametrize('model', [j3, j4, jp, jr], ids=lambda m: m.__name__)
def test_written_file_reads_back(tmp_path, model):
    """The write side of each model: a file it makes and fills is read
    back through the package's reader. (That its bytes are TAFC's is
    checked where the models are developed.)"""
    path = tmp_path / 'made'
    model.create_from(str(path), '-' if model is jr else '3', 1800000000)
    file = model.open(str(path), writable=True, clock=lambda: 1800000000)
    records = {
        b'key %d' % n: bytes([65 + n % 26]) * (n * 97) for n in range(60)
    }
    for key, body in records.items():
        file.write(key, b'old')
        file.write(key, body)
    for n in range(0, 60, 3):
        file.delete(b'key %d' % n)
        del records[b'key %d' % n]
    file.close()
    file = jfiles.open(path)
    assert dict(file.records()) == records
    file.close()
    file = model.open(str(path), writable=True)
    file.clear()
    file.close()
    assert jfiles.open(path).keys() == []


@pytest.mark.parametrize('path', FILES, ids=name)
def test_commands(path, capfdbinary):
    keys = [key for key, _, _, _ in expected(path)]

    assert cli.main(['jfiles', 'keys', str(path)]) == 0
    assert capfdbinary.readouterr().out.split(b'\n')[:-1] == keys

    assert cli.main(['jfiles', 'stat', str(path)]) == 0
    out = capfdbinary.readouterr().out.decode()
    assert out.startswith('type=%s frame=' % path.parent.name.upper())

    key, length, first, _ = next(expected(path))
    assert cli.main(['jfiles', 'get', str(path), key.decode()]) == 0
    assert capfdbinary.readouterr().out == bytes([first]) * length

    assert cli.main(['jfiles', 'show', str(path), key.decode()]) == 0
    out = capfdbinary.readouterr().out.decode()
    assert out.startswith('%s  (%d bytes)\n  1: ' % (key.decode(), length))

    assert cli.main(['jfiles', 'dump', str(path)]) == 0
    assert len(capfdbinary.readouterr().out.splitlines()) == len(keys)


def test_show_tree(tmp_path, capsys):
    from jfiles import j4

    path = str(tmp_path / 'FILE')
    j4.create(path, 3)
    file = j4.open(path, writable=True)
    file.write(b'MULTI', b'name\xfea\xfdb1\xfcb2\xfelast')
    file.close()
    assert cli.main(['jfiles', 'show', path]) == 0
    assert capsys.readouterr().out == (
        'MULTI  (17 bytes)\n'
        '  1: name\n'
        '  2:\n'
        '    2.1: a\n'
        '    2.2:\n'
        '      2.2.1: b1\n'
        '      2.2.2: b2\n'
        '  3: last\n'
    )


def test_errors(tmp_path, capsys):
    other = tmp_path / 'other'
    other.write_bytes(b'not a jBASE file')
    assert jfiles.kind(other) is None
    assert cli.main(['jfiles', 'show', str(other)]) == 1
    assert 'is not a jBASE hashed file' in capsys.readouterr().err
    assert cli.main(['jfiles', 'keys', str(tmp_path / 'missing')]) == 1
    assert cli.main(['jfiles']) == 2
    assert cli.main(['jfiles', 'get', str(FILES[0])]) == 2
    assert cli.main(['jfiles', 'get', str(FILES[0]), 'no such key']) == 1
