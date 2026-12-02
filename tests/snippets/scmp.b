* SCMP gives -1 when the first number is the smaller. TAFC PB201214 stops
* with a segmentation violation there; 1 and 0 it gives
* (string-arithmetic.b).
CRT SCMP(-2, 1):' ':SCMP('1', '2')
