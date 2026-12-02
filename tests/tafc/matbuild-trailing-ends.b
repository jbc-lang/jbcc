* tafc-emulation: prime
* TAFC-PROBES.md batch 25: MATBUILD and MATWRITE drop the delimiters
* their text ends with, so trailing empty elements are left out with or
* without an end position, and so is a last element that is the delimiter.
* WRITE keeps them.
* jbcc-options: --memory-file PROBE.F
EXECUTE 'CREATE-FILE PROBE.F 1 1' CAPTURING JUNK
OPEN 'PROBE.F' TO F ELSE STOP 201, 'PROBE.F'
DIM L(5)
MAT L = ''
L(2) = 'x'
MATBUILD R FROM L, 1, 3
CRT '1 to 3 [':CHANGE(R, @FM, '^'):']'
R = 'old'
MATBUILD R FROM L, 3, 4
CRT '3 to 4 [':CHANGE(R, @FM, '^'):']'
MATBUILD R FROM L, 1, -1
CRT '1 to -1 [':CHANGE(R, @FM, '^'):']'
MATBUILD R FROM L, 1, 4 USING @VM
CRT '1 to 4 value marks [':CHANGE(R, @VM, ']'):']'
L(3) = @FM
MATBUILD R FROM L, 1, 4
CRT 'an element that is a mark [':CHANGE(R, @FM, '^'):']'
L(3) = @VM
MATBUILD R FROM L, 1, 4
CRT 'an element that is a value mark [':CHANGE(CHANGE(R, @FM, '^'), @VM, ']'):']'
L(3) = ''
MATWRITE L TO F, 'k1'
READ X FROM F, 'k1' ELSE X = 'none'
CRT 'written [':CHANGE(X, @FM, '^'):']'
MAT L = ''
MATWRITE L TO F, 'k2'
READ X FROM F, 'k2' ELSE X = 'none'
CRT 'written empty [':CHANGE(X, @FM, '^'):']'
WRITE 'a':@FM:@FM TO F, 'w'
READ X FROM F, 'w' ELSE X = 'none'
CRT 'plain write [':CHANGE(X, @FM, '^'):']'
MATPARSE L FROM 'a':@FM:'b':@FM:'c':@FM:'d':@FM:'e':@FM:'f':@FM:'g'
MATBUILD R FROM L
CRT 'after a long parse [':CHANGE(R, @FM, '^'):']'
MATBUILD R FROM L, 1, 2
CRT 'after a long parse 1 to 2 [':CHANGE(R, @FM, '^'):']'
MAT L = ''
MATBUILD R FROM L
CRT 'cleared [':CHANGE(R, @FM, '^'):']'
