"""Record every outermost compiler call of a process as a job.

install() patches jbcc.compiler as soon as it is imported. It wraps main,
compile_program and compile_unit, and while one of them runs it records the
files the compiler reads (Path.read_text) and probes (Path.is_file), the
answers of the source_filter and include_resolver callbacks, the messages
of the next_warning and api_call callbacks, and the outputs. A call made
inside another (compile_unit from compile_program, compile_program from
main) belongs to the outer job.

Recording never changes what the compiler does: a wrapper calls the
original with the same arguments and returns or raises what it did.
"""

import importlib.abc
import importlib.util
import io
import os
import sys
from pathlib import Path

from jobs import (
    FORMAT,
    Store,
    error,
    pack,
    plain,
    put_program,
    token,
    unit_summary,
)

STORE = None
COMPILER = None
JOB = None
DEPTH = 0
PACKAGE = None
STDERR = []
PACKED = {}
STDERR_SAVED = []

original_read_text = Path.read_text
original_is_file = Path.is_file


def file_key(path):
    """A path as the compiler named it, except that the files jbcc ships
    (jbc.c, jbc.h, include/JBC.h) are named relative to the package, so
    another implementation can serve its own copies."""
    text = str(path)
    absolute = os.path.abspath(text)
    if PACKAGE and absolute.startswith(PACKAGE + os.sep):
        return 'pkg:' + absolute[len(PACKAGE) + 1 :]
    return text


def read_text(self, *args, **kwargs):
    if JOB is not None:
        key = file_key(self)
        if key not in JOB['files'] and not key.startswith('pkg:'):
            try:
                JOB['files'][key] = {'blob': STORE.put(self.read_bytes())}
            except OSError as exception:
                JOB['files'][key] = {
                    'oserror': [
                        exception.errno,
                        exception.strerror or os.strerror(exception.errno),
                    ]
                }
    return original_read_text(self, *args, **kwargs)


def is_file(self):
    result = original_is_file(self)
    if JOB is not None:
        JOB['probes'][file_key(self)] = result
    return result


class Tee(io.TextIOBase):
    def __init__(self, stream, sink):
        self.stream = stream
        self.sink = sink

    def write(self, text):
        self.sink.append(text)
        return self.stream.write(text)

    def flush(self):
        self.stream.flush()

    def __getattr__(self, name):
        return getattr(self.stream, name)


def begin(kind, inputs):
    global JOB, DEPTH
    DEPTH += 1
    if DEPTH > 1:
        return False
    JOB = {
        'format': FORMAT,
        'kind': kind,
        'inputs': inputs,
        'cwd': os.getcwd(),
        'files': {},
        'probes': {},
        'filters': {},
        'resolves': {},
        'next_warnings': [],
        'api_calls': [],
    }
    STDERR.clear()
    STDERR_SAVED.append(sys.stderr)
    sys.stderr = Tee(sys.stderr, STDERR)
    return True


def end(outer, outputs):
    global JOB, DEPTH
    DEPTH -= 1
    if not outer:
        return
    sys.stderr = STDERR_SAVED.pop()
    job, JOB = JOB, None
    job['outputs'] = outputs
    job['outputs'].setdefault('stderr', ''.join(STDERR))
    STORE.add_job(job)


def wrap_callbacks(kwargs):
    """Replace the callbacks in kwargs by recording wrappers; return the
    JSON description of the arguments."""
    described = {}
    for name, value in kwargs.items():
        if name == 'source_filter' and value is not None:
            kwargs[name] = recording_filter(value)
            described[name] = 'recorded'
        elif name == 'include_resolver' and value is not None:
            kwargs[name] = recording_resolver(value)
            described[name] = 'recorded'
        elif name == 'next_warning' and value is not None:
            kwargs[name] = recording_next_warning(value)
            described[name] = 'recorded'
        elif name == 'api_call' and value is not None:
            kwargs[name] = recording_api_call(value)
            described[name] = 'recorded'
        elif name == 'builtin_used':
            described[name] = plain(value) if value is not None else None
        elif isinstance(value, (dict, list, tuple)) and len(value) > 64:
            # The same large object (R19's component catalogue) comes with
            # every unit of a worker: describe it once.
            cached = PACKED.get(id(value))
            if cached is None or cached[0] is not value:
                cached = (value, pack(STORE, plain(value)))
                PACKED[id(value)] = cached
            described[name] = cached[1]
        else:
            described[name] = pack(STORE, plain(value))
    return described


def recording_filter(function):
    def source_filter(path, source):
        result = function(path, source)
        if JOB is not None:
            JOB['filters'][file_key(path)] = {
                'input': STORE.put(source),
                'output': STORE.put(result),
            }
        return result

    return source_filter


