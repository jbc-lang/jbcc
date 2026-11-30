* tafc-emulation: prime
* FOR reads its TO limit and its STEP again on each pass: a body that
* changes them changes the loop.
Limit = 7 ; Stride = 1
FOR I = 1 TO Limit STEP Stride
   CRT I :
   Stride = 2 ; Limit = 4
NEXT I
CRT ' after ' : I
Stride = 1
FOR I = 1 TO 6 STEP Stride
   IF I = 1 THEN Stride = 2 ; CONTINUE
   CRT I :
NEXT I
CRT ' after ' : I
Stride = 3
FOR I = 10 TO 1 STEP -Stride
   CRT I :
   Stride = 1
NEXT I
CRT ' after ' : I
FOR I = 1 TO 5
   CRT I :
   I = I + 1
NEXT I
CRT ' after ' : I
Lim = 3
FOR I = 1 TO Lim
   CRT I :
   IF I = 2 THEN Lim = 10
   IF I = 5 THEN EXIT
NEXT I
CRT ' after ' : I
* Under prime the variable takes a value only once it passes the bounds
* check: it ends at its last value and a loop that does not run leaves it.
I = 'x' ; FOR I = 5 TO 1 ; CRT 'body' ; NEXT I ; CRT 'none ' : I
I = 'x' ; FOR I = 1 TO 3 ; NEXT I ; CRT 'plain ' : I
I = 'x' ; FOR I = 1 TO 1 ; NEXT I ; CRT 'one ' : I
I = 'x' ; FOR I = 1 TO 4 STEP 2 ; CRT I : ' ' : ; NEXT I ; CRT 'step2 ' : I
I = 'x' ; FOR I = 1 TO 5 STEP 2 ; CRT I : ' ' : ; NEXT I ; CRT 'step2 exact ' : I
I = 'x' ; FOR I = 3 TO 1 STEP -1 ; NEXT I ; CRT 'down ' : I
I = 'x' ; FOR I = 1.5 TO 3 ; CRT I : ' ' : ; NEXT I ; CRT 'from frac ' : I
I = 'x' ; FOR I = 1 TO 3 ; IF I = 2 THEN EXIT ; NEXT I ; CRT 'exit ' : I
I = 'x' ; FOR I = 1 TO 3 WHILE I < 2 ; NEXT I ; CRT 'while ' : I
I = 'x' ; FOR I = 1 TO 3 UNTIL I > 1 ; NEXT I ; CRT 'until ' : I
I = 'x' ; FOR I = 1 TO 0 ; NEXT I ; CRT 'zero ' : I
I = 'x' ; N = 3 ; FOR I = 1 TO N ; N = 1 ; NEXT I ; CRT 'shrink ' : I
