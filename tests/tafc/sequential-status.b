* tafc-emulation: prime
* TAFC-PROBES.md batch 26: what the sequential statements leave in SETTING
* and STATUS(). SETTING is left alone when the statement succeeds. READSEQ
* and READBLK at the end keep their variable, with 32768 in SETTING and
* STATUS() 1; READBLK takes THEN with fewer bytes than it asked for. CREATE
* takes ELSE for a variable that holds no handle and for an open one, and
* THEN for a second pending handle on a file created meanwhile. WEOFSEQ on a
* READONLY handle does nothing; NOBUF takes THEN on a used handle; SEEK
* before the start takes THEN. A write to a READONLY handle gives 24576.
EXECUTE 'rm -f seqst-new seqst-file seqst-missing' CAPTURING JUNK
F = ''
CREATE F ELSE CRT 'create of an empty handle: else'
S = 'kept'
CREATE F SETTING S ELSE CRT 'setting [':S:'] status [':STATUS():']'
OPENSEQ 'seqst-new' TO P THEN CRT 'exists'
OPENSEQ 'seqst-new' TO OTHER THEN CRT 'exists'
S = 'kept'
CREATE P SETTING S THEN CRT 'created [':S:'] [':STATUS():']' ELSE CRT 'create else'
READSEQ V FROM P THEN CRT 'read' ELSE CRT 'empty [':STATUS():']'
WRITESEQ 'winner' TO P THEN CRT 'written' ELSE CRT 'write else [':STATUS():']'
S = 'kept'
CREATE OTHER SETTING S THEN CRT 'the other handle: then [':S:']' ELSE CRT 'the other handle: else [':S:'] [':STATUS():']'
S = 'kept'
CREATE P SETTING S THEN CRT 'created again [':S:']' ELSE CRT 'exists [':S:'] [':STATUS():']'
S = 'kept'
FLUSH P SETTING S THEN CRT 'flush [':S:'] [':STATUS():']' ELSE CRT 'flush else [':S:']'
S = 'kept'
WEOFSEQ P SETTING S THEN CRT 'weofseq [':S:']' ELSE CRT 'weofseq else [':S:']'
S = 'kept'
WRITESEQ 'second' TO P SETTING S THEN CRT 'writeseq [':S:']' ELSE CRT 'writeseq else'
CLOSESEQ P
CLOSESEQ OTHER
OPENSEQ 'seqst-new' TO Q THEN CRT 'now exists' ELSE CRT 'still missing'
LOOP
   READSEQ V FROM Q ELSE EXIT
   CRT 'line [':V:']'
