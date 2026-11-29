* tafc-emulation: prime
* TAFC-CROSSCHECK.md: = # < > <= >= and EQ NE LT GT LE GE between
* numbers held as text and plain text.
P = '01|1' : @FM : '|0' : @FM : '1.0|1' : @FM : 'abc|ABC' : @FM : '10|9' : @FM : '10|9a'
P := @FM : 'a|b' : @FM : '-1|1' : @FM : '1E2|100' : @FM : '+1|1' : @FM : '.5|0.5' : @FM : '1,000|1000'
P := @FM : '12345678901234567890|12345678901234567891' : @FM : '0x10|16' : @FM : '| ' : @FM : '-0|0'
P := @FM : '1.|1' : @FM : '9a|10a' : @FM : 'B|a' : @FM : '-|0' : @FM : '1-|1' : @FM : '0.1|.10'
P := @FM : '.|0' : @FM : '+|0' : @FM : '-|-0' : @FM : '.|' : @FM : '-|' : @FM : '2|10' : @FM : '2a|10' : @FM : 'abc|abcd' : @FM : '20240101|20231231' : @FM : '1e2|100'
N = DCOUNT(P, @FM)
FOR I = 1 TO N
   A = FIELD(P<I>, '|', 1) ; B = FIELD(P<I>, '|', 2)
   R = ''
   IF A = B THEN R := 1 ELSE R := 0
   IF A # B THEN R := 1 ELSE R := 0
   IF A < B THEN R := 1 ELSE R := 0
   IF A > B THEN R := 1 ELSE R := 0
   IF A <= B THEN R := 1 ELSE R := 0
   IF A >= B THEN R := 1 ELSE R := 0
   R := ' '
   IF A EQ B THEN R := 1 ELSE R := 0
   IF A NE B THEN R := 1 ELSE R := 0
   IF A LT B THEN R := 1 ELSE R := 0
   IF A GT B THEN R := 1 ELSE R := 0
   IF A LE B THEN R := 1 ELSE R := 0
   IF A GE B THEN R := 1 ELSE R := 0
   CRT I : ' [' : A : '] [' : B : '] ' : R
NEXT I
A = 5 ; B = '5.00'
R = (A = B) ; R := (A < B) ; CRT 'num/text ' : R
B = ' 5'
R = (A = B) ; R := (A > B) ; CRT 'num/blank ' : R
