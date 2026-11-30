* tafc-emulation: prime
* TAFC-PROBES.md batch 9: the exact FMT, OCONV and ICONV codes T24 R10, R12
* and R13 use 60 times or more, on typical values. Each conversion shows
* STATUS() with STATUS() 0 and then 1 before it. Marks show as ^ and ].
DIM CFMT(97), VFMT(9)
CFMT(1) = "2'0'R"
CFMT(2) = '30L'
CFMT(3) = '6R0,'
CFMT(4) = '35L'
CFMT(5) = "4'0'R"
CFMT(6) = '4"0"R'
CFMT(7) = '2"0"R'
CFMT(8) = '19R'
CFMT(9) = '5L'
CFMT(10) = '3R'
CFMT(11) = '60R'
CFMT(12) = '4L'
CFMT(13) = '15R'
CFMT(14) = 'R6'
CFMT(15) = "3'0'R"
CFMT(16) = '19R,'
CFMT(17) = 'R#12'
CFMT(18) = '10L'
CFMT(19) = '12L'
CFMT(20) = "7'0'R"
CFMT(21) = '13R'
CFMT(22) = '3"0"R'
CFMT(23) = '11L'
CFMT(24) = '5"0"R'
CFMT(25) = '40L'
CFMT(26) = '20L'
CFMT(27) = '10R'
CFMT(28) = '4R'
CFMT(29) = "5'0'R"
CFMT(30) = '6R'
CFMT(31) = '6L'
CFMT(32) = 'R'
CFMT(33) = '36L'
CFMT(34) = '3L'
CFMT(35) = 'R#11'
CFMT(36) = 'R#21'
CFMT(37) = 'R#17'
CFMT(38) = '14R'
CFMT(39) = '12R'
CFMT(40) = '13L'
CFMT(41) = '9L'
CFMT(42) = 'L#12'
CFMT(43) = 'L#15'
CFMT(44) = '16L'
CFMT(45) = '15L'
CFMT(46) = 'R#15'
CFMT(47) = 'L#44'
CFMT(48) = 'L#53'
CFMT(49) = '7R'
CFMT(50) = '20R,'
CFMT(51) = 'R2'
CFMT(52) = '18R'
CFMT(53) = '15R,'
CFMT(54) = 'R#19'
CFMT(55) = 'L#11'
CFMT(56) = 'L#43'
CFMT(57) = '14L'
CFMT(58) = '25L'
CFMT(59) = 'L#10'
CFMT(60) = 'L#13'
CFMT(61) = '23R,'
CFMT(62) = '9R'
CFMT(63) = '8L'
CFMT(64) = '8R'
CFMT(65) = 'R2,'
CFMT(66) = 'L#16'
CFMT(67) = '18R,'
CFMT(68) = '11R,Z'
CFMT(69) = '60L'
CFMT(70) = 'L#22'
CFMT(71) = '7"0"R'
CFMT(72) = 'L#20'
CFMT(73) = '12R,'
CFMT(74) = '16R,Z'
CFMT(75) = '38L'
CFMT(76) = 'R0,'
CFMT(77) = '20R'
CFMT(78) = '2R'
CFMT(79) = '50L'
CFMT(80) = 'L#14'
CFMT(81) = 'R#14'
CFMT(82) = 'L#17'
CFMT(83) = '5R'
CFMT(84) = '7L'
CFMT(85) = '30'
CFMT(86) = "6'0'R"
CFMT(87) = 'L#7'
CFMT(88) = '11R'
CFMT(89) = 'L#8'
CFMT(90) = '16R'
CFMT(91) = '22L'
CFMT(92) = '6"0"R'
CFMT(93) = 'L#19'
CFMT(94) = 'L#35'
CFMT(95) = '39L'
CFMT(96) = '10R,2'
CFMT(97) = '17R,'
VFMT(1) = ''
VFMT(2) = '0'
VFMT(3) = '5'
VFMT(4) = '-12.5'
VFMT(5) = '1234567.891'
VFMT(6) = 'abc'
VFMT(7) = ' 7'
VFMT(8) = '0012'
VFMT(9) = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcdefghijklmnopqrstuvwxyz'
FOR I = 1 TO 97
   L = 'FMT ' : CFMT(I) : ' |'
   FOR J = 1 TO 9
      R = FMT(VFMT(J), CFMT(I)) ; L := '[' : R : ']'
   NEXT J
   CONVERT @FM : @VM TO '^]' IN L
   CRT L
