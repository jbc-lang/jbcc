* TAFC PB201214 - recorded on hpz, 2026-12-02
* TAFC-PROBES.md batch 26: READBLK from a handle whose file OPENSEQ did not
* find stops with NOT_FILE_VAR, as READSEQ does.
OPENSEQ 'readblk-pending-absent' TO F THEN CRT 'opened' ELSE CRT 'pending'
READBLK V FROM F, 2 SETTING S THEN CRT 'then' ELSE CRT 'else [':S:']'
CRT 'not reached'
