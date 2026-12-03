* The record statements on a hashed file CUSTOMERS and its dictionary,
* which the test makes before the run. Expected output: a project
* decision that follows the in-memory files (tests/test_hashed_files.py).
    OPEN "CUSTOMERS" TO F ELSE CRT "no file" ; STOP
    OPEN "DICT", "CUSTOMERS" TO D ELSE CRT "no dictionary" ; STOP
    OPEN "MISSING" TO X THEN CRT "opened" ELSE CRT "missing ":STATUS()
    WRITE "Ada":@FM:"London":@FM:"3" TO F, "1"
    WRITE "Bob":@FM:"Paris" TO F, "2"
    WRITE STR("x", 9000) TO F, "big"
    WRITE "A":@FM:"1" TO D, "NAME"
    READ R FROM F, "1" THEN CRT CHANGE(R, @FM, "^") ELSE CRT "no 1"
    READ R FROM F, "3" THEN CRT "found 3" ELSE CRT "no 3"
    READV V FROM F, "1", 2 ELSE V = "?"
    CRT V
    WRITEV "Rome" TO F, "2", 2
    READ R FROM F, "2" ELSE R = ""
    CRT CHANGE(R, @FM, "^")
    READU R FROM F, "big" ELSE R = ""
    CRT LEN(R):" ":RECORDLOCKED(F, "big")
    RELEASE F, "big"
    DIM A(3)
    MATREAD A FROM F, "1" ELSE CRT "MATREAD failed"
    CRT A(1):" ":A(2):" ":A(3)
    READ R FROM D, "NAME" ELSE R = ""
    CRT CHANGE(R, @FM, "^")
    READ R FROM F, "NAME" THEN CRT "dictionary record in data" ELSE CRT "sections apart"
    CRT TRANS("CUSTOMERS", "2", 1, "X")
    SSELECT F
    LOOP
        READNEXT K ELSE EXIT
        CRT "key ":K
    REPEAT
    DELETE F, "1"
    SELECT F TO L
    N = 0
    LOOP
        READNEXT K FROM L ELSE EXIT
        N += 1
    REPEAT
    CRT N
    STATUS S FROM F ELSE S = ""
    CRT S<21>
    CLEARFILE D
    SELECT D
    READNEXT K THEN CRT "left ":K ELSE CRT "empty"
    CLOSE F
    OPEN "CUSTOMERS" TO G ELSE CRT "no file" ; STOP
    READ R FROM G, "2" ELSE R = ""
    CRT CHANGE(R, @FM, "^")
