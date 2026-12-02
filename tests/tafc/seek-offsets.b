* TAFC PB201214 - recorded on hpz, 2026-12-02
* TAFC-PROBES.md batch 26: SEEK takes THEN for every numeric offset. A
* fraction is cut off, a position before the start leaves the file where it
* is, and one past the end is the end of the file. Only an origin that is
* not 0, 1 or 2 takes ELSE, with 32768 for SETTING, which SEEK leaves alone
* when it works.
OSWRITE '12345':CHAR(10):'abc':CHAR(10):'last' TO 'seek-offsets-data'
OPENSEQ 'seek-offsets-data' READONLY TO F ELSE STOP
READSEQ V FROM F ELSE STOP
READSEQ V FROM F ELSE STOP
S = 'kept'
SEEK F, '9223372036854775807', 2 SETTING S THEN CRT 'too large then [':S:'] [':STATUS():']' ELSE CRT 'too large else [':S:']'
READSEQ V FROM F THEN CRT 'reads [':V:']' ELSE CRT 'reads nothing'
SEEK F, 6 ELSE STOP
READSEQ V FROM F ELSE STOP
S = 'kept'
SEEK F, 1.7 SETTING S THEN CRT 'fraction then [':S:']' ELSE CRT 'fraction else [':S:']'
READSEQ V FROM F THEN CRT 'reads [':V:']' ELSE CRT 'reads nothing'
SEEK F, 6 ELSE STOP
READSEQ V FROM F ELSE STOP
S = 'kept'
SEEK F, 2, 'x' SETTING S THEN CRT 'origin x then [':S:']' ELSE CRT 'origin x else [':S:']'
READSEQ V FROM F THEN CRT 'reads [':V:']' ELSE CRT 'reads nothing'
SEEK F, 6 ELSE STOP
READSEQ V FROM F ELSE STOP
S = 'kept'
SEEK F, -1 SETTING S THEN CRT 'negative then [':S:']' ELSE CRT 'negative else [':S:']'
READSEQ V FROM F THEN CRT 'reads [':V:']' ELSE CRT 'reads nothing'
SEEK F, 6 ELSE STOP
READSEQ V FROM F ELSE STOP
S = 'kept'
SEEK F, -99, 1 SETTING S THEN CRT 'before the start then [':S:']' ELSE CRT 'before the start else [':S:']'
READSEQ V FROM F THEN CRT 'reads [':V:']' ELSE CRT 'reads nothing'
SEEK F, 6 ELSE STOP
READSEQ V FROM F ELSE STOP
S = 'kept'
SEEK F, -99, 2 SETTING S THEN CRT 'before the start from the end then [':S:']' ELSE CRT 'before the start from the end else [':S:']'
READSEQ V FROM F THEN CRT 'reads [':V:']' ELSE CRT 'reads nothing'
S = 'kept'
SEEK F, 99 SETTING S THEN CRT 'past the end then [':S:']' ELSE CRT 'past the end else [':S:']'
READSEQ V FROM F THEN CRT 'reads [':V:']' ELSE CRT 'reads nothing [':STATUS():']'
S = 'kept'
SEEK F, 0, 3 SETTING S THEN CRT 'origin 3 then [':S:']' ELSE CRT 'origin 3 else [':S:']'
S = 'kept'
SEEK F, 0, -1 SETTING S THEN CRT 'origin -1 then [':S:']' ELSE CRT 'origin -1 else [':S:']'
CLOSESEQ F
OSDELETE 'seek-offsets-data'
