* tafc-emulation: prime
* Brackets outside the last word of CREATE-FILE and DELETE-FILE: a word
* that starts with ( loses it and a ) at its end.
    FOR J = 1 TO 6
        EXECUTE "CREATE-FILE B":J:" 1 1" CAPTURING C
    NEXT J
    CMDS = "DELETE-FILE (B1) B2":@FM:"DELETE-FILE (B3":@FM:"DELETE-FILE B3) B4":@FM:"DELETE-FILE X(B5) B6"
    CMDS<-1> = "CREATE-FILE (K1) 1 1":@FM:"CREATE-FILE K2) 1 1":@FM:"CREATE-FILE (K3 1 1":@FM:"CREATE-FILE K4 (1) 1"
    CMDS<-1> = "DELETE-FILE (B5)(R)":@FM:"DELETE-FILE B5 (X)(R)":@FM:"DELETE-FILE ((B6))"
    FOR I = 1 TO DCOUNT(CMDS, @FM)
        EXECUTE CMDS<I> CAPTURING C RETURNING R
        CRT CMDS<I>:" C=":CHANGE(C, @FM, "^"):" R=":CHANGE(CHANGE(R, @FM, "^"), @VM, "]")
        L = "   "
        FOR J = 1 TO 6
            OPEN "B":J TO F THEN L := " B":J ; CLOSE F
            OPEN "K":J TO F THEN L := " K":J ; CLOSE F
            OPEN "K":J:")" TO F THEN L := " K":J:")" ; CLOSE F
            OPEN "(K":J TO F THEN L := " (K":J ; CLOSE F
        NEXT J
        CRT L
    NEXT I
