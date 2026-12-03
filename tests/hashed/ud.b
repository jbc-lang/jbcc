* UD files: a directory with a file for each record. Expected output and
* files: an observed TAFC run (`just tafc-files --record`).
    EXECUTE "CREATE-FILE U TYPE=UD" CAPTURING C
    OPEN "U" TO F ELSE CRT "no U" ; STOP
    OPEN "DICT", "U" TO D THEN CRT "dictionary opens" ELSE CRT "no dictionary"
    WRITE "a":@FM:"b":@VM:"c":@SM:"d":@FM TO F, "k1"
    WRITE "" TO F, "empty"
    WRITE "one" TO F, "k0"
    WRITE "x":CHAR(10):"y" TO F, "nl"
    WRITE "t":@TM:"u":CHAR(200):"v" TO F, "bin"
    WRITE "dot" TO F, ".hidden"
    WRITE "z" TO F, "Zed"
    WRITE "sp" TO F, "with space"
    WRITE "sl" TO F, "a/b"
    WRITE "e" TO F, "" ON ERROR CRT "empty key error ":STATUS()
    WRITE "d" TO F, "." ON ERROR CRT "dot error ":STATUS()
    WRITE @FM TO F, "t1"
    WRITE "a":@FM:@FM TO F, "t2"
    WRITE @FM:@FM TO F, "t3"
    WRITE "a":CHAR(10) TO F, "t4"
    WRITE "a":@FM:"b":@FM:@FM:@FM TO F, "t5"
    WRITE @VM TO F, "t6"
    EXECUTE "mkdir U/sub"
    KEYS = "k1 empty nl bin .hidden a/b a]2fb t1 t2 t3 t4 t5 t6 sub ."
    FOR I = 1 TO DCOUNT(KEYS, " ")
        K = FIELD(KEYS, " ", I)
        READ R FROM F, K THEN CRT K:"=":OCONV(R, "MX") ELSE CRT "no ":K
    NEXT I
    READ R FROM F, "nope" SETTING S THEN CRT "nope?" ELSE CRT "no nope ":S:" ":STATUS()
    READV V FROM F, "k1", 2 ELSE V = "?"
    CRT "v=":OCONV(V, "MX")
    WRITEV "Q" TO F, "k0", 3
    READ R FROM F, "k0" ELSE R = "?"
    CRT "k0=":OCONV(R, "MX")
    GOSUB LISTING
    STATUS S FROM F ELSE S = ""
    CRT "type ":S<21>
    DELETE F, "k0"
    DELETE F, "nope" ON ERROR CRT "delete error"
    DELETE F, "a/b"
    DELETE F, "sub" ON ERROR CRT "delete sub error ":STATUS()
    GOSUB LISTING
    WRITE "D" TO D, "d1"
    WRITE "last" TO F, "kept"
    CLEARFILE D
    SSELECT D
    READNEXT K THEN CRT "dictionary holds ":K ELSE CRT "empty dictionary"
    EXECUTE "mkdir plain"
    OPEN "plain" TO P THEN CRT "a directory opens" ELSE CRT "a directory does not open"
    WRITE "text" TO P, "note"
    READ R FROM P, "note" ELSE R = "?"
    CRT R
    OPEN "plain/note" TO T THEN CRT "a text file opens" ELSE CRT "a text file does not open"
    STOP
LISTING:
    SSELECT F
    L = ""
    LOOP
        READNEXT K ELSE EXIT
        L := "[":K:"]"
    REPEAT
    CRT "keys ":L
    RETURN
