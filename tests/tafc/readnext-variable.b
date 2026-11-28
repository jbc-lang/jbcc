* tafc-emulation: prime
* TAFC-CROSSCHECK.md: READNEXT from a variable that holds a dynamic array
* reads its fields and leaves the variable unchanged.
L = "a" : @FM : "b" : @FM : "c"
N = 0
LOOP
   READNEXT X FROM L SETTING P ELSE EXIT
   N += 1
   IF N > 5 THEN EXIT
   CRT "got [" : X : "] " : P
REPEAT
CRT "after [" : CHANGE(L, @FM, "^") : "]"
