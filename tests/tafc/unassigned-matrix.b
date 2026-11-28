* tafc-emulation: prime
* TAFC-CROSSCHECK.md: MATBUILD and MAT copy take an unassigned element as ''.
DIM X(3)
X(2) = "b"
MATBUILD R FROM X
CRT "build [" : CHANGE(R, @FM, "^") : "]"
DIM Y(3)
MAT Y = MAT X
CRT "copy [" : Y(1) : "][" : Y(2) : "]"
