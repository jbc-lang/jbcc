NEXT = 0
FOR I = 1 TO 3 ; IF I = 2 THEN NEXT += 4 ; NEXT I
CRT (NEXT)
FOR I = 1 TO 2 ; IF 1 THEN GOTO NEXT ; NEXT: CRT I ; NEXT I
* jbcc-options: --keyword-names
