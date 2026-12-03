"""jbcc's J4, JR, J3, JP and UD files against the TAFC PB201214 runtime.

For every scenario in tests/hashed, TAFC and jbcc apply the same operations
to files that TAFC's CREATE-FILE made: each alone, and in turn on one file.
The files must come out the same bytes, and each runtime must list the
other's file as the scenario's recorded listing. Then both run the
CREATE-FILE, CLEAR-FILE and DELETE-FILE commands of
tests/hashed/create.commands, and tests/hashed/ud.b on a UD file: they
must print the same and leave the same files. Last come the locks: a
TAFC process and a jbcc process meet on one file, one holding a lock and
the other asking for it, and two of each work on one file at the same
time; and the statuses of damaged files, the STATUS statement and a file
deleted under an open descriptor (container.sh).

Runs on Linux with Docker and the tafc-106034 image, so on hpz
(../cloud-audit/hpz/jbcc.md): the jbcc program is linked statically and
runs inside the TAFC container.
Usage: crosscheck.py [--chunks N] [--record] [NAME ...]
"""

import argparse
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
HERE = Path(__file__).resolve().parent
HASHED = ROOT / 'tests/hashed'
IMAGE = 'tafc-106034:latest'


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument(
        '--chunks',
        type=int,
        default=6,
        help='processes that apply a scenario, in turn (default 6)',
    )
    parser.add_argument(
        '--record',
        action='store_true',
        help="save TAFC's output and file lists in tests/hashed",
    )
    parser.add_argument('names', nargs='*', help='scenarios, all by default')
    args = parser.parse_args()
    if sys.platform != 'linux':
        sys.exit('Run this on Linux: the jbcc program runs in the container.')
    with tempfile.TemporaryDirectory(prefix='jbcc-tafc-files-') as directory:
        work = Path(directory)
        os.chmod(work, 0o755)
        for program in (
            'ops',
            'create',
            'ud',
            'hold',
            'locked',
            'wait',
            'busy',
            'failures',
            'status',
            'deleted',
        ):
            subprocess.run(
                [
                    ROOT / 'jbcc',
                    '--exe',
                    '-o',
                    work / ('jbcc-' + program),
                    HASHED / (program + '.b'),
                ],
                env=dict(os.environ, CC_FLAGS='-static'),
                check=True,
            )
            shutil.copy(HASHED / (program + '.b'), work)
        shutil.copy(HASHED / 'create.commands', work)
        for expected in HASHED.glob('locked.*.stdout'):
            shutil.copy(expected, work)
        for name in ('container.sh', 'faketime.c'):
            shutil.copy(HERE / name, work / name)
        (work / 'out').mkdir()
        os.chmod(work / 'out', 0o777)
        count = 0
        for kind in ('j4', 'jr', 'j3', 'jp'):
            target = work / 'in' / kind.upper()
            target.mkdir(parents=True)
            for scenario in sorted((HASHED / kind).glob('*.ops')):
                if args.names and scenario.stem not in args.names:
                    continue
                count += 1
                shutil.copy(scenario, target)
                shutil.copy(scenario.with_suffix('.list'), target)
                lines = scenario.read_text().splitlines(keepends=True)[1:]
                size = max(1, -(-len(lines) // args.chunks))
                chunks = target / (scenario.stem + '.chunks')
                chunks.mkdir()
                for number in range(0, max(len(lines), 1), size):
                    part = chunks / ('%06d.ops' % number)
                    part.write_text(''.join(lines[number : number + size]))
        run = subprocess.run(
            [
                'docker',
                'run',
                '--rm',
                '-v',
                '%s:/jf' % work,
                IMAGE,
                '/jf/container.sh',
            ]
        )
        for program in ('create', 'ud'):
            for kind in ('stdout', 'files'):
                recorded = work / 'out' / ('%s.tafc.%s' % (program, kind))
                if args.record and recorded.exists():
                    shutil.copy(recorded, HASHED / recorded.name)
                recorded.unlink(missing_ok=True)
        if run.returncode and list((work / 'out').iterdir()):
            kept = Path(tempfile.mkdtemp(prefix='jbcc-tafc-files-failed-'))
            shutil.copytree(work / 'out', kept, dirs_exist_ok=True)
            print('The files that differ are in %s' % kept, file=sys.stderr)
        return run.returncode


if __name__ == '__main__':
    sys.exit(main())
