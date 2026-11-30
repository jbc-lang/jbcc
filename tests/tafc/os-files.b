* tafc-emulation: prime
* OSREAD and OSWRITE that cannot open the file leave the system's error
* number in STATUS(); IOCTL with a command jbcc has no backend for gives 0,
* with TAFC's tape warning for a variable that holds no file; an OSWRITE
* that fails without ON ERROR stops with WRITE_ERROR.
INCLUDE JBC.h
OSREAD X FROM '/nonexist/dir/file' ELSE CRT 'else ' : STATUS()
X = 'data'
OSWRITE X ON '/nonexist/dir/file' ON ERROR CRT 'error ' : STATUS()
V = ''
H = ''
R = IOCTL(H, JIOCTL_COMMAND_FINDRECORD_EXTENDED, V)
CRT 'ioctl ' : R
OSWRITE X ON '/nonexist/dir/file'
CRT 'not reached'
