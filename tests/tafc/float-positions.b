* tafc-emulation: prime
* TAFC keeps a division's result, and SADD, SSUB, SMUL and SDIV's, as a
* floating-point number, and so does arithmetic on one, ABS, assignment and
* an empty FMT or OCONV mask. Used as a count or position it rounds to the
* nearest integer, where a decimal or text truncates (TAFC-PROBES.md W12).
X = '2.5'
Y = 2.5
Z = '2':'.5'
W = 7/2
CRT "1 7/2 = " : (7/2) : " n=" : LEN(STR("x", 7/2)) : " s=" : "ABCDEFGH"[1, 7/2]
CRT "2 5/2 = " : (5/2) : " n=" : LEN(STR("x", 5/2)) : " s=" : "ABCDEFGH"[1, 5/2]
CRT "3 9/4 = " : (9/4) : " n=" : LEN(STR("x", 9/4)) : " s=" : "ABCDEFGH"[1, 9/4]
CRT "4 11/4 = " : (11/4) : " n=" : LEN(STR("x", 11/4)) : " s=" : "ABCDEFGH"[1, 11/4]
CRT "5 15/4 = " : (15/4) : " n=" : LEN(STR("x", 15/4)) : " s=" : "ABCDEFGH"[1, 15/4]
CRT "6 6/2 = " : (6/2) : " n=" : LEN(STR("x", 6/2)) : " s=" : "ABCDEFGH"[1, 6/2]
CRT "7 13/4 = " : (13/4) : " n=" : LEN(STR("x", 13/4)) : " s=" : "ABCDEFGH"[1, 13/4]
CRT "8 2.5*1 = " : (2.5*1) : " n=" : LEN(STR("x", 2.5*1)) : " s=" : "ABCDEFGH"[1, 2.5*1]
CRT "9 5*0.5 = " : (5*0.5) : " n=" : LEN(STR("x", 5*0.5)) : " s=" : "ABCDEFGH"[1, 5*0.5]
CRT "10 '2.5'+0 = " : ('2.5'+0) : " n=" : LEN(STR("x", '2.5'+0)) : " s=" : "ABCDEFGH"[1, '2.5'+0]
CRT "11 '2.5'*1 = " : ('2.5'*1) : " n=" : LEN(STR("x", '2.5'*1)) : " s=" : "ABCDEFGH"[1, '2.5'*1]
CRT "12 '2.5'-0 = " : ('2.5'-0) : " n=" : LEN(STR("x", '2.5'-0)) : " s=" : "ABCDEFGH"[1, '2.5'-0]
CRT "13 2.5+0 = " : (2.5+0) : " n=" : LEN(STR("x", 2.5+0)) : " s=" : "ABCDEFGH"[1, 2.5+0]
CRT "14 0+'2.5' = " : (0+'2.5') : " n=" : LEN(STR("x", 0+'2.5')) : " s=" : "ABCDEFGH"[1, 0+'2.5']
CRT "15 '5'/2 = " : ('5'/2) : " n=" : LEN(STR("x", '5'/2)) : " s=" : "ABCDEFGH"[1, '5'/2]
CRT "16 '2.5'+'0' = " : ('2.5'+'0') : " n=" : LEN(STR("x", '2.5'+'0')) : " s=" : "ABCDEFGH"[1, '2.5'+'0']
CRT "17 X = " : (X) : " n=" : LEN(STR("x", X)) : " s=" : "ABCDEFGH"[1, X]
CRT "18 X+0 = " : (X+0) : " n=" : LEN(STR("x", X+0)) : " s=" : "ABCDEFGH"[1, X+0]
CRT "19 X*1 = " : (X*1) : " n=" : LEN(STR("x", X*1)) : " s=" : "ABCDEFGH"[1, X*1]
CRT "20 Y = " : (Y) : " n=" : LEN(STR("x", Y)) : " s=" : "ABCDEFGH"[1, Y]
CRT "21 Y+0 = " : (Y+0) : " n=" : LEN(STR("x", Y+0)) : " s=" : "ABCDEFGH"[1, Y+0]
CRT "22 Z = " : (Z) : " n=" : LEN(STR("x", Z)) : " s=" : "ABCDEFGH"[1, Z]
CRT "23 Z+0 = " : (Z+0) : " n=" : LEN(STR("x", Z+0)) : " s=" : "ABCDEFGH"[1, Z+0]
CRT "24 W = " : (W) : " n=" : LEN(STR("x", W)) : " s=" : "ABCDEFGH"[1, W]
CRT "25 W+0 = " : (W+0) : " n=" : LEN(STR("x", W+0)) : " s=" : "ABCDEFGH"[1, W+0]
CRT "26 INT(7/2) = " : (INT(7/2)) : " n=" : LEN(STR("x", INT(7/2))) : " s=" : "ABCDEFGH"[1, INT(7/2)]
CRT "27 ABS(7/2) = " : (ABS(7/2)) : " n=" : LEN(STR("x", ABS(7/2))) : " s=" : "ABCDEFGH"[1, ABS(7/2)]
CRT "28 (7/2):'' = " : ((7/2):'') : " n=" : LEN(STR("x", (7/2):'')) : " s=" : "ABCDEFGH"[1, (7/2):'']
CRT "29 LEN('abc')/2 = " : (LEN('abc')/2) : " n=" : LEN(STR("x", LEN('abc')/2)) : " s=" : "ABCDEFGH"[1, LEN('abc')/2]
CRT "30 (80-LEN('Title'))/2 = " : ((80-LEN('Title'))/2) : " n=" : LEN(STR("x", (80-LEN('Title'))/2)) : " s=" : "ABCDEFGH"[1, (80-LEN('Title'))/2]
CRT "31 SADD('2','0.5') = " : (SADD('2','0.5')) : " n=" : LEN(STR("x", SADD('2','0.5'))) : " s=" : "ABCDEFGH"[1, SADD('2','0.5')]
CRT "32 SMUL('5','0.5') = " : (SMUL('5','0.5')) : " n=" : LEN(STR("x", SMUL('5','0.5'))) : " s=" : "ABCDEFGH"[1, SMUL('5','0.5')]
CRT "33 SDIV('5','2') = " : (SDIV('5','2')) : " n=" : LEN(STR("x", SDIV('5','2'))) : " s=" : "ABCDEFGH"[1, SDIV('5','2')]
CRT "34 '2.4999'*1 = " : ('2.4999'*1) : " n=" : LEN(STR("x", '2.4999'*1)) : " s=" : "ABCDEFGH"[1, '2.4999'*1]
CRT "35 '3.5'*1 = " : ('3.5'*1) : " n=" : LEN(STR("x", '3.5'*1)) : " s=" : "ABCDEFGH"[1, '3.5'*1]
CRT "36 FIELD('2.5','x',1)+0 = " : (FIELD('2.5','x',1)+0) : " n=" : LEN(STR("x", FIELD('2.5','x',1)+0)) : " s=" : "ABCDEFGH"[1, FIELD('2.5','x',1)+0]
CRT "37 SUM('1.5':@FM:'1') = " : (SUM('1.5':@FM:'1')) : " n=" : LEN(STR("x", SUM('1.5':@FM:'1'))) : " s=" : "ABCDEFGH"[1, SUM('1.5':@FM:'1')]
CRT "38 DCOUNT('a,b,c',',')/2 = " : (DCOUNT('a,b,c',',')/2) : " n=" : LEN(STR("x", DCOUNT('a,b,c',',')/2)) : " s=" : "ABCDEFGH"[1, DCOUNT('a,b,c',',')/2]
W = 5/2
V = W
U = W ; U += 0.5
CRT "B1 DIV(5,2) = " : (DIV(5,2)) : " n=" : LEN(STR("x", DIV(5,2)))
CRT "B2 SQRT(6.25) = " : (SQRT(6.25)) : " n=" : LEN(STR("x", SQRT(6.25)))
CRT "B3 PWR(2.5,1) = " : (PWR(2.5,1)) : " n=" : LEN(STR("x", PWR(2.5,1)))
CRT "B4 EXP(0)+1.5 = " : (EXP(0)+1.5) : " n=" : LEN(STR("x", EXP(0)+1.5))
CRT "B5 (5/2)*1 = " : ((5/2)*1) : " n=" : LEN(STR("x", (5/2)*1))
CRT "B6 (5/2)-0 = " : ((5/2)-0) : " n=" : LEN(STR("x", (5/2)-0))
CRT "B7 1-(-1.5) = " : (1-(-1.5)) : " n=" : LEN(STR("x", 1-(-1.5)))
CRT "B8 -(5/2) = " : (-(5/2)) : " n=" : LEN(STR("x", -(5/2)))
CRT "B9 NEG(5/2) = " : (NEG(5/2)) : " n=" : LEN(STR("x", NEG(5/2)))
CRT "B10 (5/2)+(5/2)-2.5 = " : ((5/2)+(5/2)-2.5) : " n=" : LEN(STR("x", (5/2)+(5/2)-2.5))
CRT "B11 W = " : (W) : " n=" : LEN(STR("x", W))
CRT "B12 V = " : (V) : " n=" : LEN(STR("x", V))
CRT "B13 U = " : (U) : " n=" : LEN(STR("x", U))
CRT "B14 MOD(7.5,5) = " : (MOD(7.5,5)) : " n=" : LEN(STR("x", MOD(7.5,5)))
CRT "B15 ABS(-2.5) = " : (ABS(-2.5)) : " n=" : LEN(STR("x", ABS(-2.5)))
CRT "B16 INT(2.5)+0.5 = " : (INT(2.5)+0.5) : " n=" : LEN(STR("x", INT(2.5)+0.5))
CRT "B17 (7/2)*(1) = " : ((7/2)*(1)) : " n=" : LEN(STR("x", (7/2)*(1)))
CRT "B18 SSUB('5','2.5') = " : (SSUB('5','2.5')) : " n=" : LEN(STR("x", SSUB('5','2.5')))
CRT "B19 FMT(5/2,'') = " : (FMT(5/2,'')) : " n=" : LEN(STR("x", FMT(5/2,'')))
CRT "B20 TRIM(5/2) = " : (TRIM(5/2)) : " n=" : LEN(STR("x", TRIM(5/2)))
CRT "B21 OCONV(5/2,'') = " : (OCONV(5/2,'')) : " n=" : LEN(STR("x", OCONV(5/2,'')))
CRT "B22 W*2-4.5 = " : (W*2-4.5) : " n=" : LEN(STR("x", W*2-4.5))
CRT "B23 5/2+0.25 = " : (5/2+0.25) : " n=" : LEN(STR("x", 5/2+0.25))
CRT "B24 2.25+0.25 = " : (2.25+0.25) : " n=" : LEN(STR("x", 2.25+0.25))
T = 'Title'
CRT '[' : SPACE((80 - LEN(T)) / 2) : ']'
CRT LEN(SPACE((80 - LEN(T)) / 2)) : '|' : LEN(STR('x', 7 / 2)) : '|' : 'ABCDEFGH'[1, 7 / 2] : '|' : 'ABCDEFGH'[7 / 2] : '|' : FIELD('a.b.c.d', '.', 5 / 2) : '|' : LEN(SPACE(5 * 0.5)) : '|' : LEN(SPACE(2.5)) : '|' : LEN(SPACE(1.5 * 1)) : '|' : LEN(SPACE(INT(7 / 2)))
X = 7 / 2
Y = X + 0
CRT X : '|' : LEN(STR('x', X)) : '|' : Y : '|' : LEN(STR('x', Y)) : '|' : LEN(STR('x', 10 / 4)) : '|' : LEN(STR('x', 11 / 4)) : '|' : LEN(STR('x', -7 / 2))
