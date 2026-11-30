* tafc-emulation: prime
* Group 1 (TAFC-PROBES.md batch 14): file keywords T24 uses and no probe
* had: CLOSE, INMAT after MATREAD and MATPARSE, FILEINFO, READVU, WRITEU,
* and a function declared with DEFFUN. A READ after CLOSE traps in TAFC,
* and FILEINFO(F, 1) gives system details, so they are left out.
* jbcc-options: --memory-file PROBE.G
DEFFUN PRBTWICE(X)
EXECUTE 'CREATE-FILE PROBE.G 1 1' CAPTURING JUNK
OPEN 'PROBE.G' TO F ELSE STOP 201, 'PROBE.G'
CLEARFILE F
WRITE 'a' : @FM : 'b' : @FM : 'c' TO F, 'K1'
DIM M(2), N(5)
MATREAD M FROM F, 'K1' THEN CRT 'matread ' : INMAT() : ' ' : M(0)
MATREAD N FROM F, 'K1' THEN CRT 'matread n ' : INMAT()
MATREAD N FROM F, 'NONE' ELSE CRT 'missing ' : INMAT()
MATPARSE N FROM 'x' : @FM : 'y' ; CRT 'matparse ' : INMAT()
CRT 'fileinfo ' : FILEINFO(F, 0) : ' ' : FILEINFO('x', 0)
READVU V FROM F, 'K1', 2 THEN CRT 'readvu ' : V : ' ' : RECORDLOCKED(F, 'K1') ELSE CRT 'readvu else'
WRITEU 'z' TO F, 'K1'
CRT 'writeu ' : RECORDLOCKED(F, 'K1')
WRITE 'w' TO F, 'K1'
CRT 'write ' : RECORDLOCKED(F, 'K1')
READVU V FROM F, 'NONE', 1 THEN CRT 'readvu none then' ELSE CRT 'readvu none else [' : V : '] ' : RECORDLOCKED(F, 'NONE')
RELEASE
CLOSE F
CRT 'closed'
CRT 'twice ' : PRBTWICE(21) : ' ' : PRBTWICE('')
* tafc-subroutine: PRBTWICE
FUNCTION PRBTWICE(X)
RETURN X * 2
END
