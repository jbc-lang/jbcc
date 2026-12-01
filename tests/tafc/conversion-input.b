* tafc-emulation: prime
* Conversions TAFC PB201214 reads its own way. ICONV D: three digits alone are
* a day of this year (000 the day before it), a year of one digit is no date,
* and value and field marks separate like /. Dates of this year print as days
* after 1 January, so the output does not change with the year.
* OCONV MT of text that starts with digits reads those digits as seconds.
* ICONV MD and MR of blanks are 0; a minus sign stays on zero (-0.00); FMT
* with a one-digit mask takes blanks as 0 and drops commas.
J = ICONV('1', 'D')
L = '007' : @FM : '100' : @FM : '7' : @FM : '1' : @FM : '12' : @FM : '0' : @FM : '1231' : @FM : '010199' : @FM : '1:2' : @FM : '99' : @FM : '32' : @FM : '1301'
L := @FM : '000' : @FM : '001' : @FM : '365' : @FM : '367' : @FM : '999' : @FM : '060' : @FM : ' 100' : @FM : '100 ' : @FM : '0100' : @FM : '13' : @FM : '00' : @FM : '01'
FOR I = 1 TO DCOUNT(L, @FM)
   T = L<I>
   CRT 'd' : I : ' ' : T : ' ' :
   FOR K = 1 TO 3
      C = FIELD('D,D2/,DE', ',', K)
      X = ICONV(T, C) ; IF X # '' THEN X = X - J
      Y = ICONVS(T, C) ; IF Y # '' THEN Y = Y - J
      CRT ' [' : X : '] [' : Y : ']' :
   NEXT K
   CRT
NEXT I
CRT 'f [' : ICONV('1':@FM:'2', 'D') - J : '] [' : ICONV('1':@TM:'2', 'D') - J : '] [' : ICONV('1':@VM:'2', 'D') - J : '] [' : ICONV('1':@SM:'2':@SM:'2000', 'D') : ']'
CRT 'y [' : ICONV('1/2/3', 'D') : '] [' : ICONV('1':@VM:'2':@VM:'3', 'D') : '] [' : ICONV('1/2/03', 'D') : '] [' : ICONV('1':@SM:'2':@SM:'3', 'D') : '] [' : ICONV('1 2 3', 'D') : '] [' : ICONV('1-2-3', 'D') : '] [' : ICONV('1/2/003', 'D') : '] [' : ICONV('1/2/30', 'D') : ']'
M = '12abc' : @FM : '10' : @VM : '9' : @FM : '1.5' : @FM : '90x' : @FM : '-5x' : @FM : ' 7x' : @FM : '3600abc' : @FM : '1E3' : @FM : '12.5x' : @FM : '0x' : @FM : '00012x' : @FM : '86400x' : @FM : '12 x'
FOR I = 1 TO DCOUNT(M, @FM)
   T = M<I>
   CRT 'm' : I : ' [' : OCONV(T, 'MTS') : '] [' : OCONV(T, 'MT') : '] [' : OCONV(T, 'MTH') : ']'
NEXT I
B = ' ' : @FM : '  ' : @FM : '' : @FM : '-0' : @FM : '-0.0' : @FM : '+0'
FOR I = 1 TO DCOUNT(B, @FM)
   T = B<I>
   CRT 'b' : I : ' [' : ICONV(T, 'MR2') : '] [' : ICONV(T, 'MD0') : '] [' : ICONV(T, 'MD2') : '] [' : ICONVS(T, 'MR2') : '] [' : OCONV(T, 'MD2') : '] [' : OCONV(T, 'MR2') : '] [' : OCONV(T, 'ML2') : '] [' : OCONV(T, 'MD0') : '] [' : FMT(T, 'R2') : ']'
NEXT I
CRT 'e [' : FMTS(' ', '8') : '] [' : FMT('1,234', '8') : '] [' : FMT('', '2') : '] [' : FMT('  ', '0') : '] [' : FMT('1,2.3,4', '2') : '] [' : FMT('x', '2') : ']'
F = ' ' : @FM : '1,234' : @FM : '5' : @FM : '' : @FM : 'ab' : @FM : '-1.5'
FOR I = 1 TO DCOUNT(F, @FM)
   T = F<I>
   CRT 'q' : I : ' [' : FMT(T, "8'0'R") : '] [' : FMT(T, "8'0'L") : '] [' : FMT(T, "8'0'R2") : '] [' : FMT(T, '8"x"R') : ']'
NEXT I
* Fractions: text truncates, a division's result rounds; a lone point or sign
* is 0 to dates and times, and to MD and MR but for +.
L = '1.5' : @FM : '1.50' : @FM : '1.4' : @FM : '1.6' : @FM : '732.75' : @FM : '732.5' : @FM : '732.25' : @FM : '2.5' : @FM : '-1.5' : @FM : '0.5' : @FM : '.' : @FM : '-' : @FM : '+' : @FM : '-.' : @FM : '1.49999'
FOR I = 1 TO DCOUNT(L, @FM)
   T = L<I>
   CRT 'r' : I : ' ' : T : ' [' : OCONV(T, 'D') : '] [' : OCONV(T, 'DW') : '] [' : OCONV(T, 'MTS') : '] [' : OCONV(T, 'MD3-') : '] [' : OCONV(T, 'MR2') : ']'
NEXT I
X = 732.75 ; CRT 'n [' : OCONV(X, 'D') : '] [' : OCONV(1.5, 'D') : '] [' : OCONV(3 / 2, 'D') : ']'
CRT '1 [' : OCONV(1.5, 'MTS') : '] [' : OCONV('1.5', 'MTS') : '] [' : OCONVS('1.5', 'MTS') : '] [' : OCONVS(1.5, 'MTS') : '] [' : OCONV(3 / 2, 'MTS') : ']'
CRT '2 [' : OCONV(1.5, 'D2/') : '] [' : OCONV('1.5', 'D2/') : '] [' : OCONVS('1.5', 'D2/') : '] [' : OCONVS('1.4':@VM:'1.5':@VM:'2.5', 'D2/') : '] [' : OCONV(1 + 0.5, 'D2/') : ']'
X = 1.5 ; Y = '1.5' ; CRT '3 [' : OCONV(X, 'D2/') : '] [' : OCONV(Y, 'D2/') : '] [' : OCONV(X : '', 'D2/') : '] [' : OCONV(2.5, 'DW') : '] [' : OCONV('2.5', 'DW') : ']'
CRT '4 [' : OCONVS('1.5', 'MD0') : '] [' : OCONV('1.5', 'MD0') : '] [' : OCONVS('-1.5', 'D') : '] [' : OCONVS('0.5', 'D') : ']'
CRT 'z [' : OCONV(' 12 ', 'MTS') : '] [' : OCONV('12 ', 'MT') : '] [' : ICONV('.', 'MD0') : '] [' : OCONV(ICONVS(FOLD(1.5, 1), 'MD0'), 'MCP') : ']'
