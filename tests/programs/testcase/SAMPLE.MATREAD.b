    SUBROUTINE SAMPLE.MATREAD(RESULT)
* Reads a record into a matrix, then a missing one, and hands an opened
* file to a routine the test stubs.
    DIM REC(5)
    ER = ''
    CALL F.MATREAD("F.SAMPLE", "7", MAT REC, 5, F.SAMPLE, ER)
    RESULT = REC(2)
    CALL F.MATREAD("F.SAMPLE", "8", MAT REC, 5, F.SAMPLE, ER)
    RESULT := "/" : ER
    F.FILE = ''
    CALL OPF("F.SAMPLE", F.FILE)
    CALL SAMPLE.USE.FILE(F.FILE)
    RETURN
END
