* tafc-emulation: prime
* TAFC-CROSSCHECK.md: DYNTOXML, XMLTODYN and XMLTOXML, with and without a
* stylesheet. TAFC's XML library needs libcurl.so.4 in the image.
A = 'one' : @FM : 'two' : @VM : 'three' : @FM : '' : @FM : 'x&y'
X = DYNTOXML(A, '', R)
CRT "1 [" : X : "] " : R
XSL = '<?xml version="1.0"?><xsl:stylesheet version="1.0" xmlns:xsl="http://www.w3.org/1999/XSL/Transform">'
XSL := '<xsl:template match="/"><out><xsl:for-each select="array/data"><v n="{@attribute}"><xsl:value-of select="."/></v></xsl:for-each></out></xsl:template></xsl:stylesheet>'
Y = DYNTOXML(A, XSL, R)
CRT "2 [" : Y : "] " : R
XSL2 = '<?xml version="1.0"?><xsl:stylesheet version="1.0" xmlns:xsl="http://www.w3.org/1999/XSL/Transform"><xsl:output method="text"/>'
XSL2 := '<xsl:template match="/"><xsl:for-each select="out/v"><xsl:value-of select="."/>|</xsl:for-each></xsl:template></xsl:stylesheet>'
CRT "3 [" : XMLTOXML(Y, XSL2, R) : "] " : R
XSL3 = '<?xml version="1.0"?><xsl:stylesheet version="1.0" xmlns:xsl="http://www.w3.org/1999/XSL/Transform">'
XSL3 := '<xsl:template match="/"><array><xsl:for-each select="out/v"><data attribute="{position()}" value="1" subvalue="1"><xsl:value-of select="."/></data></xsl:for-each></array></xsl:template></xsl:stylesheet>'
CRT "4 [" : OCONV(XMLTODYN(Y, XSL3, R), 'MCP') : "] " : R
CRT "5 [" : OCONV(XMLTODYN(X, '', R), 'MCP') : "] " : R
CRT "6 [" : XMLTODYN('<bad', '', R) : "] " : R
CRT "7 [" : XMLTOXML('<a>x</a>', '', R) : "] " : R
B = 'a>b"c' : "'d" : @FM : 'p' : @VM : @VM : 'q' : @SM : '' : @FM : '' : @FM
CRT "8 " : DYNTOXML(B, '', R)
CRT "9 " : DYNTOXML('', '', R) : " " : R
H = '<?xml version="1.0" encoding ="ASCII"?>'
CRT "10 [" : OCONV(XMLTODYN(H : '<array><data attribute="1" value="1" subvalue="1">a &amp; &lt;b&gt;</data><data attribute="3" value="2" subvalue="1">z</data></array>', '', R), 'MCP') : "] " : R
CRT "11 [" : XMLTODYN('<array><data attribute="1">a</data></array>', '', R) : "] " : R
CRT "12 [" : OCONV(XMLTODYN(H : '<array><data attribute="2">b</data></array>', '', R), 'MCP') : "] " : R
