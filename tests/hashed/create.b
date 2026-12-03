* Run the commands of a file through EXECUTE, and show what each prints
* and returns. Usage: create FILE
    OPENSEQ SENTENCE(1) TO S ELSE CRT "cannot open ":SENTENCE(1) ; STOP
    LOOP
        READSEQ L FROM S ELSE EXIT
        EXECUTE L CAPTURING C RETURNING R
        CRT L
        CRT "  C=":CHANGE(CHANGE(C, @FM, "^"), @VM, "]")
        CRT "  R=":CHANGE(CHANGE(R, @FM, "^"), @VM, "]")
    REPEAT
