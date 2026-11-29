* tafc-emulation: prime
* TAFC-CROSSCHECK.md: FMT masks from T24 code: a width before R or L
* ('16R2,'), the precision after the separator ('25R,2'), text justified
* in the width, '' as 0 under R, a fill character before the justification
* ('40=L'), a one-digit mask rounding, and a mask with no FMT code ('|',
* INTEREST, from X 'text' typos) giving ''.
DIM M(19)
M(1) = "16R2," ; M(2) = "20R2," ; M(3) = "R2," ; M(4) = "25R,2" ; M(5) = "20R,"
M(6) = "40=L" ; M(7) = "18.L" ; M(8) = "15R2," ; M(9) = "|" ; M(10) = "2"
M(11) = "1" ; M(12) = "0" ; M(13) = "INTEREST" ; M(14) = ">" ; M(15) = "iBulkData : <"
M(16) = "@ID" ; M(17) = "9" ; M(18) = "R2,$" ; M(19) = "10R0,"
V = "1234567.891"
FOR I = 1 TO 19
   CRT I : " " : M(I) : " [" : FMT(V, M(I)) : "] [" : FMT("abc", M(I)) : "] [" : FMT("", M(I)) : "]"
NEXT I
CRT "neg [" : FMT("-1500", "16R2,") : "]"
CRT "small [" : FMT("12", "R2,") : "]"
CRT "left [" : FMT("", "L2,") : "] [" : FMT("1234.5", "L2,") : "]"
CRT "fm [" : CHANGE(FMT(@FM, "2"), @FM, "^") : "]"
CRT "q4 [" : FMT("1234.5", "Q4") : "]"
X = "a"
CRT "typo [" : X "|" : "]"
CRT "slots [" : FMT("123456", "R###/###") : "] [" : FMT("12", "R###/###") : "]"
CRT "zero width [" : FMT('12', 'L%0') : "] [" : FMT('', 'L%0') : "] [" : FMT('5', 'R%0') : "]"
