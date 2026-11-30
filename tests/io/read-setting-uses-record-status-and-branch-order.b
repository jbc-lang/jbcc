OPEN 'Sample' TO F ELSE ABORT
OPEN 'Sample' ELSE ABORT
WRITE 'value' ON 'key'
Code = 'old'
READ R FROM F, 'key' SETTING Code ON ERROR ABORT THEN
    CRT R, '[':Code:']', STATUS(), RECORDLOCKED(F, 'key')
END ELSE ABORT
READ @RECORD FROM 'key' SETTING Code ELSE ABORT
CRT @RECORD, '[':Code:']', STATUS()
READ R FROM 'missing' SETTING Code ON ERROR ABORT THEN ABORT ELSE
    CRT '[':R:']', Code, STATUS()
END
Invalid = ''
* Not a file: ON ERROR, 32768 and STATUS() -1 (tests/tafc/not-a-file.b).
READ R FROM Invalid, 'key' SETTING Code ON ERROR
    CRT '[':R:']', Code, STATUS()
END THEN ABORT ELSE ABORT
READ R FROM 'key' ON ERROR ABORT THEN CRT R, STATUS()
