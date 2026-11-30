* tafc-emulation: prime
* TAFC-PROBES.md batch 7: HEADING and FOOTING with the options T24 uses
* ('P', 'PN', 'L', 'LL', 'N'), PAGE, a partial line at a page break, an
* empty heading, CRT on a paged screen and the end of the program.
CRT 'start'
HEADING "R 'P' a 'PN' b 'PL'x 'LL'y 'N'z"
PRINT 'line 1'
FOOTING "f 'PLL'g"
PAGE
PRINT 'line 2' :
HEADING "'N'"
PRINT 'line 3'
CRT 'crt line'
PRINT 'a', 'b', 'c'
PRINT 'abcdefghijklmnopqr', 'x' :
PRINT 'y'
PRINT , 'z'
FOR I = 1 TO 30
   PRINT 'body ' : I
NEXT I
PAGE 7
PRINT 'line 4'
HEADING "T1'L'"
PRINT 'a'
HEADING "T2'LL'"
PRINT 'b'
HEADING ""
PRINT 'c'
HEADING "Report 'PPN'"
PRINT 'one' :
CRT ' two'
HEADING @AM : "Next ^"
CRT 'still on one'
PAGE 7
HEADINGN "Last 'P'"
PRINT 'still on seven'
PAGE
HEADINGE "End'LL'done"
