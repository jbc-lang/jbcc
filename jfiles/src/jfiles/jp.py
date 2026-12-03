"""Executable model of the jBASE JP (HASHP) file format: see j3.py."""

import sys
import time

from . import j3

HASH_BYTE = j3.HASH_BYTE


def create_from(path, params, stamp):
    """Create a file from CREATE-FILE's `modulo,separation,secondary`."""
    j3.create(path, j3.JP, *[int(n) for n in params.split(",")], stamp=stamp)


def open(path, writable=False, clock=time.time):
    return j3.File(path, j3.JP, writable, clock)


if __name__ == "__main__":
    from . import cli

    sys.exit(cli.main(["jp.py"] + sys.argv[1:]))
