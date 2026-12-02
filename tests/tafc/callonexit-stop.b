* TAFC PB201214 - recorded on hpz, 2026-12-02
* TAFC-PROBES.md batch 26: the subroutine CALLONEXIT names runs when the
* program ends with STOP.
CRT 'first [':CALLONEXIT('PRBEYSTOP':@VM:'stop'):']'
CRT 'main'
STOP
* tafc-subroutine: PRBEYSTOP
SUBROUTINE PRBEYSTOP(Arg)
CRT 'callback [':CHANGE(Arg, @VM, ']'):']'
