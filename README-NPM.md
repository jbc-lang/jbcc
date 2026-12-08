# @jbcc/c

jbcc is an experimental compiler from jBC, the BASIC of jBASE, Temenos
TAFC and T24, to standalone C99. It is an independent, from-scratch
reimplementation of the jBASE compiler, tested against the T24 R07, R10,
R12, R13 and R19 source corpora. Some system calls are stubbed.

This package is jbcc written in TypeScript. It generates the same C as the
Python jbcc on PyPI.

## Use

You need Node.js 20 or newer, or Bun. Building and running programs
(`--exe`, `--run`) also needs a C99 compiler on `PATH`, such as Clang or
GCC; jbcc uses `cc` unless `CC` names another.

```sh
printf '%s\n' 'CRT "Hello, jBC!"' > hello.b
npx @jbcc/c --run hello.b
```

Install it to get the `jbcc` command:

```sh
npm install -g @jbcc/c
jbcc hello.b -o hello.c              # translate to standalone C99
jbcc --exe main.b util.b -o main     # build a program and its routines
jbcc --run -I include report.b       # search include/ for INCLUDE files
jbcc --help
```

## More

The [jbcc repository](https://github.com/jbc-lang/jbcc) describes each
statement, function and option, and the
[online playground](https://online.jbc-lang.org/) runs jBC in the browser.
The [jBC language reference](https://github.com/jbc-lang/jbc-language)
holds the programmer's guide and grammar.

MIT licensed. The CP037 tables in the runtime come from the Unicode
Consortium under the Unicode License v3; see THIRD-PARTY-NOTICES.md.
