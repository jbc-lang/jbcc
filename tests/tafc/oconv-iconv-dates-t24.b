* tafc-emulation: prime
* TAFC-PROBES.md batch 2: the date codes T24 uses most, OCONV D-, D,
* D4/E, D2/E, D4/, D2/, DE, DD, DM, DY4 and ICONV DE, D4/E, D, D2/E. Each
* result shows STATUS() after the conversion with STATUS() 0, then 1, before it.
C = 'D-' : @FM : 'D' : @FM : 'D4/E' : @FM : 'D2/E' : @FM : 'D4/' : @FM : 'D2/' : @FM : 'DE'
C := @FM : 'D4' : @FM : 'D2-' : @FM : 'D4-E' : @FM : 'D2' : @FM : 'D/' : @FM : 'DD' : @FM : 'DM' : @FM : 'DY4' : @FM : 'D#17'
V = '0' : @FM : '1' : @FM : '15706' : @FM : '16070' : @FM : '-1' : @FM : '' : @FM : 'abc'
V := @FM : '15706.5' : @FM : ' 15706' : @FM : '99999'
CN = DCOUNT(C, @FM) ; VN = DCOUNT(V, @FM)
FOR I = 1 TO CN
   L = 'O ' : C<I> : ':'
   FOR J = 1 TO VN
      X = ICONV('1', 'MD0') ; R = OCONV(V<J>, C<I>) ; S = STATUS()
      X = ICONV('x', 'MD0') ; R = OCONV(V<J>, C<I>)
      L := ' [' : R : ']' : S : STATUS()
   NEXT J
   CRT L
NEXT I
C = 'DE' : @FM : 'D4/E' : @FM : 'D' : @FM : 'D2/E' : @FM : 'D4' : @FM : 'D-'
V = '31/12/2011' : @FM : '1/2/12' : @FM : '31 DEC 2011' : @FM : '20111231' : @FM : ''
V := @FM : 'abc' : @FM : '31/02/2011' : @FM : '29/02/2012' : @FM : '12/31/2011' : @FM : '31-12-2011'
V := @FM : '31.12.2011' : @FM : '311211' : @FM : '1 JAN 70' : @FM : '01/01/1967' : @FM : '31/12/67'
CN = DCOUNT(C, @FM) ; VN = DCOUNT(V, @FM)
FOR I = 1 TO CN
   L = 'I ' : C<I> : ':'
   FOR J = 1 TO VN
      X = ICONV('1', 'MD0') ; R = ICONV(V<J>, C<I>) ; S = STATUS()
      X = ICONV('x', 'MD0') ; R = ICONV(V<J>, C<I>)
      L := ' [' : R : ']' : S : STATUS()
   NEXT J
   CRT L
NEXT I
