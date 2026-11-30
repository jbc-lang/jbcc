"""Random differential testing of jbcc against TAFC PB201214.

    python3 tools/tafc_crosscheck/fuzz.py --seed 1 --programs 50
    just tafc-fuzz --seed 7 --programs 100 --emulation jbase

Each generated program prints many independent expressions, one per line,
as `CRT 'E17|' : (expression)`, so that a difference points at the one
expression that gave it. The expressions put the builtins and operators
T24 uses to awkward values: '', numbers held as text, leading zeros and
signs, 1E3, blanks, numbers past 64 bits and dynamic arrays with marks.
They leave out what cannot be compared: the clock, RND, I/O and anything
with a side effect (TAFC evaluates operands right to left).

The programs run in TAFC and in jbcc through crosscheck.py (one container
for the batch). The report, .cache/tafc/fuzz/report.json and report.txt,
lists every expression whose line differs, grouped by its outermost
function or operator; known differences (KNOWN below, as TAFC-PROBES.md
keeps them) are counted apart. The same seed gives the same programs.
"""

import argparse
import importlib.util
import json
import random
import re
import sys
from collections import Counter, defaultdict
from pathlib import Path
from types import SimpleNamespace

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location(
    "crosscheck", HERE / "crosscheck.py"
)
crosscheck = importlib.util.module_from_spec(spec)
spec.loader.exec_module(crosscheck)

WORK = crosscheck.CACHE / "fuzz"

# Values as jBC source: plain and awkward scalars, then dynamic arrays.
SCALARS = [
    "''",
    "0",
    "1",
    "-1",
    "2",
    "10",
    "'0'",
    "'1'",
    "'-1'",
    "'007'",
    "'1.50'",
    "1.5",
    "-0.5",
    "'.5'",
    "'5.'",
    "'+3'",
    "'-0'",
    "'1E3'",
    "' 12 '",
    "'12abc'",
    "'abc'",
    "'ABC def'",
    "'a b  c'",
    "'99999999999999999999'",
    "'-123456789012345678901'",
    "'0.000001'",
    "'3.14159'",
    "'x'",
    "' '",
    "'2.5'",
    "'-2.5'",
    "100",
    "'1,234'",
    "'$5'",
    "'a.b.c'",
    "'TAB'",
]
ARRAYS = [
    "('a':@FM:'b')",
    "(1:@VM:2:@VM:3)",
    "('1':@SM:'2':@VM:'3')",
    "('':@FM:'x')",
    "(5:@FM:'':@FM:7)",
    "('b':@VM:'a':@VM:'c')",
    "(1:@FM:2:@VM:3:@SM:4)",
    "('x':@FM)",
    "(@FM:'y')",
    "('10':@VM:'9')",
]
SMALL = ["0", "1", "2", "3", "-1", "''", "'2'", "1.5", "'x'", "5", "100"]
DELIMITERS = ["'.'", "','", "' '", "''", "'ab'", "@FM", "@VM", "'-'"]
OCONV_CODES = [
    "'MD2'",
    "'MD0'",
    "'MR2'",
    "'MD2,'",
    "'MR2,$'",
    "'MD3-'",
    "'ML2'",
    "'D'",
    "'D2/'",
    "'D4'",
    "'DE'",
    "'D2-'",
    "'DQ'",
    "'DW'",
    "'DMA'",
    "'MT'",
    "'MTS'",
    "'MTH'",
    "'MCU'",
    "'MCL'",
    "'MCT'",
    "'MCN'",
    "'MCA'",
    "'MC/N'",
    "'MCP'",
    "'MCDX'",
    "'MCXD'",
    "'G0.1'",
    "'G1.1'",
    "'L0,3'",
    "'R1,10'",
    "''",
    "'MX'",
]
ICONV_CODES = [
    "'MD2'",
    "'MD0'",
    "'MR2'",
    "'D'",
    "'D2/'",
    "'DE'",
    "'MT'",
    "'MTS'",
    "'MCU'",
    "'MCN'",
    "'MCDX'",
    "'MCXD'",
    "''",
    "'MX'",
]
FMT_MASKS = [
    "'10L'",
    "'10R'",
    "'5R2'",
    "'R2,'",
    "'L#5'",
    "'R#5'",
    "'10R0'",
    "'R2$,'",
    "'8''0''R'",
    "'MD2'",
    "'R(###-###)'",
    "'5T'",
    "'0R'",
    "'L'",
    "'R'",
    "'3L'",
    "'12R2Z'",
    "'R2C'",
    "'R2D'",
    "'R2E'",
]
PATTERNS = [
    "'1N'",
    "'3N'",
    "'0N'",
    "'1A0X'",
    "'2A'",
    "'0X'",
    "'1N0N'",
    "'...'",
    "'1A'",
]

