* tafc-emulation: prime
* WRITE, CLOSESEQ, OSCLOSE, RECORDLOCKU and IN without FOR take no THEN or
* ELSE in TAFC PB201214, so an ELSE after one of them in a one-line arm
* belongs to the statement around it, on the same line or the next one
* (jpp joins a line that starts with ELSE to the line before it).
* jbcc-options: --memory-file PROBE.F
EXECUTE 'CREATE-FILE PROBE.F 1 1' CAPTURING JUNK
OPEN 'PROBE.F' TO F ELSE STOP 201, 'PROBE.F'
CLEARFILE F
S = ''
FOR A = 0 TO 1
    IF A THEN WRITE 'x' ON F, 'same' : A ELSE CRT 'same line: IF ' : A
    IF A THEN WRITE 'x' ON F, 'next' : A
    ELSE WRITE 'y' ON F, 'next-else' : A
    IF A THEN WRITE 'x' ON F, 'comment' : A
    * a comment line does not part them
    ELSE CRT 'after a comment: IF ' : A
    B = 0
    IF A THEN IF B THEN CRT 'inner' ELSE WRITE 'x' ON F, 'nested' : A ELSE CRT 'nested: outer IF ' : A
    READ R FROM F, 'missing' THEN WRITE R ON F, 'read' ELSE CRT 'READ ' : A
    IF A THEN RECORDLOCKU F, 'lock' ELSE CRT 'RECORDLOCKU: IF ' : A
NEXT A
A = 0
IF A THEN CLOSESEQ S ELSE CRT 'CLOSESEQ: IF'
IF A THEN OSCLOSE S ELSE CRT 'OSCLOSE: IF'
IF A THEN IN X ELSE CRT 'IN: IF'
SELECT F
KEYS = ''
LOOP
    READNEXT K ELSE EXIT
    KEYS<-1> = K
REPEAT
CRT CHANGE(SORT(KEYS), @FM, ' ')
