* tafc-emulation: prime
* REUSE of a single value is just the value outside a REUSE operation, and a
* tighter operator after REUSE takes the value before the REUSE operator.
CRT REUSE(2) + 3
CRT 2 * REUSE(3) ^ 4
X = 7
CRT REUSE(X) - 1
CRT REUSE(1:@VM:2) + 10
CRT '[' : REUSE('') : ']'
