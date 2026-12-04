* tafc-emulation: prime
* CREATE-FILE with a last (word): it is options, and none of its letters
* changes what CREATE-FILE does.
    CMDS = "CREATE-FILE D1 1 1 (S)":@FM:"CREATE-FILE D2 1 1 (s)":@FM:"CREATE-FILE D3 1 1 -S":@FM:"CREATE-FILE (S) D4 1 1"
    CMDS<-1> = "CREATE-FILE DATA D5 1 (S)":@FM:"CREATE-FILE D1 1 1 (S)":@FM:"CREATE-FILE D6 1 1 (X)":@FM:"CREATE-FILE D7 (S)"
    CMDS<-1> = "CREATE-FILE (S)":@FM:"CREATE-FILE D8 TYPE=XX (S)"
    N = DCOUNT(CMDS, @FM)
    FOR I = 1 TO N
        EXECUTE CMDS<I> CAPTURING C RETURNING R
        CRT CMDS<I>:" C=":CHANGE(C, @FM, "^"):" R=":CHANGE(CHANGE(R, @FM, "^"), @VM, "]")
    NEXT I
    L = ""
    FOR J = 1 TO 8
        OPEN "D":J TO F THEN L := " D":J ; CLOSE F
        OPEN "DICT", "D":J TO F THEN L := " DD":J ; CLOSE F
    NEXT J
    CRT L
