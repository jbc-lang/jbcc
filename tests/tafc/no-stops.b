* tafc-emulation: prime
* What jbcc stopped on and TAFC runs on, found by the random differential
* tester (TAFC-PROBES.md W1): INT with no whole digits or past 64 bits keeps
* the text's sign and digits; a count or code past 64 bits is the most
* negative integer; CHAR of a blank is byte 0; a divisor that is 0 at the
* PRECISION ('0.000001' at the default 4) is a division by zero, which gives
* 0 under prime (jbcc's long division never ended on it).
CRT '[' : INT('.5') : '|' : INT('99999999999999999999') : '|' : INT('-12345678901234567890.5') : ']'
CRT '[' : STR('ab', '99999999999999999999') : '|' : SPACE('-123456789012345678901') : ']'
CRT SEQ(CHAR(-123456789012345678901)) : '|' : SEQ(CHAR(' '))
CRT 12 / '0.000001'
CRT 5 / '0.00004'
CRT 1 / '0.00000000001'
CRT 2[1.5]
CRT 'end'
