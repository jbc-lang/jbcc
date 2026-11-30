* tafc-emulation: prime
* Group 1 (TAFC-PROBES.md batch 14): keywords T24 uses and no probe had:
* MATCHES with a parenthesized pattern, UNASSIGNED and ASSIGNED, LOWCASE,
* the word operators with parenthesized operands, BREAK in a loop,
* PRINTERR of the messages 200 to 203, and ABORT with one at the end.
* ASCII and EBCDIC do not link in TAFC, and FOLD is left out.
X = '123' ; Y = 'ab1' ; Z = ''
CRT (X MATCHES ('3N')) : (Y MATCHES ('2A1N')) : (Z MATCHES ('')) : (Z MATCHES ('0N')) : (X MATCHES ('1N0N')) : (Y MATCHES ('...')) : (X MATCHES ('3N' : @VM : '2A1N')) : (Y MATCHES ("'ab'1N"))
CRT (X MATCHES '0X') : ('A-1' MATCHES '1A"-"1N') : ('12' MATCHES '1N') : ('' MATCHES '0A') : ('abc' MATCHES 'a...')
U = 1 ; CRT UNASSIGNED(U) : ASSIGNED(U) : UNASSIGNED(NEVER) : ASSIGNED(NEVER)
DIM M(2) ; CRT UNASSIGNED(M(1)) : ASSIGNED(M(2))
CRT LOWCASE('AbC 1') : '|' : UPCASE('aBc') : '|' : LOWCASE('') : '|' : DOWNCASE('ÄB')
A = 10 ; B = 9
CRT (A GT (B)) : (A LT (B)) : ('10' GT '9') : ('a' LT 'b') : ('' EQ (0)) : (A NE (B)) : (A GE (10)) : (B LE (8)) : ('abc' GT ('ab'))
CRT A GT (B) : 'x'
N = 0
LOOP
   N += 1
   IF N = 3 THEN BREAK
REPEAT
CRT 'break ' : N
FOR I = 1 TO 5
   IF I = 2 THEN BREAK
NEXT I
CRT 'for break ' : I
PRINTERR 200
PRINTERR 201 : @FM : 'F'
PRINTERR 202 : @FM : 'K'
PRINTERR 203
CRT 'before abort'
ABORT 201, 'GONE'
CRT 'after abort'
