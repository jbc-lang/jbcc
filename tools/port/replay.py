"""Replay recorded jobs through the Python compiler and compare outputs.

    python3 tools/port/replay.py STORE [-j JOBS] [--kind KIND] [--show N]

Each job runs against its recorded files only: a read or probe of a path
the job did not record, or a callback query it did not record, is a
"miss", which means the recording is incomplete. A job passes when its
replayed outputs equal the recorded ones (see comparable()).

This proves that a store is a complete description of the calls it holds;
tools/port/replay.ts runs the same jobs through the TypeScript compiler.

    python3 tools/port/replay.py STORE --fill [-j JOBS]

fills in the summary of each compile_unit job whose recorded summary
failed. The first recordings rendered a unit's empty arguments without
signatures, which raised KeyError for every unit that omits an argument,
so those jobs kept no C. --fill replays them, renders with the unit's own
signatures (jobs.own_signatures) and writes the summary into the job. It
writes no blobs: the replay compares the rendering's hash.
"""

import argparse
import hashlib
import io
import json
import os
import subprocess
import sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(ROOT / 'src'))

from jobs import Store, error, plain, put_program, token, unit_summary, unpack  # noqa: E402

import jbcc.compiler as compiler  # noqa: E402

PACKAGE = os.path.dirname(os.path.abspath(compiler.__file__))
original_read_text = Path.read_text
original_is_file = Path.is_file

STORE = None
JOB = None


class Miss(Exception):
    """The replay needed something the job did not record."""


def file_key(path):
    text = str(path)
    absolute = os.path.abspath(text)
    if absolute.startswith(PACKAGE + os.sep):
        return 'pkg:' + absolute[len(PACKAGE) + 1 :]
    return text


def read_text(self, encoding=None, errors=None):
    key = file_key(self)
    if key.startswith('pkg:'):
        return original_read_text(self, encoding=encoding, errors=errors)
    entry = JOB['files'].get(key)
    if entry is None:
        raise Miss(f'read {key}')
    if 'oserror' in entry:
        number, message = entry['oserror']
        raise OSError(number, message, str(self))
    # The same decoding as Path.read_text: a text stream with universal
    # newlines, which decodes in chunks.
    stream = io.TextIOWrapper(
        io.BytesIO(STORE.get(entry['blob'])), encoding=encoding, errors=errors
    )
    return stream.read()


def is_file(self):
    key = file_key(self)
    if key.startswith('pkg:'):
        return original_is_file(self)
    if key not in JOB['probes']:
        raise Miss(f'probe {key}')
    return JOB['probes'][key]


UNPACKED = {}


def unpacked(value):
    """jobs.unpack, parsed once per worker: R19's 30 MB component
    catalogue comes with every job."""
    if isinstance(value, dict) and set(value) == {'blob_json'}:
        name = value['blob_json']
        if name not in UNPACKED:
            UNPACKED[name] = unpack(STORE, value)
        return UNPACKED[name]
    return value


MEMBERS = {}


def callbacks(described, collected):
    kwargs = {name: unpacked(value) for name, value in described.items()}
    if kwargs.get('source_filter') == 'recorded':

        def source_filter(path, source):
            entry = JOB['filters'].get(file_key(path))
            if entry is None:
                raise Miss(f'filter {path}')
            if STORE.text(entry['input']) != source:
                collected['filter_input_differs'].append(file_key(path))
            return STORE.text(entry['output'])

        kwargs['source_filter'] = source_filter
    if kwargs.get('include_resolver') == 'recorded':

        def include_resolver(source, name, directories, opening):
            key = '\0'.join(
                [file_key(source), name, str(opening.line), str(opening.column)]
            )
            if key not in JOB['resolves']:
                raise Miss(f'resolve {key!r}')
            found = JOB['resolves'][key]
            if isinstance(found, dict):
                raised = found['raise']
                kind = getattr(compiler, raised['error'], None)
                if not (isinstance(kind, type) and issubclass(kind, Exception)):
                    raise Miss(f"resolver raised {raised['error']}")
                raise kind(raised['message'])
            return None if found is None else Path(found)

        kwargs['include_resolver'] = include_resolver
    if kwargs.get('next_warning') == 'recorded':
        kwargs['next_warning'] = collected['next_warnings'].append
    if kwargs.get('api_call') == 'recorded':

        def api_call(target, arity, kind, form):
            collected['api_calls'].append(
                [token(target), arity, kind, plain(form)]
            )

        kwargs['api_call'] = api_call
    return kwargs


class Discard:
    """A NamedTemporaryFile stand-in that keeps what main writes."""

    def __init__(self, sink):
        self.name = '<replay-output>'
        self.sink = sink

    def write(self, text):
        self.sink.append(text)

    def close(self):
        pass

    def __enter__(self):
        return self

    def __exit__(self, *exception):
        return False


class OsProxy:
    def __init__(self):
        self.path = PathProxy()

    def replace(self, source, destination):
        pass

    def unlink(self, path):
        pass

    def __getattr__(self, name):
        return getattr(os, name)


