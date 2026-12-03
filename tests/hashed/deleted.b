* A file that DELETE-FILE takes away under an open descriptor: the
* descriptor still reads and writes it, and the name opens no more.
* OPENPATH opens as OPEN does. Expected output: observed in TAFC PB201214
* on 2026-12-03.
    OPEN "GONE" TO F ELSE CRT "no file" ; STOP
    WRITE "one" TO F, "1"
    READ R FROM F, "1" THEN CRT "before ":R ELSE CRT "before else"
    OPENPATH "./GONE" TO P THEN CRT "openpath 1" ELSE CRT "openpath else"
    EXECUTE "DELETE-FILE GONE" CAPTURING JUNK
    CRT "system ":SYSTEM(0)
    READ R FROM F, "1" THEN CRT "after ":R ELSE CRT "after else"
    WRITE "two" TO F, "2"
    READ R FROM F, "2" THEN CRT "written ":R ELSE CRT "written else"
    SELECT F
    N = 0
    LOOP WHILE READNEXT K DO N += 1 REPEAT
    CRT "keys ":N
    OPEN "GONE" TO G THEN CRT "opens again 1" ELSE CRT "opens again 0"
    OPENPATH "./GONE" TO P SETTING S THEN CRT "openpath again" ELSE CRT "openpath missing ":S:" ":STATUS()
