* tafc-emulation: prime
* TAFC-DEEP-DIVE.md, section 3: the pound sign among the FMT options is a
* second $, as F is, as byte 163 and as its two UTF-8 bytes; before a
* justification it is a fill character.
P = CHAR(163)
MASKS = 'R2':P
MASKS<-1> = 'R2,':P
MASKS<-1> = 'R2$':P
MASKS<-1> = 'R2':P:'$'
MASKS<-1> = 'R2':P:'C'
MASKS<-1> = 'R2Z':P
MASKS<-1> = 'R':P
MASKS<-1> = 'L2':P
MASKS<-1> = '12R2':P
MASKS<-1> = 'R2':P:'#12'
MASKS<-1> = 'R2':P:'E'
MASKS<-1> = '10':P:'R'
MASKS<-1> = '10':P
MASKS<-1> = 'R2':CHAR(194):P
VALUES = '1234.567|-1234.567|0||abc'
FOR K = 1 TO DCOUNT(MASKS, @FM)
    M = MASKS<K>
    FOR I = 1 TO DCOUNT(VALUES, '|')
        V = FIELD(VALUES, '|', I)
        W = V
        Z = ICONV('x', 'D')
        A = FMT(W, M) ; S1 = STATUS()
        MM = OCONV(M, 'MCP')
        AX = OCONV(A, 'MX')
        A = OCONV(A, 'MCP')
        CRT MM : ' [' : V : '] [' : A : '] ' : AX : ' ' : S1
    NEXT I
NEXT K
