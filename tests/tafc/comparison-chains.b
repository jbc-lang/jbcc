* tafc-emulation: prime
* TAFC-CROSSCHECK.md section 4: spaced comparison chains. TAFC reads
* "2 < 3 > 0" as the extraction 2<3> and an implicit format, and
* "2 < 3 >= 0" as 2<3> = 0; a chain without a closing > compares.
CRT 2 < 3 > 0, 2 < 3 >= 0, 1 < 2 < 3, 3 > 2 > 1
A = 5 ; B = 7
CRT A < B > 0, A > B < 1
CRT "1 [" : (2 < 3 > 0) : "]"
CRT "2 [" : (2 < 3 >= 0) : "]"
CRT "3 [" : (1 < 2 < 3) : "]"
CRT "4 [" : (3 > 2 > 1) : "]"
CRT "5 [" : (A < B > 0) : "]"
CRT "6 [" : (A > B < 1) : "]"
L = 'p' : @FM : 'q'
CRT "7 [" : (L < 2 > 'R#5') : "]"
C = 2
CRT "8 [" : (C < 1 >= 0) : "]"
IF A < B AND B > A THEN CRT "9 and" ELSE CRT "9 not"
