# J4 and JR files in jbcc: decisions and differences

jbcc reads, writes and creates jBASE hashed files of types J4 and JR in
the format of TAFC PB201214. This records what was decided, what was
checked against TAFC and where jbcc differs, so that each point can be
revised later. README.md, "jBASE hashed files", is the user's view.

Written on 2026-12-03 for the first version of the driver.

## Sources

| What | Where |
|---|---|
| The formats | the guide, [J4 file format](https://jbc-lang.org/pages/j4_file_format.html) and [JR file format](https://jbc-lang.org/pages/jr_file_format.html); `../jbc-internals/J4-FORMAT.md`, `JR-FORMAT.md` |
| The reference models | `jfiles/src/jfiles/j4.py`, `jr.py`, derived from the disassembly of `libTAFCjbase` and checked byte for byte against TAFC |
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

## Checked against TAFC

Run on 2026-12-03 in the `tafc-106034` image on hpz: 0 of 60 failed.

- 59 scenarios (24 J4, 35 JR) of writes, deletes and CLEARFILE, with
  the hash methods, separations, secondary sizes, JR modulos and
  deallocation modes of `tests/hashed/*/*.ops`. For each, four files
  made by TAFC's CREATE-FILE: all operations by TAFC, all by jbcc, and
  the two in turn, process by process, starting with either. The four
  files are the same bytes, and TAFC and jbcc both list each of them as
  the recorded listing.
- 23 CREATE-FILE commands (`tests/hashed/create.commands`): the same
  output, the same RETURNING values and the same 25 files, byte for
  byte.

Offline, `tests/test_hashed_files.py` repeats the scenarios against the
models and the recorded listings, and CREATE-FILE against TAFC's
recorded output and file checksums (`create.tafc.stdout`,
`create.tafc.files`).

## What was seen of CREATE-FILE

    CREATE-FILE [DICT|DATA] name [size] [size] [NAME=value ...]

- A size is `modulo[,separation[,secondary]]`. With both sections the
  first size is the dictionary's and the second the data section's.
  With DICT or DATA the first size is used.
- The type is J4 unless `TYPE=` says otherwise. A J4 section without a
  usable size gives `[ 416 ] Illegal or missing modulo or separation`
  and exit status 22. JR ignores the sizes.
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
  the record. The key is the last part of the path.

## Differences from TAFC

| Area | TAFC PB201214 | jbcc |
|---|---|---|
| Locks | record and file locks that every process sees (`JRunFileIOLock*`) | inside the process only; two processes must not write one file at the same time |
| File types | J3, JP, UD (directories) and others open and can be created | only J4 and JR; OPEN of another type takes ELSE, `TYPE=J3`, `JP` or `UD` in CREATE-FILE gives `JEDI_FILEOP_ILLEGAL_CMD` |
| JR frame size | `FRAMESIZE` other than 4096 | such a file is not opened |
| JR preallocation | `MINSPLIT` with `HASHRPreAllocate` | a file made with it is read and written by the rules for level 0 upward, unchecked; CREATE-FILE ignores `MINSPLIT` |
| JR revision 1 | one hash for all levels | handled as the model does, never met in a file |
| JR secure updates | flag 0x200 flushes after each write (`HASHRFlushSecureFile`), with a log | the flag is ignored; nothing is flushed |
| Encrypted files | `JRunCryptEncRec` | not detected: records come out as stored |
| Secondary indexes | kept up to date on write | not updated: a file with indexes goes stale when jbcc writes it |
| Transactions and journaling | `TRANSTART` and the journal | none |
| SELECT | scans as READNEXT goes | snapshot at SELECT (decision 7) |
| File name lookup | MD, Q-pointers, `JEDIFILENAME_*` | path and `JEDIFILEPATH` only (decision 5) |
| Multiple data sections | `CREATE-FILE A,B` makes `A]MB` | not supported: `A,B` is taken as a file name |
| CREATE-FILE options | `(S` and other option letters, `NETWORK`, `FRAMESIZE=` | not supported: a word without `=` is read as a size, and `FRAMESIZE=` is ignored |
| CREATE-FILE with descending `INTMODS` | also prints a `HASHR: Error` line and blank lines to the terminal | prints only the 416 message |
| CREATE-FILE on a path that cannot be written | not probed | `CREATE-FILE: cannot create ...` on standard error, exit status 1 |
| JR limits in CREATE-FILE | not probed | `INTMODS` must fit the header's 485 slots; an `EXTMODS` modulo is at most 509 |
| `SYSTEM(0)` after CREATE-FILE | 0 in the three cases probed, errors included | the exit status (1 or 22 on errors) is kept as the command's return code, as for a shell command; not compared |
| DELETE-FILE, CLEAR-FILE and the other commands | jBASE commands | not provided |
| `STATUS ... FROM` | not probed | size in attribute 6, path in 20, `J4` or `JR` in 21; the others empty |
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
- DELETE-FILE and CLEAR-FILE, by the same route as CREATE-FILE.
- The MD and Q-pointers, if programs open files by names that are not
  paths.
- SELECT that scans as READNEXT goes, if a program depends on seeing
  records written during the loop, or if the key list of a large file
  takes too much memory.
- A check for the encryption and index flags, to refuse such files
  rather than misread or stale them.
- J3 and JP: the read side exists as a model (`jfiles/src/jfiles/j3.py`).
