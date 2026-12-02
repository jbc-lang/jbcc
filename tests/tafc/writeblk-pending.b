* TAFC PB201214 - recorded on hpz, 2026-12-02
* TAFC-PROBES.md batch 26: WRITEBLK to a handle whose file OPENSEQ did not
* find stops with NOT_FILE_VAR. WRITESEQ makes the file.
OPENSEQ 'writeblk-pending-absent' TO F THEN CRT 'opened' ELSE CRT 'pending'
WRITEBLK 'no' TO F SETTING S THEN CRT 'then' ELSE CRT 'else [':S:']'
CRT 'not reached'
