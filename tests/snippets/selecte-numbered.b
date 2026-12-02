* SELECTE TO a literal list number. TAFC PB201214 warns that it modifies a
* constant (AMEND_CONSTANT) and the list is not there to read.
FORMLIST 'first':@FM:'second'
SELECTE TO "2"
CLEARSELECT
READNEXT Key FROM 2 THEN CRT 'numbered ':Key
