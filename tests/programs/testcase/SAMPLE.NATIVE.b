    SUBROUTINE SAMPLE.NATIVE(RESULT)
* Consumes the exception the test set, and fills a matrix before its DIM
* runs, as R19 tests do.
    EXCEPTION = TF.ErrorHandling.consumeException()
    SIZE = 3
    MAT EARLY = "/"
    DIM EARLY(SIZE)
    RESULT = EXCEPTION<1> : EARLY(2) : EXCEPTION<3>
    RETURN
END
