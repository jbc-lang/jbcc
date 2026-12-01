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
    "LES": "vv",
    "GES": "vv",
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
    (
        re.compile(r"^INSERT\(.*, -?\d*\.\d+[,;]"),
        "INSERT with a fractional position: TAFC can ask for garbage sizes and crash",
    ),
    (
        re.compile(r"^INSERT\('?([^',;]*)'?, [^;]*; '?\1'?\)$"),
        "INSERT of a literal equal to its source: TAFC shares the constant",
    ),
    (
        re.compile(r"\b[IO]CONVS?\('?-?\d{19,}'?, '(D|MT)"),
        "a date or time past 64 bits: TAFC crashes or gives garbage",
    ),
]
# A literal TAFC reads as a whole decimal or hexadecimal number.
DECIMAL_LITERAL = re.compile(r"^'?[-+]?\d+'?$")
HEX_LITERAL = re.compile(r"^'?[0-9A-Fa-f]+'?$")


def garbage(expression):
    """Why TAFC's value for this expression is garbage, or None: a
    hexadecimal conversion of what it cannot read gives uninitialised
    bytes. ICONV turns MCD and MCX round, and MX reads hexadecimal."""
    match = re.fullmatch(r"(DTX)\((.*)\)", expression)
    if match and not DECIMAL_LITERAL.match(match.group(2)):
        return "DTX of text or an array gives garbage in TAFC"
    match = re.fullmatch(
        r"(OCONVS?|ICONVS?)\((.*), '(MX|MCD|MCDX|MCX|MCXD)'\)", expression
    )
    if not match:
        return None
    function, value, code = match.groups()
    if code == "MX" and function.startswith("O"):
        return None
    # ICONV MX reads hexadecimal like OCONV MCX; TAFC decodes every pair of
    # anything else with arithmetic jbcc does not model (TAFC-PROBES.md W13).
    reading_decimal = code != "MX" and (
        code in ("MCD", "MCDX")
    ) == function.startswith("O")
    pattern = DECIMAL_LITERAL if reading_decimal else HEX_LITERAL
    if not pattern.match(value):
        return "%s %s of what it cannot read gives garbage in TAFC" % (
            function,
            code,
        )
    return None


NUMBER = re.compile(r"^\s*[-+]?(\d+(\.\d*)?|\.\d+)?\s*$")


def stale_count(node, theirs, number, nodes):
    """Why TAFC's value is garbage when a count or position of this node is
    text or an array: TAFC then reads a stale number. None otherwise. A
    literal is read as written; an expression by TAFC's value for it."""
    index = {id(item): i for i, item in enumerate(nodes)}
    # Garbage inside an argument makes this value garbage too.
    for child in node.children:
        reason = stale_count(child, theirs, number, nodes)
        if reason:
            return reason
    for item in node.counts:
        if isinstance(item, Node):
            value = theirs.get((number, index[id(item)]))
        else:
            value = item[1:-1] if item.startswith("'") else item
        if value is not None and not NUMBER.match(value):
            return "text or an array as a count or position: TAFC reads a stale number"
        if (
            value is not None
            and len(re.sub(r"\D", "", value.split(".")[0])) > 18
        ):
            return "a position past 64 bits from arithmetic: TAFC's conversion varies"
    return None


def zero_division(node, theirs, ours, number, nodes):
    """Why TAFC's value differs here when a division by zero inside gave
    0.0nan or 0.0inf in TAFC, or None. Which of 0, 0.0nan and 0.0inf TAFC
    gives depends on whether each operand holds a whole number, a decimal
    or text, and TAFC compares a NaN as false either way; jbcc gives 0
    (TAFC-PROBES.md W3)."""
    for item in node.nodes():
        key = (number, nodes.index(item))
        values = (theirs.get(key) or "") + (ours.get(key) or "")
        if re.search(r"0\.0(nan|inf)", values):
            return "division by zero: TAFC's 0.0nan or 0.0inf, deliberately 0 in jbcc"
    return None


def negative_zero(expression, tafc, jbcc):
    """Why INT's -0 in TAFC is known, or None: INT of a value between -1
    and 0 is -0 or 0 in TAFC depending on where the value came from; jbcc
    gives 0 (TAFC-PROBES.md W6)."""
    if expression.startswith("INT(") and tafc == "-0" and jbcc == "0":
        return "INT between -1 and 0: TAFC's -0 depends on the value's source"
    return None


def known_reason(expression):
    reason = next(
        (why for pattern, why in KNOWN if pattern.search(expression)), None
    )
    return reason or garbage(expression)


class Node:
    """An expression: its jBC text and the expressions inside it."""

    def __init__(self, text, children=(), counts=()):
        self.text = text
        self.children = [child for child in children if isinstance(child, Node)]
        # The arguments used as counts or positions, literals or nodes.
        self.counts = list(counts)

    def nodes(self):
        """This expression and those inside it, innermost first."""
        for child in self.children:
            yield from child.nodes()
        yield self


def text(item):
    return item.text if isinstance(item, Node) else item


class Generator:
    def __init__(self, seed, functions=None):
        self.random = random.Random(seed)
        # Top-level expressions use only these functions when given.
        self.functions = functions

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

    def expression(self, depth=2, top=False):
        roll = self.random.random()
        if top and self.functions:
            roll = 0.0
        if roll < 0.6:
            names = [n for n, kinds in FUNCTIONS.items() if kinds]
            if top and self.functions:
                names = self.functions
            name = self.pick(names)
            before, _, after = FUNCTIONS[name].partition(";")
            args = [self.argument(kind, depth) for kind in before]
            rest = [self.argument(kind, depth) for kind in after]
            counts = [arg for kind, arg in zip(before, args) if kind == "n"]
            if name == "EXTRACT" and self.random.random() < 0.5:
                source = self.pick(ARRAYS)
                return Node(
                    "%s<%s>" % (source, ", ".join(map(text, args[1:]))),
                    args,
                    args[1:],
                )
            inside = ", ".join(map(text, args))
            if rest:
                inside += "; " + ", ".join(map(text, rest))
            return Node("%s(%s)" % (name, inside), args + rest, counts)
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
        start = self.pick(SMALL)
        if self.random.random() < 0.5:
            return Node("%s[%s]" % (source, start), counts=[start])
        length = self.pick(SMALL)
        return Node(
            "%s[%s, %s]" % (source, start, length), counts=[start, length]
        )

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
            nodes = list(self.expression(top=True).nodes())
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
    parser.add_argument(
        "--functions",
        help="comma-separated functions every top-level expression uses, "
        "as REPLACE,INSERT,DELETE",
    )
    args = parser.parse_args()
    functions = None
    if args.functions:
        functions = [name.strip().upper() for name in args.functions.split(",")]
        unknown = [name for name in functions if not FUNCTIONS.get(name)]
        if unknown:
            parser.error("unknown functions: %s" % ", ".join(unknown))
    crosscheck.ensure_baked_image()

    generator = Generator(args.seed, functions)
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
                    "stop": True,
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
            reason = (
                known_reason(expression)
                or stale_count(node, theirs, number, nodes)
                or zero_division(node, theirs, ours, number, nodes)
                or negative_zero(expression, theirs[key], ours.get(key))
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

    # A stop is always jbcc's problem, even where TAFC's value is garbage:
    # TAFC runs on, so stops have a group of their own.
    groups = defaultdict(list)
    for entry in differences:
        group = "jbcc stops" if entry.get("stop") else head(entry["expression"])
        groups[group].append(entry)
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
