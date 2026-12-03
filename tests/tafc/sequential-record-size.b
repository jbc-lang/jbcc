* tafc-emulation: prime
* TAFC-DEEP-DIVE.md section 6: READSEQ takes up to the record size, 1024
* bytes unless IOCTL command 62 (JIOCTL_COMMAND_SEQ_CHANGE_RECORDSIZE)
* changed it; the rest of a longer line is the next read. After command
* 60 (JIOCTL_COMMAND_SEQ_NO_DELIMITER) a line end is data. Each read
* shows its length and first character.
P = 'sequential-record-size.tmp'
OPENSEQ P TO F THEN NULL ELSE NULL
WRITESEQ STR('a', 2000) TO F ELSE NULL
WRITESEQ 'tail' TO F ELSE NULL
WRITESEQ STR('b', 1024) TO F ELSE NULL
WRITESEQ STR('c', 1025) TO F ELSE NULL
CLOSESEQ F
ND = 0 ; SIZE = ''
T = 'default' ; GOSUB READALL
T = 'size 3000' ; SIZE = 3000 ; GOSUB READALL
T = 'size 10' ; SIZE = 10 ; GOSUB READALL
T = 'size 0' ; SIZE = 0 ; GOSUB READALL
T = 'nodelim' ; ND = 1 ; SIZE = '' ; GOSUB READALL
T = 'nodelim size 3000' ; ND = 1 ; SIZE = 3000 ; GOSUB READALL
T = 'nodelim size 1500' ; ND = 1 ; SIZE = 1500 ; GOSUB READALL
T = 'size then nodelim' ; ND = 2 ; SIZE = 1500 ; GOSUB READALL
DELETESEQ P ELSE NULL
STOP
READALL:
OPENSEQ P TO F ELSE CRT 'open else'
R = ''
IF ND = 1 THEN R := ' nodelim=' : IOCTL(F, 60, '')
IF SIZE # '' THEN R := ' size=' : IOCTL(F, 62, SIZE)
IF ND = 2 THEN R := ' nodelim=' : IOCTL(F, 60, '')
L = ''
FOR I = 1 TO 12
   X = 'old'
   READSEQ X FROM F THEN L := ' ' : LEN(X) : X[1,1] ELSE L := ' else' : LEN(X) ; EXIT
NEXT I
CRT T : R : ' :' : L
CLOSESEQ F
ND = 0 ; SIZE = ''
RETURN
