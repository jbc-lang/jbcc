* tafc-emulation: prime
* TAFC-PROBES.md batch 4: functions T24 uses often and the probes did not:
* SPACE, STR, ABS, NEG, NUM, ALPHA, UPCASE, DOWNCASE, TRIM, TRIMF, TRIMB,
* SQUOTE, DQUOTE, QUOTE, SUM, MAXIMUM, MINIMUM, SUBSTRINGS, SORT. Marks
* show as ^ (FM), ] (VM) and \ (SM).
V = '' : @FM : '0' : @FM : '3' : @FM : '-2' : @FM : '2.7' : @FM : 'abc' : @FM : ' 4' : @FM : '1E2' : @FM : '-0' : @FM : '007'
FOR I = 1 TO DCOUNT(V, @FM)
   X = V<I>
   L = '[' : X : ']'
   L := ' sp[' : SPACE(X) : '] str[' : STR('ab', X) : '] abs[' : ABS(X) : '] neg[' : NEG(X) : ']'
   L := ' num' : NUM(X) : ' alpha' : ALPHA(X)
   CRT L
NEXT I
T = '  a  b  ' : @VM : ' c ' : @SM : '' : @FM : 'Hello World 9'
R = TRIM(T) ; GOSUB SHOW ; L = 'trim [' : R : ']'
R = TRIMF(T) ; GOSUB SHOW ; L := ' f[' : R : ']'
R = TRIMB(T) ; GOSUB SHOW ; L := ' b[' : R : ']'
CRT L
CRT '[' : TRIM('xxaxxbxx', 'x') : '] [' : TRIM('xxaxxbxx', 'x', 'L') : '] [' : TRIM('xxaxxbxx', 'x', 'T') : '] [' : TRIM('  a  b  ', ' ', 'R') : '] [' : TRIM('  a  b  ', ' ', 'A') : '] [' : TRIM('  a  b  ', ' ', 'B') : ']'
CRT SPACE('abc') : '|' : SPACE(-1) : '|' : SPACE('2.9') : '|' : STR('a', ' 2 ') : '|' : STR('a', '2 ') : '|' : 'abcdef'[' 2', 2]
CRT '[' : UPCASE('abc Def 1ä') : '] [' : DOWNCASE('ABC dEF') : ']'
CRT SQUOTE('a') : ' ' : SQUOTE('') : ' ' : DQUOTE("it's") : ' ' : QUOTE('x') : ' ' : SQUOTE("a'b")
A = '1' : @VM : '2.5' : @VM : 'x' : @FM : '' : @FM : '-3' : @SM : '4'
R = SUM(A) ; GOSUB SHOW ; L = 'sum [' : R : ']'
R = SUM(SUM(A)) ; GOSUB SHOW ; L := ' [' : R : ']'
R = SUM('') ; L := ' [' : R : ']'
R = SUM('abc') ; L := ' [' : R : ']'
R = SUM('1' : @FM : '') ; GOSUB SHOW ; L := ' [' : R : ']'
R = SUM('' : @FM : '2' : @FM : '') ; GOSUB SHOW ; L := ' [' : R : ']'
R = SUM('' : @VM : '' : @FM : '3') ; GOSUB SHOW ; L := ' [' : R : ']'
CRT L
R = MAXIMUM(A) ; L = 'max [' : R : ']'
R = MINIMUM(A) ; L := ' min [' : R : ']'
R = MAXIMUM('') ; L := ' [' : R : ']'
R = MINIMUM('b' : @FM : 'a') ; L := ' [' : R : ']'
R = MAXIMUM('10' : @FM : '9') ; L := ' [' : R : ']'
CRT L
R = SUBSTRINGS('abcd' : @VM : 'ef' : @FM : 'g', 2, 2) ; GOSUB SHOW ; L = 'subs [' : R : ']'
R = SUBSTRINGS('abcd', 0, 2) ; L := ' [' : R : ']'
R = SUBSTRINGS('abcd', -2, 2) ; L := ' [' : R : ']'
CRT L
R = SORT('b' : @FM : 'a' : @FM : '10' : @FM : '9' : @FM : '' : @FM : 'B') ; GOSUB SHOW ; L = 'sort [' : R : ']'
R = SORT('b' : @VM : 'a' : @FM : 'c') ; GOSUB SHOW ; L := ' [' : R : ']'
CRT L
STOP
SHOW:
   CONVERT @FM : @VM : @SM TO '^]\' IN R
RETURN
