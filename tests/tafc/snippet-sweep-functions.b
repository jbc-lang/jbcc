* tafc-emulation: prime
* TAFC-PROBES.md, snippet sweep of 2026-12-02: what the differing snippets
* showed, one call to a line (TAFC evaluates the operands of ":" from
* right to left, so each side effect has a statement of its own).
* SELECT and SSELECT give SETTING 0.
* jbcc-options: --memory-file PROBE.F
EXECUTE 'CREATE-FILE PROBE.F 1 1' CAPTURING JUNK
OPEN 'PROBE.F' TO F ELSE STOP 201, 'PROBE.F'
CLEARFILE F
WRITE 'r' ON F, 'k1'
Code = 'unset' ; D2 = 'a':@FM:'b':@FM:'c' ; SELECT D2 SETTING Code
CRT 'select array [':Code:']'
Code = 'unset' ; D3 = '' ; SELECT D3 SETTING Code
CRT 'select empty [':Code:']'
Code = 'unset' ; SELECT D2 TO 3 SETTING Code
CRT 'select to 3 [':Code:']'
Code = 'unset' ; SELECT F SETTING Code
CRT 'select file [':Code:']'
Code = 'unset' ; SSELECT F SETTING Code
CRT 'sselect file [':Code:']'
CLEARSELECT
* The bit table: BITLOAD of a value and bit 0 give 0.
X = BITRESET(0)
X = BITSET(1)
V = BITLOAD('FF')
CRT 'bitload value [':V:'] [':BITLOAD():']'
V = BITLOAD('')
CRT 'bitload empty [':V:']'
X = BITRESET(0)
CRT 'bitset 0 on empty ':BITSET(0)
CRT 'bitset 0 on full ':BITSET(0)
CRT 'bitreset 0 on full ':BITRESET(0)
X = BITSET(3)
CRT 'bitset 0 on some ':BITSET(0)
CRT 'bitchange 0 ':BITCHANGE(0)
CRT 'bitcheck 0 ':BITCHECK(0)
X = BITRESET(0)
* DTX of a number at or past the largest 64-bit one is 0.
CRT 'dtx ':DTX(4294967297):' ':DTX(9007199254740993):' ':DTX('9223372036854775806'):' ':DTX('9223372036854775807')
CRT 'dtx ':DTX('9223372036854775808'):' ':DTX('18446744073709551618'):' ':DTX(-4294967297):' ':DTX('-9223372036854775809')
* SOUNDEX drops a code that repeats the one before it.
CRT 'soundex Robert ':SOUNDEX('Robert')
CRT 'soundex Tymczak ':SOUNDEX('Tymczak')
CRT 'soundex Lee ':SOUNDEX('Lee')
CRT 'soundex Ashcraft ':SOUNDEX('Ashcraft')
CRT 'soundex Pfister ':SOUNDEX('Pfister')
CRT 'soundex Jackson ':SOUNDEX('Jackson')
CRT 'soundex Bobby ':SOUNDEX('Bobby')
CRT 'soundex Lloyd ':SOUNDEX('Lloyd')
CRT 'soundex Mississippi ':SOUNDEX('Mississippi')
CRT 'soundex Honeyman ':SOUNDEX('Honeyman')
CRT 'soundex bbb ':SOUNDEX('bbb')
CRT 'soundex Ssss ':SOUNDEX('Ssss')
CRT 'soundex Abab ':SOUNDEX('Abab')
CRT 'soundex Pfpf ':SOUNDEX('Pfpf')
CRT 'soundex Sczs ':SOUNDEX('Sczs')
CRT 'soundex a1b2c3 ':SOUNDEX('a1b2c3')
* A cursor coordinate is the low 32 bits of a 64-bit whole number.
CRT 'at a ':OCONV(@(4294967301,0), 'MX')
CRT 'at b ':OCONV(@(2147483648,0), 'MX')
CRT 'at c ':OCONV(@(2147483647,0), 'MX')
CRT 'at d ':OCONV(@(0,4294967298), 'MX')
CRT 'at e ':OCONV(@(9223372036854775807,0), 'MX')
CRT 'at f ':OCONV(@(5,9223372036854775807), 'MX')
CRT 'at g ':OCONV(@('18446744073709551621',0), 'MX')
CRT 'at h ':OCONV(@(4294967295,0), 'MX')
CRT 'at i ':OCONV(@(4294967294,0), 'MX')
CRT 'at j ':OCONV(@(0,2147483647), 'MX')
CRT 'at k ':OCONV(@(0,2147483648), 'MX')
CRT 'at l ':OCONV(@(3000000000,0), 'MX')
* MAKETIMESTAMP, LOCALDATE and LOCALTIME cut fractions and divide
* towards zero before 1970.
CRT 'stamp ':MAKETIMESTAMP(732, 0.5, 'UTC'):' ':MAKETIMESTAMP(732, 1.9, 'UTC'):' ':MAKETIMESTAMP(732.9, 10, 'UTC'):' ':MAKETIMESTAMP(731, 86399, 'UTC')
CRT 'localdate ':LOCALDATE(-1, 'UTC'):' ':LOCALDATE(-86400, 'UTC'):' ':LOCALDATE(-86401, 'UTC'):' ':LOCALDATE(86399.9, 'UTC'):' ':LOCALDATE(-1.5, 'UTC')
CRT 'localtime ':LOCALTIME(-0.5, 'UTC'):' ':LOCALTIME(-1, 'UTC'):' ':LOCALTIME(-1.5, 'UTC'):' ':LOCALTIME(1.9, 'UTC'):' ':LOCALTIME(-86400, 'UTC'):' ':LOCALTIME(86399.9, 'UTC')
* A math function's result is its double times 10^PRECISION, rounded.
CRT 'pwr ':PWR(2, 31.5):' ':PWR(2, 40.5):' ':PWR(2, 50.5):' ':PWR(2, 0.5):' ':PWR(1.05, 0.75)
CRT 'sqrt ':SQRT('9223372036854775807'):' ':SQRT(2):' ':EXP(1):' ':LN(10):' ':LN(0.5)
* The scaling digit of a FMT mask moves the point by the digit less the
* PRECISION, which is 4 here.
CRT 'fmt ':FMT(123456, 'R22'):' ':FMT(123456, 'R20'):' ':FMT(123456, 'R24'):' ':FMT(123456, 'R26'):' ':FMT(123456, 'R2')
CRT 'fmt ':FMT(123456, 'R02'):' ':FMT(123456, 'R04'):' ':FMT(123456, 'L22'):' ':FMT(123456, 'R22,#10'):' ':FMT(1.5, 'R22#12')
CRT 'conversions ':OCONV(123456, 'MR22'):' ':OCONV(123456, 'MD22'):' ':FMT(123456, 'MR22')
