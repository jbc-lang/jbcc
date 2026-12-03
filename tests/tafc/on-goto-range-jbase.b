* tafc-emulation: jbase
* TAFC-DEEP-DIVE.md section 5: ON GOTO out of range under jbase, as under
* prime (text is left out: it traps with NON_NUMERIC here).
L = 0:@FM:3:@FM:-1:@FM:'':@FM:0.5:@FM:2.9:@FM:1
FOR I = 1 TO DCOUNT(L, @FM)
   X = L<I>
   ON X GOTO ONE, TWO
   CRT '[':X:'] next statement'
   CONTINUE
ONE: CRT '[':X:'] one' ; CONTINUE
TWO: CRT '[':X:'] two'
NEXT I
