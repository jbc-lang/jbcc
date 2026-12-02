* SORT keeps an item mark inside its element. TAFC PB201214 stops with a
* segmentation violation on a SORT of a value with one.
CRT CHANGE(SORT(@AM : '2' : @IM : '10' : CHAR(250) : CHAR(249)), @AM, '|')
