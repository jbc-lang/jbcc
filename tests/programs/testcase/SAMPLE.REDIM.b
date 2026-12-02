    SUBROUTINE SAMPLE.REDIM(MAT M, RESULT)
* Reads two elements of its matrix and stores a third.
    DIM M(3)
    RESULT = M(1) : '/' : M(2)
    M(3) = 'three'
    RETURN
END
