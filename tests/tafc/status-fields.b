* tafc-emulation: prime
* TAFC-DEEP-DIVE.md section 6: the STATUS statement gives 31 fields; on a
* sequential file 22 to 26, 28 and 29 are 0, 27 is the path of field 20,
* 30 the user and 31 empty. FILEINFO with a key other than 0 gives the
* same fields without the empty last one. Fields 1 to 5 and 20 differ
* between TAFC and jbcc and are left out.
P = 'status-fields.tmp'
OPENSEQ P TO F THEN NULL ELSE NULL
WRITESEQ 'abc' TO F ELSE NULL
WRITESEQ 'defg' TO F ELSE NULL
CLOSESEQ F
OPENSEQ P TO F ELSE NULL
STATUS S FROM F THEN CRT 'then' ELSE CRT 'else'
CRT 'fields ':DCOUNT(S, @FM):' size ':S<6>:' type ':S<21>
CRT '20=27 ':(S<20> = S<27>):' 27 names the file ':(INDEX(S<27>, P, 1) > 0)
CRT '22-26 [':S<22>:'|':S<23>:'|':S<24>:'|':S<25>:'|':S<26>:']'
CRT '28-31 [':S<28>:'|':S<29>:'|':(S<30> # ''):'|':S<31>:']'
FOR K = -1 TO 3
   I = FILEINFO(F, K)
   IF K = 0 THEN CRT 'fileinfo 0 [':I:']' ; CONTINUE
   CRT 'fileinfo ':K:' fields ':DCOUNT(I, @FM):' type ':I<21>:' 27=status ':(I<27> = S<27>):' 30=status ':(I<30> = S<30>)
NEXT K
CLOSESEQ F
DELETESEQ P ELSE NULL
