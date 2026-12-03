"""Read-only model of the jBASE JP (HASHP) file format: see j3.py."""

import sys

from . import j3


def open(path, writable=False, clock=None):
    if writable:
        raise NotImplementedError("writing JP files is not modelled")
    return j3.File(path, j3.JP)


if __name__ == "__main__":
    from . import cli

    sys.exit(cli.main(["jp.py"] + sys.argv[1:]))
