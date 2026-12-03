* tafc-emulation: prime
* FMT options after the justification letter: T cuts the decimals where the
* others round; a letter may be lower case; the last sign code wins; the
* decimals digit may follow any option; Z gives '' for zero, $ or not.
MASKS = 'R2T|R6T|R0T|RT|R26T|R2T,|R2,T|12R2T|R2TZ|R2T#10|L2T|R2t|R2c|R2d|R2e|R2m|R2n|R2z|Rc#9|R$2|RZ2|RN2|R,2|RC2|R$26|R2CD|R2DC|R2CE|R2NM|R2,$Z|R2$Z|R2ZC|R2ZD|R2ZE|R2ZM|R2ZN|R2$C|R$,2|R2$E|R2,E$'
VALUES = '1234.567|-1234.567|0|-0.004|1234567.8915|abc||12|0.9999999999|-0.9999999|.5|-.005'
FOR K = 1 TO DCOUNT(MASKS, '|')
    M = FIELD(MASKS, '|', K)
    LINE = M
    FOR I = 1 TO DCOUNT(VALUES, '|')
        V = FIELD(VALUES, '|', I)
        A = FMT(V, M)
        LINE := ' [' : A : ']'
    NEXT I
    CRT LINE
NEXT K
