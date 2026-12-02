* Guide SADD examples.
A = 4000000000000000000000000000000
B = 7
CRT SADD(A,B)
CRT SADD(4.33333333333333333,1.8)
* SADD and SSUB keep 14 fractional places, as the guide and TAFC
* PB201214 print. An optional third argument changes the limit.
* As text: TAFC PB201214 keeps about 15 digits of a number literal that
* is assigned to a variable (2.30000001234568 and 5).
A = '2.3000000123456789'
B = '5.0000000000000001'
CRT SSUB(A,B)
* Fresh variables: once SSUB has read A and B, TAFC goes on with the
* 15-digit numbers it made of them, and SSUB(A,B,16) is the line above.
C = '2.3000000123456789'
D = '5.0000000000000001'
CRT SSUB(C,D,16)
CRT SADD(-5, 3):' ':SSUB(1, 1):' ':SSUB(-0.5, 0.25):' ':SADD('0.10', 0)
* SCMP orders decimal strings as -1, 0 or 1 (scmp.b has the -1).
CRT SCMP('100000000000000000001', '100000000000000000000'):' ':SCMP(1.50, 1.5)
