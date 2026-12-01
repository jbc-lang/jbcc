"""The runtime compiled once for the native tests (tools/runtime_object.py):
each test compiles only its program, after the header of its feature
macros, and links the runtime object."""

import sys

from compiler_support import C_FLAGS, ROOT

sys.path.insert(0, str(ROOT / 'tools'))
import runtime_object  # noqa: E402


def prepare_runtime(directory):
    """Build the runtime objects once, before the workers start."""
    objects = runtime_object.RuntimeObjects(directory, C_FLAGS)
    objects.object(utf=False)
    objects.object(utf=True)
    return True


class PrecompiledRuntime:
    def __init__(self, directory):
        self.objects = runtime_object.RuntimeObjects(directory, C_FLAGS)

    def compiler_inputs(self, standalone):
        parts = self.objects.split(standalone.read_bytes())
        if parts is None:
            return [standalone]
        directory, hooks = self.objects.for_features(parts[0])
        thin = standalone.with_name('program.c')
        thin.write_bytes(runtime_object.thin_program(parts[1], hooks))
        return [
            *runtime_object.include_flags(directory),
            thin,
            directory / runtime_object.OBJECT,
        ]
