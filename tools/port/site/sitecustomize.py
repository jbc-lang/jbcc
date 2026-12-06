"""Load the port recorder when JBCC_RECORD names a store.

The harness puts this directory on PYTHONPATH for a reference run, so every
Python process that imports jbcc.compiler (the jbcc script, pytest, the
tools, `python -c` in tests) records its compiler calls; see
tools/port/README.md.
"""

import os
import sys

if os.environ.get('JBCC_RECORD'):
    sys.path.insert(
        0, os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    )
    import recorder

    recorder.install(os.environ['JBCC_RECORD'])
