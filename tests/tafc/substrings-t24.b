* tafc-emulation: prime
* TAFC-PROBES.md batch 3: substrings X[s,n] and X[n] at 0, negative and
* past the end, on text and numbers, and assignment to them. T[-1] = 'XY'
* (abcdefeXY in TAFC), T[-2,-1] = 'XY' (abcdXYdef) and a text start are
* left out.
S = 'abcdef'
P = '0,2' : @FM : '1,0' : @FM : '-2,2' : @FM : '-1' : @FM : '3' : @FM : '10,2' : @FM : '2,-1' : @FM : '-10,3'
P := @FM : '0' : @FM : '-3,10' : @FM : '6,1' : @FM : '7,1' : @FM : '0,0' : @FM : '-6,1' : @FM : '-7,2' : @FM : '2,99'
P := @FM : '10' : @FM : '1.5,2' : @FM : '2,1.5' : @FM : '0,-1'
FOR I = 1 TO DCOUNT(P, @FM)
   F = FIELD(P<I>, ',', 1) ; N = FIELD(P<I>, ',', 2)
   L = P<I> : ':'
   IF INDEX(P<I>, ',', 1) THEN
      L := ' [' : S[F, N] : ']'
      T = S ; T[F, N] = 'XY' ; L := ' [' : T : ']'
      T = S ; T[F, N] = '' ; L := ' [' : T : ']'
      T = '' ; T[F, N] = 'XY' ; L := ' [' : T : ']'
   END ELSE
      L := ' [' : S[F] : ']'
      IF F >= 0 THEN T = S ; T[F] = 'XY' ; L := ' [' : T : ']'
   END
   CRT L
NEXT I
N = 12345
CRT N[2, 3] : ' ' : N[2] : ' ' : (N[1, 2] + 1) : ' ' : 12.5[2, 2]
A = 'ab' : @FM : 'cd'
CRT LEN(A[2, 3]) : ' ' : SEQ(A[3, 1])
A<2>[1, 1] = 'X' ; CONVERT @FM TO '^' IN A ; CRT A
