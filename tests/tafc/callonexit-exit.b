* TAFC PB201214 - recorded on hpz, 2026-12-02
* TAFC-PROBES.md batch 26: the subroutine CALLONEXIT names runs when the
* program ends with EXIT(7).
CRT 'first [':CALLONEXIT('PRBEYEXIT':@VM:'exit'):']'
CRT 'main'
EXIT(7)
* tafc-subroutine: PRBEYEXIT
SUBROUTINE PRBEYEXIT(Arg)
CRT 'callback [':CHANGE(Arg, @VM, ']'):']'
