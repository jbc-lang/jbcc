* tafc-emulation: prime
* TAFC-DEEP-DIVE.md section 6: STATUS of a record file gives 31 fields
* with 0 in 24 to 26, 28 and 29, and field 27 is the path of field 20.
* The type, modulo and separation (21 to 23) are those of a hashed file
* in TAFC and of jbcc's memory file, and are left out.
* jbcc-options: --memory-file PROBE.F
EXECUTE 'CREATE-FILE PROBE.F 1 3' CAPTURING JUNK
OPEN 'PROBE.F' TO F ELSE STOP 201, 'PROBE.F'
STATUS S FROM F THEN CRT 'then' ELSE CRT 'else'
CRT 'fields ':DCOUNT(S, @FM):' 20=27 ':(S<20> = S<27>):' 27 names the file ':(INDEX(S<27>, 'PROBE.F', 1) > 0)
CRT '24-26 [':S<24>:'|':S<25>:'|':S<26>:'] 28-31 [':S<28>:'|':S<29>:'|':(S<30> # ''):'|':S<31>:']'
I = FILEINFO(F, 1)
CRT 'fileinfo 1 fields ':DCOUNT(I, @FM):' 27=status ':(I<27> = S<27>)
