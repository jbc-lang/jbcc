Value = 'a::b::c::'
X = GROUP(Value, '::', 2) ; CRT X, COL1(), COL2()
X = GROUP(Value, '::', 2, 2) ; CRT X, COL1(), COL2()
X = GROUP(Value, '::', 4) ; CRT '[':X:']', COL1(), COL2()
X = GROUP(Value, '::', 5) ; CRT '[':X:']', COL1(), COL2()
X = GROUP('plain', '', 1) ; CRT X, COL1(), COL2()
CRT GROUP('a::b::c', '::', 2, 20)
