* tafc-emulation: prime
* @DATA takes the DATA queue, SYSTEM(26) is the INPUT prompt, @(-128) ends
* attributes, PRINTERR of '' prints nothing, a negative base with a
* fractional exponent is NaN and SSELECTV sorts a dynamic array.
DATA 'QWE'
DATA 'RTY'
CRT SYSTEM(14)
X = @DATA
CRT LEN(X)
CRT SYSTEM(14)
CRT '[' : @DATA : ']'
CRT SYSTEM(26)
PROMPT 'Your choice:'
CRT SYSTEM(26)
PROMPT ''
CRT '[' : SYSTEM(26) : ']'
CRT @(-128) : 'x' : @(-127) : @(-129)
PRINTERR ''
CRT PWR(-2, 31.5)
CRT (-2) ^ 0.5
CRT PWR(-2, 2.0)
A = 'b':@FM:'c':@FM:'a'
SSELECTV A TO L
CRT L<1> : L<3>
SSELECT A TO L2
READNEXT K FROM L2 THEN CRT K
B = 'F'
SSELECT B TO L3 SETTING ST ON ERROR CRT 'not selected'
READNEXT K FROM L3 THEN CRT 'sorted ' : K
SELECT B TO L4 SETTING ST ON ERROR CRT 'not selected'
READNEXT K FROM L4 THEN CRT 'selected ' : K
