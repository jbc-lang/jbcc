* Take a lock on a file and keep it until a line comes in: U is READU of
* k1, L is READL of k1 and F is FILELOCK. Then say what RECORDLOCKED gives
* for this process's own lock. Used with locked.b and wait.b.
    OPEN SENTENCE(2) TO F ELSE CRT "no file" ; STOP
    M = SENTENCE(1)
    IF M = "U" THEN READU R FROM F, "k1" ELSE NULL
    IF M = "L" THEN READL R FROM F, "k1" ELSE NULL
    IF M = "F" THEN FILELOCK F
    CRT "holding ":RECORDLOCKED(F, "k1"):" ":RECORDLOCKED(F, "k2")
    INPUT X
    IF M = "F" THEN FILEUNLOCK F ELSE RELEASE F, "k1"
    CRT "released ":RECORDLOCKED(F, "k1")
