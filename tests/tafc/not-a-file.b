* tafc-emulation: prime
* A file statement given a variable that holds no file takes ON ERROR,
* with 32768 in SETTING and STATUS() -1.
bad = ''
DELETE bad, 'K' SETTING rc ON ERROR CRT 'e1'
CRT STATUS() : '_' : rc
WRITE 'x' ON bad, 'K' SETTING rc ON ERROR CRT 'e2'
CRT STATUS() : '_' : rc
READ R FROM bad, 'K' SETTING rc ON ERROR CRT 'e3' THEN CRT 't' ELSE CRT 'f'
CRT STATUS() : '_' : rc
CLEARFILE bad SETTING rc ON ERROR CRT 'e4'
CRT STATUS() : '_' : rc
DIM A(2) ; MAT A = 1
MATWRITE A ON bad, 'K' SETTING rc ON ERROR CRT 'e5'
CRT STATUS() : '_' : rc
bad2 = 'text'
DELETE bad2, 'K' SETTING rc ON ERROR CRT 'e6'
CRT STATUS() : '_' : rc
FILEUNLOCK bad ON ERROR CRT 'e7'
CRT STATUS()
