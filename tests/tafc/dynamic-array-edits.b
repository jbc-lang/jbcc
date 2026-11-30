* tafc-emulation: prime
* TAFC-PROBES.md batch 3: INS, DEL, INSERT, DELETE and assignment through
* <> at positions 0, -1 and past the end, on '' and on short arrays;
* RAISE and LOWER; +=, -= and := on '' and text. Marks show as ^ (FM),
* ] (VM), \ (SM) and ~ (TM).
B = 'a' : @VM : 'b' : @FM : 'c'
P = '0' : @FM : '1' : @FM : '3' : @FM : '-1' : @FM : '2,0' : @FM : '2,-1' : @FM : '1,1,-1' : @FM : '1,3' : @FM : '3,2,1' : @FM : '1,-1'
FOR I = 1 TO DCOUNT(P, @FM)
   F = FIELD(P<I>, ',', 1) ; V = FIELD(P<I>, ',', 2) ; S = FIELD(P<I>, ',', 3)
   IF V = '' THEN V = 0
   IF S = '' THEN S = 0
   L = P<I> : ':'
   A = B ; INS 'x' BEFORE A<F, V, S> ; GOSUB SHOW
   A = '' ; INS 'x' BEFORE A<F, V, S> ; GOSUB SHOW
   A = B ; DEL A<F, V, S> ; GOSUB SHOW
   A = INSERT(B, F, V, S, 'x') ; GOSUB SHOW
   A = DELETE(B, F, V, S) ; GOSUB SHOW
   IF F # 0 THEN
      A = B ; A<F, V, S> = 'x' ; GOSUB SHOW
      A = '' ; A<F, V, S> = 'x' ; GOSUB SHOW
   END
   A = B<F, V, S> ; GOSUB SHOW
   CRT L
NEXT I
A = 'a' : @FM : 'b' ; INS '' BEFORE A<2> ; L = 'ins empty:' ; GOSUB SHOW ; CRT L
A = 'a' ; A<-1> = '' ; L = 'append empty:' ; GOSUB SHOW ; CRT L
A = '' ; A<-1> = '' ; L = 'append empty to empty:' ; GOSUB SHOW ; CRT L
A = '' ; A<-1> = 'x' ; A<-1> = 'y' ; L = 'append twice:' ; GOSUB SHOW ; CRT L
A = 'a' : @FM ; A<-1> = 'x' ; L = 'append after trailing FM:' ; GOSUB SHOW ; CRT L
A = 'a' : @FM : 'b' ; DEL A<1> ; DEL A<1> ; L = 'del all:' ; GOSUB SHOW ; CRT L
M = 'a' : @FM : 'b' : @VM : 'c' : @SM : 'd' : @TM : 'e' : CHAR(250) : 'f'
A = RAISE(M) ; L = 'raise:' ; GOSUB SHOW
A = LOWER(M) ; GOSUB SHOW
A = RAISE(RAISE(M)) ; GOSUB SHOW
A = LOWER(LOWER(M)) ; GOSUB SHOW
CRT L
A = '' ; A += 1 ; L = 'ops:' ; GOSUB SHOW
A = '5' ; A -= '' ; GOSUB SHOW
A = '1.50' ; A += 0 ; GOSUB SHOW
A = '007' ; A += 1 ; GOSUB SHOW
A = '007' ; A := 1 ; GOSUB SHOW
A = 1 ; A := '' ; GOSUB SHOW
A = '2' ; A -= 3 ; GOSUB SHOW
A = ' 4' ; A += 1 ; GOSUB SHOW
A = '1E2' ; A += 1 ; GOSUB SHOW
A = 'a' : @FM : 'b' ; A<2> := 'c' ; GOSUB SHOW
A = '1' : @VM : '2' ; A<1,2> += 5 ; GOSUB SHOW
A = '' ; A<3> += 1 ; GOSUB SHOW
CRT L
STOP
SHOW:
   T = A
   CONVERT @FM : @VM : @SM : @TM TO '^]\~' IN T
   L := ' [' : T : ']'
RETURN
