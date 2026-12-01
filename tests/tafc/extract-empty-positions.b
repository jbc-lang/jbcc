* tafc-emulation: prime
* '' as a count or position is 0, as in X<2, ''> (TAFC PB201214).
* EXTRACT(R, 2, '') is R<2>. Text and arrays read stale numbers in TAFC.
X = 'a':@FM:'y':@VM:'z':@FM:'q'
FOR K = 1 TO 2
   IF K = 1 THEN T = '' ELSE T = 0
   CRT K : ' [' : LEFT('abcdef', T) : '] [' : RIGHT('abcdef', T) : '] [' : 'abcdef'[2, T] : '] [' : 'abcdef'[T, 2] : '] [' : FIELD('a,b,c', ',', 2, T) : '] [' : FIELD('a,b,c', ',', T) : ']' :
   CRT ' [' : OCONV(X<2, T>, 'MCP') : '] [' : OCONV(X<T>, 'MCP') : '] [' : OCONV(X<2, 1, T>, 'MCP') : '] [' : OCONV(EXTRACT(X, 2, T), 'MCP') : '] [' : OCONV(EXTRACT(X, T, 2), 'MCP') : '] [' : OCONV(EXTRACT(X, 2, 1, T), 'MCP') : '] [' : OCONV(EXTRACT(X, T), 'MCP') : ']'
NEXT K
E = ''
CRT '3 [' : OCONV(EXTRACT(@FM:'y', 2, E), 'MCP') : '] [' : OCONV(EXTRACT(@FM:'y', 2, ''), 'MCP') : '] [' : OCONV(EXTRACT(@FM:'y', 2, 0), 'MCP') : ']'
B = ' '
CRT '4 [' : OCONV(EXTRACT(X, 2, B), 'MCP') : '] [' : OCONV(X<2, B>, 'MCP') : '] [' : OCONV(EXTRACT(X, B), 'MCP') : ']'
