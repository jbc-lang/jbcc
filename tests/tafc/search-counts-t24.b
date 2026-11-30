* tafc-emulation: prime
* TAFC-PROBES.md batch 4: INDEX, COUNT and DCOUNT at their edges: empty
* strings, overlapping matches, occurrences 0 and negative, trailing
* delimiters and multi-byte delimiters.
CRT INDEX('abcabc', 'bc', 2) : INDEX('abcabc', 'bc', 3) : INDEX('abcabc', 'bc', 0) : INDEX('abcabc', 'bc', -1)
CRT INDEX('aaaa', 'aa', 2) : ' ' : INDEX('aaaa', 'aa', 3) : ' ' : INDEX('', 'a', 1) : ' ' : INDEX('', '', 1) : ' ' : INDEX('abc', '', 2)
CRT INDEX('abc', 'c', '1.9') : ' ' : INDEX('abc', 'c', '') : ' ' : INDEX(12345, 34, 1)
CRT COUNT('aaaa', 'aa') : ' ' : COUNT('abcabc', 'bc') : ' ' : COUNT('', 'a') : ' ' : COUNT('abc', '') : ' ' : COUNT('', '')
CRT COUNT('a' : @FM : 'b' : @FM, @FM) : ' ' : COUNT(1001, 0) : ' ' : COUNT('a.b.c', '.')
CRT DCOUNT('', @FM) : ' ' : DCOUNT('a', @FM) : ' ' : DCOUNT('a' : @FM, @FM) : ' ' : DCOUNT(@FM, @FM) : ' ' : DCOUNT('a' : @FM : 'b', @FM)
CRT DCOUNT('a' : @VM : 'b' : @FM : 'c', @VM) : ' ' : DCOUNT('a,,b,', ',') : ' ' : DCOUNT('a--b--', '--') : ' ' : DCOUNT('abc', '') : ' ' : DCOUNT(' ', ',')
CRT DCOUNT('aaa', 'aa') : ' ' : DCOUNT(@FM : @FM, @FM) : ' ' : DCOUNT(123, 2)
CRT DCOUNT('', '') : ' ' : DCOUNT('a', '') : ' ' : DCOUNT('abcd', '') : ' ' : DCOUNT('a' : @FM : 'b', '') : ' ' : DCOUNT(12, '')
