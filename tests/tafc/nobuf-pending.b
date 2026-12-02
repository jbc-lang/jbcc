* tafc-emulation: prime
* TAFC-PROBES.md batch 26: NOBUF of a pending handle, from an OPENSEQ that
* took ELSE, stops with NOT_FILE_VAR as the other sequential statements do.
EXECUTE 'rm -f nobuf-missing' CAPTURING JUNK
OPENSEQ 'nobuf-missing' TO Pending THEN CRT 'exists'
NOBUF Pending SETTING S THEN CRT 'then' ELSE CRT 'else [':S:'] [':STATUS():']'
CRT 'not reached'
