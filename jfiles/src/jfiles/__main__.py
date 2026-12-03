import sys

from .cli import main

sys.exit(main(['jfiles'] + sys.argv[1:]))
