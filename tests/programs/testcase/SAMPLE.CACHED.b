    SUBROUTINE SAMPLE.CACHED(F.NOTES, RESULT)
* Reads a cached record after a call that fills the cache, and a record
* through a file handle its caller opened.
    CALL SAMPLE.PREPARE("BATCH-01")
    CALL CACHE.READ("F.ITEMS", "A1", ITEM, ERR)
    READ NOTE FROM F.NOTES, "N1" ELSE NOTE = "missing"
    RESULT = ITEM : "/" : NOTE
    RETURN
END
