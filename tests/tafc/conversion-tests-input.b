* tafc-emulation: prime
* G, L and R codes in ICONV do what they do in OCONV. STATUS() after each,
* from 1 and from 0: a G code sets 1 when the text ends before its group.
VALUES = 'Hello World|65|1.2.3||a.b.c.d|  x  | |a  b|ab '
CODES = 'G0.1|G1.2|G5.1|G0 1|G1 1|G2 1|G3 1|L0|L3|L2,4|L5,5|L|R1,5|R60,70'
N = DCOUNT(VALUES, '|')
FOR K = 1 TO DCOUNT(CODES, '|')
    CODE = FIELD(CODES, '|', K)
    FOR I = 1 TO N
        V = FIELD(VALUES, '|', I)
        Z = ICONV('x', 'D')
        A = OCONV(V, CODE) ; A1 = STATUS()
        Z = ICONV('1/2/68', 'D')
        A = OCONV(V, CODE) ; A0 = STATUS()
        Z = ICONV('x', 'D')
        B = ICONV(V, CODE) ; B1 = STATUS()
        Z = ICONV('1/2/68', 'D')
        B = ICONV(V, CODE) ; B0 = STATUS()
        CRT CODE : ' [' : V : '] o=[' : A : '] ' : A1 : A0 : ' i=[' : B : '] ' : B1 : B0
    NEXT I
NEXT K
