* tafc-emulation: prime
* Under the default precision TAFC PB201214 rounds the operands of SQRT, LN,
* EXP, the trigonometric functions and PWR to four places: SQRT('0.00004')
* is 0 and LN('0.00004') LN(0).
CRT '1 [' : SQRT('0.00004') : '] [' : SQRT('0.00005') : '] [' : SQRT('2.00006') : '] [' : LN('0.00004') : '] [' : EXP('0.00004') : '] [' : EXP('0.00005') : '] [' : SIN('0.00005') : '] [' : COS('1.00005') : '] [' : TAN('0.00005') : '] [' : ATAN('0.00005') : '] [' : PWR('2.00005', 2) : ']'
CRT 'f [' : SQRT(SADD('x', '0.000001')) : '] [' : SQRT(3 / 100000) : '] [' : SQRT('0.00003') : ']'
