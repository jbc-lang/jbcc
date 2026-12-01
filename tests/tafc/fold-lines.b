* tafc-emulation: prime
* FOLD folds the whole text as one line in TAFC PB201214: a field mark is
* an ordinary byte, blanks stay when the rest fits, and a break drops the
* blanks around it. Each line shows the folds with blanks as _ and marks as ^.
T = 5:@FM:'':@FM:7
CRT '1' :
FOR W = 0 TO 6 ; CRT ' [' : CHANGE(OCONV(FOLD(T, W), 'MCP'), ' ', '_') : ']' : ; NEXT W
CRT ' [' : CHANGE(OCONV(FOLD(T, ''), 'MCP'), ' ', '_') : ']'
T = 'ab cd':@FM:'e'
CRT '2' :
FOR W = 0 TO 6 ; CRT ' [' : CHANGE(OCONV(FOLD(T, W), 'MCP'), ' ', '_') : ']' : ; NEXT W
CRT ' [' : CHANGE(OCONV(FOLD(T, ''), 'MCP'), ' ', '_') : ']'
T = 'a b':@FM:@FM:'c'
CRT '3' :
FOR W = 0 TO 6 ; CRT ' [' : CHANGE(OCONV(FOLD(T, W), 'MCP'), ' ', '_') : ']' : ; NEXT W
CRT ' [' : CHANGE(OCONV(FOLD(T, ''), 'MCP'), ' ', '_') : ']'
T = 'xy z':@FM:'w':@FM:'q'
CRT '4' :
FOR W = 0 TO 6 ; CRT ' [' : CHANGE(OCONV(FOLD(T, W), 'MCP'), ' ', '_') : ']' : ; NEXT W
CRT ' [' : CHANGE(OCONV(FOLD(T, ''), 'MCP'), ' ', '_') : ']'
T = '   ':@FM:7
CRT '5' :
FOR W = 0 TO 6 ; CRT ' [' : CHANGE(OCONV(FOLD(T, W), 'MCP'), ' ', '_') : ']' : ; NEXT W
CRT ' [' : CHANGE(OCONV(FOLD(T, ''), 'MCP'), ' ', '_') : ']'
T = 'a b':@VM:@VM:'c'
CRT '6' :
FOR W = 0 TO 6 ; CRT ' [' : CHANGE(OCONV(FOLD(T, W), 'MCP'), ' ', '_') : ']' : ; NEXT W
CRT ' [' : CHANGE(OCONV(FOLD(T, ''), 'MCP'), ' ', '_') : ']'
T = '   abc'
CRT '7' :
FOR W = 0 TO 6 ; CRT ' [' : CHANGE(OCONV(FOLD(T, W), 'MCP'), ' ', '_') : ']' : ; NEXT W
CRT ' [' : CHANGE(OCONV(FOLD(T, ''), 'MCP'), ' ', '_') : ']'
T = '  ab cd'
CRT '8' :
FOR W = 0 TO 6 ; CRT ' [' : CHANGE(OCONV(FOLD(T, W), 'MCP'), ' ', '_') : ']' : ; NEXT W
CRT ' [' : CHANGE(OCONV(FOLD(T, ''), 'MCP'), ' ', '_') : ']'
T = 'ab cd   '
CRT '9' :
FOR W = 0 TO 6 ; CRT ' [' : CHANGE(OCONV(FOLD(T, W), 'MCP'), ' ', '_') : ']' : ; NEXT W
CRT ' [' : CHANGE(OCONV(FOLD(T, ''), 'MCP'), ' ', '_') : ']'
T = 'abc  '
CRT '10' :
FOR W = 0 TO 6 ; CRT ' [' : CHANGE(OCONV(FOLD(T, W), 'MCP'), ' ', '_') : ']' : ; NEXT W
CRT ' [' : CHANGE(OCONV(FOLD(T, ''), 'MCP'), ' ', '_') : ']'
T = ' a b c '
CRT '11' :
FOR W = 0 TO 6 ; CRT ' [' : CHANGE(OCONV(FOLD(T, W), 'MCP'), ' ', '_') : ']' : ; NEXT W
CRT ' [' : CHANGE(OCONV(FOLD(T, ''), 'MCP'), ' ', '_') : ']'
T = 'ab  cd  ef'
CRT '12' :
FOR W = 0 TO 6 ; CRT ' [' : CHANGE(OCONV(FOLD(T, W), 'MCP'), ' ', '_') : ']' : ; NEXT W
CRT ' [' : CHANGE(OCONV(FOLD(T, ''), 'MCP'), ' ', '_') : ']'
T = 'abcd efgh ij'
CRT '13' :
FOR W = 0 TO 6 ; CRT ' [' : CHANGE(OCONV(FOLD(T, W), 'MCP'), ' ', '_') : ']' : ; NEXT W
CRT ' [' : CHANGE(OCONV(FOLD(T, ''), 'MCP'), ' ', '_') : ']'
T = '  '
CRT '14' :
FOR W = 0 TO 6 ; CRT ' [' : CHANGE(OCONV(FOLD(T, W), 'MCP'), ' ', '_') : ']' : ; NEXT W
CRT ' [' : CHANGE(OCONV(FOLD(T, ''), 'MCP'), ' ', '_') : ']'
T = ' '
CRT '15' :
FOR W = 0 TO 6 ; CRT ' [' : CHANGE(OCONV(FOLD(T, W), 'MCP'), ' ', '_') : ']' : ; NEXT W
CRT ' [' : CHANGE(OCONV(FOLD(T, ''), 'MCP'), ' ', '_') : ']'
T = 'a b c d e f g h'
CRT '16' :
FOR W = 0 TO 6 ; CRT ' [' : CHANGE(OCONV(FOLD(T, W), 'MCP'), ' ', '_') : ']' : ; NEXT W
CRT ' [' : CHANGE(OCONV(FOLD(T, ''), 'MCP'), ' ', '_') : ']'
T = ''
CRT '17' :
FOR W = 0 TO 6 ; CRT ' [' : CHANGE(OCONV(FOLD(T, W), 'MCP'), ' ', '_') : ']' : ; NEXT W
CRT ' [' : CHANGE(OCONV(FOLD(T, ''), 'MCP'), ' ', '_') : ']'
* Byte 0 is an ordinary byte; a width with blanks around it is a number.
CRT '18 [' : OCONV(FOLD('a':CHAR(0):'b c', 3), 'MX') : '] [' : FOLD(1.5, ' 12 ') : '] [' : CONVERT(@FM, '^', FOLD('abc def', ' 4 ')) : ']'
