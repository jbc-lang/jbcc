"""How much of the jBC that T24 uses has been checked against TAFC.

    python3 tools/probe_coverage.py > /tmp/coverage.md
    python3 tools/probe_coverage.py --corpus ../t24-extract/201201-R12/BP

The corpus side counts, with count_usage.py, the statements, intrinsic
functions, operators and OCONV/ICONV/FMT code classes that the
pre-component T24 releases use (R07, R10, R12 and R13 by default). The
evidence side counts the same things in the jBC whose output TAFC PB201214
has confirmed: the recorded probes (`tests/tafc/*.b`), the programs in
TAFC_OBSERVED (tests/test_builtins.py), and the jBC guide's code blocks
that `just tafc-guide` last found the same in TAFC and jbcc.

An item is covered when the evidence uses it at least once. The report
gives, for each table, the share of distinct items covered and the share
of corpus uses that fall on covered items, then the uncovered items by
uses. Coverage says a construct was run in TAFC at least once, not that
every edge of it was; TAFC-PROBES.md has what each probe checks. As with
the usage counts, keep the report outside the repository.
"""

import argparse
import ast
import json
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
import count_usage  # noqa: E402

EXTRACT = ROOT.parent / "t24-extract"
DEFAULT_CORPORA = [
    EXTRACT / "200707-R07/GLOBUS.BP",
    EXTRACT / "200707-R07/SENSITIVE.BP",
    EXTRACT / "201001-R10",
    EXTRACT / "201201-R12/BP",
    EXTRACT / "201307-R13/T24.BP",
    EXTRACT / "201307-R13/SENSITIVE.BP",
]
TABLES = ("statements", "functions", "operators", "code_classes")
# What count_usage counts from tokens but is not a construct of its own:
# clause words that start a line or meet a parenthesis, and symbols from
# text the lexer does not take as jBC (braces of C code, a lone point).
NOT_CONSTRUCTS = {
    "statements": {"THEN", "ELSE", "LOCKED", "ON", "DO", "TO", "END"},
    "functions": {
        "TO",
        "IF",
        "THEN",
        "ELSE",
        "UNTIL",
        "WHILE",
        "IN",
        "STEP",
        "UNIT",
        "ON",
        "FROM",
        "SETTING",
        "BY",
        "DO",
    },
    "operators": {"{", "}", ".", "|", "'", "?", "~", "@"},
}


def corpus_units(folders):
    """The source units of flat corpus folders, as count_usage takes them."""
    return [
        path
        for folder in folders
        for path in sorted(folder.iterdir())
        if path.is_file() and not path.name.startswith("I_")
    ]


def observed_programs():
    """The programs whose expected output came from TAFC (TAFC_OBSERVED)."""
    tree = ast.parse((ROOT / "tests/test_builtins.py").read_text())
    for node in tree.body:
        if (
            isinstance(node, ast.Assign)
            and getattr(node.targets[0], "id", None) == "TAFC_OBSERVED"
        ):
            names = [
                element.elts[0].value
                for element in node.value.elts
                if isinstance(element, ast.Tuple)
                and isinstance(element.elts[0], ast.Constant)
            ]
            return [ROOT / "tests/programs" / name for name in names]
    return []


def guide_blocks(report, directory):
    """The guide's code blocks that the last `just tafc-guide` found the
    same in TAFC and jbcc, written out as files."""
    if not report.is_file():
        return []
    paths = []
    for entry in json.loads(report.read_text()):
        if entry["category"] == "same":
            path = directory / f"{entry['program']}.b"
            path.write_text(entry["code"], encoding="latin-1", errors="replace")
            paths.append(path)
    return paths


