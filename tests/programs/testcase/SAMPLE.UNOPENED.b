    SUBROUTINE SAMPLE.UNOPENED(RESULT)
* Reads from files it never opened and closes sequential files it never
* opened or did not find.
    F.NONE = ''
    READ REC FROM F.NONE, 'k' ELSE RESULT = 'read'
    READU REC FROM F.NONE, 'k' ELSE RESULT := '/readu'
    DIM M(2)
    MATREAD M FROM F.NONE, 'k' ELSE RESULT := '/matread'
    SEQ = ''
    CLOSESEQ SEQ
    OPENSEQ 'sample-unopened-missing-file' TO PENDING ELSE RESULT := '/pending'
    CLOSESEQ PENDING
    RESULT := '/end'
    RETURN
END
