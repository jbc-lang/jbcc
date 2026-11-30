* tafc-emulation: prime
* A sequential statement on a handle from an OPENSEQ that took ELSE, before
* anything is written, stops with NOT_FILE_VAR and no Var line; so does
* CLOSESEQ or OSCLOSE of a variable that holds no file, except as the last
* statement of a program, where TAFC ends first.
OPENSEQ '/tmp', 'jbcc-probe-pending.txt' TO P ELSE CRT 'pending'
READSEQ L FROM P THEN CRT 'read' ELSE CRT 'else'
CRT 'not reached'
