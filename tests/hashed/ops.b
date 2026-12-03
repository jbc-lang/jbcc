* Apply the operations of a scenario file to a jBASE file, then list the
* records in SELECT order. Usage: ops FILE SCENARIO
    FN = SENTENCE(1)
    OPS = SENTENCE(2)
    OPEN FN TO F ELSE CRT "cannot open ":FN ; STOP
    OPENSEQ OPS TO S ELSE CRT "cannot open ":OPS ; STOP
    LOOP
        READSEQ L FROM S ELSE EXIT
        OP = FIELD(L, " ", 1)
        K = FIELD(L, " ", 2)
        BEGIN CASE
        CASE OP = "W"
            WRITE STR(CHAR(FIELD(L, " ", 3)), FIELD(L, " ", 4)) TO F, K
        CASE OP = "D"
            DELETE F, K
        CASE OP = "C"
            CLEARFILE F
        END CASE
    REPEAT
    CLOSESEQ S
    SELECT F
    LOOP
        READNEXT K ELSE EXIT
        READ R FROM F, K ELSE CRT "missing ":K ; STOP
        CRT K:" ":LEN(R):" ":SEQ(R[1,1]):" ":SEQ(R[LEN(R),1])
    REPEAT
