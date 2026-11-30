* tafc-emulation: prime
* TAFC-PROBES.md batch 2: OCONV and ICONV with the MD and MT codes T24
* uses most. Each result shows STATUS() after the conversion twice: with
* STATUS() 0 before it, then 1 before it, so that a conversion that leaves
* STATUS() alone shows 01.
O = 'MD' : @FM : 'MD0' : @FM : 'MD2' : @FM : 'MD6' : @FM : 'MD2,' : @FM : 'MD0,' : @FM : 'MD2-' : @FM : 'MD20'
O := @FM : 'MD2Z' : @FM : 'MD3' : @FM : 'MD9' : @FM : 'MD1'
V = '' : @FM : '0' : @FM : '5' : @FM : '-5' : @FM : '1234' : @FM : '-1234' : @FM : '1234.5'
V := @FM : 'abc' : @FM : '123456789' : @FM : '0.005' : @FM : '12a' : @FM : ' 12' : @FM : '0050' : @FM : '12 '
K = 'O' ; GOSUB RUN
V = '12.34' : @FM : '' : @FM : 'abc' : @FM : '-1.005' : @FM : '1,234.56' : @FM : '12.345678'
V := @FM : '0.5' : @FM : '7' : @FM : '-0.125' : @FM : '1E2' : @FM : ' 3 ' : @FM : '+4' : @FM : '0050'
K = 'I' ; GOSUB RUN
O = 'MT' : @FM : 'MTS' : @FM : 'MTH' : @FM : 'MTHS' : @FM : 'MT.' : @FM : 'MTS.' : @FM : 'MTS:' : @FM : 'MT/'
V = '0' : @FM : '3600' : @FM : '45296' : @FM : '86399' : @FM : '86400' : @FM : '-1'
V := @FM : '' : @FM : 'abc' : @FM : '45296.7' : @FM : '90000' : @FM : '43200' : @FM : ' 60'
K = 'O' ; GOSUB RUN
V = '12:34' : @FM : '12:34:56' : @FM : '25:00' : @FM : '' : @FM : 'abc' : @FM : '1PM'
V := @FM : '12:34PM' : @FM : '0:0' : @FM : '12' : @FM : '12.34' : @FM : '23:59:60' : @FM : '1:05AM'
V := @FM : '12:00AM' : @FM : '9.30' : @FM : '12:34:56PM' : @FM : '7:5'
K = 'I' ; GOSUB RUN
STOP
RUN:
FOR I = 1 TO DCOUNT(O, @FM)
   L = K : ' ' : O<I> : ':'
   FOR J = 1 TO DCOUNT(V, @FM)
      X = ICONV('1', 'MD0')
      IF K = 'O' THEN R = OCONV(V<J>, O<I>) ELSE R = ICONV(V<J>, O<I>)
      S = STATUS()
      X = ICONV('x', 'MD0')
      IF K = 'O' THEN R = OCONV(V<J>, O<I>) ELSE R = ICONV(V<J>, O<I>)
      L := ' [' : R : ']' : S : STATUS()
   NEXT J
   CRT L
NEXT I
RETURN
