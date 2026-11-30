SUBROUTINE SHOW.PORT()
Changed = PUTENV('JBCPORTNO=99')
Code = 18
CRT Changed:':':@USERNO:':':@USER.NO:':':@USER_NO:':':@UDTNO:':':SYSTEM(Code)
* jbcc-options: --tafj-syntax
