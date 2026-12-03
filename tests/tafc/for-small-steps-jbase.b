* tafc-emulation: jbase
* TAFC-DEEP-DIVE.md section 7: under jbase a FOR with a step below 1 runs
* its iterations, and a step of 0 runs until the program leaves the loop
* (for-small-steps.b has the prime behaviour).
FOR A = 1 TO 4 STEP 1.5 ; CRT 'a ':A ; NEXT A
CRT 'a after [':A:']'
FOR B = 1 TO 2 STEP 0.5 ; CRT 'b ':B ; NEXT B
CRT 'b assigned ':ASSIGNED(B)
FOR C = 4 TO 1 STEP -1.5 ; CRT 'c ':C ; NEXT C
FOR D = 2 TO 1 STEP -0.5 ; CRT 'd ':D ; NEXT D
CRT 'd assigned ':ASSIGNED(D)
S = 0.25
FOR E = 0 TO 1 STEP S ; CRT 'e ':E ; NEXT E
S = 2.9
FOR F = 1 TO 7 STEP S ; CRT 'f ':F ; NEXT F
S = 0
N = 0
FOR G = 1 TO 2 STEP S ; N += 1 ; IF N >= 3 THEN EXIT
NEXT G
CRT 'step 0 ran ':N:' assigned ':ASSIGNED(G)
N = 0
FOR H = 1 TO 2 STEP 0 ; N += 1 ; IF N >= 3 THEN EXIT
NEXT H
CRT 'literal 0 ran ':N
FOR I = 1 TO 2 STEP 0.99 ; CRT 'i ':I ; NEXT I
FOR J = 1 TO 2 STEP 1.0 ; CRT 'j ':J ; NEXT J
FOR K = 1 TO 2 STEP '.5' ; CRT 'k ':K ; NEXT K
FOR L = 1 TO 2 STEP '01' ; CRT 'l ':L ; NEXT L
K2 = 7
FOR K2 = 1 TO 2 STEP 0.5 ; CRT 'k2 ':K2 ; NEXT K2
CRT 'kept [':K2:']'
CRT 'end'
