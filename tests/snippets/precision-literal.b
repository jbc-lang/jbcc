PRECISION 6
PRECISION 2
* TAFC prints 999.99: it keeps the literal at the first PRECISION (6) and
* rescales it without rounding. jbcc rounds operands at the current
* PRECISION and prints 1000 (TAFC-CROSSCHECK.md, mixed precision).
PRINT 999.999 / 1
