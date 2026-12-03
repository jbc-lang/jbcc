"""jfiles: read any jBASE hashed file (J3, J4, JP or JR).

The file type is taken from the first 8 bytes of the file.

    jfiles show FILE [KEY ...]   records as trees of attributes, values and subvalues
    jfiles keys FILE             the record keys, one on a line
    jfiles get FILE KEY          one record body, as it is stored
    jfiles dump FILE             every record: key in hex, length, body in hex
    jfiles stat FILE             the file type and its header parameters
"""

import builtins
import sys

from . import j3, j4, jp, jr, show

MODELS = {b"JBC__HS3": j3, b"JBC__HS4": j4, b"JBC__HSP": jp, b"JBC__HSR": jr}
COMMANDS = ("show", "keys", "get", "dump", "stat")


def kind(path):
    """The file type (`J3`, `J4`, `JP` or `JR`), or None for another file."""
    with builtins.open(path, "rb") as f:
        magic = f.read(8)
    return "J" + chr(magic[7]) if magic in MODELS else None


def open(path):
    """Open a file of any of the four types for reading."""
    with builtins.open(path, "rb") as f:
        magic = f.read(8)
    if magic not in MODELS:
        raise j4.Corrupt("%s is not a jBASE hashed file" % path)
    return MODELS[magic].open(path)


def run(command, path, keys):
    file = open(path)
    out = sys.stdout.buffer
    if command == "stat":
        print("type=%s %s" % (kind(path), file.stat()))
    elif command == "show":
        return show.show(file, keys)
    elif command == "keys":
        for key in file.keys():
            out.write(key + b"\n")
    elif command == "get":
        body = file.read(keys[0].encode("utf-8"))
        if body is None:
            print("no such record: %s" % keys[0], file=sys.stderr)
            return 1
        out.write(body)
    else:
        for key, body in file.records():
            out.write(
                b"%s %d %s\n"
                % (key.hex().encode(), len(body), body.hex().encode())
            )
    return 0


def main(argv=None):
    argv = sys.argv if argv is None else argv
    args = argv[1:]
    count = {"show": range(2, len(args) + 1), "get": (3,)}.get(
        args[0] if args else "", (2,)
    )
    if not args or args[0] not in COMMANDS or len(args) not in count:
        print(__doc__.strip(), file=sys.stderr)
        return 2
    try:
        return run(args[0], args[1], args[2:])
    except (OSError, j4.Corrupt, jr.Corrupt) as error:
        print("jfiles: %s" % error, file=sys.stderr)
        return 1
    finally:
        try:
            sys.stdout.flush()
        except BrokenPipeError:
            pass


if __name__ == "__main__":
    sys.exit(main())
