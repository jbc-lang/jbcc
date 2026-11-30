* tafc-emulation: prime
* TAFC-PROBES.md batch 4: SUM drops an empty total with its mark only when
* the mark is two or more levels above the one summed; MAXIMUM and MINIMUM
* ignore a last empty element and keep the element as written.
DIM T(8)
T(1) = '1' : @SM : '2' : @FM : '' : @FM : '3'
T(2) = '1' : @SM : '2' : @VM : '' : @VM : '3'
T(3) = '1' : @SM : '2' : @FM : '' : @VM : '5'
T(4) = '' : @FM : '1' : @SM : '2'
T(5) = '1' : @SM : '2' : @FM
T(6) = '1' : @SM : '2' : @FM : 'x' : @FM : '3'
T(7) = '1' : @SM : '2' : @FM : '0' : @FM : '3'
T(8) = '1' : @VM : '2' : @FM : '' : @FM : '' : @VM : '' : @FM : '4'
FOR I = 1 TO 8
   R = SUM(T(I)) ; CONVERT @FM : @VM : @SM TO '^]\' IN R ; CRT I : ' [' : R : ']'
NEXT I
CRT '[' : MAXIMUM('-1' : @VM) : '] [' : MINIMUM(@SM : '1') : '] [' : MAXIMUM('') : MINIMUM('x') : '] [' : MAXIMUM(@FM) : '] [' : MINIMUM('5' : @FM : '') : ']'
PRECISION 3
CRT MINIMUM('1.45032' : @FM : '-3.90258') : ' ' : MAXIMUM('1.45032' : @FM : '-3.90258') : ' ' : MINIMUM('2.5' : @FM : '3')
