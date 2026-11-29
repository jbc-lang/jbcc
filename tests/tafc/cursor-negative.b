* tafc-emulation: prime
* TAFC-CROSSCHECK.md: @(x,y) with a negative coordinate is the one-argument
* code: @(0,-3) is @(0) and @(-2,1) is @(-2).
X = @(0, -3)
CRT "len " : LEN(X) : " [" : OCONV(X, "MX") : "]"
Y = @(-2, 1)
CRT "len " : LEN(Y) : " [" : OCONV(Y, "MX") : "]"