class PathProxy:
    def exists(self, path):
        return False if path == '<replay-output>' else os.path.exists(path)

    def __getattr__(self, name):
        return getattr(os.path, name)


class TempfileProxy:
    def __init__(self, sink):
        self.sink = sink

    def NamedTemporaryFile(self, **kwargs):
        return Discard(self.sink)

    def __getattr__(self, name):
        import tempfile

        return getattr(tempfile, name)


def replay_main(job, collected):
    argv = job['inputs']['argv']
    written = []
    built = {}
    saved = compiler.tempfile, compiler.os, compiler.build_executable
    saved_driver = compiler.run_driver_command

    def build_executable(source, output, libraries, *, verbose):
        built['program'] = (source, libraries)

    def run_driver_command(command, *, verbose):
        return subprocess.CompletedProcess(command, 0)

    original_program = compiler.compile_program

    def compile_program(*args, **kwargs):
        try:
            source, libraries = original_program(*args, **kwargs)
        except BaseException as exception:
            collected['program'] = error(exception)
            raise
        collected['program'] = {
            'source': put_program(STORE, source),
            'libraries': list(libraries),
        }
        return source, libraries

    compiler.tempfile = TempfileProxy(written)
    compiler.os = OsProxy()
    compiler.build_executable = build_executable
    compiler.run_driver_command = run_driver_command
    compiler.compile_program = compile_program
    stdout = io.StringIO()
    saved_streams = sys.stdout, sys.argv
    sys.stdout = stdout
    sys.argv = [job['inputs'].get('prog', 'jbcc')]
    outputs = {}
    try:
        outputs['status'] = compiler.main(argv)
    except SystemExit as exit:
        outputs['exit'] = plain(exit.code)
    finally:
        sys.stdout, sys.argv = saved_streams
        compiler.tempfile, compiler.os, compiler.build_executable = saved
        compiler.run_driver_command = saved_driver
        compiler.compile_program = original_program
    outputs['stdout'] = stdout.getvalue()
    outputs['program'] = collected.pop('program', None)
    return outputs


def replay_program(job, collected):
    inputs = job['inputs']
    kwargs = callbacks(inputs['kwargs'], collected)
    try:
        source, libraries = compiler.compile_program(
            [Path(p) for p in inputs['paths']],
            [Path(d) for d in inputs['directories']],
            *inputs['args'],
            **kwargs,
        )
    except (Miss, AssertionError):
        raise
    except Exception as exception:
        return error(exception)
    return {'source': put_program(STORE, source), 'libraries': list(libraries)}


def replay_unit(job, collected):
    inputs = job['inputs']
    kwargs = callbacks(inputs['kwargs'], collected)
    if 'builtin_used' in kwargs and kwargs['builtin_used'] is not None:
        kwargs['builtin_used'] = set(kwargs['builtin_used'])
    package_directives = kwargs.get('package_directives')
    if isinstance(package_directives, list) and package_directives:
        raise Miss('package_directives given with tokens')
    if 'component_members' in kwargs and kwargs['component_members']:
        members = kwargs['component_members']
        if id(members) not in MEMBERS:
            MEMBERS[id(members)] = {
                name: tuple(value) for name, value in members.items()
            }
        kwargs['component_members'] = MEMBERS[id(members)]
    try:
        unit = compiler.compile_unit(
            Path(inputs['path']),
            [Path(d) for d in inputs['directories']],
            *inputs['args'],
            **kwargs,
        )
    except Miss:
        raise
    except Exception as exception:
        outputs = error(exception)
    else:
        try:
            outputs = {'unit': unit_summary(compiler, unit, STORE)}
        except Miss:
            raise
        except Exception as exception:
            outputs = {'summary_error': error(exception)}
    outputs['builtin_used'] = plain(kwargs.get('builtin_used'))
    outputs['package_directives_out'] = plain(package_directives)
    return outputs


def builds(job):
    argv = job['inputs'].get('argv', [])
    split = argv.index('--') if '--' in argv else len(argv)
    return any(a in ('--run', '--exe') for a in argv[:split])


def comparable(job, outputs, collected):
    """The outputs to compare. A job that ran --run or --exe compares its
    translation and the compiler's own stderr, since the build and the
    program's run are not replayed; with -v that stderr names temporary
    files, so it is left out."""
    outputs = dict(outputs)
    if job['kind'] == 'main' and builds(job):
        argv = job['inputs']['argv']
        kept = {'program': outputs.get('program')}
        if not ('-v' in argv or '--verbose' in argv):
            kept['stderr'] = outputs.get('stderr')
        program = outputs.get('program')
        if program is None or 'error' in program:
            kept['status'] = outputs.get('status')
            kept['exit'] = outputs.get('exit')
        outputs = kept
    if job['kind'] in ('compile_unit', 'compile_program'):
        outputs['next_warnings'] = collected['next_warnings']
        outputs['api_calls'] = collected['api_calls']
    return outputs


