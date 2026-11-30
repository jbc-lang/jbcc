* tafc-emulation: prime
* TAFC-PROBES.md batch 2: FMT masks as T24 writes them, a width before L
* or R, zero fill in quotes, commas, # slots, and text longer than the
* width. Marks in the result show as ~ (TM), ^ (VM) and | (FM).
M = "2'0'R" : @FM : '4"0"R' : @FM : '30L' : @FM : '5L' : @FM : '6R0,' : @FM : '19R'
M := @FM : '19R,' : @FM : '3R' : @FM : 'R6' : @FM : 'R#12' : @FM : '13R' : @FM : '5"0"R'
M := @FM : 'L#5' : @FM : 'R2#10' : @FM : '19R2,' : @FM : '10L' : @FM : 'R0,' : @FM : '3"0"L'
M := @FM : '4R' : @FM : '8R2' : @FM : '7L2' : @FM : '30' : @FM : '18.L' : @FM : '4>R' : @FM : '6*L'
M := @FM : '####' : @FM : '#1' : @FM : '2' : @FM : '29' : @FM : '22' : @FM : '13'
V = '' : @FM : '0' : @FM : '5' : @FM : '-5' : @FM : '123' : @FM : '12.345' : @FM : '-1234.5'
V := @FM : '007' : @FM : ' 15' : @FM : '99.995' : @FM : '-0'
V := @FM : 'abc' : @FM : '1234567890123' : @FM : 'abcdefghijk' : @FM : 'a b c' : @FM : '1E3'
MN = DCOUNT(M, @FM) ; VN = DCOUNT(V, @FM)
FOR I = 1 TO MN
   L = I : ' ' : M<I> : ':'
   FOR J = 1 TO VN
      R = FMT(V<J>, M<I>)
      CONVERT @TM : @VM : @FM TO '~^|' IN R
      L := ' [' : R : ']'
   NEXT J
   CRT L
NEXT I
