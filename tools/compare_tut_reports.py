"""Compare two `just tut` reports: the counts, and the tests that passed in
the first and not the second, or the other way round.

    python3 tools/compare_tut_reports.py BASELINE.json NEW.json

Exits with status 1 when a test that passed in the baseline no longer
does, so that the parked R19 unit tests can serve as a regression check
(TUT.md, "Status: parked"). The reports name corpus files: keep them
outside the repository, as under .cache/tut-reports/.
"""

import argparse
import json
import sys
from pathlib import Path


def load(path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def main():
    parser = argparse.ArgumentParser(
        description="Compare two `just tut` reports."
    )
    parser.add_argument("baseline", type=Path)
    parser.add_argument("new", type=Path)
    options = parser.parse_args()
    old, new = load(options.baseline), load(options.new)
    for name, report in (("baseline", old), ("new", new)):
        counts = ", ".join(
            f"{n} {state}" for state, n in report["counts"].items()
        )
        print(f"{name}: {counts} ({report.get('seconds', '?')} s)")
    tests = old["tests"]
    lost = sorted(
        t
        for t, v in tests.items()
        if v["state"] == "passed"
        and new["tests"].get(t, {}).get("state") != "passed"
    )
    gained = sorted(
        t
        for t, v in new["tests"].items()
        if v["state"] == "passed" and tests.get(t, {}).get("state") != "passed"
    )
    print(f"gained {len(gained)}, lost {len(lost)}")
    for test in lost:
        entry = new["tests"].get(test, {})
        print(
            f"  lost {test}: {entry.get('state', 'missing')} {entry.get('detail', '')[:160]}"
        )
    return 1 if lost else 0


if __name__ == "__main__":
    sys.exit(main())
