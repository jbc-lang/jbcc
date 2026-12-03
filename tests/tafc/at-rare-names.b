* tafc-emulation: prime
* TAFC-DEEP-DIVE.md, section 4: the @ names jbccom knows that T24 does not
* use. Five are constants; @USER.RETURN.CODE and @APPLICATION.ID are kept
* for the program, also across a CALL; @USER.TYPE is @TTY.
CRT 'CR ':OCONV(@CR, 'MX'):' LF ':OCONV(@LF, 'MX'):' TAB ':OCONV(@TAB, 'MX'):' ESC ':OCONV(@ESC, 'MX'):' FF ':OCONV(@FF, 'MX')
X = 'a':@TAB:'b':@CR:@LF
CRT LEN(X):' ':OCONV(X, 'MX')
X = @USER.RETURN.CODE
Y = @APPLICATION.ID
CRT '[':X:'] [':Y:']'
@USER.RETURN.CODE = 7
@APPLICATION.ID = 'abc'
X = @USER.RETURN.CODE
Y = @APPLICATION.ID
CRT '[':X:'] [':Y:']'
@USER.RETURN.CODE = 'text':@FM:'two'
X = @USER.RETURN.CODE
CRT '[':OCONV(X, 'MCP'):']'
CALL ATRARESUB
X = @USER.RETURN.CODE
Y = @APPLICATION.ID
CRT '[':X:'] [':Y:']'
X = @USER.TYPE
Y = @TTY
CRT '[':X:'] ':(X = Y)
* tafc-subroutine: ATRARESUB
SUBROUTINE ATRARESUB
X = @USER.RETURN.CODE
Y = @APPLICATION.ID
CRT 'sub [':OCONV(X, 'MCP'):'] [':Y:']'
@USER.RETURN.CODE = 12.50
@APPLICATION.ID = ''
RETURN
