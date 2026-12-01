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
PCH = "jbcc-runtime.h.pch"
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


def runtime_interface(
    source, declarations, names, only_named=False, macros=None
):
    """(header, offsets of the static keywords to drop, hooks): hooks are
    the functions the runtime declares and the program defines, such as
    jbc_utf_call_target."""
    preamble, _ = source.split(b"\nstruct jbc_buffer {", 1)
    header = [preamble]
    exports = set()
    hooks = set()

    # With only_named, the structs the generated code names and those they
    # hold by value (struct report holds struct report_banner).
    def own(declaration):
        bounds = declaration.get("range", {})
        return (
            "includedFrom" not in declaration.get("loc", {})
            and "offset" in bounds.get("begin", {})
            and "offset" in bounds.get("end", {})
        )

    def text(declaration):
        return source[
            declaration["range"]["begin"]["offset"] : _token_end(
                declaration["range"]["end"]
            )
        ]

    records = {
        declaration.get("name", "").encode(): text(declaration)
        for declaration in declarations
        if declaration["kind"] == "RecordDecl"
        and declaration.get("completeDefinition")
        and own(declaration)
    }
    wanted = {name for name in records if name in names}
    for declaration in declarations:
        if declaration["kind"] == "TypedefDecl" and own(declaration):
            wanted |= (
                set(re.findall(rb"struct (\w+)\s+(?!\*)\w", text(declaration)))
                & records.keys()
            )
    pending = list(wanted)
    while pending:
        for held in re.findall(
            rb"struct (\w+)\s+(?!\*)\w", records[pending.pop()]
        ):
            if held in records and held not in wanted:
                wanted.add(held)
                pending.append(held)
    defined = {
        declaration.get("name", "").encode()
        for declaration in declarations
        if declaration["kind"] == "FunctionDecl"
        and any(
            child["kind"] == "CompoundStmt"
            for child in declaration.get("inner", ())
        )
    }
    for declaration in declarations:
        location = declaration.get("loc", {})
        if "includedFrom" in location or "offset" not in location:
            continue

        begin = declaration["range"]["begin"]
        end = declaration["range"]["end"]
        # A declaration that ends in a macro, as int x = JBC_SCREEN, ends
        # where the macro is expanded.
        end = end.get("expansionLoc", end)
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
            header.append(
                b"extern "
                + base.rstrip()
                + b" "
                + name
                + bracket
                + dimensions
                + b";"
            )
        elif kind in ("TypedefDecl", "EnumDecl") or (
            kind == "RecordDecl"
            and name
            and declaration.get("completeDefinition")
            and (name in wanted or not only_named)
        ):
            header.append(source[start : _token_end(end)] + b";")
        else:
            continue
        if private:
            exports.add(start)
    header.extend(RUNTIME_MACROS.findall(source) if macros is None else macros)
    # Guarded, so that a program may include it after its precompiled form.
    body = b"\n".join(dict.fromkeys(header))
    guarded = (
        b"#ifndef JBCC_RUNTIME_H\n#define JBCC_RUNTIME_H\n"
        + body
        + b"\n#endif\n"
    )
    return guarded, exports, hooks


def prepare(directory, source, flags, names, only_named=False):
    """Write HEADER and OBJECT for source (feature macros and the runtime)
    into directory, and return the hooks the program must define."""
    directory = Path(directory)
    full = directory / "jbcc-runtime-full.c"
    full.write_bytes(source)
    tree = subprocess.check_output(
        ["cc", *flags, "-fsyntax-only", "-Xclang", "-ast-dump=json", str(full)]
    )
    declarations = json.loads(tree)["inner"]
    # The runtime's macros as the preprocessor leaves them for these
    # features: the source defines some in both branches of an #ifdef.
    defined = subprocess.check_output(["cc", *flags, "-E", "-dM", str(full)])
    macros = RUNTIME_MACROS.findall(defined)
    # Every struct, as the native tests take them; failing that, only the
    # ones the generated code names: a struct the runtime alone uses may
    # size an array by a private variable, as input_signals. The header
    # must compile alone.
    for named in (False, True) if only_named else (False,):
        header, exports, hooks = runtime_interface(
            source, declarations, names, named, macros
        )
        (directory / HEADER).write_bytes(header)
        check = subprocess.run(
            ["cc", *flags, "-fsyntax-only", "-x", "c", str(directory / HEADER)],
            capture_output=True,
        )
        if check.returncode == 0:
            break
    else:
        raise subprocess.CalledProcessError(check.returncode, check.args)
    for start in sorted(exports, reverse=True):
        assert source[start : start + len(STATIC)] == STATIC
        source = source[:start] + source[start + len(STATIC) :]
    implementation = directory / "jbcc-runtime.c"
    implementation.write_bytes(source)
    subprocess.run(
        [
            "cc",
            *flags,
            "-c",
            str(implementation),
            "-o",
            str(directory / OBJECT),
        ],
        check=True,
    )

    (directory / "hooks").write_text("\n".join(sorted(hooks)))
    full.unlink()
    return hooks


def thin_program(program, hooks):
    """The program after the runtime, including HEADER: the hooks it
    defines lose their static, as the header declares them."""
    if hooks:
        names = b"|".join(re.escape(name.encode()) for name in sorted(hooks))
        program = re.sub(
            rb"^static ([^\n;{]*\b(?:" + names + rb")\()",
            rb"\1",
            program,
            flags=re.MULTILINE,
        )
    return b'#include "' + HEADER.encode() + b'"\n' + program


def precompile(directory, flags):
    """Precompile HEADER where it stays, as the precompiled file records
    its path; this saves parsing it, and the system headers it includes,
    in every program (include_flags). Several processes may run it."""
    directory = Path(directory)
    if (directory / PCH).exists() or (directory / "no-pch").exists():
        return
    temporary = directory / f"{PCH}.{os.getpid()}.tmp"
    built = subprocess.run(
        [
            "cc",
            *flags,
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


def include_flags(directory):
    """cc flags that find HEADER in directory, through its precompiled form
    when prepare made one."""
    directory = Path(directory)
    flags = ["-I", str(directory)]
    if (directory / PCH).exists():
        flags += ["-include-pch", str(directory / PCH)]
    return flags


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

        digest = hashlib.blake2b(
            features + self.runtime + repr(self.flags).encode(), digest_size=12
        )
        digest.update((ROOT / "src/jbcc/compiler.py").read_bytes())
        digest.update(Path(__file__).read_bytes())
        target = self.directory / digest.hexdigest()
        if not (target / "hooks").exists():
            self.directory.mkdir(parents=True, exist_ok=True)
            work = Path(tempfile.mkdtemp(prefix="build-", dir=self.directory))
            if self.names is None:
                self.names = compiler_names()
            try:
                prepare(
                    work,
                    features + self.runtime,
                    self.flags,
                    self.names,
                    only_named=True,
                )
            except subprocess.CalledProcessError:
                # These features need the runtime compiled with the program.
                (work / "unusable").write_text("")
                (work / "hooks").write_text("")
            try:
                os.rename(work, target)
            except OSError:
                shutil.rmtree(
                    work, ignore_errors=True
                )  # another process built it
        if (target / "unusable").exists():
            self.built[features] = None
            return None
        precompile(target, self.flags)
        hooks = set(filter(None, (target / "hooks").read_text().splitlines()))
        self.built[features] = (target, hooks)
        return self.built[features]
