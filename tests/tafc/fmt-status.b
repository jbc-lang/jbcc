* tafc-emulation: prime
* STATUS() after FMT, from 1 and from 0.
MASKS = '10L|R2|R#10|10R2,|#10|MD2|MR2,|MCU|D2/|MTS|MX|ZZ|G0.1|L3|3|22|T|RT|'
VALUES = 'abc|12|'
FOR K = 1 TO DCOUNT(MASKS, '|')
    M = FIELD(MASKS, '|', K)
    LINE = M
    FOR I = 1 TO DCOUNT(VALUES, '|')
        V = FIELD(VALUES, '|', I)
        Z = ICONV('x', 'D')
        A = FMT(V, M) ; S1 = STATUS()
        Z = ICONV('1/2/68', 'D')
        A = FMT(V, M) ; S0 = STATUS()
        LINE := ' [' : A : '] ' : S1 : S0
    NEXT I
    CRT LINE
NEXT K
