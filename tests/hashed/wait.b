* A statement without LOCKED waits for the process that holds the lock
* (hold.b): U is READU of k1, F is FILELOCK and W is WRITE of k1, which
* only FILELOCK holds up.
    OPEN SENTENCE(2) TO F ELSE CRT "no file" ; STOP
    M = SENTENCE(1)
    CRT "waiting"
    IF M = "U" THEN READU R FROM F, "k1" ELSE NULL
    IF M = "F" THEN FILELOCK F
    IF M = "W" THEN WRITE "written" TO F, "k1"
    CRT "done ":RECORDLOCKED(F, "k1")