NEXT I
DIM COCONV(24), VOCONV(9)
COCONV(1) = 'D-'
COCONV(2) = 'MTS'
COCONV(3) = 'MD'
COCONV(4) = 'MD2'
COCONV(5) = 'D'
COCONV(6) = 'MT'
COCONV(7) = 'MD0'
COCONV(8) = 'D4/E'
COCONV(9) = 'D2/E'
COCONV(10) = 'MD6'
COCONV(11) = 'D4E'
COCONV(12) = 'MD3'
COCONV(13) = 'D2'
COCONV(14) = 'MD4'
COCONV(15) = 'MD9'
COCONV(16) = 'MTS:'
COCONV(17) = 'D/E'
COCONV(18) = 'D2 E'
COCONV(19) = 'D2/'
COCONV(20) = 'MCN'
COCONV(21) = 'D4-'
COCONV(22) = 'D2E-'
COCONV(23) = 'MD1'
COCONV(24) = 'MD2Z'
VOCONV(1) = ''
VOCONV(2) = '0'
VOCONV(3) = '18000'
VOCONV(4) = '-5'
VOCONV(5) = 'x'
VOCONV(6) = '20000.7'
VOCONV(7) = '45296'
VOCONV(8) = '1234567'
VOCONV(9) = '1.5'
FOR I = 1 TO 24
   L = 'OCONV ' : COCONV(I) : ' |'
   FOR J = 1 TO 9
      X = ICONV('1', 'MD0') ; R = OCONV(VOCONV(J), COCONV(I)) ; S0 = STATUS()
      X = ICONV('x', 'MD0') ; R = OCONV(VOCONV(J), COCONV(I)) ; S1 = STATUS()
      L := '[' : R : ']' : S0 : S1
   NEXT J
   CONVERT @FM : @VM TO '^]' IN L
   CRT L
NEXT I
DIM CICONV(13), VICONV(15)
CICONV(1) = 'D'
CICONV(2) = 'MD'
CICONV(3) = 'MD2'
CICONV(4) = 'DE'
CICONV(5) = 'D4/E'
CICONV(6) = 'MD6'
CICONV(7) = 'MD0'
CICONV(8) = 'MD4'
CICONV(9) = 'D2/E'
CICONV(10) = 'MD9'
CICONV(11) = 'MD3'
CICONV(12) = 'MT'
CICONV(13) = 'MD2Z'
VICONV(1) = ''
VICONV(2) = '31 DEC 1967'
VICONV(3) = '01/02/2020'
VICONV(4) = '2020-01-02'
VICONV(5) = '20200102'
VICONV(6) = '1 JAN 20'
VICONV(7) = 'x'
VICONV(8) = '29/02/2025'
VICONV(9) = '12.34'
VICONV(10) = '-5'
VICONV(11) = '1,234.5'
VICONV(12) = '0.005'
VICONV(13) = '12:30'
VICONV(14) = '12:30:45'
VICONV(15) = '1230'
DIM D(10)
D(1) = '5' ; D(2) = '/5' ; D(3) = '-12' ; D(4) = '-13' ; D(5) = '5-' ; D(6) = '-31' ; D(7) = '--5' ; D(8) = '-5-7' ; D(9) = ' 5' ; D(10) = '12'
FOR I = 1 TO 10
   R = ICONV(D(I), 'D') ; E = ICONV(D(I), 'DE')
   CRT 'month alone ' : D(I) : ' D=' : OCONV(R, 'D2-')[1, 5] : (OCONV(R, 'DY') = OCONV(DATE(), 'DY')) : ' DE=' : OCONV(E, 'D2-')[1, 5] : (OCONV(E, 'DY') = OCONV(DATE(), 'DY'))
NEXT I
FOR I = 1 TO 13
   L = 'ICONV ' : CICONV(I) : ' |'
   FOR J = 1 TO 15
      X = ICONV('1', 'MD0') ; R = ICONV(VICONV(J), CICONV(I)) ; S0 = STATUS()
      X = ICONV('x', 'MD0') ; R = ICONV(VICONV(J), CICONV(I)) ; S1 = STATUS()
      IF CICONV(I)[1, 1] = 'D' AND R # '' AND OCONV(R, 'DY') = OCONV(DATE(), 'DY') THEN R = 'this year ' : OCONV(R, 'D2-')[1, 5]
      L := '[' : R : ']' : S0 : S1
   NEXT J
   CONVERT @FM : @VM TO '^]' IN L
   CRT L
NEXT I
