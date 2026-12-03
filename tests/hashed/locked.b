* What the lock statements give while another process holds a lock on k1
* or on the file (hold.b). Expected output: observed in TAFC PB201214 on
* 2026-12-03.
    DIM A(3)
    OPEN SENTENCE(1) TO F ELSE CRT "no file" ; STOP
    CRT "recordlocked ":RECORDLOCKED(F, "k1"):" ":RECORDLOCKED(F, "k2")
    READU R FROM F, "k1" LOCKED CRT "readu locked" THEN CRT "readu then" ELSE CRT "readu else"
    RELEASE F, "k1"
    READL R FROM F, "k1" LOCKED CRT "readl locked" THEN CRT "readl then" ELSE CRT "readl else"
    RELEASE F, "k1"
    READVU V FROM F, "k1", 1 LOCKED CRT "readvu locked" THEN CRT "readvu then" ELSE CRT "readvu else"
    RELEASE F, "k1"
    MATREADU A FROM F, "k1" LOCKED CRT "matreadu locked" THEN CRT "matreadu then" ELSE CRT "matreadu else"
    RELEASE F, "k1"
    READU R FROM F, "k2" LOCKED CRT "other key locked" THEN CRT "other key then" ELSE CRT "other key else"
    CRT "own lock ":RECORDLOCKED(F, "k2")
    RELEASE F, "k2"
    FILELOCK F LOCKED CRT "filelock locked"
    CRT "after filelock ":RECORDLOCKED(F, "k2")
    FILEUNLOCK F
    CRT "recordlocked ":RECORDLOCKED(F, "k1"):" ":RECORDLOCKED(F, "k2")
