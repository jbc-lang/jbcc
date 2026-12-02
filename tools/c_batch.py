"""Several units' generated C in one cc run (tools/check_corpus.py --c-batch).

Starting cc costs several times what parsing one unit's own C does, so the
corpus check can give cc a batch of units at once. Each unit must still be
checked as if alone: it may not see what another unit declared, and two
units may declare one name differently. C has no scopes for that, so each
unit's file-scope names are renamed for the length of the unit:

    #define body_0 jbccu7_body_0
    ... the unit ...
    #undef body_0

and the macros the unit defines are undefined after it. A name the
runtime's header also declares, such as a hook the program defines, is
first declared under its new name with the header's type, so the unit's
definition is still checked against the header.

declared() finds a unit's names from the layout of jbcc's generated C,
where a file-scope declaration starts in the first column. A unit it can't
read with certainty is None, and is checked alone. A batch that cc rejects
says nothing about its units: each is then checked alone too, so a batch
can only ever pass units, and passes one only when all of its names were
renamed.
"""

import re

PREFIX = b"jbccu%d_"

# String and character literals and comments, which may hold braces.
_LITERALS = re.compile(
    rb'"(?:\\.|[^"\\\n])*"|\'(?:\\.|[^\'\\\n])*\'|/\*.*?\*/|//[^\n]*', re.S
)
_IDENTIFIER = re.compile(rb"[A-Za-z_]\w*")
_DIRECTIVE = re.compile(rb"#\s*(\w+)(?:\s+(\w+))?")
_PARENTHESES = re.compile(rb"\([^()]*\)")
_GROUPS = re.compile(rb"\([^()]*\)|\{[^{}]*\}|\[[^\[\]]*\]")
_BLOCK_END = re.compile(rb"\s*(?:([A-Za-z_]\w*)\s*)?;?\s*$")
_PROTOTYPE_END = re.compile(rb"\)\s*;?\s*$")
_CONDITIONALS = {b"ifdef", b"ifndef", b"if", b"else", b"elif", b"endif"}
_KEYWORDS = set(
    b"""auto break case char const continue default do double else enum
    extern float for goto if inline int long register restrict return short
    signed sizeof static struct switch typedef union unsigned void volatile
    while _Bool _Complex _Imaginary""".split()
)


def _literal(match):
    return b"0" if match.group()[:1] in b"\"'" else b""


def _without(pattern, text):
    while True:
        shorter = pattern.sub(b"", text)
        if shorter == text:
            return text
        text = shorter


def identifiers(text):
    """Every identifier in text, as the header's names for declared()."""
    return set(_IDENTIFIER.findall(_LITERALS.sub(_literal, text)))


def declared(program, header_names):
    """(names, typed, macros) of a unit's C after the runtime: the
    file-scope names it declares, those of them the header declares too,
    and the macros it defines. None when the unit can't be batched."""
    names = {}  # name -> 'tag', 'type' or 'object', in order
    macros = []
    depth = parentheses = 0
    body_next = prototype = False

    def add(name, kind):
        if name in _KEYWORDS or name == b"main":
            return False
        if names.setdefault(name, kind) != kind:
            return False
        return True

    for line in _LITERALS.sub(_literal, program).split(b"\n"):
        if not line.strip():
            continue
        first = line[:1]
        if first == b"#":
            directive = _DIRECTIVE.match(line)
            if not directive or line.rstrip().endswith(b"\\"):
                return None
            if directive.group(1) == b"define":
                if not directive.group(2):
                    return None
                macros.append(directive.group(2))
            elif directive.group(1) not in _CONDITIONALS:
                return None
            continue
        top = not depth and not parentheses
        if top != (first not in b" \t}") and first != b"{":
            # A declaration that starts indented, or a first-column line
            # inside a body: not the layout this reads.
            return None
        after_depth = depth + line.count(b"{") - line.count(b"}")
        after_parentheses = parentheses + line.count(b"(") - line.count(b")")
        if after_depth < 0 or after_parentheses < 0:
            return None
        if top and first == b"{":
            if not body_next:
                return None
            body_next = False
        elif top:
            if body_next or re.search(rb"\benum\b", line):
                return None
            typedef = line.startswith(b"typedef")
            if after_parentheses:
                # A prototype or a definition's head over several lines.
                found = _IDENTIFIER.findall(line.split(b"(")[0])
                if typedef or not found or not add(found[-1], "object"):
                    return None
                prototype = True
            elif after_depth:
                # A block opens: a struct, an initializer or a body.
                head = _without(
                    _GROUPS, _without(_PARENTHESES, line).split(b"{")[0]
                )
                found = _IDENTIFIER.findall(head.split(b"=")[0])
                if not found:
                    return None
                tagged = len(found) > 1 and found[-2] in (b"struct", b"union")
                if typedef and found[-1] in (b"struct", b"union"):
                    pass  # the name follows the block
                elif not add(found[-1], "tag" if tagged else "object"):
                    return None
            else:
                flat = _without(_GROUPS, line).rstrip()
                found = _IDENTIFIER.findall(flat.split(b"=")[0])
                if not found or b"," in flat:
                    return None
                if not flat.endswith(b";"):
                    body_next = True  # a definition's head
                elif flat.count(b";") != 1:
                    return None
                tagged = len(found) > 1 and found[-2] in (b"struct", b"union")
                kind = "type" if typedef else "tag" if tagged else "object"
                if not add(found[-1], kind):
                    return None
        elif not after_depth and not after_parentheses:
            if prototype:
                if depth or not _PROTOTYPE_END.search(line):
                    return None
                body_next = not line.rstrip().endswith(b";")
                prototype = False
            else:
                # A block closes; a typedef's or a variable's name may follow.
                end = _BLOCK_END.match(line[line.rindex(b"}") + 1 :])
                if not end:
                    return None
                if end.group(1) and not add(end.group(1), "object"):
                    return None
        depth, parentheses = after_depth, after_parentheses
    if depth or parentheses or body_next or prototype:
        return None
    typed = []
    for name, kind in names.items():
        if name in header_names:
            if kind != "object":
                return None
            typed.append(name)
    if any(macro in header_names or macro in names for macro in macros):
        return None
    return list(names), typed, macros


def join(units):
    """One C text, after the runtime's header, of units given as
    (program, declared(program, ...)) pairs."""
    parts = []
    for number, (program, (names, typed, macros)) in enumerate(units):
        prefix = PREFIX % number
        for name in typed:
            parts.append(b"__typeof__(%s) %s%s;\n" % (name, prefix, name))
        for name in names:
            parts.append(b"#define %s %s%s\n" % (name, prefix, name))
        parts.append(program)
        parts.append(b"\n")
        for name in [*names, *macros]:
            parts.append(b"#undef %s\n" % name)
    return b"".join(parts)
