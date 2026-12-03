* tafc-emulation: prime
* TAFC-DEEP-DIVE.md, section 8: XMLTODYN without a stylesheet scans the
* text for what DYNTOXML writes. It needs "<?xml" and a "<data"; the
* position is exactly attribute, value, subvalue in double quotes, the
* later ones optional; the text runs to the next "<"; only the five named
* entities are known; elements at one position join.
H = '<?xml version="1.0" encoding ="ASCII"?>'
D = '<data attribute="1" value="1" subvalue="1">'
N = 0
T = '<array>':D:'a</data></array>' ; GOSUB SHOW
T = H:'<array></array>' ; GOSUB SHOW
T = H:'<array/>' ; GOSUB SHOW
T = H ; GOSUB SHOW
T = '' ; GOSUB SHOW
T = H:'<array>':D:'a</data>':D:'b</data></array>' ; GOSUB SHOW
T = H:'<array><data attribute="2" value="2" subvalue="2">x</data></array>' ; GOSUB SHOW
T = H:'<array><data attribute="2" value="2">x</data><data attribute="2" value="3">y</data></array>' ; GOSUB SHOW
T = H:'<array><data attribute="2">x</data><data attribute="2">y</data><data attribute="3">z</data></array>' ; GOSUB SHOW
T = H:'<array><data attribute="1" value="2" subvalue="2">x</data><data attribute="2">y</data><data attribute="2" value="1" subvalue="2">z</data></array>' ; GOSUB SHOW
T = H:'<array><data value="2">x</data></array>' ; GOSUB SHOW
T = H:'<array><data subvalue="2">x</data></array>' ; GOSUB SHOW
T = H:'<array><data>x</data></array>' ; GOSUB SHOW
T = H:'<array><data attribute="x" value="1" subvalue="1">x</data></array>' ; GOSUB SHOW
T = H:"<array><data attribute='1' value='1' subvalue='1'>x</data></array>" ; GOSUB SHOW
T = H:'<array><data subvalue="1" value="2" attribute="1">x</data></array>' ; GOSUB SHOW
T = H:'<array><data attribute="2" subvalue="2" value="2">x</data></array>' ; GOSUB SHOW
T = H:'<array><data  attribute="2"  value="2">x</data></array>' ; GOSUB SHOW
T = H:'<array><data attribute=" 2" value="+2" subvalue="02">x</data></array>' ; GOSUB SHOW
T = H:'<array><data attribute="2" value="1" subvalue="1" extra="9">x</data></array>' ; GOSUB SHOW
T = H:'<array><data attribute="2" value="1" subvalue="1"/><data attribute="3" value="1" subvalue="1">y</data></array>' ; GOSUB SHOW
T = H:'<array>':D:' a b </data></array>' ; GOSUB SHOW
T = H:'<array> ':D:'a</data> </array>' ; GOSUB SHOW
T = H:'<array>':D:'<![CDATA[<x>&]]></data></array>' ; GOSUB SHOW
T = H:'<array>':D:'a<b>c</b>d</data></array>' ; GOSUB SHOW
T = H:'<array>':D:'a<!-- c -->b</data></array>' ; GOSUB SHOW
T = H:'<array>':D:'&amp;&lt;&gt;&apos;&quot;&amp;lt;</data></array>' ; GOSUB SHOW
T = H:'<array>':D:'&#65;</data></array>' ; GOSUB SHOW
T = H:'<array>':D:'a & b</data></array>' ; GOSUB SHOW
T = H:'<array>':D:'&nbsp;</data></array>' ; GOSUB SHOW
T = H:'<array>':D:'a&amp</data></array>' ; GOSUB SHOW
T = H:'<array><data value="2">&#65;</data></array>' ; GOSUB SHOW
T = H:'<array><other attribute="1">x</other><data attribute="2" value="1" subvalue="1">y</data></array>' ; GOSUB SHOW
T = H:'<root>':D:'x</data></root>' ; GOSUB SHOW
T = D:'x</data><?xml?>' ; GOSUB SHOW
T = H:'<array>':D:'a</data></array>trailing' ; GOSUB SHOW
T = H:'<array>':D:'a</data>' ; GOSUB SHOW
T = H:'<array>':D:'a' ; GOSUB SHOW
T = H:'<array><data attribute="1"' ; GOSUB SHOW
T = H:'<array><database>q</database></array>' ; GOSUB SHOW
STOP
SHOW:
N += 1
R = 'unset'
X = XMLTODYN(T, '', R)
CRT N:' [':OCONV(X, 'MCP'):'] ':R
RETURN
