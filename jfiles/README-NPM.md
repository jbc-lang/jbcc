# @jbcc/files

jfiles reads jBASE hashed files without jBASE. It understands the four
hashed file types of TAFC: J3, J4, JP and JR. It takes the type from the
first 8 bytes of the file, so one command works for all of them,
dictionaries (`NAME]D`) included.

It needs Node.js 20 or later (or Bun) and nothing else.

```sh
npx @jbcc/files show FBNK.CUSTOMER          # every record, as a tree
npx @jbcc/files show FBNK.CUSTOMER 100112   # one record
npx @jbcc/files keys FBNK.CUSTOMER
npx @jbcc/files get FBNK.CUSTOMER 100112 > record.bin
npx @jbcc/files stat FBNK.CUSTOMER
```

`npm install -g @jbcc/files` installs the command as `jfiles`.

| Command | Prints |
| --- | --- |
| `show FILE [KEY ...]` | records as trees of attributes, values and subvalues |
| `keys FILE` | the record keys, one on a line |
| `get FILE KEY` | one record body, as it is stored |
| `dump FILE` | every record: key in hex, length, body in hex |
| `stat FILE` | the file type and its header parameters |

`show` numbers the parts of a record as jBC does, so `3.2.1` is
`REC<3,2,1>`:

```text
MULTI  (17 bytes)
  1: name
  2:
    2.1: a
    2.2:
      2.2.1: b1
      2.2.2: b2
  3: last
```

## From JavaScript or TypeScript

```js
import { open } from '@jbcc/files';

const file = open('FBNK.CUSTOMER');
for (const [key, body] of file.records()) {
  const attributes = Buffer.from(body).toString('latin1').split('\xfe');
}
console.log(file.read(new TextEncoder().encode('100112')));
file.close();
```

Keys and bodies are `Uint8Array`s. The marks are 0xfe between attributes,
0xfd between values and 0xfc between subvalues.

## What it was checked against

The formats were taken from the file drivers of TAFC PB201214 on x86-64
Linux. For each type, files were made by TAFC under scripted writes,
deletes and clears, and jfiles must list each one in the order of TAFC's
`SELECT`. The same code also writes files of the four types, and they are
the same as TAFC's byte for byte.

## Limits

- The command only reads. Do not read a file while jBASE is writing to
  it: jfiles takes no locks.
- Encrypted files and secondary indexes are not handled.
- UD files (a directory with one file for each record) are not hashed
  files and need no tool.

jfiles is part of [jbcc](https://github.com/jbc-lang/jbcc), a jBC to C
compiler. It is released under the
[MIT license](https://github.com/jbc-lang/jbcc/blob/main/jfiles/LICENSE).
