* tafc-emulation: prime
* TAFC-DEEP-DIVE.md section 5: ON GOTO with a selector out of range goes
* on at the next statement, with no message. A fraction is cut (2.9 is 2,
* 0.5 is 0) and text is 0.
L = 0:@FM:3:@FM:-1:@FM:'abc':@FM:'':@FM:0.5:@FM:2.9:@FM:1:@FM:99999999999999999999
FOR I = 1 TO DCOUNT(L, @FM)
   X = L<I>
   ON X GOTO ONE, TWO
   CRT '[':X:'] next statement'
   CONTINUE
ONE: CRT '[':X:'] one' ; CONTINUE
TWO: CRT '[':X:'] two'
NEXT I
ON 5 GO TO ONE2, TWO2
CRT 'go to: next statement'
STOP
ONE2: CRT 'one'
TWO2: CRT 'two'
