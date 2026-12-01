* tafc-emulation: prime
* Reading a position below -1 gives '', as -1 does (TAFC PB201214).
X = 5:@FM:'':@FM:7:@VM:8:@SM:9
CRT '1 [' : X<-1> : '] [' : X<-2> : '] [' : X<3, -1> : '] [' : X<3, -2> : '] [' : X<3, -2.5> : '] [' : X<3, 1, -2> : '] [' : X<-2, 1> : '] [' : X<3, -0.5> : '] [' : X<3, 2, -1> : ']'
CRT '2 [' : EXTRACT(X, -2) : '] [' : EXTRACT(X, 3, -2) : '] [' : EXTRACT(X, 3, 1, -5) : ']'
