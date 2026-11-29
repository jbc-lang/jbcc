* tafc-emulation: prime
* TAFC-CROSSCHECK.md: numbers with blanks around them compare as numbers.
IF "20160113    " = "20160113" THEN CRT "1 eq" ELSE CRT "1 ne"
IF " 10100002401" = "10100002401" THEN CRT "2 eq" ELSE CRT "2 ne"
IF " 0.54" = "0.54" THEN CRT "3 eq" ELSE CRT "3 ne"
IF "abc " = "abc" THEN CRT "4 eq" ELSE CRT "4 ne"
IF " " = "" THEN CRT "5 eq" ELSE CRT "5 ne"
IF " 1" = "01" THEN CRT "6 eq" ELSE CRT "6 ne"
IF "9 " < "10" THEN CRT "7 lt" ELSE CRT "7 ge"
IF "  " = "0" THEN CRT "8 eq" ELSE CRT "8 ne"
IF CHAR(9) : "5" = "5" THEN CRT "9 eq" ELSE CRT "9 ne"
