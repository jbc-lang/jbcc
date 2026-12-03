"""Which values a TAFC runtime function tells apart (TAFC-DEEP-DIVE.md).

Many jBC functions start by comparing one integer, such as SYSTEM's
argument, against constants, in a tree of cmp and conditional jumps. This
walks that tree in a disassembled function of ../jbc-internals for every
value in a range and prints the values by the code they reach, so the
values a function treats specially can be read off without reading the
function.

    python3 tools/tafc_deep_dive/dispatch.py LISTING REGISTER START [--range A B]

LISTING is a file of asm/<library>/asm/functions; REGISTER the register
compared, as edx; START the address of the first cmp, in hex.
"""

import argparse
import re
from collections import defaultdict
from pathlib import Path

INSTRUCTION = re.compile(r"^\s*([0-9a-f]+):\s+(\S+)(?:\t(.*))?$")
CONDITIONS = {
    "je": lambda a, b: a == b,
    "jne": lambda a, b: a != b,
    "jl": lambda a, b: a < b,
    "jle": lambda a, b: a <= b,
    "jg": lambda a, b: a > b,
    "jge": lambda a, b: a >= b,
    # Unsigned forms, right for the non-negative values walked.
    "jb": lambda a, b: a < b,
    "jbe": lambda a, b: a <= b,
    "ja": lambda a, b: a > b,
    "jae": lambda a, b: a >= b,
}


def read(listing):
    """{address: (mnemonic, operands)} and the addresses in order."""
    code = {}
    for line in Path(listing).read_text().splitlines():
        found = INSTRUCTION.match(line)
        if found:
            code[int(found[1], 16)] = (
                found[2],
                (found[3] or "").split("#")[0].strip(),
            )
    return code, sorted(code)


def leaf(code, order, register, start, value):
    """The first address value reaches that is not part of the tree."""
    position = order.index(start)
    compared = None
    for _ in range(10_000):
        address = order[position]
        mnemonic, operands = code[address]
        if mnemonic == "cmp" and operands.startswith(register + ", "):
            try:
                compared = int(operands.split(", ")[1], 0)
            except ValueError:
                return address
        elif mnemonic in CONDITIONS and compared is not None:
            if CONDITIONS[mnemonic](value, compared):
                position = order.index(int(operands.split()[0], 16))
                continue
        elif mnemonic == "jmp" and operands.startswith("0x"):
            target = int(operands.split()[0], 16)
            if code[target][0] != "cmp":
                return target
            position = order.index(target)
            continue
        elif not (
            mnemonic == "nop"
            or mnemonic == "mov"
            and "ptr [" in operands.split(",")[0]
        ):
            return address
        position += 1
    raise RuntimeError("no leaf")


def ranges(values):
    spans, first = [], None
    for value in values:
        if first is None:
            first = last = value
        elif value == last + 1:
            last = value
        else:
            spans.append((first, last))
            first = last = value
    spans.append((first, last))
    return ", ".join(str(a) if a == b else f"{a}-{b}" for a, b in spans)


def main():
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("listing", type=Path)
    parser.add_argument("register")
    parser.add_argument("start", type=lambda text: int(text, 16))
    parser.add_argument("--range", nargs=2, type=int, default=[-1, 3000])
    options = parser.parse_args()
    code, order = read(options.listing)
    leaves = defaultdict(list)
    for value in range(options.range[0], options.range[1] + 1):
        leaves[
            leaf(code, order, options.register, options.start, value)
        ].append(value)
    for address, values in sorted(
        leaves.items(), key=lambda item: -len(item[1])
    ):
        print(f"{address:x}: {ranges(values)}")


if __name__ == "__main__":
    main()
