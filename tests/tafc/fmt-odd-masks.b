* tafc-emulation: prime
* FMT masks TAFC PB201214 reads without stopping: a fill with no count is
* one column, a width of 0 leaves the text, and characters it cannot read
* take the place of the result.
DIM M(7)
M(1) = 'R2Q' ; M(2) = 'L4Q' ; M(3) = "3'xx'R" ; M(4) = 'R%' ; M(5) = 'R2,%' ; M(6) = '0T' ; M(7) = 'R?'
FOR I = 1 TO 7
   CRT M(I) : ' [' : FMT(42, M(I)) : ']'
NEXT I
CRT '[' : FMTS('', 'R?') : ']'
