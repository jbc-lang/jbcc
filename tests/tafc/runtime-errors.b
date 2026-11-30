* tafc-emulation: prime
* A runtime error TAFC reports itself goes to stdout and ends the program
* with status 99: a READ without ON ERROR from a variable that holds no file
* stops with NOT_FILE_VAR and the variable's name (runtime-errors-*.b have
* the other errors). ON ERROR still takes the error.
F = ''
READ R FROM F, 'K' SETTING S ON ERROR CRT 'on error ' : S ELSE CRT 'else'
OPENSEQ '/tmp', 'jbcc-probe-pending.txt' TO P ELSE CRT 'pending'
Q = ''
WRITESEQ 'x' TO Q ON ERROR CRT 'seq on error' ELSE CRT 'else'
CRT 'before'
READ R FROM F, 'K' THEN CRT 'then' ELSE CRT 'else'
CRT 'not reached'
