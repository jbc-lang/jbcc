    SUBROUTINE SAMPLE.STUBREAD(RESULT)
* Reads a record through a stubbed F.READ, then hands it to a routine the
* test stubs with '' for it.
    REC = '' ; ER = '' ; F.SAMPLE = ''
    CALL F.READ("F.SAMPLE", "7", REC, F.SAMPLE, ER)
    STATUS.TEXT = ''
    CALL SAMPLE.CHECK.RECORD(REC, STATUS.TEXT)
    RESULT = REC<2> : "/" : STATUS.TEXT
    RETURN
END
