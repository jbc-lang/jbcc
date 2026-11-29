* tafc-emulation: prime
* TAFC-CROSSCHECK.md: a dynamic-array position below -1 is read and
* assigned the way TAFC takes it.
X = 'a' : @FM : 'b'
CRT "[" : X<-2> : "]"
Y = X
Y<-2> = 'c'
CRT OCONV(Y, "MCP")
Y = X
Y<1,-3> = 'd'
CRT OCONV(Y, "MCP")
Y = X
Y<2,1,-5> = 'e'
CRT OCONV(Y, "MCP")
N = -7
Y = X
Y<N> = 'f'
CRT OCONV(Y, "MCP")
Y = X
INS 'g' BEFORE Y<-2>
CRT OCONV(Y, "MCP")
Y = X
DEL Y<-2>
CRT OCONV(Y, "MCP")
