* FCMP orders floating-point values as -1, 0 or 1 (provisional). TAFC
* PB201214 stops with a segmentation violation on every FCMP.
CRT FCMP(1.5, 2):' ':FCMP(2, 2.0):' ':FCMP(3, -2)
