* tafc-emulation: prime
* Snippet sweep: number literals as written, SEQ, CHAR and STR of empty
* values and their array forms, TRIM modes with blanks and tabs, SPLICE of
* empty elements and COUNTS of an empty last element. Tabs show as ~.
A = .5 ; B = 1.50 ; C = 007 ; D = -.5 ; E = +5 ; F = 1.0 ; G = 0.10 ; H = -0 ; I = 00.5
CRT A : ' ' : B : ' ' : C : ' ' : D : ' ' : E : ' ' : F : ' ' : G : ' ' : H : ' ' : I
CRT .5 : ' ' : 1.50 : ' ' : 007 : ' ' : -.5 : ' ' : (1.50) : ' ' : -1.50 : ' ' : 1.50 + 0
X = 1.50 ; X += 0 ; CRT X : ' ' : LEN(1.50) : ' ' : (1.50 = '1.5') : ' ' : 1.50 : 'x'
CRT SEQ('') : ' ' : LEN(CHAR('')) : ' ' : SEQ(CHAR(0)) : ' [' : STR('a', '') : ']'
CRT OCONV(SEQS('a' : @VM : '' : @SM : 'bc'), 'MCP') : ' ' : OCONV(CHARS(65 : @VM : '' : @VM : 66), 'MCP') : ' [' : OCONV(STRS('a' : @VM : 'b', 0), 'MCP') : ']'
T = CHAR(9)
S = T : '  A' : T : '  B ' : T
CRT '[' : CONVERT(T, '~', TRIM(S, '', 'F')) : '][' : CONVERT(T, '~', TRIM(S, '', 'E')) : '][' : CONVERT(T, '~', TRIM(S, 'ignored', 'D')) : '][' : CONVERT(T, '~', TRIM(S)) : ']'
CRT '[' : CONVERT(T, '~', TRIM(T : '  a  ' : T, '', 'B')) : '][' : CONVERT(T, '~', TRIM('xx a  xx', 'x', 'D')) : '][' : CONVERT(T, '~', TRIM(' ' : T : 'a', ' ', 'L')) : ']'
CRT '[' : CONVERT(T, '~', TRIM('..a..b..', '.', 'R')) : '][' : CONVERT(T, '~', TRIM('  a  b  ', 'ab', 'A')) : '][' : CONVERT(T, '~', TRIM(T : 'a' : T)) : ']'
V = @FM : T : '  a  b ' : T : @VM : ' ' : T : @SM : ' x ' : @FM
CRT CONVERT(@FM : @VM : @SM : T, '^]\~', TRIMBS(V)) : ' ' : CONVERT(@FM : @VM : @SM : T, '^]\~', TRIMFS(V)) : ' ' : CONVERT(T, '~', TRIMS(T : '  q  ' : T))
CRT CONVERT(@FM : @VM : @SM, '^]\', SPLICE('a' : @VM : @VM : 'c', '/', '1' : @VM : '2' : @VM : '3')) : ' ' : CONVERT(@SM, '\', SPLICE('a' : @SM, '/', 'x' : @SM)) : ' ' : CONVERT(@VM : @SM, ']\', SPLICE('A' : @VM : 'B' : @SM : 'C', '', 'D' : @SM : 'E' : @VM : 'F')) : ' [' : SPLICE('', '+', '') : ']'
CRT CONVERT(@FM : @VM : @SM, '^]\', COUNTS(@FM : 'aaaaa' : @VM : 'Bb' : @SM : 'aa' : @FM, 'aa')) : ' [' : COUNTS('', 'a') : '][' : COUNTS('', '') : ']'