def run_job(store_root, name):
    global STORE, JOB
    STORE = STORE or Store(store_root)
    JOB = json.loads((STORE.jobs / f'{name}.json').read_bytes())
    collected = {
        'next_warnings': [],
        'api_calls': [],
        'filter_input_differs': [],
    }
    Path.read_text = read_text
    Path.is_file = is_file
    stderr = io.StringIO()
    saved_stderr = sys.stderr
    sys.stderr = stderr
    try:
        if JOB['kind'] == 'main':
            outputs = replay_main(JOB, collected)
        elif JOB['kind'] == 'compile_program':
            outputs = replay_program(JOB, collected)
        else:
            outputs = replay_unit(JOB, collected)
    except Miss as miss:
        return name, 'miss', str(miss)
    finally:
        Path.read_text = original_read_text
        Path.is_file = original_is_file
        sys.stderr = saved_stderr
    outputs.setdefault('stderr', stderr.getvalue())
    recorded = comparable(
        JOB,
        JOB['outputs'],
        {'next_warnings': JOB['next_warnings'], 'api_calls': JOB['api_calls']},
    )
    replayed = comparable(JOB, outputs, collected)
    if collected['filter_input_differs']:
        return (
            name,
            'differs',
            f"filter input {collected['filter_input_differs'][0]}",
        )
    if recorded != replayed:
        return name, 'differs', first_difference(recorded, replayed)
    return name, 'same', ''


def fill_job(store_root, name):
    """Replay a compile_unit job whose summary failed and write the
    summary it gives now into the job."""
    global STORE, JOB
    STORE = STORE or Store(store_root)
    path = STORE.jobs / f'{name}.json'
    JOB = json.loads(path.read_bytes())
    collected = {
        'next_warnings': [],
        'api_calls': [],
        'filter_input_differs': [],
    }
    Path.read_text = read_text
    Path.is_file = is_file
    put = STORE.put
    STORE.put = lambda data: hashlib.sha256(
        data.encode('utf-8', errors='surrogateescape')
        if isinstance(data, str)
        else data
    ).hexdigest()
    saved_stderr = sys.stderr
    sys.stderr = io.StringIO()
    try:
        outputs = replay_unit(JOB, collected)
    except Miss as miss:
        return name, 'miss', str(miss)
    finally:
        Path.read_text = original_read_text
        Path.is_file = original_is_file
        STORE.put = put
        sys.stderr = saved_stderr
    if 'unit' not in outputs:
        return name, 'unfilled', repr(outputs.get('summary_error'))[:300]
    # The replay fills lists the job's inputs hold (package_directives),
    # so the job written back is read afresh.
    job = json.loads(path.read_bytes())
    recorded = dict(job['outputs'])
    del recorded['summary_error']
    for key, value in recorded.items():
        if key in outputs and outputs[key] != value:
            return name, 'differs', f'{key} changed on replay'
    recorded['unit'] = outputs['unit']
    job['outputs'] = recorded
    job['filled'] = True
    temporary = path.with_suffix('.tmp')
    temporary.write_text(json.dumps(job))
    os.replace(temporary, path)
    return name, 'filled', ''


def first_difference(recorded, replayed, prefix=''):
    if isinstance(recorded, dict) and isinstance(replayed, dict):
        for key in sorted(set(recorded) | set(replayed)):
            if recorded.get(key) != replayed.get(key):
                return first_difference(
                    recorded.get(key), replayed.get(key), f'{prefix}.{key}'
                )
    text = f'{prefix}: recorded {recorded!r:.300} replayed {replayed!r:.300}'
    return text


def main():
    parser = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    parser.add_argument('store')
    parser.add_argument('-j', '--jobs', type=int, default=os.cpu_count())
    parser.add_argument('--kind')
    parser.add_argument('--show', type=int, default=10)
    parser.add_argument('--fill', action='store_true')
    args = parser.parse_args()
    store = Store(args.store)
    if args.fill:
        names = [
            name
            for name, job in store.each_job()
            if job['kind'] == 'compile_unit'
            and 'summary_error' in job['outputs']
        ]
        counts = {'filled': 0, 'unfilled': 0, 'differs': 0, 'miss': 0}
        with ProcessPoolExecutor(args.jobs) as pool:
            for name, verdict, detail in pool.map(
                fill_job, [args.store] * len(names), names, chunksize=16
            ):
                counts[verdict] += 1
                if verdict != 'filled' and args.show:
                    args.show -= 1
                    print(f'{verdict}: {name}: {detail}')
        print(json.dumps({'jobs': len(names), **counts}))
        return 0 if counts['filled'] == len(names) else 1
    names = [
        name
        for name, job in store.each_job()
        if args.kind is None or job['kind'] == args.kind
    ]
    counts = {'same': 0, 'differs': 0, 'miss': 0}
    shown = 0
    with ProcessPoolExecutor(args.jobs) as pool:
        for name, verdict, detail in pool.map(
            run_job, [args.store] * len(names), names, chunksize=16
        ):
            counts[verdict] += 1
            if verdict != 'same' and shown < args.show:
                shown += 1
                print(f'{verdict}: {name}: {detail}')
    print(json.dumps({'jobs': len(names), **counts}))
    return 0 if counts['same'] == len(names) else 1


if __name__ == '__main__':
    sys.exit(main())
