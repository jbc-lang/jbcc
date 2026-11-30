"""Count the jBC a corpus uses, against its uses in the TAFC probes.

    python3 tools/count_usage.py ../t24-extract/201201-R12/BP > /tmp/r12-usage.json
    python3 tools/count_usage.py ../t24-extract/201201-R12/BP --top 40

jbcc's lexer reads every file of the folder that is not an `I_` include,
without expanding includes, and counts statements, intrinsic functions,
operators, the literal codes of OCONV, ICONV and FMT, and the forms of
LOCATE; `tests/tafc/*.b` are counted the same way. The counts rank what
to probe next (TAFC-PROBES.md). They come from tokens, not a parse, so
they measure scale, not exact use. The report names only jBC keywords and
codes, but keep it outside the repository, as for the corpus reports.
"""

import argparse
import json
import sys
from collections import Counter
from multiprocessing import Pool
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))
from jbcc.compiler import lex_line  # noqa: E402

OPERATOR_WORDS = {
    "EQ",
    "NE",
    "LT",
    "GT",
    "LE",
    "GE",
    "AND",
    "OR",
    "MATCHES",
    "MATCH",
    "LIKE",
    "UNLIKE",
    "CAT",
}
CODE_FUNCTIONS = {"OCONV", "ICONV", "FMT", "OCONVS", "ICONVS", "FMTS"}
# A statement can start after these words as after a separator.
STARTERS = {"THEN", "ELSE", "DO", "LOCKED", "ON", "ERROR"}
ASSIGNMENTS = ("=", "<", "(", "+=", "-=", ":=", "*=", "/=")
CODE_PREFIXES = (
    "MC/A",
    "MC/N",
    "MCT",
    "MCU",
    "MCL",
    "MCA",
    "MCN",
    "MCB",
    "MCC",
    "MCP",
    "MCD",
    "MCX",
    "MC",
    "MD",
    "ML",
    "MR",
    "MT",
    "MX",
    "MB",
    "MO",
    "MY",
    "D",
    "G",
    "L",
    "P",
    "R",
    "S",
    "T",
    "U",
    "W",
)
KEYWORDS = {}


def load_keywords(path):
    for row in Path(path).read_text(encoding="utf-8").splitlines()[1:]:
        spelling, lexer_class, _ = row.split("\t")
        KEYWORDS[spelling] = lexer_class


def lines_tokens(path):
    text = path.read_bytes().decode("latin-1")
    parentheses = 0
    for n, line in enumerate(text.replace("\r", "").split("\n"), 1):
        words = []
        try:
            parentheses, _ = lex_line(line, n, path, words, parentheses)
        except Exception:
            parentheses = 0
            continue
        if words:
            yield words


def code_class(code):
    code = code.strip().upper()
    if not code:
        return "''"
    for prefix in CODE_PREFIXES:
        if code.startswith(prefix):
            return prefix
    return "width" if code[0].isdigit() else code[:2]


def literal_code(words, i):
    """The string literal that is the second argument of the call at i."""
    depth = 0
    after_comma = False
    for token in words[i + 1 :]:
        if token.word == "(":
            depth += 1
        elif token.word == ")":
            depth -= 1
            if depth == 0:
                return None
        elif token.word == "," and depth == 1:
            after_comma = True
        elif after_comma:
            return (
                token.word[1:-1]
                if token.kind == "string" and depth == 1
                else None
            )
    return None


