* tafc-emulation: prime
* A D code with an I after the year width and separator converts in OCONV
* as ICONV with D does; after another letter the I is not read.
CODES = 'DI|D2I|D4I|D/I|DI/|DIE|D2/I|DIG|DI2|DEI|D4EI'
VALUES = '1/2/68|12345|2 JAN 1968|31 DEC 1967|20000229|abc||0|65|01011968|1/2/3'
FOR K = 1 TO DCOUNT(CODES, '|')
    CODE = FIELD(CODES, '|', K)
    FOR I = 1 TO DCOUNT(VALUES, '|')
        V = FIELD(VALUES, '|', I)
        Z = ICONV('1/2/68', 'D')
        A = OCONV(V, CODE) ; SA = STATUS()
        CRT CODE : ' [' : V : '] [' : A : '] ' : SA
    NEXT I
NEXT K
X = ICONV('12345', 'DI') ; S = STATUS() ; CRT '[' : X : '] ' : S
