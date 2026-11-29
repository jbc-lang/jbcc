* tafc-emulation: prime
* TAFC-CROSSCHECK.md: the operator spellings T24 uses besides the common
* ones: >< <> => =< #> #< ** ^ & ! ++ -- /= *= and a power of text.
CRT (2 >< 3) : (3 >< 3) : (2 <> 3) : (3 <> 3)
CRT (3 => 2) : (2 => 3) : (2 =< 3) : (3 =< 2)
CRT (3 #> 2) : (2 #> 3) : (3 #< 2) : (2 #< 3)
CRT (2 ** 3) : ' ' : (2 ^ 3) : ' ' : (-2 ** 2) : ' ' : (2 ** 3 ** 2) : ' ' : (2 ** 0.5)
CRT (1 & 0) : (1 & 2) : (1 ! 0) : (0 ! 0) : ('a' & 'b')
E = '' ; T = 'abc'
CRT '[' : (E ** 2) : '] [' : (T ** 2) : '] [' : (2 ** E) : '] [' : ('' ** 2) : ']'
X = 5 ; X++ ; CRT X
X-- ; CRT X
X = 5 ; X /= 2 ; CRT X
X *= 3 ; CRT X
X -= 0.5 ; CRT X
X := 'z' ; CRT X
