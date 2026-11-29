* tafc-emulation: prime
* TAFC-CROSSCHECK.md: a MAT parameter read with fewer subscripts than the
* caller's matrix has: the missing subscripts are 1.
DIM A(3,2)
MAT A = ''
A(1,1) = 'a11' ; A(1,2) = 'a12' ; A(2,1) = 'a21' ; A(3,2) = 'a32'
CALL PRBRANK(MAT A)
CRT "after [" : A(1,2) : "][" : A(2,1) : "]"
* tafc-subroutine: PRBRANK
SUBROUTINE PRBRANK(MAT X)
FOR I = 1 TO 3
  CRT I : " [" : X(I) : "]"
NEXT I
X(2) = 'w2'
CRT "[" : X(2) : "]"
RETURN
END
