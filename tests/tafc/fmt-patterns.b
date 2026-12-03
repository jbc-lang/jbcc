* tafc-emulation: prime
* TAFC-DEEP-DIVE.md, section 3: FMT patterns as FormatString::CompileFormat
* reads them. %n and *n are slots as #n is, padded with zeros and
* asterisks; a backslash makes the next byte text; the first parenthesis
* opens a group, the one that closes it ends the pattern and those inside
* are text; #0 is no slot. A pattern may follow options, a width or digits:
* the value is formatted first and a width justifies the result. T before
* a pattern cuts the value into runs.
MASKS = ''
MASKS<-1> = '%10'
MASKS<-1> = '*10'
MASKS<-1> = '*10R'
MASKS<-1> = '10*'
MASKS<-1> = '10**R'
MASKS<-1> = '4*'
MASKS<-1> = '4#3'
MASKS<-1> = '2%5'
MASKS<-1> = '10#5'
MASKS<-1> = '22#12'
MASKS<-1> = '10(#3)'
MASKS<-1> = '#'
MASKS<-1> = '%'
MASKS<-1> = '*'
MASKS<-1> = '(#)'
MASKS<-1> = '#0'
MASKS<-1> = '#3#'
MASKS<-1> = '%3#'
MASKS<-1> = '#3-%4'
MASKS<-1> = '(###)'
MASKS<-1> = '((#3))'
MASKS<-1> = 'L(#3) #3-#4'
MASKS<-1> = 'L(#3)(#4)'
MASKS<-1> = 'L#3(#2)'
MASKS<-1> = 'L(#3))x'
MASKS<-1> = 'R(#3)x'
MASKS<-1> = 'R((#3)'
MASKS<-1> = 'R(#3'
MASKS<-1> = 'R#3)'
MASKS<-1> = 'R((#3) #3-#4)'
MASKS<-1> = 'L%3-%4'
MASKS<-1> = 'L*3-*4'
MASKS<-1> = 'L%2*2#2'
MASKS<-1> = 'R%3-#4'
MASKS<-1> = 'R#3 %3 *3'
MASKS<-1> = 'R#3 %3 *3x'
MASKS<-1> = 'L#2x'
MASKS<-1> = 'R#2x'
MASKS<-1> = 'R#3#0#2'
MASKS<-1> = 'L\#3#'
MASKS<-1> = 'L#3\##2'
MASKS<-1> = 'R2,#3-#4'
MASKS<-1> = 'R2$#5/#5'
MASKS<-1> = 'L$#2-#2'
MASKS<-1> = 'L2#5-#3'
MASKS<-1> = 'L2(#5)'
MASKS<-1> = 'R2(#3-#2)'
MASKS<-1> = 'R0#3-#2'
MASKS<-1> = 'R,#3-#3'
MASKS<-1> = 'R2Z#3-#3'
MASKS<-1> = 'R2C#4-#4'
MASKS<-1> = 'R2,E(#5-#5)'
MASKS<-1> = '10R#5'
MASKS<-1> = '10L#3-#2'
MASKS<-1> = '10*R#3-#2'
MASKS<-1> = '8R(#3-#2)'
MASKS<-1> = '12R(#3-#4)'
MASKS<-1> = '12L%3-%4'
MASKS<-1> = '10U#5'
MASKS<-1> = '10U(#3-#2)'
MASKS<-1> = '10Q#5'
MASKS<-1> = '10QR#5'
MASKS<-1> = '10Q(#3)'
MASKS<-1> = 'T#5'
MASKS<-1> = 'T#10'
MASKS<-1> = 'T%5'
MASKS<-1> = 'T*5'
MASKS<-1> = 'T#3-#2'
MASKS<-1> = 'T(#3)'
MASKS<-1> = 't#10'
MASKS<-1> = 'l#10'
MASKS<-1> = 'r#10'
MASKS<-1> = 'l(#3-#2)'
MASKS<-1> = 'r%5'
VALUES = 'abc|1234.567|-1234.567|0||Hello World| |12'
FOR K = 1 TO DCOUNT(MASKS, @FM)
    M = MASKS<K>
    FOR I = 1 TO DCOUNT(VALUES, '|')
        V = FIELD(VALUES, '|', I)
        W = V
        Z = ICONV('x', 'D')
        A = FMT(W, M) ; S1 = STATUS()
        A = OCONV(A, 'MCP')
        CRT M : ' [' : V : '] [' : A : '] ' : S1
    NEXT I
NEXT K
