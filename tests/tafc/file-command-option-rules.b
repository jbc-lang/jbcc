* tafc-emulation: prime
* Where the file commands' options may stand, and CLEAR-FILE's brackets.
    EXECUTE "CREATE-FILE C1 1 1" CAPTURING C
    CMDS = "CREATE-FILE E11 7":@FM:"CREATE-FILE E13 -S 1 1":@FM:"CREATE-FILE DICT -S E14 1":@FM:"CREATE-FILE -S DICT E15 1"
    CMDS<-1> = "CREATE-FILE -S DATA E15 1":@FM:"CREATE-FILE -S E15 1 1":@FM:"CREATE-FILE -S -s E16 1 1":@FM:"CREATE-FILE E17 1 1 (S)extra"
    CMDS<-1> = "CLEAR-FILE (C1)":@FM:"CLEAR-FILE C1(S)":@FM:"CLEAR-FILE C1 (S":@FM:"CLEAR-FILE DICT (S)":@FM:"CLEAR-FILE DATA C1 -x":@FM:"CLEAR-FILE (DICT C1)"
    CMDS<-1> = "DELETE-FILE (X)":@FM:"DELETE-FILE -x":@FM:"DELETE-FILE E13 -r":@FM:"DELETE-FILE DICT E14 (R)":@FM:"DELETE-FILE (E15)"
    CMDS<-1> = "DELETE-FILE -r -x E16":@FM:"DELETE-FILE -x -r E17":@FM:"DELETE-FILE -r  E15   E11"
    N = DCOUNT(CMDS, @FM)
    FOR I = 1 TO N
        OPEN "C1" TO F THEN WRITE "x" TO F, "k" ; CLOSE F
        OPEN "DICT", "C1" TO F THEN WRITE "x" TO F, "k" ; CLOSE F
        EXECUTE CMDS<I> CAPTURING C RETURNING R
        CRT CMDS<I>:" C=":CHANGE(C, @FM, "^"):" R=":CHANGE(CHANGE(R, @FM, "^"), @VM, "]")
        L = "   "
        OPEN "C1" TO F THEN READ X FROM F, "k" ELSE L := " C1-cleared"
        OPEN "DICT", "C1" TO F THEN READ X FROM F, "k" ELSE L := " DC1-cleared"
        FOR J = 11 TO 17
            OPEN "E":J TO F THEN L := " E":J ; CLOSE F
            OPEN "DICT", "E":J TO F THEN L := " DE":J ; CLOSE F
        NEXT J
        CRT L
    NEXT I
