* tafc-emulation: prime
* TAFC-PROBES.md batch 8: select lists as T24 uses them: SELECT and SSELECT
* of a file and of a dynamic array, to the default list and to a list
* variable, READNEXT, READLIST, FORMLIST, WRITELIST, GETLIST, DELETELIST,
* CLEARSELECT and CLEARSELECT ALL, @SELECTED and SYSTEM(11), and STATUS()
* after READ, READU, READV, MATREAD and MATREADU of a missing record (set
* to 1 before each) and after OPEN of a missing file.
* jbcc-options: --memory-file PROBE.L
EXECUTE 'CREATE-FILE PROBE.L 1 1' CAPTURING JUNK
OPEN 'PROBE.L' TO F ELSE STOP 201, 'PROBE.L'
CLEARFILE F
WRITE 'c1' TO F, 'C' ; WRITE 'a1' TO F, 'A' ; WRITE 'b1' TO F, 'B' ; WRITE '10' TO F, '10' ; WRITE '9' TO F, '9'
SSELECT F TO L
K = '' ; LOOP WHILE READNEXT ID FROM L DO K := ID : ' ' REPEAT
CRT 'sselect to [' : K : '] ' : @SELECTED
SSELECT F
CRT 'sselect ' : @SELECTED : ' ' : SYSTEM(11)
K = '' ; LOOP WHILE READNEXT ID DO K := ID : ' ' REPEAT
CRT 'default [' : K : '] ' : @SELECTED
SELECT F
CRT 'select ' : @SELECTED
CLEARSELECT
CRT 'clearselect ' : @SELECTED
SELECT F TO L2
READNEXT ID FROM L2 THEN CRT 'first ok' ELSE CRT 'first none'
CLEARSELECT L2
READNEXT ID FROM L2 THEN CRT 'after clear ' : ID ELSE CRT 'after clear none'
SSELECT F TO L3
SSELECT F
CLEARSELECT ALL
CRT 'all ' : @SELECTED
READNEXT ID FROM L3 THEN CRT 'all l3 ' : ID ELSE CRT 'all l3 none'
READNEXT ID THEN CRT 'all 0 ' : ID ELSE CRT 'all 0 none'
D = 'x' : @FM : 'y' : @FM : 'z'
SELECT D TO L4
K = '' ; LOOP WHILE READNEXT ID FROM L4 DO K := ID : ' ' REPEAT
CRT 'array [' : K : '] ' : @SELECTED
D = ''
SELECT D TO L7
READNEXT ID FROM L7 THEN CRT 'empty ' : ID ELSE CRT 'empty none'
SSELECT F
READLIST R THEN CONVERT @FM TO '^' IN R ; CRT 'readlist ' : R : ' ' : @SELECTED ELSE CRT 'readlist none'
READLIST R THEN CRT 'again ' : R ELSE CONVERT @FM TO '^' IN R ; CRT 'again none ' : R
SSELECT F
READNEXT ID ELSE NULL
READNEXT ID ELSE NULL
CRT 'countdown ' : @SELECTED
LOOP WHILE READNEXT ID DO REPEAT
READLIST R THEN CRT 'drained ' : R ELSE CRT 'drained none'
D = 'u' : @FM : '' : @FM : 'w' : @FM
SELECT D
CRT 'empties ' : @SELECTED
K = '' ; LOOP WHILE READNEXT ID DO K := '<' : ID : '>' REPEAT
CRT 'readnext empties ' : K
SELECT D
READLIST R SETTING N THEN CONVERT @FM TO '^' IN R ; CRT 'readlist empties [' : R : '] [' : N : ']'
D = 'x' : @FM : 'y'
FORMLIST D
CRT 'formlist ' : @SELECTED : ' ' : SYSTEM(11)
READNEXT ID THEN CRT 'formlist next ' : ID ELSE CRT 'formlist none'
FORMLIST D TO L5
READNEXT ID FROM L5 THEN CRT 'formlist to ' : ID ELSE CRT 'formlist to none'
WRITELIST D ON 'PROBE.LIST'
CRT 'writelist ' : STATUS()
GETLIST 'PROBE.LIST' TO L6 SETTING N THEN CRT 'getlist ' : N ELSE CRT 'getlist else'
READNEXT ID FROM L6 THEN CRT 'getlist next ' : ID ELSE CRT 'getlist next none'
GETLIST 'PROBE.LIST' THEN READLIST R THEN CONVERT @FM TO '^' IN R ; CRT 'getlist 0 ' : R
GETLIST 'NO.LIST' TO L8 THEN CRT 'missing then' ELSE CRT 'missing else'
DELETELIST 'PROBE.LIST'
GETLIST 'PROBE.LIST' TO L8 THEN CRT 'deleted then' ELSE CRT 'deleted else'
DIM M(2)
X = ICONV('x', 'MD0') ; R = 'old' ; READ R FROM F, 'NONE' THEN CRT 'read then' ELSE CRT 'read else [' : R : '] ' : STATUS()
X = ICONV('x', 'MD0') ; R = 'old' ; READU R FROM F, 'NONE' THEN CRT 'readu then' ELSE CRT 'readu else [' : R : '] ' : STATUS()
RELEASE
X = ICONV('x', 'MD0') ; MAT M = 'old' ; MATREAD M FROM F, 'NONE' THEN CRT 'matread then' ELSE CRT 'matread else [' : M(1) : '] ' : STATUS()
X = ICONV('x', 'MD0') ; MAT M = 'old' ; MATREADU M FROM F, 'NONE' THEN CRT 'matreadu then' ELSE CRT 'matreadu else [' : M(1) : '] ' : STATUS()
RELEASE
MATREADU M FROM F, 'A' THEN CRT 'matreadu ' : M(1) : ' ' : STATUS() ELSE CRT 'matreadu else'
RELEASE
X = ICONV('x', 'MD0') ; READ R FROM F, 'NONE' SETTING E THEN CRT 'then' ELSE CRT 'setting ' : E : ' ' : STATUS()
X = ICONV('x', 'MD0') ; READV R FROM F, 'NONE', 1 THEN CRT 'then' ELSE CRT 'readv ' : STATUS()
OPEN 'NO.FILE' TO G THEN NULL ELSE CRT 'open ' : STATUS()
K = 'first' : @FM : '' : @FM : 'last' : @FM : ''
FORMLIST K TO L SETTING N
S = '' ; LOOP WHILE READNEXT I FROM L DO S := '[' : I : ']' REPEAT
CRT 'formlist setting ' : N : ' ' : S
A = @AM : 'a' : @VM : 'b' : @AM : @AM
SELECT A TO L
S = '' ; LOOP WHILE READNEXT I FROM L DO S := '[' : I : ']' REPEAT
CRT 'values ' : S
D = 'p' : @VM : 'q' : @FM : 'r'
SELECT D TO L
S = '' ; LOOP WHILE READNEXT I, V FROM L DO S := '[' : I : '/' : V : ']' REPEAT
CRT 'with value ' : S
A = 'x' : @AM : @AM : @AM
L = A
S = '' ; LOOP WHILE READNEXT I FROM L DO S := '[' : I : ']' REPEAT
CRT 'variable ' : S
