* tafc-emulation: prime
* A position, count or code taken from a number is rounded to the
* PRECISION and then truncated; INT truncates the number as written.
S = 'ABCDEFGH'
PRECISION 0
CRT 'P0 ' : S[1.5] : '|' : S[2.5] : '|' : S[1.45] : '|' : S[1.55] : '|' : INT(1.5) : '|' : INT(2.5) : '|' : INT(-1.5) : '|' : INT(1.45) : '|' : STR('x', 1.5) : '|' : LEFT(S, 1.5) : '|' : FIELD('a.b.c', '.', 1.5) : '|' : SEQ(CHAR(65.5)) : '|' : (S<1.5>) : '|' : MOD(7, 2.5) : '|' : 7 / 2 : '|' : 1.5 + 0
PRECISION 1
CRT 'P1 ' : S[1.5] : '|' : S[2.5] : '|' : S[1.45] : '|' : S[1.55] : '|' : INT(1.5) : '|' : INT(2.5) : '|' : INT(-1.5) : '|' : INT(1.45) : '|' : STR('x', 1.5) : '|' : LEFT(S, 1.5) : '|' : FIELD('a.b.c', '.', 1.5) : '|' : SEQ(CHAR(65.5)) : '|' : (S<1.5>) : '|' : MOD(7, 2.5) : '|' : 7 / 2 : '|' : 1.5 + 0
PRECISION 4
CRT 'P4 ' : S[1.5] : '|' : S[2.5] : '|' : S[1.45] : '|' : S[1.55] : '|' : INT(1.5) : '|' : INT(2.5) : '|' : INT(-1.5) : '|' : INT(1.45) : '|' : STR('x', 1.5) : '|' : LEFT(S, 1.5) : '|' : FIELD('a.b.c', '.', 1.5) : '|' : SEQ(CHAR(65.5)) : '|' : (S<1.5>) : '|' : MOD(7, 2.5) : '|' : 7 / 2 : '|' : 1.5 + 0
