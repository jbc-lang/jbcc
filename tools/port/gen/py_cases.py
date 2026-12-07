"""Write tests/port/py-cases.json: inputs and Python's answers for the
helpers in tools/py_compat.ts (tests/port/py.test.ts checks them)."""

import json
import shlex
import textwrap
from fractions import Fraction

S = [
    '',
    ' a b ',
    '\ta\x1cb\x85c\xa0',
    'A.B.C',
    'abc',
    'ß µ ÿ İ ǅ',
    '²3',
    '12',
    ' 12 ',
    'x y',
    '..a..',
    'O\'Brien "x"',
    'tab\there',
    'a,b,,c',
    'É',
]
cases = []
for s in S:
    for name in [
        'upper',
        'lower',
        'casefold',
        'isdigit',
        'isalpha',
        'isalnum',
        'isspace',
        'isascii',
        'strip',
        'split',
    ]:
        cases.append([name, [s], getattr(s, name)()])
    cases.append(['repr', [s], repr(s)])
    cases.append(['strip', [s, ' .a'], s.strip(' .a')])
    cases.append(['lstrip', [s, '.'], s.lstrip('.')])
    cases.append(['rstrip', [s, None], s.rstrip()])
    cases.append(['split', [s, ',', 1], s.split(',', 1)])
    cases.append(['split', [s, None, 1], s.split(None, 1)])
    cases.append(['rsplit', [s, '.', 1], s.rsplit('.', 1)])
    cases.append(['partition', [s, '.'], list(s.partition('.'))])
    cases.append(['count', [s, 'a'], s.count('a')])
for a, b in [(7, 2), (-7, 2), (7, -2), (-7, -2), (0, 3)]:
    cases.append(['floorDiv', [a, b], a // b])
    cases.append(['floorMod', [a, b], a % b])
for t in ['1.50', '.5', '007', '3', '0.125']:
    cases.append(
        ['fraction', [t], str(Fraction(t if t[0] != '.' else '0' + t))]
    )
cases.append(
    [
        'fractionOps',
        ['1.5', '0.25'],
        [
            str(Fraction('1.5') + Fraction('0.25')),
            str(Fraction('1.5') / Fraction('0.25')),
            str(Fraction('1.5') ** 3),
            str(Fraction('1.5') ** -2),
        ],
    ]
)
for s in ['cc -O2', "a 'b c' \"d\\\"e\"", 'x\\ y']:
    cases.append(['shlexSplit', [s], shlex.split(s)])
for w in [['cc', 'a b', "it's", ''], ['x=y', '-o', '/tmp/a.c']]:
    cases.append(['shlexJoin', [w], shlex.join(w)])
cases.append(
    [
        'dedent',
        ['\n    a\n      b\n    \n    c\n'],
        textwrap.dedent('\n    a\n      b\n    \n    c\n'),
    ]
)
keys = [('b', 2), ('a', 10), ('a', 2), ('￿',), ('\U0001f600',)]
cases.append(
    ['sorted', [[list(k) for k in keys]], [list(k) for k in sorted(keys)]]
)
json.dump(
    cases, open('tests/port/py-cases.json', 'w'), ensure_ascii=True, indent=0
)
print(len(cases))
