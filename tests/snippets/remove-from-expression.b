* REMOVE from an expression takes its first element each time. TAFC
* PB201214 stops with a segmentation violation on REMOVE from a constant
* expression, and reads D before the REMOVE on its left sets it (it
* evaluates the operands of ":" from right to left).
List = 'first':@FM:'second'
D = 9
CRT D:':':REMOVE(List,D):':':D
DIM M(1)
M(1) = 'one':@TM:'two'
CRT REMOVE(M(1):'tail',D),D
CRT REMOVE('left':@VM:'right',D),D
