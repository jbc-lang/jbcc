* tafc-emulation: prime
* TAFC-PROBES.md batch 6: the multivalue functions R13 uses most, with
* REUSE, uneven lists, empty elements, text, zero divisors and marks of
* each level.
DIM A(6), B(6)
A(1) = 1 : @VM : 2 : @VM : 3 ; B(1) = 10 : @VM : 20 : @VM : 30
A(2) = 1 : @VM : 2 : @VM : 3 ; B(2) = 10
A(3) = 1 : @VM : '' : @VM : 3 ; B(3) = '' : @VM : 5
A(4) = 1 : @SM : 2 : @VM : 3 ; B(4) = 10 : @VM : 20 : @SM : 30
A(5) = 1 : @FM : 2 ; B(5) = 10 : @VM : 20 : @FM : 30
A(6) = '' ; B(6) = 1 : @VM : 2
FOR I = 1 TO 6
   R = ADDS(A(I), B(I)) : '|' : SUBS(A(I), B(I)) : '|' : MULS(A(I), B(I)) : '|' : DIVS(B(I), A(I))
   CONVERT @FM : @VM : @SM TO '^]\' IN R ; CRT I : ' ' : R
   R = ADDS(A(I), REUSE(B(I))) : '|' : MULS(REUSE(A(I)), B(I)) : '|' : SUBS(REUSE(A(I)), REUSE(B(I)))
   CONVERT @FM : @VM : @SM TO '^]\' IN R ; CRT I : ' reuse ' : R
   R = EQS(A(I), B(I)) : '|' : NES(A(I), B(I)) : '|' : LTS(A(I), B(I)) : '|' : GES(A(I), B(I)) : '|' : CATS(A(I), B(I))
   CONVERT @FM : @VM : @SM TO '^]\' IN R ; CRT I : ' cmp ' : R
NEXT I
X = 'a' : @VM : 'b' : @VM : '' ; Y = 'a' : @VM : 'c'
R = EQS(X, Y) : '|' : NES(X, Y) : '|' : EQS(X, REUSE('a')) : '|' : ANDS(X, Y) : '|' : ORS(X, '' : @VM : 0 : @VM : 1) : '|' : NOTS(X)
CONVERT @VM TO ']' IN R ; CRT 'text ' : R
R = ADDS('1' : @VM : 'x', 1 : @VM : 2) ; CONVERT @VM TO ']' IN R ; CRT 'adds text ' : R
R = MULS(' 2' : @VM : '03', 2 : @VM : 2) ; CONVERT @VM TO ']' IN R ; CRT 'muls blanks ' : R
R = DIVS(1 : @VM : 7, 3 : @VM : 2) ; CONVERT @VM TO ']' IN R ; CRT 'divs ' : R
R = MODS(7 : @VM : -7 : @VM : 7, 3 : @VM : 3 : @VM : -3) ; CONVERT @VM TO ']' IN R ; CRT 'mods ' : R
* SUMMATION and TRIMS
CRT SUMMATION(1 : @VM : 2 : @SM : 3 : @FM : 4) : ' ' : SUMMATION('') : ' ' : SUMMATION('1' : @FM : '' : @FM : '2.50') : ' ' : SUMMATION('1.10' : @VM : '2.20')
R = TRIMS('  a  b ' : @VM : ' ' : @VM : 'c  ' : @FM : '  d') ; CONVERT @FM : @VM TO '^]' IN R ; CRT '[' : R : ']'
R = SPLICE('a' : @VM : 'b', '-', 'x' : @VM : 'y' : @VM : 'z') ; CONVERT @VM TO ']' IN R ; CRT '[' : R : ']'
R = IFS(1 : @VM : 0 : @VM : '', 'a' : @VM : 'b' : @VM : 'c', 'x' : @VM : 'y' : @VM : 'z') ; CONVERT @VM TO ']' IN R ; CRT '[' : R : ']'
R = LENS('ab' : @VM : '' : @SM : 'cde') : '|' : NUMS('1' : @VM : 'x' : @VM : '') : '|' : COUNTS('aXa' : @VM : 'b', 'a')
CONVERT @VM : @SM TO ']\' IN R ; CRT '[' : R : ']'
R = SUBSTRINGS('abc' : @VM : 'defg', 2, 2) : '|' : FIELDS('a.b' : @VM : 'c', '.', 2)
CONVERT @VM TO ']' IN R ; CRT '[' : R : ']'
C = @FM : @VM : @SM
V = '^]\'
CRT 'reuse 1 ' : CONVERT(C, V, EQS(1 : @VM : '' : @VM : 3, '' : @VM : 5))
CRT 'reuse 2 ' : CONVERT(C, V, EQS('', 1 : @VM : 2)) : ' ' : CONVERT(C, V, LTS('' : @VM : 'a', 1 : @VM : ''))
CRT 'reuse 3 [' : EQS('', 'x') : '] [' : EQS('', '') : '] [' : NES('', 1) : ']'
CRT 'reuse 4 ' : CONVERT(C, V, EQS(REUSE(''), 'x' : @VM : 'y')) : ' ' : CONVERT(C, V, EQS('' : @VM : 'a', ''))
CRT 'reuse 5 ' : CONVERT(C, V, EQS('a' : @VM : 'b' : @VM : '', REUSE('a')))
CRT 'reuse 6 ' : CONVERT(C, V, ADDS(REUSE(10 : @SM : 20), 1 : @VM : 2 : @SM : 3 : @SM : 4))
CRT 'reuse 7 ' : CONVERT(C, V, ADDS(REUSE(5 : @VM : '' : @VM : ''), 1 : @VM : 1 : @VM : 1 : @VM : 1))
CRT 'reuse 8 ' : CONVERT(C, V, ADDS(REUSE(5 : @FM : '' : @VM : 7), 1 : @VM : 1 : @FM : 1 : @VM : 1 : @VM : 1))
CRT 'reuse 9 ' : CONVERT(C, V, CATS(REUSE('a' : @VM : '' : @VM : 'b'), 1 : @VM : 2 : @VM : 3 : @VM : 4))
CRT 'reuse 10 ' : CONVERT(C, V, SPLICE(REUSE('a' : @VM : 'b'), '-', 1 : @VM : 2 : @VM : 3))
CRT 'reuse 11 ' : CONVERT(C, V, ADDS(REUSE(1 : @VM : 2), 10)) : ' ' : CONVERT(C, V, ADDS(REUSE(''), 1 : @VM : 2))
CRT 'reuse 12 ' : CONVERT(C, V, ADDS(REUSE(1 : @VM : 2 : @SM : 3), 10 : @VM : 10 : @VM : 10 : @SM : 10 : @SM : 10))
CRT 'reuse 13 ' : CONVERT(C, V, DIVS(5 : @VM : 6, 0 : @VM : '')) : ' ' : CONVERT(C, V, ADDS('x', 1))
CRT 'logic ' : CONVERT(C, V, ANDS(1, 1 : @VM : 0)) : ' ' : CONVERT(C, V, ORS('' : @VM : 'a', 0)) : ' ' : CONVERT(C, V, ANDS('' : @VM : 1 : @VM : '', 1 : @VM : '' : @VM : '')) : ' ' : CONVERT(C, V, ORS('' : @VM : 1 : @VM : '', 1 : @VM : '' : @VM : ''))
CRT 'mods null ' : CONVERT(C, V, MODS('' : @VM : 5 : @VM : -7 : @VM : 8, 3 : @VM : 0 : @VM : 3)) : ' ' : CONVERT(C, V, MODS(7, 3 : @VM : 4))
