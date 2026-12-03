* tafc-emulation: prime
* TAFC-DEEP-DIVE.md section 8: which empty elements DYNTOXML writes
* without a stylesheet. Each line shows the array and the coordinates
* written, as (attribute,value,subvalue)text.
N = 0
A = 'a':@SM:'':@SM:'c' ; GOSUB SHOW
A = '':@SM:'':@VM:'x' ; GOSUB SHOW
A = 'a':@VM:'':@FM:'z' ; GOSUB SHOW
A = 'a':@FM:'':@FM ; GOSUB SHOW
A = @SM:@SM:'s3' ; GOSUB SHOW
A = @SM ; GOSUB SHOW
A = @SM:@SM ; GOSUB SHOW
A = 'a':@SM ; GOSUB SHOW
A = 'a':@SM:@SM ; GOSUB SHOW
A = 'a':@SM:@VM:'b' ; GOSUB SHOW
A = 'a':@SM:@SM:@VM:'b' ; GOSUB SHOW
A = @SM:'b' ; GOSUB SHOW
A = @VM:@SM:'b' ; GOSUB SHOW
A = 'a':@VM:@VM ; GOSUB SHOW
A = 'a':@FM:@SM:@FM:'c' ; GOSUB SHOW
A = @FM:@VM:@SM ; GOSUB SHOW
STOP
SHOW:
N += 1
X = DYNTOXML(A, '', R)
X = CHANGE(X, '<?xml version="1.0" encoding ="ASCII"?><array>', '')
X = CHANGE(X, '</array>', '')
X = CHANGE(X, '<data attribute="', '(')
X = CHANGE(X, '" value="', ',')
X = CHANGE(X, '" subvalue="', ',')
X = CHANGE(X, '">', ')')
X = CHANGE(X, '</data>', ' ')
CRT N:' [':OCONV(A, 'MCP'):'] ':X
RETURN
