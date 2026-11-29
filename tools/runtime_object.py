"""jbcc's runtime compiled once, for programs that would each compile it.

Generated C is the runtime source (src/jbcc/jbc.c), after any feature
macros, then the program. This module compiles the macros and the runtime
into an object, with a header that declares what the program uses, so
that each program compiles only its own part. tests/precompiled_runtime.py
does it for the native tests, tools/run_tuts.py for the T24 unit tests.
Needs Clang, for its JSON syntax tree.
"""

import json
import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RUNTIME_SOURCE = ROOT / "src/jbcc/jbc.c"
HEADER = "jbcc-runtime.h"
OBJECT = "jbcc-runtime.o"
STATIC = b"static "
RUNTIME_MACROS = re.compile(
    rb"^#define (?:jbc_run_exit_callbacks|jbc_terminate|"
    rb"JBC_SCREEN|jbc_print_channel|jbc_output)\b[^\n]*",
    re.MULTILINE,
)


def clang_available():
    return b"clang" in subprocess.check_output(["cc", "--version"]).lower()


def compiler_names():
    """The names the code generator can emit: the runtime's private names
    among them must be exported."""
    source = (ROOT / "src/jbcc/compiler.py").read_bytes()
    return set(re.findall(rb"\b[A-Za-z_]\w*\b", source))


def _token_end(location):
    return location["offset"] + location["tokLen"]


def runtime_interface(source, declarations, names, only_named=False):
    """(header, offsets of the static keywords to drop, hooks): hooks are
    the functions the runtime declares and the program defines, such as
    jbc_utf_call_target."""
    preamble, _ = source.split(b"\nstruct jbc_buffer {", 1)
    header = [preamble]
    exports = set()
    hooks = set()
    defined = {
        declaration.get("name", "").encode()
        for declaration in declarations
        if declaration["kind"] == "FunctionDecl"
        and any(child["kind"] == "CompoundStmt" for child in declaration.get("inner", ()))
    }
    for declaration in declarations:
        location = declaration.get("loc", {})
        if "includedFrom" in location or "offset" not in location:
            continue

        begin = declaration["range"]["begin"]
        end = declaration["range"]["end"]
        if "offset" not in begin or "offset" not in end:
            continue
        start = begin["offset"]
        kind = declaration["kind"]
        name = declaration.get("name", "").encode()
        private = declaration.get("storageClass") == "static"
        if private and name not in names:
            continue
        if kind == "FunctionDecl":
            stop = _token_end(end)
            for child in declaration.get("inner", ()):
                if child["kind"] == "CompoundStmt":
                    stop = child["range"]["begin"]["offset"]
                    break
            signature = source[start:stop].rstrip()
            header.append(signature.removeprefix(STATIC) + b";")
            if private and name not in defined:
                hooks.add(name.decode())
        elif kind == "VarDecl" and name in names:
            c_type = declaration["type"]["qualType"].encode()
            if b"unnamed " in c_type:
                continue  # a variable of an anonymous struct, as utf: never extern
            base, bracket, dimensions = c_type.partition(b"[")
            header.append(b"extern " + base.rstrip() + b" " + name + bracket + dimensions + b";")
        elif kind in ("TypedefDecl", "EnumDecl") or (
            kind == "RecordDecl"
            and name
            and declaration.get("completeDefinition")
            # A struct the runtime alone uses may size an array by a
            # private variable, as input_signals.
            and (name in names or not only_named)
        ):
            header.append(source[start : _token_end(end)] + b";")
        else:
            continue
        if private:
            exports.add(start)
    header.extend(RUNTIME_MACROS.findall(source))
    return b"\n".join(dict.fromkeys(header)) + b"\n", exports, hooks


def prepare(directory, source, flags, names, only_named=False):
    """Write HEADER and OBJECT for source (feature macros and the runtime)
    into directory, and return the hooks the program must define."""
    directory = Path(directory)
    full = directory / "jbcc-runtime-full.c"
    full.write_bytes(source)
    tree = subprocess.check_output(["cc", *flags, "-fsyntax-only", "-Xclang", "-ast-dump=json", str(full)])
    header, exports, hooks = runtime_interface(source, json.loads(tree)["inner"], names, only_named)
    (directory / HEADER).write_bytes(header)
    # The header must compile alone.
    subprocess.run(
        ["cc", *flags, "-fsyntax-only", "-x", "c", str(directory / HEADER)], check=True, capture_output=True
    )
    for start in sorted(exports, reverse=True):
        assert source[start : start + len(STATIC)] == STATIC
        source = source[:start] + source[start + len(STATIC) :]
    implementation = directory / "jbcc-runtime.c"
    implementation.write_bytes(source)
    subprocess.run(["cc", *flags, "-c", str(implementation), "-o", str(directory / OBJECT)], check=True)
    (directory / "hooks").write_text("\n".join(sorted(hooks)))
    full.unlink()
    return hooks


def thin_program(program, hooks):
    """The program after the runtime, including HEADER: the hooks it
    defines lose their static, as the header declares them."""
    if hooks:
        names = b"|".join(re.escape(name.encode()) for name in sorted(hooks))
        program = re.sub(
            rb"^static ([^\n;{]*\b(?:" + names + rb")\()", rb"\1", program, flags=re.MULTILINE
        )
    return b'#include "' + HEADER.encode() + b'"\n' + program


class RuntimeObjects:
    """Runtime objects by feature macros, built once in a directory that
    several processes may share."""

    def __init__(self, directory, flags):
        self.directory = Path(directory)
        self.flags = list(flags)
        self.runtime = RUNTIME_SOURCE.read_bytes()
        self.names = None
        self.built = {}

    def split(self, source):
        """(features, program), or None when source lacks the runtime."""
        features, found, program = source.partition(self.runtime)
        return (features, program) if found else None

    def for_features(self, features):
        """(directory, hooks) of the object for these feature macros, or
        None when they can't have one."""
        if features in self.built:
            return self.built[features]
        import hashlib

        digest = hashlib.blake2b(features + self.runtime + repr(self.flags).encode(), digest_size=12)
        digest.update((ROOT / "src/jbcc/compiler.py").read_bytes())
        target = self.directory / digest.hexdigest()
        if not (target / "hooks").exists():
            self.directory.mkdir(parents=True, exist_ok=True)
            work = Path(tempfile.mkdtemp(prefix="build-", dir=self.directory))
            if self.names is None:
                self.names = compiler_names()
            try:
                prepare(work, features + self.runtime, self.flags, self.names, only_named=True)
            except subprocess.CalledProcessError:
                # These features need the runtime compiled with the program.
                (work / "unusable").write_text("")
                (work / "hooks").write_text("")
            try:
                os.rename(work, target)
            except OSError:
                shutil.rmtree(work, ignore_errors=True)  # another process built it
        if (target / "unusable").exists():
            self.built[features] = None
            return None
        hooks = set(filter(None, (target / "hooks").read_text().splitlines()))
        self.built[features] = (target, hooks)
        return self.built[features]