# name: argument kinds. v any value, n a small number, d a delimiter, o an
# OCONV code, i an ICONV code, f a FMT mask, p a pattern.
FUNCTIONS = {
    "LEN": "v",
    "TRIM": "v",
    "TRIMF": "v",
    "TRIMB": "v",
    "UPCASE": "v",
    "DOWNCASE": "v",
    "ABS": "v",
    "INT": "v",
    "NEG": "v",
    "NOT": "v",
    "NUM": "v",
    "ALPHA": "v",
    "SEQ": "v",
    "SQUOTE": "v",
    "DQUOTE": "v",
    "DCOUNT": "vd",
    "COUNT": "vd",
    "INDEX": "vdn",
    "FIELD": "vdn",
    "LEFT": "vn",
    "RIGHT": "vn",
    "STR": "vn",
    "SPACE": "n",
    "MOD": "vn",
    "REM": "vn",
    "CHAR": "n",
    "FMT": "vf",
    "OCONV": "vo",
    "ICONV": "vi",
    "EXTRACT": "vnn",
    "REPLACE": "vnnn;v",
    "INSERT": "vnnn;v",
    "DELETE": "vnnn",
    "SUM": "v",
    "MAXIMUM": "v",
    "MINIMUM": "v",
    "SORT": "v",
    "ADDS": "vv",
    "SUBS": "vv",
    "MULS": "vv",
    "DIVS": "vv",
    "CATS": "vv",
    "SPLICE": "vdv",
    "CHANGE": "vvv",
    "EREPLACE": "vvv",
    "SWAP": "vvv",
    "CONVERT": "vvv",
    "FOLD": "vn",
    "DROUND": "vn",
    "SADD": "vv",
    "SSUB": "vv",
    "SMUL": "vv",
    "SDIV": "vv",
    "SQRT": "v",
    "ABSS": "v",
    "NEGS": "v",
    "LENS": "v",
    "TRIMS": "v",
    "MATCHFIELD": "vpn",
    "COL1": "",
    "COL2": "",
    "OCONVS": "vo",
    "ICONVS": "vi",
    "FMTS": "vf",
    "EQS": "vv",
    "NES": "vv",
    "LTS": "vv",
    "GTS": "vv",
    "ANDS": "vv",
    "ORS": "vv",
    "NOTS": "v",
    "SPACES": "v",
    "REUSE": None,
    "QUOTE": "v",
    "DTX": "n",
    "XTD": "v",
}
BINARY = [
    "+",
    "-",
    "*",
    "/",
    ":",
    "=",
    "#",
    "LE",
    "GE",
    "AND",
    "OR",
    "MATCHES",
    "EQ",
    "NE",
    "LT",
    "GT",
]
# Differences TAFC-PROBES.md keeps; matched against an expression's text.
KNOWN = [
    (
        re.compile(r"\['x'|, 'x'\]"),
        "text as a substring position: TAFC reads a stale number",
    ),
    (
        re.compile(r"\bSTR\([^;]*, 'x'\)$"),
        "text as STR's count: TAFC reads a stale number",
    ),
    (
        re.compile(r"\bCHAR\('|\bCHAR\(\("),
        "CHAR of text or an array: TAFC reads a stale number",
    ),
    (re.compile(r"\bDTX\('?[a-z]"), "DTX of text gives garbage in TAFC"),
    (
        re.compile(r"\bOCONV\([^)]*'MCDX'|ICONV\([^)]*'MCXD'"),
        "MCDX of text gives garbage in TAFC",
    ),
]


class Node:
    """An expression: its jBC text and the expressions inside it."""

    def __init__(self, text, children=()):
        self.text = text
        self.children = [child for child in children if isinstance(child, Node)]

    def nodes(self):
        """This expression and those inside it, innermost first."""
        for child in self.children:
            yield from child.nodes()
        yield self


def text(item):
    return item.text if isinstance(item, Node) else item


