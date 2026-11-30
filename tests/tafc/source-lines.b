* tafc-emulation: prime
* A line of dots is a label named by its dots, dots after a semicolon are an
* empty statement, and a line that starts with a $ directive jpp does not
* know ends the source (the guide writes $TAFC_HOME/config/policy.all).
CRT 'a'
.....
CRT 'b'
  ....
CRT 'c' ; ...
X = 1
..
CRT 'd' : X
GOTO 10
.
10 CRT 'e'
$TAFC_HOME/config/policy.all
CRT 'dropped'
X = ((((
