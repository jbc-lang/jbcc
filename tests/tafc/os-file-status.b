* tafc-emulation: prime
* TAFC-PROBES.md batch 26: OSDELETE of a missing file gives 128 to SETTING
* and the system's error number to STATUS(), takes ON ERROR, and runs on
* without one. OSWRITE, OSDELETE and OSREAD leave SETTING alone when they
* succeed. OSWRITE writes bytes 128 and 0 as they are and ends the file
* with a newline, in place of a field mark the text ends with. WRITELIST
* leaves SETTING alone too. RELEASE of a variable that
* holds no file takes ON ERROR with STATUS() -1.
EXECUTE 'rm -f osst-file osst-missing' CAPTURING JUNK
S = 'kept'
OSDELETE 'osst-missing' SETTING S ON ERROR CRT 'on error [':S:'] [':STATUS():']'
S = 'kept'
OSDELETE 'osst-missing' SETTING S
CRT 'after [':S:'] [':STATUS():']'
OSDELETE 'osst-missing'
CRT 'runs on [':STATUS():']'
S = 'kept'
OSWRITE 'new' TO 'osst-file' SETTING S
CRT 'oswrite [':S:'] [':STATUS():']'
OSWRITE 'x':CHAR(128):'y':CHAR(0):'z' TO 'osst-file'
EXECUTE 'od -An -tx1 osst-file' CAPTURING DUMP
CRT 'oswrite bytes [':TRIM(DUMP<1>):']'
OSREAD B FROM 'osst-file' THEN CRT LEN(B):' ':OCONV(B, 'MX') ELSE CRT 'no read'
OSWRITE '' TO 'osst-file'
EXECUTE 'od -An -tx1 osst-file' CAPTURING DUMP
CRT 'empty [':TRIM(DUMP<1>):']'
OSWRITE 'a':CHAR(10) TO 'osst-file'
EXECUTE 'od -An -tx1 osst-file' CAPTURING DUMP
CRT 'ends with a newline [':TRIM(DUMP<1>):']'
OSWRITE 'a':@FM TO 'osst-file'
EXECUTE 'od -An -tx1 osst-file' CAPTURING DUMP
CRT 'ends with a field mark [':TRIM(DUMP<1>):']'
OSWRITE 'a':CHAR(13) TO 'osst-file'
EXECUTE 'od -An -tx1 osst-file' CAPTURING DUMP
CRT 'ends with a return [':TRIM(DUMP<1>):']'
S = 'kept'
OSREAD B FROM 'osst-file' SETTING S THEN CRT 'osread [':S:'] [':STATUS():']' ELSE CRT 'no osread'
OSWRITE 'a':CHAR(10):'b':@FM:'c':CHAR(13):CHAR(10) TO 'osst-file'
OSREAD B FROM 'osst-file' THEN CRT 'osread [':OCONV(B, 'MX'):']' ELSE CRT 'no osread'
S = 'kept'
OSDELETE 'osst-file' SETTING S ON ERROR CRT 'err'
CRT 'deleted [':S:'] [':STATUS():']'
S = 'kept'
OSREAD B FROM 'osst-file' SETTING S THEN CRT 'read' ELSE CRT 'osread else [':S:'] [':STATUS():']'
S = 'kept'
OSWRITE 'x' TO '/osst-no-such-dir/file' SETTING S ON ERROR CRT 'oswrite on error [':S:'] [':STATUS():']'
CRT 'end [':S:']'
RELEASE 'missing' ON ERROR CRT 'release of the default file ':STATUS()
Bad = 'invalid'
RELEASE Bad, 'owned' ON ERROR CRT 'release of a variable ':STATUS()
S = 'kept'
WRITELIST 'a':@FM:'':@FM:'b':@FM:'' TO 'osstlist' SETTING S ON ERROR CRT 'write failed'
CRT 'writelist [':S:']'
N = 'kept'
GETLIST 'osstlist' TO L SETTING N THEN CRT N:' ':CHANGE(L, @FM, '^') ELSE CRT 'no list'
WRITELIST '' ON 'osstempty'
GETLIST 'osstempty' TO L THEN CRT 'empty list read [':L:']' ELSE CRT 'no empty list'
DELETELIST 'osstlist'
DELETELIST 'osstempty'
