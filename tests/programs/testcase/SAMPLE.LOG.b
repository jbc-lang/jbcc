    SUBROUTINE SAMPLE.LOG(MESSAGE, RESULT)
* Calls a C function, as T24 routines call Logger through DEFC.
* SampleTrace has no stub: as part of the runtime, it does nothing.
    DEFC INT SampleLog(VAR, INT)
    DEFC INT SampleTrace(VAR)
    RESULT = SampleLog(MESSAGE, 3) : SampleTrace(MESSAGE)
    RETURN
END
