* tafc-emulation: prime
* OCONV R range tests take the value's integer part, truncated toward zero, a
* lone point as 0; FMT with a precision takes a lone point as 0 and a lone
* minus as -0 (TAFC PB201214).
L = '.5' : @FM : '0.5' : @FM : '1.5' : @FM : '5' : @FM : '-.5' : @FM : '10.5' : @FM : '.' : @FM : '0' : @FM : '1' : @FM : '10'
FOR I = 1 TO DCOUNT(L, @FM)
   T = L<I>
   CRT 'r' : I : ' ' : T : ' [' : OCONV(T, 'R1,10') : '] [' : OCONV(T, 'R0,1') : '] [' : OCONV(T, 'R-1,0') : ']'
NEXT I
F = '-' : @FM : '+' : @FM : '.' : @FM : '-.' : @FM : '- ' : @FM : 'x'
FOR I = 1 TO DCOUNT(F, @FM)
   T = F<I>
   CRT 'f' : I : ' [' : FMT(T, 'R2D') : '] [' : FMT(T, 'R2') : '] [' : FMT(T, 'L2') : '] [' : FMT(T, '8R2') : '] [' : FMT(T, 'R2C') : '] [' : FMT(T, '2') : '] [' : FMT(T, 'R') : ']'
NEXT I
X = '1' ; Y = '1' ; Z = 'ab'
CRT '[' : OCONV(INSERT(X, -1; Y), 'MCP') : '] [' : OCONV(INSERT(X, -1; X), 'MCP') : '] [' : OCONV(INSERT(Z, -1; 'ab'), 'MCP') : '] [' : OCONV(INSERT(Z, -1; Z), 'MCP') : '] [' : OCONV(INSERT(Z:'', -1; 'ab'), 'MCP') : ']'
