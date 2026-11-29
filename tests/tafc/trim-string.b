* tafc-emulation: prime
* TAFC-CROSSCHECK.md: TRIM with a longer trim string trims its first
* character (T24 code calls TRIM(X, '}}', 'T')).
CRT "[" : TRIM('ab}}}', '}}', 'T') : "]"
CRT "[" : TRIM('}}ab}}', '}x', 'B') : "]"
CRT "[" : TRIM('xxabxx', 'xy', 'L') : "]"
