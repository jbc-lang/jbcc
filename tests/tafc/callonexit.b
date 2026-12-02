* TAFC PB201214 - recorded on hpz, 2026-12-02
* TAFC-PROBES.md batch 26: CALLONEXIT returns the number of names registered
* so far. A name registers once and keeps its first text; an empty name
* registers nothing; a name no subroutine has is counted and passed over at
* the end, as is one in another case. The subroutine receives the whole text,
* its name first.
CRT 'none yet [':CALLONEXIT(''):']'
CRT 'first [':CALLONEXIT('PRBEXA':@VM:'payload':@VM:1):']'
CRT 'same name [':CALLONEXIT('PRBEXA':@VM:'payload':@VM:2):']'
CRT 'second [':CALLONEXIT('PRBEXB'):']'
CRT 'missing [':CALLONEXIT('PRBEXMISSING'):']'
CRT 'missing again [':CALLONEXIT('PRBEXMISSING':@VM:'x'):']'
CRT 'empty [':CALLONEXIT(''):']'
CRT 'lower case [':CALLONEXIT('prbexb'):']'
CRT 'main'
* tafc-subroutine: PRBEXA
SUBROUTINE PRBEXA(Arg)
COMMON /PRBEXDATA/ Saved
Saved = Arg
CRT 'first callback [':CHANGE(Arg, @VM, ']'):']'
* tafc-subroutine: PRBEXB
SUBROUTINE PRBEXB(Arg)
COMMON /PRBEXDATA/ Saved
CRT 'second callback [':Arg:'] [':CHANGE(Saved, @VM, ']'):']'
