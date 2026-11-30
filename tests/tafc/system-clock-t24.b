* tafc-emulation: prime
* Group 2 (TAFC-PROBES.md batch 15): the SYSTEM keys, clock functions, RND,
* GETENV and PUTENV T24 uses most. Keys with fixed values show them; the
* clock and RND show their shape and range; the port, user and command
* line depend on the environment and are left out.
L = 1017 : @FM : 1029 : @FM : 1039 : @FM : 47 : @FM : 1036 : @FM : 0 : @FM : 91 : @FM : 41 : @FM : 3 : @FM : 25 : @FM : 2021 : @FM : 2003 : @FM : 2 : @FM : 11
FOR I = 1 TO DCOUNT(L, @FM)
   V = SYSTEM(L<I>) ; CONVERT @FM : @VM : @SM TO '^]\' IN V
   CRT 'system ' : L<I> : ' [' : V : ']'
NEXT I
V = SYSTEM(1021) ; CRT 'release ' : V<1> : ' ' : V<2> : ' ' : DCOUNT(V, @FM)
V = SYSTEM(1013) ; CRT 'memory ' : DCOUNT(V, @FM) : ' ' : NUM(V<1>) : NUM(V<2>) : NUM(V<3>) : NUM(V<4>)
MS = SYSTEM(12) ; T = TIME() ; D = DATE() ; TD = TIMEDATE()
CRT 'ms ' : NUM(MS) : (MS >= 0) : (MS < 86400000) : (ABS(INT(MS / 1000) - T) <= 1)
CRT 'time ' : NUM(T) : (T >= 0) : (T < 86400) : (T = INT(T))
CRT 'date ' : (ABS(D - @DATE) <= 1) : (D > 20000) : (D = INT(D))
CRT 'timedate ' : LEN(TD) : ' ' : (TD MATCHES '2N":"2N":"2N" "2N" "3A" "4N') : ' ' : (TD[10, 11] = OCONV(D, 'D4')) : ' ' : (UPCASE(TD) = TD)
OK = 1
FOR I = 1 TO 200
   R = RND(10) ; IF R < 0 OR R > 9 OR R # INT(R) THEN OK = 0
   R = RND(-5) ; IF R < 0 OR R > 4 THEN OK = 0
NEXT I
CRT 'rnd ' : OK : ' ' : RND(1) : ' ' : RND(0) : ' [' : RND('') : ']'
P1 = PUTENV('JBCPROBE=abc') ; G1 = GETENV('JBCPROBE') ; P2 = PUTENV('bad') ; P3 = PUTENV('JBCPROBE=') ; G2 = GETENV('JBCPROBE')
CRT 'getenv [' : GETENV('NO_SUCH_VAR_X') : '] ' : P1 : ' [' : G1 : '] ' : P2 : ' ' : P3 : ' [' : G2 : ']'
