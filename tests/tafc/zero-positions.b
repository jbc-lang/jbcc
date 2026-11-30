* tafc-emulation: prime
* Snippet sweep: a 0 position followed by another in EXTRACT, DELETE, DEL,
* INSERT, REPLACE and an assignment; DEL and REMOVE; DIV of empty and text
* values; COMPARE right-justified with strings of other lengths.
R = 'a':@SM:'b':@VM:'c':@VM:'d':@FM:'e':@SM:'g':@FM:'f'
C = @FM:@VM:@SM ; V = '^]\'
CRT 'x201 ' : CONVERT(C, V, R<2,0,1>) : ' ' : CONVERT(C, V, EXTRACT(R,2,0,1)) : ' ' : CONVERT(C, V, EXTRACT(R,1,0,2))
CRT 'x021 ' : CONVERT(C, V, EXTRACT(R,0,2,1)) : ' x020 ' : CONVERT(C, V, EXTRACT(R,0,2))
CRT 'd101 ' : CONVERT(C, V, DELETE(R,1,0,1)) : ' d012 ' : CONVERT(C, V, DELETE(R,0,1,2))
S = R ; DEL S<1,0,1> ; CRT 'del101 ' : CONVERT(C, V, S)
S = R ; S<1,0,1> = 'X' ; CRT 'asg101 ' : CONVERT(C, V, S)
S = R ; S = INSERT(S,1,0,1;'X') ; CRT 'ins101 ' : CONVERT(C, V, S)
S = R ; S = REPLACE(S,1,0,1;'X') ; CRT 'rep101 ' : CONVERT(C, V, S)
T = 'a':@FM:'b' ; REMOVE X FROM T SETTING M ; DEL T<9> ; REMOVE X FROM T SETTING M ; CRT 'del reset ' : X
T = 'a':@FM:'b' ; REMOVE X FROM T SETTING M ; T<9> = T<9> ; REMOVE X FROM T SETTING M ; CRT 'assign reset ' : X
T = 'a':@FM:'b' ; REMOVE X FROM T SETTING M ; U = DELETE(T,9) ; REMOVE X FROM T SETTING M ; CRT 'function keeps ' : X
CRT '[' : DIV('', 2) : '][' : DIV(2, '') : '][' : DIV('', 0) : '][' : DIV('x', 2) : ']'
CRT COMPARE('x', ' x', 'R') : ' ' : COMPARE(' x', 'x', 'R') : ' ' : COMPARE('x', 'x ', 'L') : ' ' : COMPARE('ab', 'b', 'R') : ' ' : COMPARE('10', '9', 'R') : ' ' : COMPARE('', ' ', 'R')
