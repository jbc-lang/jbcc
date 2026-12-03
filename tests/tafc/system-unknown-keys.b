* tafc-emulation: prime
* SYSTEM of a number TAFC has no answer for is 0, and never an error; some
* numbers are always ''; 21 and 101 are the port, as 18 is.
NUMBERS = '-1 -2 22 28 29 31 33 34 42 45 46 48 51 53 99 102 256 999 1006 1042 2020 2022 3000 99999'
NUMBERS := ' 5 8 9 10 13 16 20 23 25 27 30 43 47 1014 1022 1025 1035 2021'
FOR I = 1 TO DCOUNT(NUMBERS, ' ')
    N = FIELD(NUMBERS, ' ', I)
    V = SYSTEM(N)
    CRT N : '=[' : V : ']'
NEXT I
EMPTIES = '15 49 50 1008 1009 1015 1020 1029 1039 2090'
FOR I = 1 TO DCOUNT(EMPTIES, ' ')
    N = FIELD(EMPTIES, ' ', I)
    V = SYSTEM(N)
    CRT N : '=[' : V : ']'
NEXT I
A = SYSTEM(21) ; B = SYSTEM(18) ; C = SYSTEM(101) ; D = @USERNO
CRT (A = B) : (C = B) : (D = B)
A = SYSTEM(44) ; B = SYSTEM('2X') ; C = SYSTEM('X') ; D = SYSTEM(' 99')
CRT A : ' ' : B : ' ' : C : ' ' : D
