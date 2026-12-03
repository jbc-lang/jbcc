"""Print records as trees of attributes, values and subvalues.

A record body is split at the jBASE marks: 0xfe between attributes, 0xfd
between values and 0xfc between subvalues. Each part is numbered as jBC
numbers it, so `3.2.1` is `REC<3,2,1>`.
"""

import sys

ATTRIBUTE, VALUE, SUBVALUE = b"\xfe", b"\xfd", b"\xfc"


def text(data):
    """Bytes as printable text: UTF-8 if valid, else Latin-1, with escapes."""
    try:
        decoded = data.decode("utf-8")
    except UnicodeDecodeError:
        decoded = data.decode("latin-1")
    return "".join(
        c if c.isprintable() else "\\x%02x" % ord(c) for c in decoded
    )


def tree(body):
    """Yield the lines of a record body, without the key."""
    if not body:
        return
    for a, attribute in enumerate(body.split(ATTRIBUTE), 1):
        values = attribute.split(VALUE)
        if len(values) == 1 and SUBVALUE not in attribute:
            yield "  %d: %s" % (a, text(attribute))
            continue
        yield "  %d:" % a
        for v, value in enumerate(values, 1):
            subvalues = value.split(SUBVALUE)
            if len(subvalues) == 1:
                yield "    %d.%d: %s" % (a, v, text(value))
                continue
            yield "    %d.%d:" % (a, v)
            for s, subvalue in enumerate(subvalues, 1):
                yield "      %d.%d.%d: %s" % (a, v, s, text(subvalue))


def show(file, keys, out=None):
    """Print the records with the given keys, or every record if none is given."""
    out = out or sys.stdout
    missing = 0
    if keys:
        records = [
            (key.encode("utf-8"), file.read(key.encode("utf-8")))
            for key in keys
        ]
    else:
        records = file.records()
    for key, body in records:
        if body is None:
            print("%s  (no such record)" % text(key), file=out)
            missing += 1
            continue
        print("%s  (%d bytes)" % (text(key), len(body)), file=out)
        for line in tree(body):
            print(line.rstrip(), file=out)
    return 1 if missing else 0
