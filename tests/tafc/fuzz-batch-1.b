* tafc-emulation: prime
* Found by the random differential tester (tools/tafc_crosscheck/fuzz.py):
* NEG of an array, MCT words, FMT width 0, EXTRACT with text positions,
* an empty conversion code, blanks round numbers in SUM, MINIMUM, MAXIMUM
* and ABSS, and XTD.
CRT NEG(5:@FM:'':@FM:7) : '|' : NEG('a':@FM:'b') : '|' : NEG('1':@SM:'2':@VM:'3') : '|' : NEG(-3)
CRT OCONV('a.b.c', 'MCT') : '|' : OCONV('hello world-wide', 'MCT') : '|' : OCONV('ABC DEF', 'MCT') : '|' : OCONV('x,y z', 'MCT')
CRT '[' : FMT('abc', '0R') : ']' : FMT(12, '0R') : '|' : FMT('', '0R') : '|' : FMT('abc', '0L') : '|' : FMTS(5:@FM:'':@FM:7, '0R')
CRT '[' : EXTRACT('a':@FM:'b', 'x', 1) : '|' : EXTRACT('a':@FM:'b', 1, 'x') : '|' : EXTRACT('a':@VM:'b', 1.5, 2) : ']'
CRT '[' : ICONVS('$5', '') : '|' : OCONVS('1':@SM:'2', '') : '|' : ICONV('x', '') : ']'
CRT '[' : SUM(' 12 ') : '|' : SUM(' 1 ':@FM:' 2') : '|' : MINIMUM(' 12 ') : '|' : MAXIMUM(' 3 ':@VM:'2') : '|' : ABSS(' 12 ') : '|' : ABSS(' -3 ') : ']'
CRT '[' : XTD('+3') : '|' : XTD('-2.5') : '|' : XTD('99999999999999999999') : '|' : XTD('1F') : ']'
CRT '[' : OCONV('-2.5', 'D4') : '|' : OCONV('-0.5', 'D4') : '|' : OCONV('1.9', 'D4') : ']'
