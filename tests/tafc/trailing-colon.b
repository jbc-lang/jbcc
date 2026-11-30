* tafc-emulation: prime
* jbccom's grammar takes a colon at the end of any expression (resultant
* ':'), as T24's EB.COMPILE writes EXECUTE 'CATALOG ':F: PASSLIST L; a
* reserved word after it starts the next clause.
X = 'a' :
CRT '[' : X : ']'
IF 'b' : THEN CRT 'then' ELSE CRT 'else'
L = 'a' : @FM : 'b'
Y = L : ; CRT DCOUNT(Y, @FM)
FOR I = 1 : TO 2 : ; CRT I : ; NEXT I
CRT
