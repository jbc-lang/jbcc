* tafc-emulation: prime
* MCXB writes hex digits as binary digits and MCBX reads binary digits as
* hex digits, in OCONV and ICONV alike; STATUS() is left alone, from 1 and
* from 0. MCXB of '' is left out: TAFC stops on it.
VALUES = '41|4142|4a|4A|aB|414|A|1|0|00|FF|ff|G1|1G|41G|4G41|41 42|41  42| 41|41 |4 1|0100 0001|x| | 4|4 |  |g|41.42|-41|+1|0x41|414243444546474849|1.5|007'
FOR I = 1 TO DCOUNT(VALUES, '|')
    V = FIELD(VALUES, '|', I)
    Z = ICONV('x', 'D')
    A = OCONV(V, 'MCXB') ; S1 = STATUS()
    Z = ICONV('1/2/68', 'D')
    B = ICONV(V, 'MCXB') ; S0 = STATUS()
    CRT '[' : V : '] [' : A : '] ' : LEN(A) : ' ' : (A = B) : ' ' : S1 : S0
NEXT I
VALUES = '01000001|0100000101000010|01000001 01000010|01000001  01000010|0100 0001|1|0|10|101|101000001|1010000010|111111111111|01001010|11111111|2|12|21|1 2|1x|x1|0100000x|01000001x|01000001 x|A|65| |  | 1|1 | 1 |1 1 1|1  1|-1|+1|1.1|0100000101000010010000110100010001000101'
FOR I = 1 TO DCOUNT(VALUES, '|')
    V = FIELD(VALUES, '|', I)
    Z = ICONV('x', 'D')
    A = OCONV(V, 'MCBX') ; S1 = STATUS()
    Z = ICONV('1/2/68', 'D')
    B = ICONV(V, 'MCBX') ; S0 = STATUS()
    CRT '[' : V : '] [' : A : '] ' : LEN(A) : ' ' : (A = B) : ' ' : S1 : S0
NEXT I
V = ''
A = OCONV(V, 'MCBX') ; S0 = STATUS()
CRT '[' : A : '] ' : S0
X = OCONV('CAFE', 'MCXB') ; Y = OCONV(X, 'MCBX') ; CRT X : ' ' : Y