def coverage(corpus, evidence):
    """Rows of (table, items, covered items, uses, covered uses, gaps)."""
    rows = []
    for table in TABLES:
        noise = NOT_CONSTRUCTS.get(table, set())
        used = {
            name: n
            for name, n in corpus.get(table, {}).items()
            if name not in noise
        }
        seen = evidence.get(table, {})
        covered = {name for name in used if seen.get(name)}
        uses = sum(used.values())
        covered_uses = sum(used[name] for name in covered)
        gaps = [(name, n) for name, n in used.items() if name not in covered]
        rows.append((table, len(used), len(covered), uses, covered_uses, gaps))
    return rows


def percent(part, whole):
    return f"{100 * part / whole:.1f}%" if whole else "-"


def report(rows, sources, top):
    lines = ["# TAFC coverage of T24's jBC", ""]
    lines += [f"- {name}: {count} files" for name, count in sources]
    lines += [
        "",
        "| Table | Items | Covered | Uses | Uses covered |",
        "|---|---:|---:|---:|---:|",
    ]
    all_uses = all_covered = 0
    for table, items, covered, uses, covered_uses, _ in rows:
        all_uses += uses
        all_covered += covered_uses
        lines.append(
            f"| {table} | {items} | {covered} ({percent(covered, items)}) "
            f"| {uses:,} | {percent(covered_uses, uses)} |"
        )
    lines.append(
        f"| all | | | {all_uses:,} | {percent(all_covered, all_uses)} |"
    )
    for table, items, covered, uses, covered_uses, gaps in rows:
        lines += ["", f"## Uncovered {table}, by uses", ""]
        if not gaps:
            lines.append("None.")
        for name, n in gaps[:top]:
            lines.append(f"- `{name}`: {n:,} ({percent(n, uses)})")
        if len(gaps) > top:
            rest = sum(n for _, n in gaps[top:])
            lines.append(
                f"- {len(gaps) - top} more: {rest:,} ({percent(rest, uses)})"
            )
    return "\n".join(lines) + "\n"


def main():
    parser = argparse.ArgumentParser(
        description="How much of the jBC that T24 uses TAFC has confirmed."
    )
    parser.add_argument(
        "--corpus",
        type=Path,
        action="append",
        help="a flat folder of T24 sources (repeatable; default R07 to R13)",
    )
    parser.add_argument(
        "--guide-report",
        type=Path,
        default=ROOT / ".cache/tafc/guide/report.json",
    )
    parser.add_argument(
        "--keywords",
        type=Path,
        default=ROOT.parent / "jbc-language/spec/keywords.tsv",
    )
    parser.add_argument("-j", "--jobs", type=int, default=8)
    parser.add_argument("--top", type=int, default=25)
    parser.add_argument(
        "--json", action="store_true", help="print the rows as JSON"
    )
    args = parser.parse_args()
    folders = args.corpus or [path for path in DEFAULT_CORPORA if path.is_dir()]
    units = corpus_units(folders)
    with tempfile.TemporaryDirectory() as scratch:
        probes = sorted((ROOT / "tests/tafc").glob("*.b"))
        observed = [path for path in observed_programs() if path.is_file()]
        guide = guide_blocks(args.guide_report, Path(scratch))
        evidence = count_usage.total(
            probes + observed + guide, args.jobs, args.keywords
        )
    corpus = count_usage.total(units, args.jobs, args.keywords)
    rows = coverage(corpus, evidence)
    if args.json:
        json.dump(
            [
                {
                    "table": table,
                    "items": items,
                    "covered": covered,
                    "uses": uses,
                    "covered_uses": covered_uses,
                    "gaps": dict(gaps),
                }
                for table, items, covered, uses, covered_uses, gaps in rows
            ],
            sys.stdout,
            indent=1,
        )
        return
    sources = [(str(folder), len(corpus_units([folder]))) for folder in folders]
    sources += [
        ("tests/tafc probes", len(probes)),
        ("TAFC_OBSERVED programs", len(observed)),
        ("guide blocks the same in TAFC", len(guide)),
    ]
    sys.stdout.write(report(rows, sources, args.top))


if __name__ == "__main__":
    main()
