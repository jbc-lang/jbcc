* tafc-emulation: prime
* ICONV MX makes a byte of every two, hex digits or not, and leaves STATUS
* alone, from 1 and from 0; MX0C is MX.
VALUES = '41|414|41G|4G41|4|G1|1G|GG|xx|  |x | x|.1|1.|He|ll|zz|@@|gg|ag|Ag|:0|0:|/0|0/|`0|g0|G0|Z0|0Z|~~|4a|4A|Hello World|'
N = DCOUNT(VALUES, '|')
FOR I = 1 TO N
    V = FIELD(VALUES, '|', I)
    Z = ICONV('x', 'D')
    B = ICONV(V, 'MX') ; S1 = STATUS()
    Z = ICONV('1/2/68', 'D')
    C = ICONV(V, 'MX0C') ; S0 = STATUS()
    H = OCONV(B, 'MX') ; G = OCONV(C, 'MX0C')
    CRT '[' : V : '] [' : H : '] [' : G : '] ' : LEN(B) : ' ' : S1 : S0
NEXT I
X = CHAR(233) : '0' ; B = ICONV(X, 'MX') ; H = OCONV(B, 'MX') ; CRT H
Z = ICONV('x', 'D')
A = OCONV('Az', 'MX0C') ; S1 = STATUS()
Z = ICONV('1/2/68', 'D')
B = OCONV('', 'MX') ; S0 = STATUS()
CRT '[' : A : '] [' : B : '] ' : S1 : S0
