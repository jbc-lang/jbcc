* tafc-emulation: prime
* Under PRECISION 0 a position of 1.5 is 2 everywhere, EXTRACT included:
* positions round at the PRECISION, then truncate (TAFC PB201214).
PRECISION 0
X = 'a':@FM:'b':@FM:'c'
P = 1.5 ; S = '1.5' ; Q = 1.4 ; R = 2.5 ; M = 1 + 0.5
CRT '1 [' : X<1.5> : '] [' : X<P> : '] [' : X<S> : '] [' : X<Q> : '] [' : X<R> : '] [' : X<M> : ']'
CRT '2 [' : EXTRACT(X, P) : '] [' : EXTRACT(X, S) : '] [' : EXTRACT(X, R) : ']'
CRT '3 [' : 'abc'[P, 1] : '] [' : 'abc'[S, 1] : '] [' : 'abc'[R, 1] : '] [' : 'abc'[1, P] : '] [' : 'abc'[1, S] : ']'
CRT '4 [' : FIELD('a,b,c', ',', P) : '] [' : FIELD('a,b,c', ',', S) : '] [' : LEFT('abc', P) : '] [' : LEFT('abc', S) : '] [' : STR('x', P) : '] [' : STR('x', S) : ']'
CRT '5 [' : 'abc'[R, 1] : '] [' : 'abcd'[3.5, 1] : '] [' : X<0.5> : '] [' : X<2.4> : ']'
