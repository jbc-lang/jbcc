"""Prepare a reusable object for native tests that use the default runtime
(tools/runtime_object.py)."""

import sys

from compiler_support import C_FLAGS, ROOT

sys.path.insert(0, str(ROOT / 'tools'))
import runtime_object  # noqa: E402


def prepare_runtime(directory):
    """Return False when cc has no Clang AST support."""
    if not runtime_object.clang_available():
        return False
    runtime_object.prepare(
        directory,
        runtime_object.RUNTIME_SOURCE.read_bytes(),
        C_FLAGS,
        runtime_object.compiler_names(),
    )
    return True


class PrecompiledRuntime:
    def __init__(self, directory):
        self.objects = runtime_object.RuntimeObjects(directory, C_FLAGS)
        self.directory = self.objects.directory
        self.hooks = set(
            filter(None, (self.directory / 'hooks').read_text().splitlines())
        )

    def compiler_inputs(self, standalone):
        parts = self.objects.split(standalone.read_bytes())
        if parts is None or parts[0].strip():
            return [standalone]
        thin = standalone.with_name('program.c')
        thin.write_bytes(runtime_object.thin_program(parts[1], self.hooks))
        return [
            '-I',
            self.directory,
            thin,
            self.directory / runtime_object.OBJECT,
        ]
