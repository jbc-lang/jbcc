* tafc-emulation: prime
* REPLACE, INSERT and DELETE positions (TAFC-PROBES.md W2): <f,0,s> reads the
* field as subvalues alone; field 0 builds the element as in an empty
* field 1 and prepends it; INSERT <0,0,s> is <1,1,s>, and past the last
* field pads subvalues; a position past 64 bits is 0; DELETE rounds at
* the PRECISION. Assignment follows REPLACE.
SA = 'a' ; SB = 'a':@VM:'b' ; SC = 'a':@FM:'b':@VM:'c':@SM:'d' ; SE = ''
CRT 'R B 1,0,1 ' : OCONV(REPLACE(SB, 1, 0, 1; 'N'), 'MCP')
CRT 'R B 1,0,-1 ' : OCONV(REPLACE(SB, 1, 0, -1; 'N'), 'MCP')
CRT 'R B 1,0,2 ' : OCONV(REPLACE(SB, 1, 0, 2; 'N'), 'MCP')
CRT 'R C 2,0,1 ' : OCONV(REPLACE(SC, 2, 0, 1; 'N'), 'MCP')
CRT 'R C 2,0,2 ' : OCONV(REPLACE(SC, 2, 0, 2; 'N'), 'MCP')
CRT 'R C 2,0,-1 ' : OCONV(REPLACE(SC, 2, 0, -1; 'N'), 'MCP')
CRT 'R A 0,0,0 ' : OCONV(REPLACE(SA, 0, 0, 0; 'N'), 'MCP')
CRT 'R A 0,3,0 ' : OCONV(REPLACE(SA, 0, 3, 0; 'N'), 'MCP')
CRT 'R A 0,3,2 ' : OCONV(REPLACE(SA, 0, 3, 2; 'N'), 'MCP')
CRT 'R C 0,2,0 ' : OCONV(REPLACE(SC, 0, 2, 0; 'N'), 'MCP')
CRT 'R C 0,-1,0 ' : OCONV(REPLACE(SC, 0, -1, 0; 'N'), 'MCP')
CRT 'I A 0,0,-1 ' : OCONV(INSERT(SA, 0, 0, -1; 'N'), 'MCP')
CRT 'I C 0,0,-1 ' : OCONV(INSERT(SC, 0, 0, -1; 'N'), 'MCP')
CRT 'I C 2,0,-1 ' : OCONV(INSERT(SC, 2, 0, -1; 'N'), 'MCP')
CRT 'I C 1,0,-1 ' : OCONV(INSERT(SC, 1, 0, -1; 'N'), 'MCP')
CRT 'I E -1,3,0 ' : OCONV(INSERT(SE, -1, 3, 0; 'N'), 'MCP')
CRT 'I E -1,3,2 ' : OCONV(INSERT(SE, -1, 3, 2; 'N'), 'MCP')
CRT 'I A -1,3,0 ' : OCONV(INSERT(SA, -1, 3, 0; 'N'), 'MCP')
CRT 'I E 2,3,0 ' : OCONV(INSERT(SE, 2, 3, 0; 'N'), 'MCP')
X = SB ; X<1,0,1> = 'N' ; CRT 'A B 1,0,1 ' : OCONV(X, 'MCP')
X = SC ; X<2,0,-1> = 'N' ; CRT 'A C 2,0,-1 ' : OCONV(X, 'MCP')
X = SA ; X<0,3,0> = 'N' ; CRT 'A A 0,3,0 ' : OCONV(X, 'MCP')
X = SC ; X<2,0,2> = 'N' ; CRT 'A C 2,0,2 ' : OCONV(X, 'MCP')
CRT 'I C 2,0,2 ' : OCONV(INSERT(SC, 2, 0, 2; 'N'), 'MCP')
CRT 'I C 2,0,3 ' : OCONV(INSERT(SC, 2, 0, 3; 'N'), 'MCP')
CRT 'I C 1,0,2 ' : OCONV(INSERT(SC, 1, 0, 2; 'N'), 'MCP')
CRT 'I C 3,0,2 ' : OCONV(INSERT(SC, 3, 0, 2; 'N'), 'MCP')
CRT 'I C 4,0,2 ' : OCONV(INSERT(SC, 4, 0, 2; 'N'), 'MCP')
CRT 'I C 3,0,1 ' : OCONV(INSERT(SC, 3, 0, 1; 'N'), 'MCP')
CRT 'I C 3,0,-1 ' : OCONV(INSERT(SC, 3, 0, -1; 'N'), 'MCP')
CRT 'I A 0,0,2 ' : OCONV(INSERT(SA, 0, 0, 2; 'N'), 'MCP')
CRT 'I A 0,0,1 ' : OCONV(INSERT(SA, 0, 0, 1; 'N'), 'MCP')
CRT 'I A 0,2,0 ' : OCONV(INSERT(SA, 0, 2, 0; 'N'), 'MCP')
CRT 'I A 0,2,2 ' : OCONV(INSERT(SA, 0, 2, 2; 'N'), 'MCP')
CRT 'R A huge,0,3 ' : OCONV(REPLACE(SA, '99999999999999999999', 0, 3; 'N'), 'MCP')
CRT 'R A -huge,2,0 ' : OCONV(REPLACE(SA, '-99999999999999999999', 2, 0; 'N'), 'MCP')
CRT 'I A huge,0,0 ' : OCONV(INSERT(SA, '99999999999999999999', 0, 0; 'N'), 'MCP')
PRECISION 0
CRT 'D 1.5 ' : OCONV(DELETE(SC, 1.5, 0, 0), 'MCP')
CRT 'D 2,1.5 ' : OCONV(DELETE(SC, 2, 1.5, 0), 'MCP')
CRT OCONV(INSERT('ABC def', -1, '', 2; -1), 'MCP') : '|' : OCONV(INSERT('1', -1, '', 2; @FM:'y'), 'MCP') : '|' : OCONV(INSERT('-0', -1, '', 3; 10), 'MCP') : '|' : OCONV(INSERT('', -1, '', 2; 'n'), 'MCP')
PRECISION 2
CRT OCONV(DELETE(5:@FM:'':@FM:7, '2', '0.000001', -1), 'MCP')
CRT OCONV(DELETE(5:@FM:'x':@FM:7, 2, 0, -1), 'MCP')
CRT OCONV(DELETE(5:@FM:'x':@FM:7, 2, 0, 1), 'MCP')
CRT OCONV(DELETE(5:@FM:'x':@SM:'y':@FM:7, 2, 0, 2), 'MCP')
CRT OCONV(REPLACE(1.5, -0.5, 0, 0; 'N'), 'MCP') : '|' : OCONV(INSERT('a', -0.5, 0, 0; 'N'), 'MCP') : '|' : OCONV(REPLACE('a', 1, -0.5, 0; 'N'), 'MCP')
PRECISION 2
CRT '[' : DELETE('5.', 1, '99999999999999999999', -1) : '|' : DELETE('12abc', 1.5, '99999999999999999999', 1.5) : ']'
