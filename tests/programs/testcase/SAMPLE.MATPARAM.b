    SUBROUTINE SAMPLE.MATPARAM(MAT REC, RESULT)
* Reads and changes a record passed as a matrix, then calls a routine the
* test stubs once twice; appends at a position below -1, as TAFC does.
    RESULT = REC(2)
    REC(2) = "TWO"
    LIST = ""
    LIST<-5> = "x"
    REC(3) = LIST
    CALL SAMPLE.STORE.ERROR
    CALL SAMPLE.STORE.ERROR
    RETURN
END
