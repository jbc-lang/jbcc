* tafc-emulation: prime
* DROUND's places: '' is 0, text, a negative count and one past 99 are the
* default 4. Text of only a sign, digits and points that is no number is 0;
* other text comes back as it is (TAFC PB201214).
V = '3.14159265358979323846'
P = -1 ; CRT 'p-1 [' : DROUND(V, P) : ']'
P = '-2.5' ; CRT 'p-2.5 [' : DROUND(V, P) : ']'
P = 'x' ; CRT 'px [' : DROUND(V, P) : ']'
P = '' ; CRT 'pe [' : DROUND(V, P) : ']'
P = 1.5 ; CRT 'p1.5 [' : DROUND(V, P) : ']'
FOR P = 5 TO 22
   CRT 'p' : P : ' [' : DROUND(V, P) : ']'
NEXT P
P = 30 ; CRT 'p30 [' : DROUND(V, P) : ']'
P = 99 ; CRT 'p99 [' : DROUND(V, P) : ']'
P = 100 ; CRT 'p100 [' : DROUND(V, P) : ']'
L = 'x' : @FM : '1E3' : @FM : '3.14159.5' : @FM : '.' : @FM : '-' : @FM : '1.2.3' : @FM : 'a.5' : @FM : '5.a' : @FM : '..' : @FM : '1..' : @FM : '12abc' : @FM : '1-2' : @FM : '-.' : @FM : ' 3 ' : @FM : '3 ' : @FM : '+' : @FM : '+.' : @FM : 'x.y' : @FM : '.x' : @FM : '1.5E3'
FOR I = 1 TO DCOUNT(L, @FM)
   T = L<I>
   CRT 't' : I : ' ' : T : ' [' : DROUND(T, 2) : '] [' : DROUND(T) : ']'
NEXT I
