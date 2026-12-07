"""The job format shared by the recorder and the replayer.

A job is one outermost call into the compiler: the jbcc command line
(main), compile_program or compile_unit. It holds the call's inputs, every
file the compiler read or probed, the answers of the callbacks it was given
(source_filter, include_resolver) and the call's outputs. File contents and
long texts live in a content-addressed blob store beside the jobs, so the
include files that thousands of corpus units share are kept once.

Store layout:

    <store>/blobs/<sha256>          raw bytes
    <store>/jobs/<sha256>.json      one job; the name hashes its contents
    <store>/meta.json               the reference commit and how it was made
"""

import hashlib
import json
import os
import shutil
import tempfile
from pathlib import Path

FORMAT = 1
MIN_FREE_BYTES = 50 << 30
# An argument whose JSON is longer than this is kept as a blob, so a value
# every job shares (R19's component catalogue, 30 MB) is stored once.
INLINE_LIMIT = 16 << 10


def pack(store, value):
    """value as JSON, or {'blob_json': name} when it is long."""
    text = json.dumps(value, sort_keys=True, ensure_ascii=False)
    if len(text) <= INLINE_LIMIT:
        return value
    return {'blob_json': store.put(text)}


def unpack(store, value):
    if isinstance(value, dict) and set(value) == {'blob_json'}:
        return json.loads(store.text(value['blob_json']))
    return value


class Store:
    def __init__(self, root):
        self.root = Path(root)
        self.blobs = self.root / 'blobs'
        self.jobs = self.root / 'jobs'
        self.blobs.mkdir(parents=True, exist_ok=True)
        self.jobs.mkdir(parents=True, exist_ok=True)
        self.added = 0

    def put(self, data):
        if isinstance(data, str):
            data = data.encode('utf-8', errors='surrogateescape')
        name = hashlib.sha256(data).hexdigest()
        path = self.blobs / name
        if not path.exists():
            atomic_write(path, data)
        return name

    def get(self, name):
        return (self.blobs / name).read_bytes()

    def text(self, name):
        return self.get(name).decode('utf-8', errors='surrogateescape')

    def check_space(self):
        """Stop recording before it fills the disk: a store is meant to stay
        in the low gigabytes (README.md)."""
        free = shutil.disk_usage(self.root).free
        if free < MIN_FREE_BYTES:
            raise SystemExit(
                f'jbcc recorder: only {free >> 30} GB free on the disk of '
                f'{self.root}; stopping (needs {MIN_FREE_BYTES >> 30} GB)'
            )
        # All the stores beside this one (.cache/port/*) share a budget.
        limit = int(os.environ.get('JBCC_RECORD_LIMIT_GB', '10')) << 30
        used = directory_size(self.root.parent)
        if used > limit:
            raise SystemExit(
                f'jbcc recorder: the stores in {self.root.parent} use '
                f'{used / (1 << 30):.1f} GB, over the {limit >> 30} GB limit '
                '(JBCC_RECORD_LIMIT_GB); stopping'
            )

    def add_job(self, job):
        data = json.dumps(job, sort_keys=True, ensure_ascii=False).encode(
            'utf-8', errors='surrogateescape'
        )
        name = hashlib.sha256(data).hexdigest()
        path = self.jobs / f'{name}.json'
        if not path.exists():
            self.added += 1
            if self.added % 500 == 1:
                self.check_space()
            atomic_write(path, data)
        return name

    def each_job(self):
        for path in sorted(self.jobs.glob('*.json')):
            yield path.stem, json.loads(path.read_bytes())


def directory_size(root):
    total = 0
    for directory, _, files in os.walk(root):
        for name in files:
            try:
                total += os.lstat(os.path.join(directory, name)).st_size
            except OSError:
                pass
    return total


def atomic_write(path, data):
    descriptor, temporary = tempfile.mkstemp(dir=path.parent, prefix='.tmp-')
    try:
        with os.fdopen(descriptor, 'wb') as output:
            output.write(data)
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


RUNTIME_MARK = '\0jbcc-runtime\0'
RUNTIME = None


def put_program(store, source):
    """Store a program's C with the runtime (read_runtime(), the same in
    every program that embeds it) replaced by a mark, which keeps a test
    store small; the comparison stays exact because both compilers ship
    the same jbc.c and jbc.h."""
    global RUNTIME
    if RUNTIME is None:
        import jbcc.compiler

        RUNTIME = jbcc.compiler.read_runtime()
    return store.put(source.replace(RUNTIME, RUNTIME_MARK))


def token(value):
    """A Token as [word, kind, line, column, path], or None."""
    if value is None:
        return None
    word, kind, line, column, path = value
    return [word, kind, line, column, str(path)]


def plain(value):
    """value as JSON: tuples become lists, paths strings, tokens lists."""
    if value is None or isinstance(value, (bool, int, float, str)):
        return value
    if isinstance(value, Path):
        return str(value)
    if type(value).__name__ == 'Token':
        return {'token': token(value)}
    if isinstance(value, dict):
        return {str(k): plain(v) for k, v in value.items()}
    if isinstance(value, (set, frozenset)):
        return sorted((plain(v) for v in value), key=repr)
    if isinstance(value, (list, tuple)):
        return [plain(v) for v in value]
    return {'repr': repr(value), 'type': type(value).__name__}


def error(exception):
    return {'error': type(exception).__name__, 'message': str(exception)}


def unit_summary(compiler, unit, store):
    """What a compiled unit gives its caller, the way tools/check_corpus.py
    puts a unit's C together: its rendering, signatures, calls, features
    and warnings."""
    render = unit.render()
    calls = []
    for target, kinds, is_function in unit.calls:
        symbol = unit.call_symbol(target.word, kinds)
        calls.append(
            {
                'target': token(target),
                'kinds': plain(kinds),
                'is_function': is_function,
                'symbol': symbol,
                'prototype': compiler.routine_signature(
                    symbol, kinds, is_function
                ),
            }
        )
    return {
        'render': store.put(render),
        'render_again_same': unit.render() == render,
        'routine': token(unit.routine),
        'is_function': plain(getattr(unit, 'is_function', None)),
        'signature': unit.signature() if unit.routine else None,
        'package': plain(getattr(unit, 'package', None)),
        'package_directives': [token(t) for t in unit.package_directives],
        'warnings': list(unit.warnings),
        'calls': calls,
        'features': compiler.runtime_features([unit]),
        'indirect_calls': compiler.render_indirect_calls([unit]),
        'utf_targets': compiler.render_utf_targets([unit]),
        'exit_callbacks': compiler.render_exit_callbacks([unit]),
        'subroutine_exists': compiler.render_subroutine_exists([unit]),
        'empty_arguments': compiler.render_empty_arguments(
            [unit], own_signatures(unit)
        ),
    }


def own_signatures(unit):
    """The signatures a unit's own calls imply, an omitted argument taken
    as a scalar: what render_empty_arguments needs for a unit on its own.
    A linked program uses the called routines' real signatures instead.
    The first call of a symbol decides."""
    signatures = {}
    for target, kinds, _ in unit.calls:
        symbol = unit.call_symbol(target.word, kinds)
        signatures.setdefault(symbol, [bool(kind) for kind in kinds])
    return signatures
