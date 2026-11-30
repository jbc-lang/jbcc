* tafc-emulation: prime
* TAFC-PROBES.md batch 2: ICONV MT reads loosely: groups split by any
* separator, one group alone as MM, HMM or HMMSS, AM and PM in capitals.
* Each result shows STATUS() with STATUS() 0, then 1, before it.
V = '12:34 AM' : @FM : '12:34AM' : @FM : '12:00 AM' : @FM : '1:00 PM' : @FM : '12:34 am' : @FM : '12:99' : @FM : '12:30:60'
V := @FM : '12:30:99' : @FM : '13:00PM' : @FM : '5PM' : @FM : '5 PM' : @FM : '1:2:3' : @FM : '12:34:56:78' : @FM : '12:' : @FM : ':30'
V := @FM : '12:34:56 AM' : @FM : '1:00:00 PM' : @FM : '12:00:00AM' : @FM : '12.34.56' : @FM : '12-34' : @FM : ' 12:34' : @FM : '12:34 ' : @FM : '99999' : @FM : '12:3X' : @FM : '0.5' : @FM : 'PM'
C = 'MT' : @FM : 'MTS'
FOR I = 1 TO 2
   L = C<I> : ':'
   FOR J = 1 TO DCOUNT(V, @FM)
      X = ICONV('1', 'MD0') ; R = ICONV(V<J>, C<I>) ; S = STATUS()
      X = ICONV('x', 'MD0') ; R = ICONV(V<J>, C<I>)
      L := ' [' : R : ']' : S : STATUS()
   NEXT J
   CRT L
NEXT I