def scan(path):
    counts = {
        key: Counter()
        for key in (
            "statements",
            "functions",
            "operators",
            "codes",
            "code_classes",
            "locate",
        )
    }
    units = {"statements": set(), "functions": set()}
    for words in lines_tokens(path):
        start = True
        for i, token in enumerate(words):
            word, kind = token.word, token.kind
            following = words[i + 1].word if i + 1 < len(words) else None
            function = kind == "name" and following == "(" and word in KEYWORDS
            if (
                start
                and i == 0
                and (
                    kind == "number"
                    or (
                        kind == "name"
                        and following == ":"
                        and word not in KEYWORDS
                    )
                )
            ):
                continue  # a label
            if start and kind == "name":
                if (
                    word in KEYWORDS
                    and following != "="
                    and not (
                        function and KEYWORDS[word].startswith("FUNC_PARM")
                    )
                ):
                    counts["statements"][word] += 1
                    units["statements"].add(word)
                    if word == "LOCATE":
                        rest = {t.word for t in words[i + 1 :]}
                        form = "LOCATE(" if following == "(" else "LOCATE IN"
                        form += " BY" if "BY" in rest else ""
                        form += " SETTING" if "SETTING" in rest else ""
                        counts["locate"][form] += 1
                elif following in ASSIGNMENTS:
                    counts["statements"][
                        "assign "
                        + ("matrix(" if following == "(" else following)
                    ] += 1
                elif following == "[":
                    counts["statements"]["assign substring"] += 1
            if function and (
                not start or KEYWORDS[word].startswith("FUNC_PARM")
            ):
                counts["functions"][word] += 1
                units["functions"].add(word)
            if kind == "name" and word in CODE_FUNCTIONS and following == "(":
                code = literal_code(words, i)
                if code is not None:
                    counts["codes"][f"{word} {code}"] += 1
                    counts["code_classes"][f"{word} {code_class(code)}"] += 1
            if kind == "symbol" and word not in ("(", ")", ",", ";"):
                counts["operators"][word] += 1
                previous = words[i - 1] if i else None
                if (
                    word == "<"
                    and previous
                    and previous.kind == "name"
                    and previous.word not in KEYWORDS
                ):
                    counts["operators"]["<> extraction"] += 1
                if word == "[" and previous and previous.kind == "name":
                    counts["operators"]["[] substring"] += 1
            if kind == "name" and word in OPERATOR_WORDS:
                counts["operators"][word] += 1
            start = (kind == "symbol" and word == ";") or (
                kind == "name" and word in STARTERS
            )
    counts["unit_statements"] = Counter(units["statements"])
    counts["unit_functions"] = Counter(units["functions"])
    return counts


def total(paths, jobs, keywords):
    result = {}
    with Pool(jobs, initializer=load_keywords, initargs=(keywords,)) as pool:
        for counts in pool.imap_unordered(scan, paths, chunksize=50):
            for key, counter in counts.items():
                result.setdefault(key, Counter()).update(counter)
    return {key: dict(counter.most_common()) for key, counter in result.items()}


def table(report, top):
    corpus, probes = report["corpus"], report["probes"]
    units = {"statements": "unit_statements", "functions": "unit_functions"}
    for key in (
        "statements",
        "functions",
        "operators",
        "code_classes",
        "codes",
        "locate",
    ):
        print(f"\n{key}: uses, units using, probe uses")
        for name, uses in list(corpus.get(key, {}).items())[:top]:
            in_units = corpus.get(units.get(key, ""), {}).get(name, "")
            print(
                f"  {name:30} {uses:9} {in_units:>7} {probes.get(key, {}).get(name, 0):6}"
            )


def main():
    parser = argparse.ArgumentParser(
        description="Count the jBC a corpus uses, against its uses in the TAFC probes."
    )
    parser.add_argument(
        "corpus", type=Path, help="a flat folder of jBC sources"
    )
    parser.add_argument("--probes", type=Path, default=ROOT / "tests/tafc")
    parser.add_argument(
        "--keywords",
        type=Path,
        default=ROOT.parent / "jbc-language/spec/keywords.tsv",
    )
    parser.add_argument("-j", "--jobs", type=int, default=8)
    parser.add_argument(
        "--top", type=int, help="print the top N of each table instead of JSON"
    )
    args = parser.parse_args()
    paths = [
        p
        for p in sorted(args.corpus.iterdir())
        if p.is_file() and not p.name.startswith("I_")
    ]
    report = {
        "units": len(paths),
        "corpus": total(paths, args.jobs, args.keywords),
        "probes": total(
            sorted(args.probes.glob("*.b")), args.jobs, args.keywords
        ),
    }
    if args.top:
        print(f"{report['units']} units")
        table(report, args.top)
    else:
        json.dump(report, sys.stdout, indent=1)


if __name__ == "__main__":
    main()
