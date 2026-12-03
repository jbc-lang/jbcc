* tafc-emulation: prime
* STATUS() after OCONV with an MT code of text, from 1 and from 0: 1 only
* when the text does not start with a number; a lone sign or point is 0.
VALUES = '12abc|1.2.3|abc|1 2|1:2|12|-5|1e2| 12|-5x|+5x|.5x| 7x|x7|0x||-|12 |+|.|-.|+.|--|- |-x|.x|5.x|-.5|-0x'
FOR I = 1 TO DCOUNT(VALUES, '|')
    V = FIELD(VALUES, '|', I)
    Z = ICONV('x', 'D')
    A = OCONV(V, 'MTS') ; A1 = STATUS()
    Z = ICONV('1/2/68', 'D')
    B = OCONV(V, 'MT') ; A0 = STATUS()
    CRT '[' : V : '] [' : A : '] [' : B : '] ' : A1 : A0
NEXT I
