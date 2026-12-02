* TAFC PB201214 - recorded on hpz, 2026-12-02
* TAFC-PROBES.md batch 26: the subroutine CALLONEXIT names runs when the
* program ends with ABORT.
CRT 'first [':CALLONEXIT('PRBEYABORT':@VM:'abort'):']'
CRT 'main'
ABORT
* tafc-subroutine: PRBEYABORT
SUBROUTINE PRBEYABORT(Arg)
CRT 'callback [':CHANGE(Arg, @VM, ']'):']'
