"""jbcc's runtime compiled once, for programs that would each compile it.

Generated C is a program's feature macros, the runtime's header
(src/jbcc/jbc.h) and source (src/jbcc/jbc.c), then the program. This
module compiles the runtime once with every feature into an object, and
once more for unit tests (JBC_UTF, whose runtime behaves differently), so
that each program compiles only its own part after a short header: its
feature macros and #include "jbc.h", precompiled when cc is Clang.
tests/precompiled_runtime.py does it for the native tests, tools/run_tuts.py
for the T24 unit tests and tools/check_corpus.py for the corpus check.
"""

import hashlib
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SOURCE_DIRECTORY = ROOT / "src/jbcc"
HEADER = "jbcc-runtime.h"
OBJECT = "jbcc-runtime.o"
PCH = "jbcc-runtime.h.pch"
# The features that only add to the runtime: an object with all of them
# serves every program. JBC_UTF changes what the runtime does, so unit
# tests have an object of their own.
FEATURES = (
    "CALLONEXIT",
    "MATH",
    "EXECUTE",
    "PUTENV",
    "REGEXP",
    "XML",
    "CACHE",
    "HOST_INFO",
    "CHDIR",
    "HUSH",
    "TIMESTAMP",
    "SLEEP",
    "SEQUENTIAL",
    "SAVED_LISTS",
    "HASHED_FILES",
    "REPORT",
    "TERMINAL",
    "SESSION",
    "USERSTATS",
    "COMMON_SIZES",
)
UTF = b"#define JBC_UTF 1"


def _compiler():
    sys.path.insert(0, str(ROOT / "src"))
    from jbcc import compiler

    return compiler


_clang = None


def clang_available():
    global _clang
    if _clang is None:
        version = subprocess.check_output(["cc", "--version"])
        _clang = b"clang" in version.lower()
    return _clang


def runtime_text():
    """The runtime as generated C holds it (compiler.read_runtime)."""
    return _compiler().read_runtime().encode("utf-8")


def thin_program(program, hooks=()):
    """The program after the runtime, including HEADER. The hooks, program
    functions that routines compiled apart call (compiler.SEPARATE_HOOKS),
    lose their static."""
    if hooks:
        names = b"|".join(re.escape(name.encode()) for name in sorted(hooks))
        program = re.sub(
            rb"^static ([^\n;{]*\b(?:" + names + rb")\()",
            rb"\1",
            program,
            flags=re.MULTILINE,
        )
    return b'#include "' + HEADER.encode() + b'"\n' + program


def include_flags(directory):
    """cc flags that find HEADER in directory, through its precompiled form
    when there is one and cc is Clang, and jbc.h. The directory may hold a
    form Clang wrote for a cc that is now GCC, which can't read it."""
    directory = Path(directory)
    flags = ["-I", str(directory), "-I", str(SOURCE_DIRECTORY)]
    if usable_pch(directory):
        flags += ["-include-pch", str(directory / PCH)]
    return flags


def usable_pch(directory):
    return (Path(directory) / PCH).exists() and clang_available()


def precompile(directory, flags):
    """Precompile HEADER where it stays, as the precompiled file records
    its path; this saves parsing it, and the system headers it includes,
    in every program (include_flags). Several processes may run it."""
    directory = Path(directory)
    if (directory / PCH).exists() or (directory / "no-pch").exists():
        return
    if not clang_available():
        (directory / "no-pch").write_text("")
        return
    temporary = directory / f"{PCH}.{os.getpid()}.tmp"
    built = subprocess.run(
        [
            "cc",
            *flags,
            "-I",
            str(SOURCE_DIRECTORY),
            "-x",
            "c-header",
            str(directory / HEADER),
            "-o",
            str(temporary),
        ],
        capture_output=True,
    )
    if built.returncode:
        temporary.unlink(missing_ok=True)
        (directory / "no-pch").write_text("")
    else:
        os.replace(temporary, directory / PCH)


def _publish(work, target):
    """Rename the directory work to target, unless another process did."""
    try:
        os.rename(work, target)
    except OSError:
        shutil.rmtree(work, ignore_errors=True)


class RuntimeObjects:
    """The runtime objects and each feature set's header, built once in a
    directory that several processes may share."""

    def __init__(self, directory, flags):
        self.directory = Path(directory)
        self.flags = list(flags)
        self.runtime = runtime_text()
        digest = hashlib.blake2b(
            self.runtime + repr(self.flags).encode(), digest_size=12
        )
        digest.update(Path(__file__).read_bytes())
        self.digest = digest.hexdigest()
        self.root = self.directory / self.digest
        self.built = {}

    def split(self, source):
        """(features, program), or None when source lacks the runtime."""
        features, found, program = source.partition(self.runtime)
        return (features, program) if found else None

    def object(self, utf):
        """The runtime object, with every feature and JBC_UTF or not."""
        name = "runtime-utf.o" if utf else "runtime.o"
        target = self.root / name
        if target.exists():
            return target
        self.root.mkdir(parents=True, exist_ok=True)
        defines = [f"-DJBC_{feature}=1" for feature in FEATURES]
        if utf:
            defines.append("-DJBC_UTF=1")
        temporary = self.root / f"{name}.{os.getpid()}.tmp"
        subprocess.run(
            [
                "cc",
                *self.flags,
                *defines,
                "-I",
                str(SOURCE_DIRECTORY),
                "-c",
                str(SOURCE_DIRECTORY / "jbc.c"),
                "-o",
                str(temporary),
            ],
            check=True,
        )
        os.replace(temporary, target)
        return target

    def for_features(self, features):
        """(directory, hooks) of these feature macros' HEADER and the
        runtime object (OBJECT) beside it; hooks is empty, as the program
        defines the runtime's hooks without static."""
        if features in self.built:
            return self.built[features]
        name = hashlib.blake2b(features, digest_size=8).hexdigest()
        target = self.root / name
        if not (target / OBJECT).exists():
            runtime = self.object(UTF in features)
            work = Path(tempfile.mkdtemp(prefix="build-", dir=self.root))
            # The runtime's digest makes the header, which objects compiled
            # against it are kept by (run_tuts.routine_objects), change with
            # the runtime.
            (work / HEADER).write_bytes(
                b"/* jbcc runtime "
                + self.digest.encode()
                + b" */\n#ifndef JBCC_RUNTIME_H\n#define JBCC_RUNTIME_H\n"
                + features
                + b'\n#include "jbc.h"\n#endif\n'
            )
            os.symlink(os.path.relpath(runtime, work), work / OBJECT)
            _publish(work, target)
        precompile(target, self.flags)
        self.built[features] = (target, set())
        return self.built[features]
