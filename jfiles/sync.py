"""Copy the format models from a jbc-internals checkout into the package.

The models are developed in jbc-internals, next to the fixtures TAFC made
and the checker that compares the models with them. There they are plain
scripts that import each other by name. Here they are one package, so
those imports become relative.

Usage: python3 jfiles/sync.py PATH-TO-JBC-INTERNALS
"""

import re
import sys
from pathlib import Path

MODULES = ('cli', 'j3', 'j4', 'jp', 'jr', 'show')
FIXTURES = ('threshold', 'regrow')
HERE = Path(__file__).parent


def package_imports(source):
    names = '|'.join(MODULES)
    source = re.sub(
        r'^(\s*)import (%s)$' % names,
        r'\1from . import \2',
        source,
        flags=re.MULTILINE,
    )
    return re.sub(
        r'^(\s*)from (%s) import ' % names,
        r'\1from .\2 import ',
        source,
        flags=re.MULTILINE,
    )


def main(argv):
    if len(argv) != 2:
        print(__doc__.strip(), file=sys.stderr)
        return 2
    origin = Path(argv[1]) / 'jfiles'
    for module in MODULES:
        source = (origin / (module + '.py')).read_text()
        target = HERE / 'src' / 'jfiles' / (module + '.py')
        target.write_text(package_imports(source))
    for kind in ('j3', 'j4', 'jp', 'jr'):
        folder = HERE / 'tests' / 'fixtures' / kind
        folder.mkdir(parents=True, exist_ok=True)
        for name in FIXTURES:
            for suffix in ('', '.list'):
                data = (
                    origin / 'fixtures' / kind / (name + suffix)
                ).read_bytes()
                (folder / (name + suffix)).write_bytes(data)
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))
