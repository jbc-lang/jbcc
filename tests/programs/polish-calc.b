* Reverse Polish calculator. The expression comes from the command line,
* for example
*
*   ./polish-calc 3 4 + 2 x
*
* or, quoted as one argument, './polish-calc "3 4 + 2 *"'. Without an
* expression it evaluates '1 2 +'. Numbers are pushed on a stack, and each
* operator pops two numbers and pushes the result:
*
*   +  -  *  x  /  ^  (x multiplies too, as * needs quoting in a shell)
*
* plus 'dup', 'swap' and 'neg'. It prints the expression and its value,
* or an error and exits with status 1.

program = SENTENCE(0)
command = SENTENCE()
expression = TRIM(command[LEN(program) + 2, LEN(command)])
IF expression EQ '' THEN expression = '1 2 +'

* The stack is a dynamic array, one number per field, with the top last.
stack = ''
depth = 0
error = ''

token_count = DCOUNT(expression, ' ')
FOR i = 1 TO token_count WHILE error EQ ''
  token = FIELD(expression, ' ', i)
  BEGIN CASE
    CASE token EQ '+' OR token EQ '-' OR token EQ '*' OR token EQ 'x' OR token EQ '/' OR token EQ '^'
      needed = 2
      GOSUB check_depth
      IF error EQ '' THEN
        GOSUB pop
        right = value
        GOSUB pop
        left = value
        GOSUB apply
        IF error EQ '' THEN GOSUB push
      END
    CASE token EQ 'dup'
      needed = 1
      GOSUB check_depth
      IF error EQ '' THEN
        value = stack<depth>
        GOSUB push
      END
    CASE token EQ 'swap'
      needed = 2
      GOSUB check_depth
      IF error EQ '' THEN
        GOSUB pop
        right = value
        GOSUB pop
        left = value
        value = right
        GOSUB push
        value = left
        GOSUB push
      END
    CASE token EQ 'neg'
      needed = 1
      GOSUB check_depth
      IF error EQ '' THEN
        GOSUB pop
        value = -value
        GOSUB push
      END
    CASE NUM(token)
      value = token + 0
      GOSUB push
    CASE 1
      error = 'unknown token ' : token
  END CASE
NEXT

IF error EQ '' AND depth NE 1 THEN
  error = depth : ' numbers left on the stack: ' : CONVERT(@FM, ' ', stack)
END
IF error NE '' THEN
  CRT expression : ': ' : error
  EXIT(1)
END

CRT expression : ' = ' : stack<1>
STOP

push:
  depth++
  stack<depth> = value
  RETURN

pop:
  value = stack<depth>
  DEL stack<depth>
  depth--
  RETURN

check_depth:
  IF depth LT needed THEN
    error = token : ' needs ' : needed : ' numbers, the stack has ' : depth
  END
  RETURN

* Combine left and right with the operator in token into value.
apply:
  BEGIN CASE
    CASE token EQ '+'
      value = left + right
    CASE token EQ '-'
      value = left - right
    CASE token EQ '*' OR token EQ 'x'
      value = left * right
    CASE token EQ '/'
      IF right EQ 0 THEN
        error = 'division by zero'
      END ELSE
        value = left / right
      END
    CASE token EQ '^'
      value = PWR(left, right)
  END CASE
  RETURN
