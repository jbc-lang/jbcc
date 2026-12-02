* TAFC PB201214 - recorded on hpz, 2026-12-02
* TAFC-PROBES.md batch 26: SEEK of a handle whose file OPENSEQ did not find
* stops with NOT_FILE_VAR, with ELSE there or not.
OPENSEQ 'seek-pending-absent' TO F THEN CRT 'opened' ELSE CRT 'pending'
SEEK F SETTING S THEN CRT 'then' ELSE CRT 'else [':S:']'
CRT 'not reached'
