* tafc-emulation: prime
* TAFC-PROBES.md batch 5: under prime, MATREAD keeps the fields past the
* last element in element 0, and MATWRITE writes element 0 after the rest;
* MAT A = x does not put x into element 0 (it makes it '':
* matrix-element-zero-cleared.b).
* jbcc-options: --memory-file PROBE.F
EXECUTE 'CREATE-FILE PROBE.F 1 1' CAPTURING JUNK
OPEN 'PROBE.F' TO F ELSE STOP 201, 'PROBE.F'
WRITE 'a' : @FM : 'b' : @FM : 'c' : @FM : 'd' TO F, 'K1'
DIM M(2)
MATREAD M FROM F, 'K1' ELSE NULL
CRT '[' : M(0) : '] [' : M(1) : '] [' : M(2) : ']'
M(0) = '' ; M(1) = 'x' ; M(2) = 'y'
MATWRITE M TO F, 'K2'
READ R FROM F, 'K2' ELSE NULL
CONVERT @FM TO '^' IN R ; CRT R
MATREAD M FROM F, 'K1' ELSE NULL
MATWRITE M TO F, 'K3'
READ R FROM F, 'K3' ELSE NULL
CONVERT @FM TO '^' IN R ; CRT R
DIM N(2,2)
MATREAD N FROM F, 'K1' ELSE NULL
CRT '[' : N(0,0) : '] [' : N(2,2) : ']'
M(0) = 'c' ; M(1) = 'a' ; M(2) = ''
MATWRITE M TO F, 'K4'
READ R FROM F, 'K4' ELSE NULL
CONVERT @FM TO '^' IN R ; CRT R
WRITE 'a' : @FM : @FM : 'c' TO F, 'K5'
MATREAD M FROM F, 'K5' ELSE NULL
CRT '[' : M(0) : '] [' : M(1) : '] [' : M(2) : ']'
WRITE 'a' : @FM : 'b' : @FM TO F, 'K6'
MATREAD M FROM F, 'K6' ELSE NULL
CRT '[' : M(0) : '] [' : M(1) : '] [' : M(2) : ']'
DIM A(2), B(2,2)
MAT A = 'n'
CRT '[' : A(0) : '] [' : A(1) : ']'
MATWRITE A TO F, 'K7'
READ R FROM F, 'K7' ELSE NULL
CONVERT @FM TO '^' IN R ; CRT R
MAT B = 'm'
CRT '[' : B(0,0) : ']'
MATWRITE B TO F, 'K8'
READ R FROM F, 'K8' ELSE NULL
CONVERT @FM TO '^' IN R ; CRT R
