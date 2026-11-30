* tafc-emulation: prime
* INPUT with nothing left to read stops with STDIN and status 6. Without a
* terminal INPUT writes neither the prompt nor the @(x,y) cursor move.
PROMPT ':'
DATA 'abc'
INPUT @(5,5):X
CRT '[' : X : ']'
CRT 'before'
INPUT @(3,3):Y,5
CRT 'not reached'
