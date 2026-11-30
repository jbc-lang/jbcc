* tafc-emulation: prime
* TAFC-PROBES.md batch 2: FMT and MD keep a number as written: leading
* zeros, a minus sign on zero; a plus sign makes it text; prime skips
* blanks before it, not after it; $ before the minus; # widths truncate.
M = 'R2' : @FM : 'R0' : @FM : 'R0,' : @FM : 'L2' : @FM : '8R2' : @FM : 'R2#10' : @FM : 'R2,$#12' : @FM : '6R0,' : @FM : 'R2Z' : @FM : 'MD2' : @FM : 'R4'
V = '-0.001' : @FM : '0050.5' : @FM : '-007' : @FM : '+5' : @FM : '00' : @FM : '.5' : @FM : '-.5' : @FM : '5.' : @FM : '0.000' : @FM : ' 15' : @FM : '15 ' : @FM : '-0.005' : @FM : '099.999' : @FM : '0001234'
FOR I = 1 TO DCOUNT(M, @FM)
   L = M<I> : ':'
   FOR J = 1 TO DCOUNT(V, @FM)
      L := ' [' : FMT(V<J>, M<I>) : ']'
   NEXT J
   CRT L
NEXT I
L = 'O MD2:'
FOR J = 1 TO DCOUNT(V, @FM)
   L := ' [' : OCONV(V<J>, 'MD2') : ']'
NEXT J
CRT L
