* tafc-emulation: prime
* TAFC-PROBES.md batch 25: MAT A = x makes element 0 '', whatever x is, in
* a local and in a COMMON matrix, so that MATBUILD from a cleared matrix
* is '' (T24 clears R.NEW this way and tests the record against ''). MAT
* A = MAT B copies element 0. A COMMON matrix starts out with 0 in every
* element, element 0 too.
* jbcc-options: --memory-file PROBE.F
COMMON /ZEROPROBE/ M(5)
DIM L(5), C(5)
EXECUTE 'CREATE-FILE PROBE.F 1 1' CAPTURING JUNK
OPEN 'PROBE.F' TO F ELSE STOP 201, 'PROBE.F'
CRT 'common at the start [':M(0):'] [':M(1):']'
MATBUILD R FROM M
CRT 'common untouched [':CHANGE(R, @FM, '^'):']'
MAT M = ''
CRT 'common after MAT [':M(0):']'
MATBUILD R FROM M
CRT 'common cleared [':CHANGE(R, @FM, '^'):']'
M(2) = 'x'
MATBUILD R FROM M
CRT 'common with element 2 [':CHANGE(R, @FM, '^'):']'
MATPARSE M FROM 'a':@FM:'b':@FM:'c':@FM:'d':@FM:'e':@FM:'f':@FM:'g'
CRT 'element 0 after a long parse [':CHANGE(M(0), @FM, '^'):']'
MAT M = ''
MATBUILD R FROM M
CRT 'cleared after it [':CHANGE(R, @FM, '^'):'] element 0 [':CHANGE(M(0), @FM, '^'):']'
M(0) = 0
MATBUILD R FROM M
CRT 'element 0 set to 0 [':CHANGE(R, @FM, '^'):']'
CRT 'local at the start ':UNASSIGNED(L(0)):UNASSIGNED(L(1))
L(0) = 7
MAT L = ''
CRT 'local after MAT ':UNASSIGNED(L(0)):' [':L(0):']'
L(0) = 7
MAT L = 'k'
CRT 'local after MAT k ':UNASSIGNED(L(0)):' [':L(0):']'
MATBUILD R FROM L
CRT 'local k [':CHANGE(R, @FM, '^'):']'
MAT C = 'c'
C(0) = 9
MAT L = MAT C
CRT 'after MAT copy ':UNASSIGNED(L(0)):' [':L(0):']'
MAT C = ''
MAT L = MAT C
CRT 'after MAT copy of a cleared one ':UNASSIGNED(L(0)):' [':L(0):']'
WRITE 'a':@FM:'b':@FM:'c':@FM:'d':@FM:'e':@FM:'f':@FM:'g' TO F, 'k'
MATREAD M FROM F, 'k' ELSE CRT 'no record'
CRT 'element 0 after MATREAD [':CHANGE(M(0), @FM, '^'):']'
MAT M = ''
M(0) = 'z'
MATWRITE M TO F, 'k4'
READ X FROM F, 'k4' ELSE X = 'none'
CRT 'written with element 0 [':CHANGE(X, @FM, '^'):']'
