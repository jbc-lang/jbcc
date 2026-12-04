* tafc-emulation: prime
* The names a file command runs by: CREATE.FILE, create.file and the like
* run as CREATE-FILE does; other spellings go to the shell (asm/bin/aliases.tsv
* in jbc-internals).
    CMDS = "CREATE.FILE A1 1 1":@FM:"create.file A2 1 1":@FM:"Create-File A3 1 1":@FM:"CREATE.file A4 1 1":@FM:"create-FILE A5 1 1"
    CMDS<-1> = "CREATE-FILE A6 1 1":@FM:"CREATE-FILE A7 1 1":@FM:"CREATE-FILE A8 1 1"
    CMDS<-1> = "CLEAR.FILE A6":@FM:"clear.file A7":@FM:"Clear-File A8":@FM:"CLEAR.file A6"
    CMDS<-1> = "DELETE.FILE A6":@FM:"delete.file A7":@FM:"Delete-File A8":@FM:"DELETE.file A1"
    N = DCOUNT(CMDS, @FM)
    FOR I = 1 TO N
        IF CMDS<I>[1, 5] = "CLEAR" OR CMDS<I>[1, 5] = "clear" OR CMDS<I>[1, 5] = "Clear" THEN
            NAME = FIELD(CMDS<I>, " ", 2)
            OPEN NAME TO F THEN WRITE "x" TO F, "k" ; CLOSE F
        END
        EXECUTE CMDS<I> CAPTURING C RETURNING R
        * Another spelling goes to the shell, which says no such command; what
        * RETURNING gets for that is not looked at here.
        IF INDEX("CREATE-FILE create-file CREATE.FILE create.file CLEAR-FILE clear-file CLEAR.FILE clear.file DELETE-FILE delete-file DELETE.FILE delete.file", FIELD(CMDS<I>, " ", 1), 1) = 0 THEN R = "(shell)"
        CRT CMDS<I>:" C=":CHANGE(C, @FM, "^"):" R=":CHANGE(CHANGE(R, @FM, "^"), @VM, "]")
        GOSUB SHOW
    NEXT I
    STOP
SHOW:
    L = "   "
    FOR J = 1 TO 8
        OPEN "A":J TO F THEN
            READ X FROM F, "k" THEN L := " A":J:"=rec" ELSE L := " A":J
            CLOSE F
        END
    NEXT J
    CRT L
    RETURN
