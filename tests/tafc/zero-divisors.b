* tafc-emulation: prime
* Division by zero in TAFC PB201214. MOD and REM by 0 give the dividend
* back as it is, text and blanks included; a numeric zero is 0.
*
* `/`, DIV, SDIV, DIVS and `/=` by zero are 0 in jbcc. TAFC gives 0,
* 0.0nan or 0.0inf depending on whether each operand holds a whole
* number, a decimal or text (7 / 0 is 0.0nan, 7 / 0.0 and '7' / '0' are
* 0, '7.5' / '0' is 0.0inf), and keeps that string as the value. jbcc
* does not reproduce it (TAFC-PROBES.md, W3); this probe records only the
* cases where both agree.
Z = 0 ; ZS = '0'
LIST = 'x' : @FM : '' : @FM : ' 12 ' : @FM : 'a.b.c' : @FM : '12 ' : @FM : '007' : @FM : '7.50' : @FM : '-0'
FOR I = 1 TO 8
   A = LIST<I>
   CRT I : ' [' : MOD(A, Z) : '] [' : REM(A, ZS) : ']'
NEXT I
A = 7 ; B = 0.0 ; CRT 'a [' : A / B : ']'
A = 7.5 ; B = 0 ; CRT 'b [' : A / B : ']'
A = '7' ; B = '0' ; CRT 'c [' : A / B : ']'
A = '007' ; B = '0' ; CRT 'd [' : A / B : ']'
A = 7 ; B = '0' ; CRT 'e [' : A / B : ']'
A = '7' ; B = '' ; CRT 'f [' : A / B : ']'
A = 'x' ; B = 'x' ; CRT 'g [' : A / B : ']'
A = '7' ; B = '0' ; CRT 'h [' : DIV(A, B) : ']'
* Blanks around a dividend are skipped, but a zero divisor keeps them; an
* array divided by '' goes element by element.
CRT 'k [' : REM(' 12  ', 5) : '] [' : MOD(' 12 ', 5) : '] [' : MOD('12 ', 5) : '] [' : REM(' 7', 0) : '] [' : OCONV(MOD('b':@VM:'a', ''), 'MCP') : '] [' : OCONV(REM('1':@SM:'2':@VM:'3', ''), 'MCP') : ']'