class Generator:
    def __init__(self, seed):
        self.random = random.Random(seed)

    def pick(self, items):
        return self.random.choice(items)

    def value(self, depth):
        roll = self.random.random()
        if depth <= 0 or roll < 0.45:
            return self.pick(SCALARS)
        if roll < 0.65:
            return self.pick(ARRAYS)
        return self.expression(depth - 1)

    def argument(self, kind, depth):
        if kind == "v":
            return self.value(depth)
        if kind == "n":
            return (
                self.pick(SMALL)
                if self.random.random() < 0.8
                else self.value(depth)
            )
        return self.pick(
            {
                "d": DELIMITERS,
                "o": OCONV_CODES,
                "i": ICONV_CODES,
                "f": FMT_MASKS,
                "p": PATTERNS,
            }[kind]
        )

    def expression(self, depth=2):
        roll = self.random.random()
        if roll < 0.6:
            name = self.pick([n for n, kinds in FUNCTIONS.items() if kinds])
            before, _, after = FUNCTIONS[name].partition(";")
            args = [self.argument(kind, depth) for kind in before]
            rest = [self.argument(kind, depth) for kind in after]
            if name == "EXTRACT" and self.random.random() < 0.5:
                source = self.pick(ARRAYS)
                return Node(
                    "%s<%s>" % (source, ", ".join(map(text, args[1:]))), args
                )
            inside = ", ".join(map(text, args))
            if rest:
                inside += "; " + ", ".join(map(text, rest))
            return Node("%s(%s)" % (name, inside), args + rest)
        if roll < 0.85:
            operator = self.pick(BINARY)
            left = self.value(depth)
            right = (
                self.pick(PATTERNS)
                if operator == "MATCHES"
                else self.value(depth)
            )
            return Node(
                "(%s %s %s)" % (text(left), operator, text(right)),
                [left, right],
            )
        source = self.pick(SCALARS + ARRAYS)
        if self.random.random() < 0.5:
            return Node("%s[%s]" % (source, self.pick(SMALL)))
        return Node("%s[%s, %s]" % (source, self.pick(SMALL), self.pick(SMALL)))

    def program(self, lines, emulation):
        """The program's source and its expressions: for each top-level
        expression, its nodes innermost first, each printed on its own
        line as E<expression>.<node>."""
        precision = self.pick([None, None, 0, 2, 9])
        body = ["* tafc-emulation: %s" % emulation]
        if precision is not None:
            body.append("PRECISION %d" % precision)
        expressions = []
        for number in range(1, lines + 1):
            nodes = list(self.expression().nodes())
            expressions.append(nodes)
            for index, node in enumerate(nodes):
                body.append("CRT 'E%d.%d|' : (%s)" % (number, index, node.text))
        body.append("CRT 'END|'")
        return "\n".join(body) + "\n", expressions, precision


def smallest(nodes, theirs, ours, number):
    """The innermost expression that differs while every expression inside
    it agrees: where the difference starts."""
    position = {id(node): index for index, node in enumerate(nodes)}
    for index, node in enumerate(nodes):
        key = (number, index)
        if key not in theirs or theirs[key] == ours.get(key):
            continue
        inside = [position[id(child)] for child in node.children]
        if all(
            theirs.get((number, i)) == ours.get((number, i)) for i in inside
        ):
            return node, key
    return None, None


def outputs(text):
    """{line number: output} from the E<n>| lines of a program's stdout."""
    found = {}
    current = None
    for line in text.split("\n"):
        match = re.match(r"E(\d+)\.(\d+)\|", line)
        if match:
            current = (int(match.group(1)), int(match.group(2)))
            found[current] = line[match.end() :]
        elif line.startswith("END|"):
            current = None
        elif current is not None:
            found[current] += "\n" + line
    return found


def shown(value, limit=80):
    """A value for the report, cut short when it is long."""
    if len(value) <= limit:
        return repr(value)
    return "%r... (%d characters)" % (value[:limit], len(value))


def head(expression):
    match = re.match(r"\(?([A-Z0-9_]+)\(", expression)
    if match:
        return match.group(1)
    match = re.match(
        r"\((.*?) (\+|-|\*|/|:|=|#|<=|>=|<|>|AND|OR|MATCHES|EQ|NE|LT|GT) ",
        expression,
    )
    if match:
        return "operator " + match.group(2)
    if "[" in expression:
        return "substring"
    if "<" in expression:
        return "extraction"
    return "other"


