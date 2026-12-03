* tafc-emulation: prime
* TAFC-DEEP-DIVE.md section 6: LOCATE reads two characters of its order.
* A or D orders the list, R or N after it compares right-justified and
* anything else left-justified; an order that starts otherwise is none.
L = 5:@FM:10:@FM:9:@FM:100:@FM:'B':@FM:'a':@FM:-3:@FM:'':@FM:'b10'
FOR N = 1 TO 14
   ORDER = FIELD('A,D,al,ar,dr,X,,R,L,N,ALX,RA,AX,DA', ',', N)
   A = ''
   FOR I = 1 TO DCOUNT(L, @FM)
      LOCATE L<I> IN A BY ORDER SETTING P ELSE NULL
      INS L<I> BEFORE A<P>
   NEXT I
   CRT '[':ORDER:'] ':CHANGE(A, @FM, ',')
NEXT N
