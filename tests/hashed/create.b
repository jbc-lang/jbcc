* Run the commands of a file through EXECUTE, and show what each prints
* and returns. A line `+NAME KEY` writes a record instead, and `+DICT:NAME
* KEY` writes one to the dictionary. Usage: create FILE
    OPENSEQ SENTENCE(1) TO S ELSE CRT "cannot open ":SENTENCE(1) ; STOP
    LOOP
        READSEQ L FROM S ELSE EXIT
        CRT L
        IF L[1, 1] = "+" THEN
            N = FIELD(L[2, 999], " ", 1)
            K = FIELD(L[2, 999], " ", 2)
            IF N[1, 5] = "DICT:" THEN
                OPEN "DICT", N[6, 999] TO F ELSE CRT "  no dictionary" ; CONTINUE
            END ELSE
                OPEN N TO F ELSE CRT "  no file" ; CONTINUE
            END
            WRITE "value of ":K TO F, K
            CONTINUE
        END
        EXECUTE L CAPTURING C RETURNING R
        CRT "  C=":CHANGE(CHANGE(C, @FM, "^"), @VM, "]")
        CRT "  R=":CHANGE(CHANGE(R, @FM, "^"), @VM, "]")
    REPEAT
