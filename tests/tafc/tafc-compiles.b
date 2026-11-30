* tafc-emulation: prime
* Statements jbccom compiles that jbcc used to reject.
CRT ASSIGNED(2) : UNASSIGNED(2) : ASSIGNED(1 + 2)
X = 1
CRT ASSIGNED(X + 1) : UNASSIGNED(X + 1)
Text = 'abc' ; Text[1] += 1 ; CRT '[' : Text : ']'
T2 = '5bc' ; T2[1] += 1 ; CRT '[' : T2 : ']'
T3 = '5bc' ; T3[2, 1] -= 1 ; CRT '[' : T3 : ']'
T4 = 'xyz' ; T4[1, 1] := '!' ; CRT '[' : T4 : ']'
* Unassigned variables are runtime warnings, not compile errors.
DEL R<1> ; CRT '[' : R : ']'
Count++ ; CRT Count
CRT --Other ; CRT Other
REMOVE V FROM Missing SETTING D ; CRT '[' : V : ']' : D
Y = REMOVE(Gone, E) ; CRT '[' : Y : ']' : E
DIM M(2)
OPEN '', 'NO.SUCH.FILE' TO F ELSE CRT 'no file'
CRT 'done'
EQU LAST TO 2,
