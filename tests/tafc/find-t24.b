* tafc-emulation: prime
* TAFC-PROBES.md batch 6: FIND and FINDSTR, whole and partial matches at
* each level, the first match, an empty target and an empty array.
A = 'ab' : @FM : 'cd' : @VM : 'ef' : @SM : 'gh' : @FM : '' : @FM : 'ab'
DIM T(9)
T(1) = 'ab' ; T(2) = 'ef' ; T(3) = 'gh' ; T(4) = '' ; T(5) = 'c' ; T(6) = 'x' ; T(7) = 'h' ; T(8) = 'b' ; T(9) = 'cd' : @VM : 'ef'
FOR I = 1 TO 9
   F = 'f' ; V = 'v' ; S = 's'
   FIND T(I) IN A SETTING F, V, S THEN R = 'yes' ELSE R = 'no'
   CRT 'find ' : I : ' ' : R : ' ' : F : ',' : V : ',' : S
   F = 'f' ; V = 'v' ; S = 's'
   FINDSTR T(I) IN A SETTING F, V, S THEN R = 'yes' ELSE R = 'no'
   CRT 'findstr ' : I : ' ' : R : ' ' : F : ',' : V : ',' : S
NEXT I
F = 'f' ; FIND 'ab' IN A, 2 SETTING F THEN CRT 'second ' : F ELSE CRT 'second no ' : F
F = 'f' ; FIND 'ab' IN A, 3 SETTING F THEN CRT 'third ' : F ELSE CRT 'third no ' : F
F = 'f' ; FINDSTR 'b' IN A, 2 SETTING F THEN CRT 'str second ' : F ELSE CRT 'str second no ' : F
F = 'f' ; V = 'v' ; FIND '' IN '' SETTING F, V THEN CRT 'empty yes ' : F : ',' : V ELSE CRT 'empty no ' : F : ',' : V
F = 'f' ; FIND 'a' IN 'a' SETTING F THEN CRT 'one ' : F ELSE CRT 'one no'
F = 'f' ; FIND 1 IN '01' : @FM : '1' SETTING F THEN CRT 'num ' : F ELSE CRT 'num no'
F = 'f' ; FINDSTR 'B' IN A SETTING F THEN CRT 'case ' : F ELSE CRT 'case no ' : F
* Targets with marks span elements; FIND takes an occurrence below 1 or of
* text as 1, FINDSTR finds nothing.
F = 'f' ; V = 'v' ; S = 's'
FIND 'cd' : @VM : 'zz' IN A SETTING F, V THEN CRT 'a ' : F : V ELSE CRT 'a no'
FIND 'ef' : @SM : 'gh' IN A SETTING F, V, S THEN CRT 'c ' : F : V : S ELSE CRT 'c no'
FIND 'ab' : @FM IN A SETTING F THEN CRT 'k ' : F ELSE CRT 'k no'
FIND 'ab' : @FM : 'cd' IN A SETTING F, V THEN CRT 'l ' : F : V ELSE CRT 'l no'
FINDSTR 'b' : @FM : 'c' IN A SETTING F, V THEN CRT 'm ' : F : V ELSE CRT 'm no'
FINDSTR 'f' : @SM : 'gh' : @FM IN A SETTING F, V, S THEN CRT 'n ' : F : V : S ELSE CRT 'n no'
FINDSTR 'd' : @VM : 'e' IN A SETTING F, V THEN CRT 'j ' : F : V ELSE CRT 'j no'
F = 'f' ; FIND '' IN 'a' : @FM : '' SETTING F THEN CRT 'd ' : F ELSE CRT 'd no'
F = 'f' ; FINDSTR '' IN 'a' SETTING F THEN CRT 'i ' : F ELSE CRT 'i no'
O = 0 ; F = 'f' ; FIND 'ab' IN A, O SETTING F THEN CRT 'v0 ' : F ELSE CRT 'v0 no'
F = 'f' ; FIND 'ab' IN A, -1 SETTING F THEN CRT 'g ' : F ELSE CRT 'g no'
F = 'f' ; FINDSTR 'b' IN A, 0 SETTING F THEN CRT 'a0 ' : F ELSE CRT 'a0 no'
F = 'f' ; FIND 'ab' IN A, 2.7 SETTING F THEN CRT 'frac ' : F ELSE CRT 'frac no'
F = 'f' ; FIND 'ab' IN A, 5 SETTING F THEN CRT 'past ' : F ELSE CRT 'past no ' : F
* FINDSTR counts each start in an element, overlapping ones too.
B = 'ABC' : @FM : 'XYZ' : @VM : 'prefixXYXYsuffix' : @FM : 'aaa'
F = 'f' ; V = 'v' ; FINDSTR 'XY' IN B, 3 SETTING F, V THEN CRT 'xy3 ' : F : V ELSE CRT 'xy3 no ' : F
F = 'f' ; V = 'v' ; FINDSTR 'XY' IN B, 4 SETTING F, V THEN CRT 'xy4 ' : F : V ELSE CRT 'xy4 no ' : F
F = 'f' ; FINDSTR 'aa' IN B, 2 SETTING F THEN CRT 'aa2 ' : F ELSE CRT 'aa2 no'
F = 'f' ; FINDSTR 'C' : @FM : 'X' IN B SETTING F THEN CRT 'span ' : F ELSE CRT 'span no'
F = 'f' ; V = 'v' ; FIND 'ab' IN 'ab' : @VM : 'ab', 2 SETTING F, V THEN CRT 'find2 ' : F : V ELSE CRT 'find2 no'
