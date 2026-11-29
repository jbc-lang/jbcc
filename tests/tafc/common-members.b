* tafc-emulation: prime
* TAFC-CROSSCHECK.md: units that declare a named COMMON block with fewer or
* more members share the members they have in common, by position.
COMMON /PRBM/ A, B, C
A = "a" ; B = "b" ; C = "c"
CALL PRBFEW
CALL PRBMORE
CRT "main [" : A : "][" : B : "][" : C : "]"
* tafc-subroutine: PRBFEW
SUBROUTINE PRBFEW
COMMON /PRBM/ X, Y
CRT "few [" : X : "][" : Y : "]"
Y = "y"
RETURN
END
* tafc-subroutine: PRBMORE
SUBROUTINE PRBMORE
COMMON /PRBM/ P, Q, R, S
CRT "more [" : P : "][" : Q : "][" : R : "][" : S : "]"
S = "s"
R = "r"
RETURN
END
