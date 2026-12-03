* The STATUS statement for files on disk. Expected output: the layout was
* observed in TAFC PB201214 on 2026-12-03 (30 attributes and an empty one;
* SETTING is not set).
    NAMES = "J4":@FM:"JR":@FM:"J3":@FM:"JP":@FM:"UD"
    FOR I = 1 TO 5
        OPEN NAMES<I> TO F ELSE CRT "no file ":NAMES<I> ; STOP
        S = "unset"
        STATUS A FROM F SETTING S THEN NULL ELSE CRT "status else"
        CRT NAMES<I>:" ":DCOUNT(A, @FM):"|":A<5>:"|":A<20>:"|":A<21>:"|":A<22>:"|":A<23>:"|":A<27>:"|":S
        IF I = 1 THEN
            L = "numbers "
            FOR N = 1 TO 12
                IF N # 5 THEN L := A<N>:"|"
            NEXT N
            CRT L:A<19>:"|":A<24>:"|":A<25>:"|":A<26>:"|":A<28>:"|":A<29>
            CRT "empty [":A<31>:"]"
        END
    NEXT I
