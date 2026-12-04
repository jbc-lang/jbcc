* tafc-emulation: prime
* The options of the file commands: leading -words and a last (word) for
* CREATE-FILE and DELETE-FILE (JBASEParseCommandLine1), none for CLEAR-FILE
* (JBASEParseCommandLine3); -S makes CREATE-FILE silent.
* a last (word).
    CMDS = "CREATE-FILE -S E1 1 1":@FM:"CREATE-FILE -s E2 1 1":@FM:"CREATE-FILE -x E3 1 1":@FM:"CREATE-FILE E4 1 1 (S"
    CMDS<-1> = "CREATE-FILE E5 1 1(S)":@FM:"CREATE-FILE E6 1 1 (S) (T)":@FM:"CREATE-FILE -S":@FM:"CREATE-FILE -S E1 1 1"
    CMDS<-1> = "CREATE-FILE -S -T E7 1 1":@FM:"CREATE-FILE -ST E8 TYPE=JR":@FM:"CREATE-FILE E9 ()":@FM:"CREATE-FILE -S E10 TYPE=XX"
    CMDS<-1> = "CREATE-FILE -S E11 7":@FM:"CREATE-FILE - E12 1 1"
    CMDS<-1> = "CLEAR-FILE -x E1":@FM:"CLEAR-FILE (S)":@FM:"CLEAR-FILE -x":@FM:"CLEAR-FILE -x NOPE"
    CMDS<-1> = "DELETE-FILE (R)":@FM:"DELETE-FILE -r":@FM:"DELETE-FILE -r NOPE":@FM:"DELETE-FILE -x E2":@FM:"DELETE-FILE -r DICT E3"
    CMDS<-1> = "DELETE-FILE -r E4]D E4":@FM:"DELETE-FILE -rR E5":@FM:"DELETE-FILE E6 (RS)":@FM:"DELETE-FILE -r E7 E7":@FM:"DELETE-FILE E8 (R"
    N = DCOUNT(CMDS, @FM)
    FOR I = 1 TO N
        EXECUTE CMDS<I> CAPTURING C RETURNING R
        CRT CMDS<I>:" C=":CHANGE(C, @FM, "^"):" R=":CHANGE(CHANGE(R, @FM, "^"), @VM, "]")
        L = "   "
        FOR J = 1 TO 12
            OPEN "E":J TO F THEN L := " E":J ; CLOSE F
            OPEN "DICT", "E":J TO F THEN L := " DE":J ; CLOSE F
        NEXT J
        CRT L
    NEXT I
