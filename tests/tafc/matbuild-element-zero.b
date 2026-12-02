* tafc-emulation: prime
* TAFC-PROBES.md, snippet sweep of 2026-12-02: MATBUILD under prime puts
* element 0 after the elements it was asked for, takes an empty delimiter
* as a field mark and reads positions past the ends as the ends. A start
* past the end changes nothing, in MATBUILD and in MATPARSE.
DIM M(3)
M(1) = 'a' ; M(2) = 'b' ; M(3) = 'c'
MATBUILD R FROM M ; CRT 'unset0 ':CHANGE(R, @FM, '^')
MATBUILD R FROM M USING '' ; CRT 'empty using ':OCONV(R, 'MX')
R = 'kept' ; MATBUILD R FROM M, 1, 99 USING '/' ; CRT 'past [':R:']'
R = 'kept' ; MATBUILD R FROM M, 3, 2 USING '/' ; CRT 'backwards [':R:']'
R = 'kept' ; MATBUILD R FROM M, 4 USING '/' ; CRT 'from4 [':R:']'
R = 'kept' ; MATBUILD R FROM M, 0 USING '/' ; CRT 'from0 [':R:']'
M(0) = 'z'
MATBUILD R FROM M ; CRT 'all ':CHANGE(R, @FM, '^')
MATBUILD R FROM M, 2 ; CRT 'from2 ':CHANGE(R, @FM, '^')
MATBUILD R FROM M, 1, 2 ; CRT 'to2 ':CHANGE(R, @FM, '^')
MATBUILD R FROM M, 2, 2 USING '/' ; CRT 'two ':R
MATBUILD R FROM M USING '' ; CRT 'empty using ':OCONV(R, 'MX')
MATBUILD R FROM M, 1, -1, '!' ; CRT 'minus1 ':R
R = 'kept' ; MATBUILD R FROM M, 3, 2 USING '/' ; CRT 'backwards [':R:']'
R = 'kept' ; MATBUILD R FROM M, 4 USING '/' ; CRT 'from4 [':R:']'
M(0) = ''
MATBUILD R FROM M, 2, 2 USING '/' ; CRT 'two, empty 0 [':R:']'
M(3) = ''
MATBUILD R FROM M USING '/' ; CRT 'empty3 [':R:']'
M(2) = ''
MATBUILD R FROM M USING '/' ; CRT 'empty23 [':R:']'
M(0) = 'z'
MATBUILD R FROM M USING '/' ; CRT 'empty23 z [':R:']'
DIM U(3)
MATPARSE U FROM 'p/q/r/s/t' USING '/'
CRT 'overflow [':U(0):']'
MATBUILD R FROM U USING '-' ; CRT 'after overflow ':R
DIM G(2,2)
MATPARSE G FROM '1/2/3/4/5/6' USING '/'
MATBUILD R FROM G USING '-' ; CRT 'grid ':R
DIM F(5)
MAT F = ''
Used = 'x'
MATPARSE F, 5, 2 FROM 'skip' SETTING Used
CRT 'backwards parse [':Used:'][':F(1):']'
Used = 'x'
MATPARSE F, 2, 2 FROM 'one' SETTING Used
CRT 'one parse [':Used:'][':F(2):']'
Used = 'x'
MATPARSE F, 6 FROM 'last' SETTING Used
CRT 'past parse [':Used:'][':F(5):']'