def recording_resolver(function):
    def include_resolver(source, name, directories, opening):
        key = '\0'.join(
            [file_key(source), name, str(opening.line), str(opening.column)]
        )
        try:
            result = function(source, name, directories, opening)
        except Exception as exception:
            if JOB is not None:
                JOB['resolves'][key] = {'raise': error(exception)}
            raise
        if JOB is not None:
            JOB['resolves'][key] = None if result is None else str(result)
        return result

    return include_resolver


def recording_next_warning(function):
    def next_warning(message):
        if JOB is not None:
            JOB['next_warnings'].append(message)
        return function(message)

    return next_warning


def recording_api_call(function):
    def api_call(target, arity, kind, form):
        if JOB is not None:
            JOB['api_calls'].append([token(target), arity, kind, plain(form)])
        return function(target, arity, kind, form)

    return api_call


def patch(compiler):
    global COMPILER, PACKAGE
    COMPILER = compiler
    PACKAGE = os.path.dirname(os.path.abspath(compiler.__file__))
    original_main = compiler.main
    original_program = compiler.compile_program
    original_unit = compiler.compile_unit

    def main(argv=None):
        argv = sys.argv[1:] if argv is None else list(argv)
        outer = begin(
            'main',
            {'argv': list(argv), 'prog': os.path.basename(sys.argv[0])},
        )
        if not outer:
            return original_main(argv)
        stdout = []
        saved = sys.stdout
        sys.stdout = Tee(sys.stdout, stdout)
        outputs = {}
        try:
            status = original_main(argv)
            outputs['status'] = status
            return status
        except SystemExit as exit:
            outputs['exit'] = plain(exit.code)
            raise
        except BaseException as exception:
            outputs.update(error(exception))
            raise
        finally:
            sys.stdout = saved
            outputs['stdout'] = ''.join(stdout)
            outputs['program'] = JOB.pop('program', None)
            end(outer, outputs)

    def compile_program(paths, directories, *args, **kwargs):
        if DEPTH > 0:
            inner = DEPTH == 1 and JOB is not None and JOB['kind'] == 'main'
            try:
                result = original_program(paths, directories, *args, **kwargs)
            except BaseException as exception:
                if inner:
                    JOB['program'] = error(exception)
                raise
            if inner:
                source, libraries = result
                JOB['program'] = {
                    'source': put_program(STORE, source),
                    'libraries': list(libraries),
                }
            return result
        described = wrap_callbacks(kwargs)
        outer = begin(
            'compile_program',
            {
                'paths': [str(p) for p in paths],
                'directories': [str(d) for d in directories],
                'args': plain(list(args)),
                'kwargs': described,
            },
        )
        try:
            source, libraries = original_program(
                paths, directories, *args, **kwargs
            )
        except BaseException as exception:
            end(outer, error(exception))
            raise
        end(
            outer,
            {
                'source': put_program(STORE, source),
                'libraries': list(libraries),
            },
        )
        return source, libraries

    def compile_unit(path, directories, *args, **kwargs):
        if DEPTH > 0:
            return original_unit(path, directories, *args, **kwargs)
        builtin_used = kwargs.get('builtin_used')
        package_directives = kwargs.get('package_directives')
        described = wrap_callbacks(kwargs)
        outer = begin(
            'compile_unit',
            {
                'path': str(path),
                'directories': [str(d) for d in directories],
                'args': plain(list(args)),
                'kwargs': described,
            },
        )
        try:
            unit = original_unit(path, directories, *args, **kwargs)
        except BaseException as exception:
            outputs = error(exception)
            outputs['builtin_used'] = plain(builtin_used)
            outputs['package_directives_out'] = plain(package_directives)
            end(outer, outputs)
            raise
        try:
            outputs = {'unit': unit_summary(compiler, unit, STORE)}
        except BaseException as exception:
            outputs = {'summary_error': error(exception)}
        outputs['builtin_used'] = plain(builtin_used)
        outputs['package_directives_out'] = plain(package_directives)
        end(outer, outputs)
        return unit

    compiler.main = main
    compiler.compile_program = compile_program
    compiler.compile_unit = compile_unit


class Finder(importlib.abc.MetaPathFinder):
    """Patch jbcc.compiler right after it is first imported."""

    def find_spec(self, name, path, target=None):
        if name != 'jbcc.compiler':
            return None
        sys.meta_path.remove(self)
        try:
            spec = importlib.util.find_spec(name)
        finally:
            sys.meta_path.insert(0, self)
        if spec is None:
            return None
        loader = spec.loader

        class Loader(importlib.abc.Loader):
            def create_module(self, spec):
                return loader.create_module(spec)

            def exec_module(self, module):
                loader.exec_module(module)
                patch(module)

        spec.loader = Loader()
        return spec


def install(root):
    global STORE
    STORE = Store(root)
    Path.read_text = read_text
    Path.is_file = is_file
    sys.meta_path.insert(0, Finder())
