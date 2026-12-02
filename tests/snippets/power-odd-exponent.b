* jbcc keeps the parity of a whole exponent too large for a double; TAFC
* PB201214 gives 1, also for 9007199254740991, which a double holds.
CRT PWR(-1,'9007199254740993')
CRT PWR(-1, 9007199254740991)
