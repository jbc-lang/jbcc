* What a statement gets from a hashed file that cannot be written (WRITE)
* or read (READ). Expected output: a project decision.
    OPEN SENTENCE(1) TO F ELSE CRT "no file" ; STOP
    WRITE "x" TO F, "1" SETTING S ON ERROR CRT "write error ":S:" ":STATUS()
    READ R FROM F, "1" SETTING S ON ERROR CRT "read error ":S:" ":STATUS() ELSE CRT "no record ":S
    SELECT F SETTING S
    CRT "select ":S
