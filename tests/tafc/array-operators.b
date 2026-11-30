* tafc-emulation: prime
* + - * / and MOD apply to a dynamic array element by element, as ADDS does
* under prime: a missing, empty or text element is 0 and a zero divisor gives
* 0. Unary minus multiplies by -1, and REUSE works with all four operators.
A = 1:@VM:2
CRT A - REUSE(1)
CRT A + REUSE(1)
CRT A ^ 2
CRT -A
B = A ; B += 1 ; CRT B
C = A ; C++ ; CRT C
CRT ('x':@VM:'2') + 1
CRT A + ''
CRT (1:@FM) + 1
CRT (1:@TM:2) + 1
CRT (1:@IM:2) + 1
CRT (1:@SM:2:@VM:3:@FM:4) * 2
CRT MOD(A, 2)
CRT A * 1.5
CRT ABS(A)
CRT INT(A)
CRT 10 + A
CRT 10 - A
CRT 10 * A
CRT 10 / A
CRT 0 - A
CRT (1:@VM:'') + 1
CRT ('':@VM:2) * 3
CRT ('':@VM:2) - 3
CRT ('':@VM:2) / 3
CRT (6:@VM:2) / ('':@VM:2)
CRT (6:@VM:'') / (2:@VM:0)
CRT (6:@VM:'') - (2:@VM:5)
CRT (6:@VM:'x') + (2:@VM:5)
CRT A + (1:@FM:2)
CRT (1:@SM:2) + (10:@VM:20)
CRT MOD(10, A)
CRT MOD(A, 0)
CRT A = 1
CRT (A + 0) : '|' : (A * 1)
CRT A < 2
CRT NOT(A)
CRT (1:@VM:2) + 1.25
CRT -(5:@VM:6)
X = 5:@VM:6 ; CRT -X
B = 5:@FM:6
CRT A * 3
CRT A - 1
CRT B + 1
CRT A / 2
CRT A + (3:@VM:4)
IF A + 0 THEN CRT 'true'
CRT (A + 0) = 1
CRT REM(7:@VM:9, 4)
CRT REUSE(A) * 2 + 1
CRT A / REUSE(2)
CRT 2 ^ (1:@VM:3)
