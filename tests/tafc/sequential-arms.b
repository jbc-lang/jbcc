* TAFC PB201214 - recorded on hpz, 2026-12-02
* TAFC-PROBES.md batch 26: a WRITESEQ to a READONLY handle takes ELSE even
* when the statement has ON ERROR. OPENSEQ and OSOPEN of a directory take
* ON ERROR with 32768 for SETTING and the system's error 9 in STATUS().
* WEOFSEQ and FLUSH leave SETTING alone when they work.
OSWRITE 'line':CHAR(10):'block' TO 'seqarms-data'
OPENSEQ 'seqarms-data' READONLY TO F ELSE STOP
S = 'kept'
WRITESEQ 'bad' TO F SETTING S ON ERROR CRT 'writeseq on error [':S:'] [':STATUS():']' THEN CRT 'writeseq then' ELSE CRT 'writeseq else [':S:'] [':STATUS():']'
READSEQ L FROM F THEN CRT 'read [':L:']' ELSE CRT 'no first line [':STATUS():']'
READSEQ L FROM F THEN CRT 'read [':L:']' ELSE CRT 'no second line [':STATUS():']'
S = 'kept'
READSEQ L FROM F SETTING S ON ERROR CRT 'readseq on error [':S:'] [':STATUS():']' THEN CRT 'readseq then' ELSE CRT 'readseq else [':S:'] [':STATUS():']'
S = 'kept'
READBLK L FROM F, 4 SETTING S THEN CRT 'readblk then' ELSE CRT 'readblk else [':S:'] [':STATUS():']'
CLOSESEQ F
S = 'kept'
OSOPEN '.' TO F SETTING S ON ERROR CRT 'osopen directory on error [':S:'] [':STATUS():']' THEN CRT 'osopen directory then [':S:']' ELSE CRT 'osopen directory else [':S:'] [':STATUS():']'
S = 'kept'
OPENSEQ '.' TO G SETTING S ON ERROR CRT 'openseq directory on error [':S:'] [':STATUS():']' THEN CRT 'openseq directory then [':S:']' ELSE CRT 'openseq directory else [':S:'] [':STATUS():']'
S = 'kept'
OPENSEQ 'seqarms-missing' READONLY TO H SETTING S THEN CRT 'then' ELSE CRT 'openseq readonly missing else [':S:'] [':STATUS():']'
S = 'kept'
OSOPEN 'seqarms-missing' READONLY TO H SETTING S THEN CRT 'then' ELSE CRT 'osopen readonly missing else [':S:'] [':STATUS():']'
S = 'kept'
OSOPEN 'seqarms-missing' TO H SETTING S THEN CRT 'osopen missing then' ELSE CRT 'osopen missing else [':S:'] [':STATUS():']'
OPENSEQ 'seqarms-data' TO F ELSE CRT 'no open'
READSEQ L FROM F ELSE CRT 'no line'
S = 'kept'
WEOFSEQ F SETTING S THEN CRT 'weofseq then [':S:'] [':STATUS():']' ELSE CRT 'weofseq else'
S = 'kept'
FLUSH F SETTING S THEN CRT 'flush then [':S:'] [':STATUS():']' ELSE CRT 'flush else'
CLOSESEQ F
OSDELETE 'seqarms-data'
