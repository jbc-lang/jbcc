* tafc-emulation: prime
* CREATE-FILE (I) asks for an account and takes its home directory; a name
* that is no account stops with 201.
    DATA "nosuchaccount"
    EXECUTE "CREATE-FILE (I) H1 1 1" CAPTURING C RETURNING R
    CRT "C=":CHANGE(C, @FM, "^"):" R=":CHANGE(CHANGE(R, @FM, "^"), @VM, "]")
    DATA "nosuchaccount"
    EXECUTE "CREATE-FILE H2 1 1 (I)" CAPTURING C RETURNING R
    CRT "C=":CHANGE(C, @FM, "^"):" R=":CHANGE(CHANGE(R, @FM, "^"), @VM, "]")
    DATA "nosuchaccount"
    EXECUTE "CREATE-FILE -I H3 1 1" CAPTURING C RETURNING R
    CRT "C=":CHANGE(C, @FM, "^"):" R=":CHANGE(CHANGE(R, @FM, "^"), @VM, "]")
    DATA "nosuchaccount"
    EXECUTE "CREATE-FILE -i H4 1 1" CAPTURING C RETURNING R
    CRT "C=":CHANGE(C, @FM, "^"):" R=":CHANGE(CHANGE(R, @FM, "^"), @VM, "]")
    * -I and -i ask nothing, so the answer stacked for them is the next one.
    CLEARDATA
    DATA ""
    EXECUTE "CREATE-FILE H5 1 1 (I)" CAPTURING C RETURNING R
    CRT "C=":CHANGE(C, @FM, "^"):" R=":CHANGE(CHANGE(R, @FM, "^"), @VM, "]")
    CLEARDATA
    OPEN "H1" TO F THEN CRT "H1" ; OPEN "H2" TO F THEN CRT "H2"
    OPEN "H3" TO F THEN CRT "H3" ; OPEN "H4" TO F THEN CRT "H4"
