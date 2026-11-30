* tafc-emulation: prime
* Fewer subscripts than dimensions take the rest as 1, and a local DIM can
* change the number of dimensions.
DIM V(2, 3, 4)
MAT V = 1
V(1,2,1) *= 2
CRT V(1,2,1)
CRT V(1,2)
CRT V(1)
V(2) = 'x'
CRT V(2,1,1)
DIM C(99)
MAT C = ''
CRT INMAT(C)
DIM C(100,2)
CRT FMT(INMAT(C), 'MCP')
C(3,2) = 'y'
CRT C(3,2)
