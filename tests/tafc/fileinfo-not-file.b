* tafc-emulation: prime
* TAFC-DEEP-DIVE.md section 6: FILEINFO with a key other than 0 of a
* variable that holds no file stops with NOT_FILE_VAR; key 0 gives 0.
X = 'text'
CRT 'key 0 [':FILEINFO(X, 0):']'
I = FILEINFO(X, 1)
CRT 'key 1 [':I:']'
