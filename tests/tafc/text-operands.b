* tafc-emulation: prime
* TAFC-CROSSCHECK.md: empty and text operands where T24 code passes them:
* FOR bounds, ON selectors, DEL positions, FINDSTR occurrences, DROUND,
* CHANGE occurrences, LOCALDATE, and OCONV of a date past 9999.
FOR M = '' TO 2
  CRT "m" : M
NEXT M
FOR I = 1 TO 'abc'
  CRT "i" : I
NEXT I
MON = 2.7
ON MON GOSUB L1, L2, L3
X = 'a' : @FM : 'b' : @VM : 'c'
Y = X ; DEL Y<'',1> ; CRT "del " : OCONV(Y, 'MCP')
Y = X ; DEL Y<'abc',2> ; CRT "del " : OCONV(Y, 'MCP')
OCC = ''
FINDSTR 'b' IN X, OCC SETTING F, V THEN CRT "found" ELSE CRT "findstr '' not"
OCC = 0
FINDSTR 'b' IN X, OCC SETTING F, V THEN CRT "found" ELSE CRT "findstr 0 not"
CRT "dround [" : DROUND('abc', 4) : "] [" : DROUND('', 2) : "]"
CRT "change [" : CHANGE('aMCNbMCN', 'MCN', '%', '') : "]"
CRT "localdate [" : LOCALDATE('', 'Europe/London') : "]"
CRT "date [" : OCONV("20091224", 'D-') : "] [" : OCONV("20091224", 'D4/') : "]"
STOP
L1: CRT "on 1" ; RETURN
L2: CRT "on 2" ; RETURN
L3: CRT "on 3" ; RETURN
