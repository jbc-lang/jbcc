    SUBROUTINE SAMPLE.NATIVE(RESULT)
* Consumes the exception the test set.
    EXCEPTION = TF.ErrorHandling.consumeException()
    RESULT = EXCEPTION<1> : "/" : EXCEPTION<3>
    RETURN
END
