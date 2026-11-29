* tafc-emulation: prime
* TAFC-CROSSCHECK.md: which values IF, NOT(), AND and OR take as true:
* text, blanks, lone signs and points (false, as 0),, decimals, exponents and marks.
V = '' : @FM : '0' : @FM : '0.0' : @FM : '00' : @FM : ' 0' : @FM : '0 ' : @FM : '-0'
V := @FM : '+0' : @FM : 'abc' : @FM : '1' : @FM : '-1' : @FM : '0.00001' : @FM : '1E2'
V := @FM : '0E0' : @FM : '.' : @FM : '-' : @FM : '+' : @FM : '0.' : @FM : '.0' : @FM : ' '
V := @FM : '0x1' : @FM : '0a' : @FM : 'a0' : @FM : '1,0' : @FM : '0.0.0' : @FM : '00000000000000000000000'
V := @FM : '0.000000000000000000001' : @FM : 'E' : @FM : '-.' : @FM : '+.' : @FM : '..'
V := @FM : '--' : @FM : ' - ' : @FM : '.-' : @FM : '0-' : @FM : '-+' : @FM : '+-0' : @FM : '- 0' : @FM : '.E1'
N = DCOUNT(V, @FM)
FOR I = 1 TO N
   X = V<I>
   IF X THEN T = 'T' ELSE T = 'F'
   CRT I : ' [' : X : '] if ' : T : ' not ' : NOT(X) : ' and ' : (X AND 1) : ' or ' : (X OR 0) : ' notnot ' : NOT(NOT(X))
NEXT I
X = @VM
IF X THEN CRT 'vm T' ELSE CRT 'vm F'
X = CHAR(9) : '0'
IF X THEN CRT 'tab0 T' ELSE CRT 'tab0 F'
X = 0.0
IF X THEN CRT 'num T' ELSE CRT 'num F'
X = 1 - 1.0
IF X THEN CRT 'diff T' ELSE CRT 'diff F'
X = 0.1 + 0.2 - 0.3
IF X THEN CRT 'float T' ELSE CRT 'float F'
X = '.' ; CRT 'add [' : (X + 1) : '] [' : ('-' + 1) : '] [' : ('+' * 2) : '] [' : ('-.' + 1) : ']'
CRT 'num [' : NUM('.') : NUM('-') : NUM('+') : NUM('-.') : NUM('..') : ']'
