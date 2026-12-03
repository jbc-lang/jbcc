* tafc-emulation: prime
* TAFC-DEEP-DIVE.md section 5: CLOSE of a variable that holds no file does
* nothing; with ON ERROR it takes the clause.
F = 5
CLOSE F
CRT 'after number'
CLOSE G
CRT 'after unassigned'
H = ''
CLOSE H
CRT 'after empty'
CLOSE F, H
CRT 'after two'
CLOSE F ON ERROR CRT 'on error'
CRT 'end'
