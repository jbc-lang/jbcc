* Write, read and delete records of one file together with other
* processes that run this program under other names. Every process keeps
* to its own keys, so each can check what it reads.
    OPEN SENTENCE(1) TO F ELSE CRT "no file" ; STOP
    P = SENTENCE(2)
    N = SENTENCE(3)
    IF P = "CHECK" THEN GOSUB CHECK ; STOP
    FOR I = 1 TO N
        WRITE STR(P, 20 + MOD(I * 37, 3000)) TO F, P:"-":I
        IF MOD(I, 5) = 0 THEN DELETE F, P:"-":(I - 3)
        IF MOD(I, 7) = 0 THEN
            READ R FROM F, P:"-":I ELSE CRT "lost ":P:"-":I
            IF R # STR(P, 20 + MOD(I * 37, 3000)) THEN CRT "wrong ":P:"-":I
        END
        IF MOD(I, 50) = 0 THEN
            SELECT F
            LOOP WHILE READNEXT K DO NULL REPEAT
        END
    NEXT I
    CRT "finished ":P
    STOP
*
* What four processes named a, b, c and d must have left.
CHECK:
    NAMES = "a":@FM:"b":@FM:"c":@FM:"d"
    BAD = 0
    CNT = 0
    FOR J = 1 TO 4
        FOR I = 1 TO N
            K = NAMES<J>:"-":I
            GONE = MOD(I + 3, 5) = 0 AND I + 3 <= N
            READ R FROM F, K THEN
                CNT += 1
                IF GONE THEN BAD += 1
                IF R # STR(NAMES<J>, 20 + MOD(I * 37, 3000)) THEN BAD += 1
            END ELSE
                IF NOT(GONE) THEN BAD += 1
            END
        NEXT I
    NEXT J
    SELECT F
    S = 0
    LOOP WHILE READNEXT K DO S += 1 REPEAT
    CRT "checked ":CNT:" selected ":S:" bad ":BAD
    RETURN
