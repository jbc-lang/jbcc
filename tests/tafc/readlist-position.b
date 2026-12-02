* tafc-emulation: prime
* TAFC-PROBES.md, snippet sweep of 2026-12-02: READLIST gives its variable
* the whole list with its position: the text has the keys READNEXT already
* took, and a READNEXT from the variable goes on after them. SETTING is
* left alone. A numbered list is read by its number. SELECT of a file
* makes no list to read, and READNEXT goes on with it.
* jbcc-options: --memory-file PROBE.F
EXECUTE 'CREATE-FILE PROBE.F 1 1' CAPTURING JUNK
OPEN 'PROBE.F' TO F ELSE STOP 201, 'PROBE.F'
CLEARFILE F
WRITE '' TO F, 'a'
WRITE '' TO F, 'b'
WRITE '' TO F, 'c'
D = 'p':@FM:'q':@FM:'r'
SELECT D
READNEXT K ELSE STOP
N = 'kept'
READLIST L SETTING N THEN CRT 'array after readnext [':CHANGE(L, @FM, '^'):'] [':N:']' ELSE CRT 'else'
READNEXT K FROM L THEN CRT 'next from the variable ':K ELSE CRT 'none'
READNEXT K THEN CRT 'default list still ':K ELSE CRT 'default list is gone'
SELECT D
READNEXT K ELSE STOP
READLIST L FROM 0 THEN CRT 'from 0 [':CHANGE(L, @FM, '^'):']' ELSE CRT 'from 0 else'
SELECT D TO 3
READNEXT K FROM 3 ELSE STOP
READLIST L FROM 3 THEN CRT 'from 3 [':CHANGE(L, @FM, '^'):']' ELSE CRT 'from 3 else'
READNEXT K FROM 3 THEN CRT 'list 3 still ':K ELSE CRT 'list 3 is gone'
SELECT D TO 3
X = 3
READLIST L FROM X THEN CRT 'from a variable holding 3 [':CHANGE(L, @FM, '^'):']' ELSE CRT 'else'
SSELECT F
READNEXT K ELSE STOP
READLIST L THEN CRT 'sselect after readnext [':CHANGE(L, @FM, '^'):']' ELSE CRT 'else'
READNEXT K FROM L THEN CRT 'next from the variable ':K ELSE CRT 'none'
SELECT F
READNEXT K ELSE STOP
L = 'kept'
READLIST L THEN CRT 'file select then' ELSE CRT 'file select else [':L:']'
C = 0
LOOP WHILE READNEXT K DO C += 1 REPEAT
CRT 'keys left for READNEXT ':C
READLIST L THEN CRT 'no list then' ELSE CRT 'no list else'
