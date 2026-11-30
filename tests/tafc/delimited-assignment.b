* tafc-emulation: prime
* Snippet sweep: assigning to a delimited substring past the end, to an
* empty last field and with a longer delimiter, of which TAFC uses the
* first byte.
E = '' ; E['*', 3, 1] = 'v' ; CRT '1 [' : E : ']'
E = 'a' ; E['*', 3, 1] = 'v' ; CRT '2 [' : E : ']'
E = 'a*b' ; E['*', 2, 1] = 'v' ; CRT '3 [' : E : ']'
E = 'a*b' ; E['*', 3, 1] = 'v' ; CRT '4 [' : E : ']'
E = 'a*b' ; E['*', 2, 3] = 'v' ; CRT '5 [' : E : ']'
E = 'a*b*c' ; E['*', 2, 1] = 'v' ; CRT '6 [' : E : ']'
E = 'a*b*' ; E['*', 3, 1] = 'v' ; CRT '7 [' : E : ']'
E = 'a*b' ; E['*', 1, 1] = 'v' ; CRT '8 [' : E : ']'
E = '' ; E['*', 1, 1] = 'v' ; CRT '9 [' : E : ']'
E = 'a--b' ; E['--', 2, 1] = 'v' ; CRT '10 [' : E : ']'
E = 'a--b' ; E['--', 3, 1] = 'v' ; CRT '11 [' : E : ']'
E = 'a*b' ; E['*', 2, 1] := 'v' ; CRT '12 [' : E : ']'
E = 'a*b' ; E['*', 4, 1] := 'v' ; CRT '13 [' : E : ']'
