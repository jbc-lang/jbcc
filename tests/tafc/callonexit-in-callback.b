* TAFC PB201214 - recorded on hpz, 2026-12-02
* TAFC-PROBES.md batch 26: names registered while the exit subroutines run
* are counted from 1 again and are not called.
COMMON /PRBEZDATA/ Rounds
Rounds = 0
CRT 'first [':CALLONEXIT('PRBEZA':@VM:'start'):']'
CRT 'second [':CALLONEXIT('PRBEZB'):']'
CRT 'main'
* tafc-subroutine: PRBEZA
SUBROUTINE PRBEZA(Arg)
COMMON /PRBEZDATA/ Rounds
Rounds += 1
CRT 'callback A ':Rounds:' [':CHANGE(Arg, @VM, ']'):']'
CRT 'itself again [':CALLONEXIT('PRBEZA':@VM:'round ':Rounds):']'
CRT 'the other again [':CALLONEXIT('PRBEZB':@VM:'from A ':Rounds):']'
CRT 'a new one [':CALLONEXIT('PRBEZC':@VM:Rounds):']'
* tafc-subroutine: PRBEZB
SUBROUTINE PRBEZB(Arg)
CRT 'callback B [':CHANGE(Arg, @VM, ']'):']'
* tafc-subroutine: PRBEZC
SUBROUTINE PRBEZC(Arg)
CRT 'callback C [':CHANGE(Arg, @VM, ']'):']'
