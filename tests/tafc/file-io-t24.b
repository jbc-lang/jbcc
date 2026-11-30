* tafc-emulation: prime
* TAFC-PROBES.md batch 5: the file statements T24 uses most, with their
* ELSE paths: READ, READV, MATREAD, WRITE, WRITEV, MATWRITE, READU and
* RELEASE, DELETE, CLEARFILE, SELECT and READNEXT. Marks show as ^ (FM)
* and ] (VM); selected keys are sorted, since a hashed file has no order.
* jbcc-options: --memory-file PROBE.F
EXECUTE 'CREATE-FILE PROBE.F 1 1' CAPTURING JUNK
OPEN 'NO.SUCH.FILE' TO X THEN CRT 'open missing then' ELSE CRT 'open missing else'
OPEN 'PROBE.F' TO F ELSE STOP 201, 'PROBE.F'
CLEARFILE F
WRITE 'a' : @FM : 'b' : @VM : 'c' : @FM : 'd' TO F, 'K1'
WRITE '' TO F, 'K2'
WRITE 'x' : @FM TO F, 'K3'
R = 'old'
READ R FROM F, 'K1' THEN L = 'K1 then' ELSE L = 'K1 else' ; GOSUB SHOW
READ R FROM F, 'K2' THEN L = 'K2 then' ELSE L = 'K2 else' ; GOSUB SHOW
READ R FROM F, 'K3' THEN L = 'K3 then' ELSE L = 'K3 else' ; GOSUB SHOW
R = 'old'
READ R FROM F, 'NONE' THEN L = 'none then' ELSE L = 'none else' ; GOSUB SHOW
R = 'old'
READ R FROM F, '' THEN L = 'empty key then' ELSE L = 'empty key else' ; GOSUB SHOW
FOR N = 0 TO 4
   R = 'old'
   READV R FROM F, 'K1', N THEN L = 'readv ' : N : ' then' ELSE L = 'readv ' : N : ' else' ; GOSUB SHOW
NEXT N
R = 'old'
READV R FROM F, 'NONE', 1 THEN L = 'readv none then' ELSE L = 'readv none else' ; GOSUB SHOW
R = 'old'
READV R FROM F, 'NONE', 0 THEN L = 'readv none 0 then' ELSE L = 'readv none 0 else' ; GOSUB SHOW
DIM M(2)
M(1) = 'm1' ; M(2) = 'm2'
MATREAD M FROM F, 'K1' THEN L = 'matread then' ELSE L = 'matread else'
R = M(1) : '|' : M(2) ; GOSUB SHOW
M(1) = 'm1' ; M(2) = 'm2'
MATREAD M FROM F, 'NONE' THEN L = 'matread none then' ELSE L = 'matread none else'
R = M(1) : '|' : M(2) ; GOSUB SHOW
DIM W(4)
MATREAD W FROM F, 'K3' ELSE NULL
R = W(1) : '|' : W(2) : '|' : W(3) : '|' : W(4) ; L = 'matread short' ; GOSUB SHOW
W(1) = 'w1' ; W(2) = '' ; W(3) = 'w3' ; W(4) = ''
MATWRITE W TO F, 'K4'
READ R FROM F, 'K4' ELSE R = 'missing' ; L = 'matwrite' ; GOSUB SHOW
WRITEV 'v' TO F, 'K5', 3
READ R FROM F, 'K5' ELSE R = 'missing' ; L = 'writev new' ; GOSUB SHOW
WRITEV 'z' TO F, 'K1', 2
READ R FROM F, 'K1' ELSE R = 'missing' ; L = 'writev existing' ; GOSUB SHOW
READU R FROM F, 'K1' LOCKED CRT 'locked' THEN L = 'readu then' ELSE L = 'readu else' ; GOSUB SHOW
CRT 'recordlocked ' : RECORDLOCKED(F, 'K1')
READU R FROM F, 'K1' LOCKED CRT 'locked again' THEN L = 'readu again then' ELSE L = 'readu again else' ; GOSUB SHOW
RELEASE F, 'K1'
CRT 'released ' : RECORDLOCKED(F, 'K1')
R = 'old'
READU R FROM F, 'NEW' LOCKED CRT 'locked' THEN L = 'readu new then' ELSE L = 'readu new else' ; GOSUB SHOW
CRT 'new locked ' : RECORDLOCKED(F, 'NEW')
WRITE 'n' TO F, 'NEW'
CRT 'after write ' : RECORDLOCKED(F, 'NEW')
DELETE F, 'K2'
READ R FROM F, 'K2' THEN L = 'deleted then' ELSE L = 'deleted else' ; GOSUB SHOW
DELETE F, 'NONE'
CRT 'delete none ok'
SELECT F
K = ''
LOOP
   READNEXT ID ELSE EXIT
   K<-1> = ID
REPEAT
K = SORT(K) ; CONVERT @FM TO ',' IN K ; CRT 'keys ' : K
SELECT F TO LIST
READNEXT ID FROM LIST THEN CRT 'list then' ELSE CRT 'list else'
CLEARFILE F
SELECT F
READNEXT ID THEN CRT 'after clear then ' : ID ELSE CRT 'after clear else'
STOP
SHOW:
   CONVERT @FM : @VM TO '^]' IN R
   CRT L : ' [' : R : ']'
RETURN