def main():
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--seed", type=int, default=1)
    parser.add_argument("--programs", type=int, default=50)
    parser.add_argument(
        "--lines",
        type=int,
        default=20,
        help="top-level expressions per program",
    )
    parser.add_argument(
        "--emulation", choices=["prime", "jbase"], default="prime"
    )
    parser.add_argument("--jobs", type=int, default=8)
    parser.add_argument("--tafc-jobs", type=int, default=2)
    parser.add_argument(
        "--examples", type=int, default=4, help="examples per group"
    )
    args = parser.parse_args()
    crosscheck.ensure_baked_image()

    generator = Generator(args.seed)
    sources, programs = [], {}
    for number in range(1, args.programs + 1):
        name = "F%04d" % number
        text, expressions, precision = generator.program(
            args.lines, args.emulation
        )
        sources.append((name, text.encode(), name))
        programs[name] = (expressions, precision)
    options = SimpleNamespace(
        jobs=args.jobs, tafc_jobs=args.tafc_jobs, tarball=None
    )
    results = crosscheck.execute(
        crosscheck.prepare(sources, WORK), WORK, options
    )

    differences, known, broken = [], Counter(), []
    compared = 0
    for row in results:
        name = row["program"]
        expressions, precision = programs[name]
        tafc, jbcc = row["tafc"], row["jbcc"]
        if tafc["compile_status"] != 0 or jbcc["compile_status"] != 0:
            broken.append(
                {
                    "program": name,
                    "tafc": tafc["compile_log"][:300],
                    "jbcc": jbcc["compile_log"][:300],
                }
            )
            continue
        theirs, ours = (
            outputs(tafc["stdout"] or ""),
            outputs(jbcc["stdout"] or ""),
        )
        # Where jbcc stopped and TAFC ran on: report that expression once,
        # with jbcc's error, and compare only what came before it.
        order = [
            (n, i)
            for n, nodes in enumerate(expressions, 1)
            for i in range(len(nodes))
        ]
        stop = next(
            (key for key in order if key in theirs and key not in ours), None
        )
        if stop:
            node = expressions[stop[0] - 1][stop[1]]
            error = (jbcc["stderr"] or "").strip().splitlines()
            differences.append(
                {
                    "program": name,
                    "line": stop[0],
                    "precision": precision,
                    "expression": node.text,
                    "top": expressions[stop[0] - 1][-1].text,
                    "tafc": theirs[stop],
                    "jbcc": "(stopped: %s)"
                    % (error[-1] if error else "no message"),
                }
            )
        for number, nodes in enumerate(expressions, 1):
            if stop and number >= stop[0]:
                break
            top = (number, len(nodes) - 1)
            if top not in theirs:
                continue  # TAFC stopped before it
            compared += 1
            if theirs[top] == ours.get(top):
                continue
            node, key = smallest(nodes, theirs, ours, number)
            if node is None:
                node, key = nodes[-1], top
            expression = node.text
            reason = next(
                (why for pattern, why in KNOWN if pattern.search(expression)),
                None,
            )
            if reason:
                known[reason] += 1
                continue
            differences.append(
                {
                    "program": name,
                    "line": number,
                    "precision": precision,
                    "expression": expression,
                    "top": nodes[-1].text,
                    "tafc": theirs[key],
                    "jbcc": ours.get(key, "(missing: jbcc stopped)"),
                }
            )

    groups = defaultdict(list)
    for entry in differences:
        groups[head(entry["expression"])].append(entry)
    WORK.mkdir(parents=True, exist_ok=True)
    (WORK / "report.json").write_text(
        json.dumps(
            {
                "seed": args.seed,
                "emulation": args.emulation,
                "compared": compared,
                "differences": differences,
                "known": known,
                "broken": broken,
            },
            indent=1,
        )
    )
    lines = [
        "Seed %d, %s: %d programs, %d expressions compared, %d differ, %d known, %d programs did not compile"
        % (
            args.seed,
            args.emulation,
            args.programs,
            compared,
            len(differences),
            sum(known.values()),
            len(broken),
        ),
    ]
    for group, entries in sorted(
        groups.items(), key=lambda item: -len(item[1])
    ):
        lines.append("\n== %s: %d" % (group, len(entries)))
        for entry in entries[: args.examples]:
            precision = (
                ""
                if entry["precision"] is None
                else " [PRECISION %s]" % entry["precision"]
            )
            lines.append("  %s%s" % (entry["expression"], precision))
            lines.append("    tafc %s" % shown(entry["tafc"]))
            lines.append("    jbcc %s" % shown(entry["jbcc"]))
    for program in broken[:5]:
        lines.append(
            "\nDid not compile: %s\n  tafc: %s\n  jbcc: %s"
            % (program["program"], program["tafc"], program["jbcc"])
        )
    report = "\n".join(lines) + "\n"
    (WORK / "report.txt").write_text(report)
    sys.stdout.write(report)


if __name__ == "__main__":
    main()
