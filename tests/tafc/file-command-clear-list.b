* tafc-emulation: prime
* CLEAR-FILE keeps an active select list, and RTNLIST gets none
* (clear-file.b in jbc-internals' asm/bin saves and writes the list).
    EXECUTE "CREATE-FILE C1 1 1" CAPTURING C
    EXECUTE "CREATE-FILE C2 1 1" CAPTURING C
    OPEN "C1" TO F1 ELSE STOP
    OPEN "C2" TO F2 ELSE STOP
    WRITE "a" TO F1, "k1" ; WRITE "b" TO F1, "k2"
    WRITE "c" TO F2, "m1"
    SELECT F1
    EXECUTE "CLEAR-FILE C2" CAPTURING C RETURNING R
    CRT "C=":CHANGE(C, @FM, "^"):" R=":CHANGE(R, @FM, "^"):" sel=":@SELECTED
    K = ""
    LOOP WHILE READNEXT X DO K := X:" " REPEAT
    CRT "keys [":K:"]"
    WRITE "c" TO F2, "m1"
    SELECT F1 TO L1
    EXECUTE "CLEAR-FILE C2" PASSLIST L1 RTNLIST L2 CAPTURING C RETURNING R
    CRT "C=":CHANGE(C, @FM, "^"):" R=":CHANGE(R, @FM, "^")
    K = ""
    LOOP WHILE READNEXT X FROM L2 DO K := X:" " REPEAT
    CRT "rtn [":K:"]"
    K = ""
    LOOP WHILE READNEXT X FROM L1 DO K := X:" " REPEAT
    CRT "pass [":K:"]"
    CMDS = "CLEAR-FILE C1 (S)":@FM:"CLEAR-FILE C1 C2":@FM:"CLEAR-FILE DATA C1 (X)"
    FOR I = 1 TO 3
        WRITE "a" TO F1, "k1" ; WRITE "c" TO F2, "m1"
        EXECUTE CMDS<I> CAPTURING C RETURNING R
        READ A FROM F1, "k1" ELSE A = "-"
        READ B FROM F2, "m1" ELSE B = "-"
        CRT CMDS<I>:" C=":CHANGE(C, @FM, "^"):" R=":CHANGE(CHANGE(R, @FM, "^"), @VM, "]"):" k1=":A:" m1=":B
    NEXT I
