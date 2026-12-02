* TAFC PB201214 stops with a segmentation violation on an append to a
* substring with a negative start, and Text[-2] = '!' gives abcW0 !.
Text = 'abcW!'
Text[-1] := '?'
CRT Text
