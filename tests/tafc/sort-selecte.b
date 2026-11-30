* tafc-emulation: prime
* Snippet sweep: SORT keeps a text mark inside its element, and SELECTE
* copies the default list from its start.
items = 'B' : @VM : 'AA' : @SM : 'A' : @TM : 'B'
CRT CONVERT(@FM : @TM, '|~', SORT(items))
CRT CONVERT(@FM, '|', SORT('b' : @FM : 'a' : @VM : 'c' : @SM : '')) : ' [' : SORT('') : ']'
D = 'first' : @FM : 'second' : @FM : 'third'
FORMLIST D
READNEXT Key THEN CRT Key
SELECTE TO Copied SETTING Code
CRT Code : ' ' : STATUS()
READNEXT Key FROM Copied THEN CRT 'copy ' : Key
READNEXT Key THEN CRT 'default ' : Key
READNEXT Key FROM Copied THEN CRT 'copy ' : Key
