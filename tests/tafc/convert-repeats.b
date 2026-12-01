* tafc-emulation: prime
* CONVERT: the first occurrence of a byte in the list to change wins, but an
* occurrence past the end of the replacements removes it (TAFC PB201214).
F = 'b':@VM:'a' ; T = 'x':@FM ; S = '10':@VM:'9'
CRT '1 [' : OCONV(CONVERT(F, T, S), 'MCP') : ']'
CRT '2 [' : CONVERT('a b  c', '1E3', ' 12 ') : ']'
CRT '3 [' : CONVERT('aa', 'xy', 'abc') : '] [' : CONVERT('aba', 'xyz', 'abc') : '] [' : CONVERT('ab', 'x', 'abc') : '] [' : CONVERT('a', 'xyz', 'abc') : ']'
X = 'abcabc' ; CONVERT 'aa' TO 'xy' IN X ; CRT '4 [' : X : ']'
X = 'abcabc' ; CONVERT 'aba' TO 'xyz' IN X ; CRT '5 [' : X : ']'
X = '10':@VM:'9' ; CONVERT @VM TO @FM IN X ; CRT '6 [' : OCONV(X, 'MCP') : ']'
CRT '7 [' : OCONV(CONVERT(@VM, @FM, '1':@VM:'2'), 'MCP') : '] [' : OCONV(CONVERT(@VM:@FM, @FM:@VM, '1':@VM:'2':@FM:'3'), 'MCP') : ']'
CRT '8 [' : OCONV(CONVERT('b':@VM, 'x':@FM, 'ab':@VM:'c'), 'MCP') : '] [' : OCONV(CONVERT(@VM, 'z', '1':@VM:'2':@SM:'3'), 'MCP') : ']'
CRT '1 [' : CONVERT('aba', 'xy', 'abc') : '] [' : CONVERT('aab', 'xy', 'abc') : '] [' : CONVERT('abca', 'wxyz', 'abc') : '] [' : CONVERT('abcca', 'vwxy', 'abc') : ']'
CRT '2 [' : CONVERT('a  ', 'xy', 'a b') : '] [' : CONVERT(' a ', 'xy', 'a b') : '] [' : CONVERT('  a', 'xy', 'a b') : '] [' : CONVERT('aa', 'x', 'abc') : ']'
X = 'abc' ; CONVERT 'aba' TO 'xy' IN X ; CRT '3 [' : X : ']'
