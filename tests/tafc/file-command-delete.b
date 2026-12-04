* tafc-emulation: prime
* DELETE-FILE with several names, and with -r or (R): each word is a file,
* deleted alone (delete-fileC.c's DeleteFile in jbc-internals' asm/bin).
    NAMES = "B1 B2 B3 B4 B5 B6 B7 B8 B9"
    FOR J = 1 TO 9
        EXECUTE "CREATE-FILE B":J:" 1 1" CAPTURING C
    NEXT J
    CMDS = "DELETE-FILE B1 B2":@FM:"DELETE-FILE B3 (R)":@FM:"DELETE-FILE B4 B5 (R)":@FM:"DELETE-FILE (R) B6"
    CMDS<-1> = "DELETE-FILE -r B7":@FM:"DELETE-FILE -R B8":@FM:"DELETE-FILE B9 (r)"
    CMDS<-1> = "DELETE-FILE NOPE (R)":@FM:"DELETE-FILE DATA B2 (R)"
    N = DCOUNT(CMDS, @FM)
    FOR I = 1 TO N
        EXECUTE CMDS<I> CAPTURING C RETURNING R
        CRT CMDS<I>:" C=":CHANGE(C, @FM, "^"):" R=":CHANGE(CHANGE(R, @FM, "^"), @VM, "]")
        L = "   "
        FOR J = 1 TO 9
            OPEN "B":J TO F THEN L := " B":J ; CLOSE F
            OPEN "DICT", "B":J TO F THEN L := " DB":J ; CLOSE F
        NEXT J
        CRT L
    NEXT I
