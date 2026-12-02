DIM Items(8)
FOR I = 1 TO 8
    Items(I) = 'v' : I
NEXT I
MATBUILD Selected FROM Items, 3, 7 USING ':ignored'
PRINT Selected
Items(4) = ''
MATBUILD Record FROM Items
PRINT CONVERT(@FM, '|', Record)
Limit = 2
COMMON /GridData/ Grid(Limit, 3)
FOR R = 1 TO 2
    FOR C = 1 TO 3
        Grid(R,C) = R : C
    NEXT C
NEXT R
MATBUILD Tail FROM Grid, Limit + 1 USING '/'
PRINT Tail
* An empty delimiter is a field mark.
MATBUILD Joined FROM Items, 6, 8 USING ''
PRINT CONVERT(@FM, '|', Joined)
* A start past the end leaves the variable alone; an end past the last
* element is the last element.
Backwards = 'kept'
MATBUILD Backwards FROM Items, 3, 2
PRINT Backwards
MATBUILD Suffix FROM Items, 7, 99, '!'
PRINT Suffix
* Under prime element 0 follows the elements asked for.
Items(0) = 'zero'
MATBUILD WithZero FROM Items, 1, 2 USING '/'
PRINT WithZero
