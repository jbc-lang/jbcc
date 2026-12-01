* tafc-emulation: prime
* TAFC-CROSSCHECK.md section 3: division by zero warns, gives 0, continues.
* The divisor is a decimal: TAFC gives 0.0nan or 0.0inf for other kinds
* of operands, a deliberate discrepancy (TAFC-PROBES.md W3, zero-divisors.b).
Z = 0.0
X = 7 / Z
CRT 'x=':X:' len ':LEN(X)
CRT DIVS(10:@VM:9:@VM:8, 2:@VM:Z)
CRT 'mod ':MOD(7, Z):' rem ':REM(7, Z):' div ':DIV(7, Z)
CRT 'end'
