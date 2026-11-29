* tafc-emulation: prime
* TAFC-CROSSCHECK.md: // starts a comment to the end of the line, outside
* a string, wherever it stands (R12 WRITE.SC.VAL.EXTRACT uses it).
X = 1
// a slash comment
    // an indented one
CRT "x=" : X  // after a statement
Y = 6 // 3
CRT Y
CRT "a//b"
Z = 8 / 2
CRT Z
