* tafc-emulation: prime
* A matrix subscript out of range stops with ARRAY_SUBS.
DIM A(3)
A(3) = 'last'
CRT A(3)
CRT A(4)
CRT 'not reached'
