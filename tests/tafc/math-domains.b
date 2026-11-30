* tafc-emulation: prime
* Where jbcc stopped and TAFC PB201214 goes on: maths outside its domain
* (infinity prints as 0.0inf, NaN as 0.0nan), text and odd arguments to
* functions jbcc checked. RND with a text bound, DTX('junk'), LN('abc') and
* FOLD with a text width gave values that change from run to run in TAFC
* and are left out.
CRT LN(0) : ' ' : LN(-1) : ' ' : LN(STR('9', 5000)) : ' ' : LN('0.' : STR('0', 5000) : '1') : ' ' : LN(1)
CRT EXP('x') : ' ' : EXP(20000) : ' ' : EXP(STR('9', 5000)) : ' ' : EXP(0)
CRT SQRT('text') : ' ' : SQRT(-1) : ' ' : SQRT(STR('9', 5000)) : ' ' : SQRT('0.' : STR('0', 5000) : '1') : ' ' : SQRT(16)
CRT 0 ^ -2 : ' ' : PWR(10, 10000) : ' ' : ASIN(2) : ' ' : ACOS(-3)
CRT FADD('', 1) : ' ' : FDIV(1, 0) : ' ' : BITCHECK(0) : ' ' : BITSET(129) : ' ' : CHANGETIMESTAMP(0, 1.5)
CRT COMPARE('left', 'right', 'X') : ' ' : RND(1.5) : ' ' : DTX('') : ' ' : TRIM('abc', ' ', 'X')
CRT SMUL(0, 2, -2) : ' ' : SMUL(1, 2, 1.5) : ' ' : SDIV(1, 2, -2) : ' ' : SDIV(0, '-0.00') : ' ' : SDIV(1, 'text') : ' ' : SDIV(1, 2, 1.5)
CRT DROUND(1, -1) : ' ' : DROUND(1, 1.5) : ' ' : DROUND(1, '') : ' ' : MATCHFIELD('12', '2N', 1.5)
CRT EREPLACE('ab', '', 'x', 1, 'bad') : ' ' : CHANGE('x', 'x', 'y', 1, 'bad') : ' ' : SWAP('abc', 'a', 'b', 'bad')
CRT CONVERT(@FM, '^', FOLD('text', 1.5)) : ' ' : CONVERT(@FM, '^', FOLD('text', -1))
X = ABSS('-2' : @VM : 'not numeric') ; CONVERT @VM TO ']' IN X ; CRT X
X = SPACES(@FM : 2) : '|' : SPACES(2 : @VM : @SM : 3) : '|' : SPACES(2 : @SM) ; CONVERT @FM : @VM : @SM TO '^]\' IN X ; CRT '[' : X : ']'