REPEAT
CLOSESEQ Q
OPENSEQ 'seqst-file' TO F ELSE CREATE F ELSE CRT 'no create'
WRITESEQ 'abcdef' TO F ELSE CRT 'no write'
WRITESEQ 'second' TO F ELSE CRT 'no write'
CLOSESEQ F
S = 'kept'
OPENSEQ 'seqst-file' TO F SETTING S THEN CRT 'openseq [':S:'] [':STATUS():']' ELSE CRT 'openseq else'
S = 'kept'
READSEQ L FROM F SETTING S THEN CRT 'read [':L:'] [':S:'] [':STATUS():']' ELSE CRT 'read else'
READSEQ L FROM F THEN NULL ELSE CRT 'unexpected end'
S = 'kept'
READSEQ L FROM F SETTING S THEN CRT 'read past the end' ELSE CRT 'eof [':L:'] [':S:'] [':STATUS():']'
S = 'kept'
NOBUF F SETTING S THEN CRT 'nobuf after reading then [':S:'] [':STATUS():']' ELSE CRT 'nobuf after reading else [':S:'] [':STATUS():']'
SEEK F, 3, 0 THEN CRT 'seek then [':STATUS():']' ELSE CRT 'seek else'
READSEQ L FROM F THEN CRT '[':L:']' ELSE CRT 'no line'
SEEK F, -2, 2 THEN CRT 'seek from the end' ELSE CRT 'seek else'
READSEQ L FROM F THEN CRT '[':L:']' ELSE CRT 'no line [':L:']'
SEEK F, -100, 0 THEN CRT 'seek before the start: then' ELSE CRT 'seek before the start: else [':STATUS():']'
SEEK F, 0, 0 ELSE CRT 'seek else'
S = 'kept'
READBLK B FROM F, 4 SETTING S THEN CRT 'block [':B:'] [':S:'] [':STATUS():']' ELSE CRT 'block else'
S = 'kept'
READBLK B FROM F, 100 SETTING S THEN CRT 'short then [':LEN(B):'] [':S:'] [':STATUS():']' ELSE CRT 'short else [':LEN(B):'] [':S:'] [':STATUS():']'
S = 'kept'
READBLK B FROM F, 4 SETTING S THEN CRT 'at the end then [':LEN(B):'] [':S:']' ELSE CRT 'at the end else [':LEN(B):'] [':S:'] [':STATUS():']'
SEEK F, 0, 0 ELSE CRT 'seek else'
S = 'kept'
WRITEBLK 'XY' TO F SETTING S THEN CRT 'writeblk [':S:'] [':STATUS():']' ELSE CRT 'writeblk else'
CLOSESEQ F
OPENSEQ 'seqst-file' READONLY TO F ELSE CRT 'no open'
S = 'kept'
WRITESEQ 'b' TO F SETTING S THEN CRT 'write readonly then [':S:']' ELSE CRT 'write readonly else [':S:'] [':STATUS():']'
S = 'kept'
WRITEBLK 'XY' TO F SETTING S THEN CRT 'writeblk readonly then [':S:']' ELSE CRT 'writeblk readonly else [':S:'] [':STATUS():']'
S = 'kept'
WEOFSEQ F SETTING S ON ERROR CRT 'weof readonly on error [':S:'] [':STATUS():']'
CRT 'after weof [':S:'] [':STATUS():']'
S = 'kept'
WEOFSEQ F SETTING S THEN CRT 'weof readonly then [':S:']' ELSE CRT 'weof readonly else [':S:'] [':STATUS():']'
S = 'kept'
FLUSH F SETTING S THEN CRT 'flush readonly then [':S:']' ELSE CRT 'flush readonly else [':S:'] [':STATUS():']'
CLOSESEQ F
OPENSEQ 'seqst-file' TO F ELSE CRT 'no open'
S = 'kept'
NOBUF F SETTING S THEN CRT 'nobuf fresh then [':S:'] [':STATUS():']' ELSE CRT 'nobuf fresh else [':S:']'
S = 'kept'
NOBUF F SETTING S THEN CRT 'nobuf twice then [':S:'] [':STATUS():']' ELSE CRT 'nobuf twice else [':S:']'
CLOSESEQ F
OSREAD B FROM 'seqst-file' THEN CRT '[':CHANGE(B, @FM, '^'):']' ELSE CRT 'no read'
S = 'kept'
OPENSEQ 'seqst-missing' TO G SETTING S THEN CRT 'opened' ELSE CRT 'openseq missing [':S:'] [':STATUS():']'
S = 'kept'
OPENSEQ '/seqst-no-dir/file' TO H SETTING S THEN CRT 'opened' ELSE CRT 'openseq no directory [':S:'] [':STATUS():']'
S = 'kept'
DELETESEQ 'seqst-missing' SETTING S THEN CRT 'deleted missing' ELSE CRT 'deleteseq missing [':S:'] [':STATUS():']'
S = 'kept'
DELETESEQ 'seqst-file' SETTING S THEN CRT 'deleted [':S:'] [':STATUS():']' ELSE CRT 'delete else [':S:']'
OPENSEQ 'seqst-file' TO F THEN CRT 'still there' ELSE CRT 'gone [':STATUS():']'
EXECUTE 'rm -f seqst-new' CAPTURING JUNK
