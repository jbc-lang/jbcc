* tafc-emulation: prime
* TAFC-CROSSCHECK.md: masks from T24's X 'text' typos: digits only, and
* L, R or T before text that is no FMT code.
CRT "1 [" : FMT('abc', '50') : "]"
CRT "2 [" : FMT('1.5', '24') : "]"
CRT "3 [" : FMT('x', '20091210') : "]"
CRT "4 [" : FMT('', '50') : "]"
CRT "5 [" : FMT('x', 'LIMIT') : "]"
CRT "6 [" : FMT('x', 'LINK.RATE.CHILD') : "]"
CRT "7 [" : FMT('x', 'RT.SC.DOC.STATUS') : "]"
CRT "8 [" : FMT('abc', 'LAONACTCHARGE') : "]"
