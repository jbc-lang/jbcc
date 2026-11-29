* tafc-emulation: prime
* TAFC-CROSSCHECK.md: LOCATE searches from 1 when its start is '', 0 or a
* negative coordinate (T24 code locates in X<-1>).
A = 'x' : @VM : 'y' : @VM : 'z'
S = ''
LOCATE 'y' IN A,S SETTING P THEN CRT "a found " : P ELSE CRT "a not " : P
LOCATE 'y' IN A,0 SETTING P THEN CRT "b found " : P ELSE CRT "b not " : P
LOCATE 'y' IN A<1>,S SETTING P THEN CRT "c found " : P ELSE CRT "c not " : P
B = 'p' : @FM : 'q'
LOCATE 'q' IN B<-1> SETTING P THEN CRT "d found " : P ELSE CRT "d not " : P
LOCATE 'r' IN B<-1> SETTING P THEN CRT "e found " : P ELSE CRT "e not " : P
C = 'u' : @FM : 'v' : @FM : 'w'
LOCATE 'v' IN C,1.5 SETTING P THEN CRT "f found " : P ELSE CRT "f not " : P
LOCATE 'u' IN C,1.5 SETTING P THEN CRT "g found " : P ELSE CRT "g not " : P
P = '99999999999'
LOCATE 'w' IN C<1, P> SETTING POS THEN CRT "h found " : POS ELSE CRT "h not " : POS
