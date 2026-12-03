# jBASE files in jbcc: decisions and differences

jbcc reads, writes, creates, clears and deletes jBASE files in the
formats of TAFC PB201214: the hashed types J4, JR, J3 and JP, and UD
directories. This records what was decided, what was checked against
TAFC and where jbcc differs, so that each point can be revised later.
README.md, "jBASE hashed files", is the user's view.

Written on 2026-12-03: first J4 and JR with CREATE-FILE, then J3, JP,
UD, CLEAR-FILE, DELETE-FILE and Q pointers (decisions 13 to 18).

## Sources

| What | Where |
|---|---|
| The formats | the guide, [J4 file format](https://jbc-lang.org/pages/j4_file_format.html) and [JR file format](https://jbc-lang.org/pages/jr_file_format.html); `../jbc-internals/J4-FORMAT.md`, `JR-FORMAT.md`, `J3-JP-FORMAT.md` |
| The reference models | `jfiles/src/jfiles/j4.py`, `jr.py`, `j3.py` (J3 and JP), derived from the disassembly of `libTAFCjbase` and checked byte for byte against TAFC |
| The driver | `src/jbcc/jbc.c`, from `JBC_DISK_FILES` to `struct memory_record` |
| The offline tests | `tests/test_hashed_files.py`, `tests/hashed/` |
| The check against TAFC | `just tafc-files` (`tools/tafc_files/`), on hpz |

## Design decisions

1. **A C port of the models, routine for routine.** `j4_*` and `jr_*` in
   `jbc.c` follow `j4.py` and `jr.py`, which follow TAFC's routines
   (`JediWriteRecordHASH4`, `HASHRWriteGrp` and the rest). The order of
   reads and writes is kept, because it decides the bytes: which free
   frame is taken, what a released frame holds. To revise: change the
   model and the C together, and run both checks.

2. **A disk file is a `memory_file` with a driver.** The record
   statements already went through `struct memory_file`. A J4 or JR file
   is one of these with `disk` set, and each statement asks the driver
   in place of the record list (`stored_value`, `write_record_status`,
   `jbc_delete_record`, `jbc_clear_file`, `jbc_select`). Locks, the
   descriptor, `CLOSE` and the USERSTATS counters are shared code. The
   plan (`../jbc-internals/J4-JR.md`, phase 6) asked for a driver table
   shaped like the Jedi one; with two drivers a `type` switch in six
   `hashed_*` functions was enough. A third driver would be the time to
   make it a table.

3. **Nothing is cached.** Every statement reads its group from the file
   and writes it back, as TAFC does. The only state of an open file is
   its header fields and, for JR, the frame buffer (decision 6). So
   another process's writes are seen at once, and a crash loses nothing
   that a statement finished. The header fields are read once at OPEN;
   the free list and end of file are read from the file each time.

4. **In-memory files come first.** A name given to `--memory-file` or
   `--memory-dict` never reaches the disk, so the existing tests and the
   unit-test runtime (`JBC_UTF`) behave as before. Only a name that is no
   in-memory file is looked up on disk.

5. **Name lookup.** `OPEN name` tries the name as a path, then each
   directory of `JEDIFILEPATH`, for a name without a slash. `OPEN 'DICT',
   name` is the file `name]D`. The file is registered under its absolute
   path (the working directory joined with the name; symbolic links are
   not resolved), so two OPENs of one path share a descriptor and its
   locks. TAFC's own lookup rules were not studied: `JEDIFILENAME_MD`,
   `JEDIFILENAME_SYSTEM`, Q-pointers and F-pointers in the MD are not
   followed.

6. **The JR frame buffer is kept faithful.** TAFC builds body frames in
   one buffer per open file without clearing it, so unused bytes of a
   body frame hold what the process read last. The driver keeps the same
   buffer (`work`) so that the files come out the same bytes. These
   bytes carry no meaning. A SELECT in jbcc reads frames in the order of
   the model's scan; whether TAFC's SELECT leaves the same buffer was not
   checked, so a write after a SELECT in one process may differ from
   TAFC in those unused bytes.

7. **SELECT takes a snapshot of the keys.** TAFC scans the file as
   READNEXT goes. jbcc reads every key at SELECT, in TAFC's order, and
   the list is then an ordinary one. Records written or deleted during
   the loop do not change the list. A key that holds a field mark or a
   value mark would be split by READNEXT. READLIST still finds no list
   after SELECT of a file, as in TAFC (`array_list` 2).

8. **Errors are a status, not a stop.** The first failed read or write
   of a statement sets `error`; later reads give zeroes and later writes
   are dropped, so a damaged file is not damaged further. The statement
   returns 2007 (TAFC's code for a damaged group), 24576 for a file that
   cannot be written or 32768 for a failed write. All three go to ON
   ERROR or ELSE with the status in SETTING and `STATUS()`. What TAFC
   reports to a program for these cases was not probed.

9. **Limits against damage.** Pointer frames nested more than 64 deep,
   a pointer index outside its frame and a JR group that still does not
   fit after 64 splits are treated as damage. TAFC has no such limits;
   the models have none either.

10. **A feature macro.** The driver is compiled when a program has OPEN,
    TRANS, XLATE, EXECUTE, PERFORM, CHAIN or ENTER (`JBC_HASHED_FILES`),
    and never for WebAssembly (the playground) or unit tests.

11. **`JBCC_FILE_TIME`.** The environment variable replaces the clock in
    the times a write records. It exists for the tests: TAFC's files are
    made under a fixed clock (`tools/tafc_files/faketime.c`), and the
    comparison is byte for byte.

12. **CREATE-FILE is built into EXECUTE.** jbcc has no jBASE commands,
    so `EXECUTE "CREATE-FILE ..."` (and PERFORM, CHAIN) is run by the
    runtime, before the shell is tried. A program of that name on `PATH`
    is not run.

13. **J3 and JP are one driver.** `j3_*` in `jbc.c` follows
    `jfiles/src/jfiles/j3.py`: the two formats differ in the size of a
    file offset (`pointer`, 4 or 8), the block and JP's size hint. The
    frame buffer is kept as for JR (decision 6), because overflow and
    body frames are written whole from it.

14. **Two TAFC defects are not copied.** For a record body out of its
    group that takes one frame, TAFC's J3 driver takes the frame's next
    pointer from memory it never set, and can damage its own file; in
    JP a new process can write unset bytes into the unused part of such
    a frame (`../jbc-internals/J3-JP-FORMAT.md`, "TAFC defects"). jbcc
    writes zeroes. It needs a secondary size below one frame
    (`CREATE-FILE name TYPE=J3 3,1,0`); the default never meets it. The
    scenario `secondary-0` is therefore compared with TAFC in one
    process only (the models' fixtures), and `just tafc-files` checks
    for it only that TAFC lists jbcc's file correctly.

15. **UD is a driver without a format.** A directory opens as a UD
    file, with or without `.jbase_header`, as in TAFC. The driver maps a
    key to a file name and converts line feeds. It has no state but the
    path. SELECT gives the names in the order the directory gives them,
    which is the file system's, so it differs between machines as it
    does for TAFC. `test_other_files_are_not_opened` used to expect ELSE
    for a directory.

16. **CLEAR-FILE and DELETE-FILE go the way of CREATE-FILE** (decision
    12): the runtime runs them. CLEAR-FILE clears what OPEN of the name
    would open, in-memory files included. DELETE-FILE works on disk
    files only. A file the program still has open when it is deleted
    stays a valid descriptor: it reads as an empty in-memory file that
    no name opens.

17. **DELETE-FILE removes a UD directory with everything in it**, as
    TAFC does, also a directory that CREATE-FILE did not make
    (`DELETE-FILE DATA name` on any directory). Symbolic links in it are
    removed, not followed.

18. **Q pointers, as far as the dictionary of the same name.** When a
    name has no data section, the record `name` of `name]D` is looked
    at: `Q` alone opens the dictionary itself, and `Q^^target` opens the
    file `target`. This is what makes a dictionary made alone usable,
    and what `DELETE-FILE DATA` leaves behind. A Q pointer with an
    account in its second field is not followed, and there is no MD, so
    pointers elsewhere are not found. Clearing a dictionary puts its `Q`
    record back, as TAFC does for CLEARFILE and CLEAR-FILE.

## Checked against TAFC

Run on 2026-12-03 in the `tafc-106034` image on hpz: 0 of 109 failed.

- 107 scenarios (24 J4, 35 JR, 24 J3, 24 JP) of writes, deletes and
  CLEARFILE, with the hash methods, separations, secondary sizes, JR
  modulos and deallocation modes of `tests/hashed/*/*.ops`. For each,
  four files made by TAFC's CREATE-FILE: all operations by TAFC, all by
  jbcc, and the two in turn, process by process, starting with either.
  The four files are the same bytes, and TAFC and jbcc both list each
  of them as the recorded listing. The exception is `secondary-0` of J3
  and JP (decision 14).
- 88 commands (`tests/hashed/create.commands`): CREATE-FILE for the five
  types, CLEAR-FILE and DELETE-FILE, with records written between them.
  The same output, the same RETURNING values and the same 42 files left,
  byte for byte.
- The record statements on a UD file (`tests/hashed/ud.b`): the same
  output and the same 17 files.

Offline, `tests/test_hashed_files.py` repeats the scenarios against the
models and the recorded listings, and the two programs against TAFC's
recorded output and file checksums (`create.tafc.stdout`,
`create.tafc.files`, `ud.tafc.stdout`, `ud.tafc.files`).

## What was seen of CREATE-FILE

    CREATE-FILE [DICT|DATA] name [size] [size] [NAME=value ...]

- A size is `modulo[,separation[,secondary]]`. With both sections the
  first size is the dictionary's and the second the data section's.
  With DICT or DATA the first size is used.
- The type is J4 unless `TYPE=` says otherwise, in either case (`j3`).
  A J4, J3 or JP section without a usable size gives `[ 416 ] Illegal
  or missing modulo or separation` and exit status 22. JR and UD ignore
  the sizes. The sections can have different types, one command each.
- J3 has blocks of 1024 bytes and JP of 4096. A JP separation is at
  most 8. J3 takes 65536 and refuses 2097152.
- The secondary size is the frame size times the third number, and at
  least 32. The product is taken in 32 bits with a sign, so a negative
  one gives 32 too (`1,1,1048575` for J4).
- UD: the directory, and in it `.jbase_header`, four zero bytes with
  mode 666 whatever the umask.
- The dictionary is made first. If the data section's size is missing,
  the dictionary stays and the command ends with 416.
- An existing dictionary gives `[ 413 ] File name DICT name already
  exists`, an existing data section `[ 409 ] File name name already
  exists`; exit status 1.
- More than two sizes, or a word that is no size after them:
  `JEDI_FILEOP_FORMAT_ERROR`. An unknown type: `JEDI_FILEOP_ILLEGAL_CMD`.
  No name: `[ 200 ] No file name specified`. Exit status 1.
- Unknown qualifiers are ignored (`FOO=1`), and so is `SECSIZE` for J4.
  `HASHMETHOD=n` sets the hash method of both types.
- JR: `INTMODS` must ascend, or the command ends with 416. `EXTMODS`,
  `SECSIZE` and `DEALLOCATE` apply to both sections.
- Missing directories of the path are made.
- All messages go to standard output. RETURNING gets one field per
  message, with value marks: `417]name]type]]JEDI_FILEOP_CREATE_OK`.
- Making a dictionary writes the record `name` = `Q` into it, and making
  the data section deletes it, before the data section's size is looked
  at. In a JR dictionary this leaves an empty data frame, and in a J4
  dictionary a group written three times. A dictionary made alone keeps
  the record. The key is the last part of the path. In a UD dictionary
  the record is the file `name` holding `Q` and a line feed.

## What was seen of CLEAR-FILE and DELETE-FILE

    CLEAR-FILE [DICT|DATA] name
    DELETE-FILE [DICT|DATA] name

- Words after the name are ignored. The commands are also taken in
  lower case.
- CLEAR-FILE clears the data section, and the dictionary after DICT. It
  prints nothing when it works. A name that does not open gives
  ` ** Error [ 201 ] ** ` and `Unable to open file name` (with `DICT `
  or `DATA ` before the name as typed), RETURNING `201]name]201` and
  exit status 51. Without a name: ` ** Error [ 200 ] ** `, `What is the
  file name ??`, `200]200` and exit status 50.
- A name with a dictionary and no data section opens the dictionary, if
  the dictionary holds the record `name` = `Q` (a Q pointer). So
  `CLEAR-FILE name` and `CLEAR-FILE DATA name` clear the dictionary
  then.
- Clearing a dictionary that holds its own `Q` record puts the record
  back: the group is written twice. The CLEARFILE statement does the
  same. Other records are not kept, whatever they hold.
- DELETE-FILE always ends with exit status 0 and prints nothing when it
  works.
- `DELETE-FILE name` wants the dictionary: without `name]D` it gives
  `[ 201 ] name is not a file name` (RETURNING
  `201]name]JEDI_FILEOP_NO_SUCH_FILE`) even when the data section is
  there. It deletes both sections, or the dictionary alone.
- `DELETE-FILE DICT name` deletes the dictionary and leaves the data
  section, which `DELETE-FILE name` then no longer finds.
- `DELETE-FILE DATA name` deletes the data section and writes the record
  `name` = `Q` into the dictionary. Run again, it gives `[ 410 ] File
  operation is illegal, file name is a Q pointer` (`410]name]
  JEDI_FILEOP_QPOINTER`).
- A UD directory is deleted with all it holds, subdirectories included,
  and also a pair of directories that CREATE-FILE did not make. A file
  that is no jBASE file is `not a file name`.
- Without a name: `[ 200 ] No file name specified`.

## What was seen of UD files

- A record is the file of its key's name in the directory. A slash in
  the key is written `]2f`; no other byte is changed. The keys `.` and
  `..` give WRITE status 21 and an empty key status 2.
- In the file a line feed stands for a field mark. WRITE adds a line
  feed at the end unless the record is empty or ends with one already
  (a field mark or a line feed). READ drops one line feed at the end.
  So a record that ends with a field mark comes back without it.
- A directory in it is a key for SELECT and reads as an empty record;
  DELETE of it gives status 21. CLEARFILE removes the files and leaves
  directories.
- `.jbase_header` is not listed by SELECT and not removed by CLEARFILE,
  but READ and WRITE reach it as a record.
- Any directory opens as a UD file. STATUS gives `UD` in attribute 21.
- READ of a missing record sets SETTING to 128 and leaves `STATUS()` 0.

## Differences from TAFC

| Area | TAFC PB201214 | jbcc |
|---|---|---|
| Locks | record and file locks that every process sees (`JRunFileIOLock*`) | inside the process only; two processes must not write one file at the same time |
| File types | others than J4, JR, J3, JP and UD (J2, JD, remote and SQL drivers) | OPEN takes ELSE, and CREATE-FILE gives `JEDI_FILEOP_ILLEGAL_CMD` as TAFC does for a type it does not know |
| J3 and JP body of one frame | a next pointer or unused bytes from memory never set (decision 14) | zeroes |
| J3 frame size | a separation of 65536 and probably more | CREATE-FILE stops at 65536; a file with a frame above 64 MB is not opened |
| JP frame size | separation at most 8 | the same; a file with a frame above 32768 bytes is not opened |
| UD key with a zero byte | the name ends at the zero byte | the same, by the same accident of C strings; not compared |
| UD statuses | 21 and 2, the system's error numbers | the error number of the system jbcc runs on |
| UD record locks, `jEDI` options of UD (`.jbase_header` contents) | not studied | none |
| JR frame size | `FRAMESIZE` other than 4096 | such a file is not opened |
| JR preallocation | `MINSPLIT` with `HASHRPreAllocate` | a file made with it is read and written by the rules for level 0 upward, unchecked; CREATE-FILE ignores `MINSPLIT` |
| JR revision 1 | one hash for all levels | handled as the model does, never met in a file |
| JR secure updates | flag 0x200 flushes after each write (`HASHRFlushSecureFile`), with a log | the flag is ignored; nothing is flushed |
| Encrypted files | `JRunCryptEncRec` | not detected: records come out as stored |
| Secondary indexes | kept up to date on write | not updated: a file with indexes goes stale when jbcc writes it |
| Transactions and journaling | `TRANSTART` and the journal | none |
| SELECT | scans as READNEXT goes | snapshot at SELECT (decision 7) |
| File name lookup | MD, Q-pointers anywhere, `JEDIFILENAME_*` | path and `JEDIFILEPATH`, and the Q pointer in the dictionary of the same name (decisions 5 and 18) |
| Clearing a dictionary | puts back its own record when that is `Q`, and not when it is `q`; `Q^^target` was not tried. Records of other names go, whatever they hold | puts back the record only when it is exactly `Q` |
| DELETE-FILE of an open file | not probed | decision 16 |
| DELETE-FILE and JEDIFILEPATH | not probed | each section is looked up by itself, so they can come from different directories |
| Multiple data sections | `CREATE-FILE A,B` makes `A]MB` | not supported: `A,B` is taken as a file name |
| CREATE-FILE options | `(S` and other option letters, `NETWORK`, `FRAMESIZE=` | not supported: a word without `=` is read as a size, and `FRAMESIZE=` is ignored |
| CREATE-FILE with descending `INTMODS` | also prints a `HASHR: Error` line and blank lines to the terminal | prints only the 416 message |
| CREATE-FILE on a path that cannot be written | not probed | `CREATE-FILE: cannot create ...` on standard error, exit status 1 |
| JR limits in CREATE-FILE | not probed | `INTMODS` must fit the header's 485 slots; an `EXTMODS` modulo is at most 509 |
| `SYSTEM(0)` after CREATE-FILE | 0 in the three cases probed, errors included | the exit status (1 or 22 on errors) is kept as the command's return code, as for a shell command; not compared |
| The other commands (`LIST`, `COPY`, `jstat` and the rest) | jBASE commands | not provided |
| `STATUS ... FROM` | 30 attributes, among them the mode, the size, the inode and the times; `UD` in 21 for a directory | size in attribute 6, path in 20, the type in 21; the others empty |
| Statuses of failed statements | not probed | 2007, 24576 or 32768 (decision 8) |
| Group and frame limits | none | decision 9 |
| `Binary UNLOCK not found` | TAFC logs it for some JR scenarios, on its own files too | nothing logged |

## To revise

- Locks that TAFC sees. The lock protocol (`JRunFileIOLockRecord`,
  `JRunFileIOLockGroup`) is not described yet. Until then an `flock` on
  the whole file for the time of a statement would at least keep two
  jbcc processes apart.
- Probe TAFC for what a program sees on a damaged or read-only file, for
  the `STATUS` attributes of J4 and JR files, and for `SYSTEM(0)` after
  commands.
- The MD and Q pointers in it, if programs open files by names that are
  not paths.
- The other attributes of `STATUS ... FROM`, now that TAFC's values for
  a UD file are known.
- A driver table in place of the `type` switch: there are now five
  types in seven `hashed_*` functions (decision 2).
- UD: SELECT in sorted order would make runs repeatable across machines;
  TAFC's order is the directory's.
- SELECT that scans as READNEXT goes, if a program depends on seeing
  records written during the loop, or if the key list of a large file
  takes too much memory.
- A check for the encryption and index flags, to refuse such files
  rather than misread or stale them.
- J3 and JP files with a secondary size below one frame are the one
  place where TAFC's own files are not reliable (decision 14); if such
  files matter, check what TAFC's readers make of jbcc's.
