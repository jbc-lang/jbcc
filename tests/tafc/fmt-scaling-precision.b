* tafc-emulation: prime
* TAFC-PROBES.md, snippet sweep of 2026-12-02: the scaling digit of a FMT
* mask under other PRECISIONs. The first PRECISION statement of a program
* holds from its start, so the first line is under PRECISION 2.
CRT 'start ':FMT(123456, 'R22'):' ':FMT(123456, 'R20'):' ':FMT(123456, 'R24')
PRECISION 2
CRT 'p2 ':FMT(123456, 'R22'):' ':FMT(123456, 'R20'):' ':FMT(123456, 'R24'):' ':FMT(123456, 'R2')
PRECISION 6
CRT 'p6 ':FMT(123456, 'R22'):' ':FMT(123456, 'R26'):' ':FMT(123456, 'R28'):' ':FMT(123456, 'R2'):' ':FMT(123456, 'R02')
PRECISION 9
CRT 'p9 ':PWR(2, 31.5):' ':SQRT(2):' ':PWR(1.05, 0.75)
PRECISION 13
CRT 'p13 ':PWR(2, 31.5):' ':PWR(2, 0.5)
