* tafc-emulation: prime
* TAFC-CROSSCHECK.md: MOD takes text that is not a number as 0.
D = "20AB"
CRT "mod1 [" : MOD(D[1,4], 4) : "]"
E = ""
CRT "mod2 [" : MOD(E, 12) : "]"
