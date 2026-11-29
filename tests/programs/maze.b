* Maze generator: a recursive backtracker that walks from the top left
* cell, carving a passage to a random unvisited neighbour, and backs up
* when there is none. Every cell is reached by exactly one path.
*
*   ./maze [width [height [seed]]]
*
* The size is in cells, 12 by 8 by default. RND cannot be seeded, so the
* maze uses its own random numbers (the Park-Miller generator) and the
* same seed, 1 by default, always gives the same maze. The entrance is at
* the top left and the exit at the bottom right.

EQUATE modulus TO 2147483647
EQUATE multiplier TO 16807

width = SENTENCE(1)
height = SENTENCE(2)
seed = SENTENCE(3)
IF width EQ '' THEN width = 12
IF height EQ '' THEN height = 8
IF seed EQ '' THEN seed = 1
IF NOT(NUM(width) AND NUM(height) AND NUM(seed)) OR width LT 1 OR height LT 1 THEN
  CRT 'usage: maze [width [height [seed]]]'
  EXIT(1)
END
seed = MOD(seed, modulus)
IF seed LE 0 THEN seed += modulus - 1

* Each cell is two characters wide and one line high, inside walls of
* '+', '-' and '|'. Cell (x, y) is on line 2 * y at columns 3 * x - 1
* and 3 * x, the wall to its right is at column 3 * x + 1, and the wall
* below it is on line 2 * y + 1.
lines = 2 * height + 1
DIM grid(lines)
FOR y = 1 TO lines STEP 2
  grid(y) = STR('+--', width) : '+'
NEXT
FOR y = 2 TO lines STEP 2
  grid(y) = STR('|  ', width) : '|'
NEXT

DIM visited(width, height)
MAT visited = 0

* The path back to the start, as fields of 'x*y', with the current cell last.
path = '1*1'
depth = 1
visited(1, 1) = 1

LOOP WHILE depth GT 0
  x = FIELD(path<depth>, '*', 1)
  y = FIELD(path<depth>, '*', 2)
  GOSUB unvisited_neighbours
  IF neighbours EQ '' THEN
    DEL path<depth>
    depth--
  END ELSE
    choices = DCOUNT(neighbours, @FM)
    GOSUB next_random
    pick = neighbours<MOD(seed, choices) + 1>
    next_x = FIELD(pick, '*', 1)
    next_y = FIELD(pick, '*', 2)
    GOSUB knock_down_wall
    visited(next_x, next_y) = 1
    depth++
    path<depth> = next_x : '*' : next_y
  END
REPEAT

grid(1)[2, 2] = '  '
grid(lines)[3 * width - 1, 2] = '  '
FOR y = 1 TO lines
  CRT grid(y)
NEXT
STOP

* The unvisited cells next to (x, y), as fields of 'x*y'.
unvisited_neighbours:
  neighbours = ''
  IF y GT 1 THEN
    IF NOT(visited(x, y - 1)) THEN neighbours<-1> = x : '*' : y - 1
  END
  IF x LT width THEN
    IF NOT(visited(x + 1, y)) THEN neighbours<-1> = x + 1 : '*' : y
  END
  IF y LT height THEN
    IF NOT(visited(x, y + 1)) THEN neighbours<-1> = x : '*' : y + 1
  END
  IF x GT 1 THEN
    IF NOT(visited(x - 1, y)) THEN neighbours<-1> = x - 1 : '*' : y
  END
  RETURN

* Open the wall between (x, y) and its neighbour (next_x, next_y).
knock_down_wall:
  BEGIN CASE
    CASE next_x GT x
      grid(2 * y)[3 * x + 1, 1] = ' '
    CASE next_x LT x
      grid(2 * y)[3 * next_x + 1, 1] = ' '
    CASE next_y GT y
      grid(2 * y + 1)[3 * x - 1, 2] = '  '
    CASE next_y LT y
      grid(2 * next_y + 1)[3 * x - 1, 2] = '  '
  END CASE
  RETURN

next_random:
  seed = MOD(seed * multiplier, modulus)
  RETURN
