// The jbcc command line: parse it (src/command-line.ts), compile the
// program, and write the C, build an executable or run it. The
// filesystem, temporary directories and the C compiler are reached
// through a CliSystem, so that the replay harness can supply its own.

import { type Command, type Option, parseCommandLine, usageError } from './command-line.ts';
import { Diagnostic, host, printStderr, Utf8DecodeError, SourceEncodingError } from './core.ts';
import { joinPath } from './paths.ts';
import { OSError } from './errors.ts';
import { EMULATIONS, SOURCE_ENCODINGS } from './tables.ts';
import { buildExecutable, compileProgram, type DriverSystem, type MemoryLock, runDriverCommand } from './linker.ts';
import { nodeSystem } from './node-host.ts';
import packageJson from '../package.json' with { type: 'json' };

/** What main needs from the operating system besides the Host. */
export interface CliSystem extends DriverSystem {
  /** The program's name in the usage line and messages, normally 'jbcc'. */
  prog: string;
  /** NamedTemporaryFile(dir=path.parent, delete=False) written with
   * text as UTF-8, then os.replace onto path; the temporary file is
   * removed if anything fails. */
  writeFileAtomic(path: string, text: string): void;
  /** Path.absolute(): the path joined to the working directory, not
   * normalized. */
  absolute(path: string): string;
  /** Called right after compile_program returns or throws. */
  onProgram?(result: { source: string; libraries: string[] } | { error: unknown }): void;
}

/** The command line asked for help (status 0) or was wrong (status 2). */
export { CommandLineExit as CliExit } from './command-line.ts';

const HELP_EPILOG = `environment:
  CC        C compiler for --exe and --run (default: cc)
  CC_FLAGS  extra flags for that compiler, split like a shell would

examples:
  jbcc hello.b -o hello.c              translate to standalone C99
  jbcc --exe main.b util.b -o main     build a program and its routines
  jbcc --run hello.b                   build in a temporary directory and run
  jbcc --run -I include report.b       search include/ for INCLUDE files

The README describes each statement, function and option in detail:
https://github.com/jbc-lang/jbcc`;

const OPTIONS = {
  I: {
    type: 'string',
    multiple: true,
    value: 'DIR',
    group: 'input',
    help:
      "Search DIR for $INSERT and INCLUDE files, after the including file's directory. " +
      'Repeat it to search several directories in order.',
  },
  'no-builtin-includes': {
    type: 'boolean',
    group: 'input',
    help:
      "Report a missing JBC.h instead of using jbcc's built-in copy. The built-in JBC.h defines only " +
      "the constants the jBC guide's examples use, and jbcc says on stderr when it uses it. " +
      'A JBC.h found on the include paths always wins.',
  },
  'source-encoding': {
    type: 'string',
    choices: [...SOURCE_ENCODINGS.keys()],
    default: 'utf-8',
    group: 'input',
    help:
      'utf-8 (default) decodes the sources as UTF-8 and reports invalid bytes. bytes keeps every ' +
      'source byte as is, for older code pages such as the T24 sources.',
  },
  emulation: {
    type: 'string',
    choices: EMULATIONS,
    default: 'prime',
    group: 'input',
    help:
      'The jBASE emulation to follow, as JBCEMULATE names it. prime (default) is the emulation T24 ' +
      "runs under; jbase is jBASE's own. It decides, for example, the argument order of the CONVERT " +
      'function, what LOCATE searches and the MATCH pattern codes.',
  },
  o: {
    type: 'string',
    value: 'OUTPUT',
    group: 'output and build',
    help: 'Write the C program, or with --exe the executable, to OUTPUT. Required unless --run is given.',
  },
  exe: {
    type: 'boolean',
    group: 'output and build',
    help: 'Build a native executable with the C compiler named by CC, adding CC_FLAGS, instead of writing C.',
  },
  run: {
    type: 'boolean',
    group: 'output and build',
    help:
      'Build a native executable and run it, passing on its exit status. Without -o the executable ' +
      'lives in a temporary directory. Arguments after -- go to the program, as SENTENCE() sees them:\n' +
      'jbcc --run calc.b -- 3 4 +',
  },
  verbose: {
    type: 'boolean',
    short: 'v',
    group: 'output and build',
    help: 'Print each external command, such as the C compiler, to stderr.',
  },
  'tafj-syntax': {
    type: 'boolean',
    group: 'diagnostics',
    help:
      "Accept what TAFJ, for which T24 R19 was written, takes and TAFC's jbccom refuses: a reserved " +
      'word such as KEY, DATE or PROGRAM as a name, SELECT of an expression, and @COMPANYNO, ' +
      '@SYS_BELL and @USER_NO. By default jbcc refuses them, as jbccom does.',
  },
  'tafc-strict': {
    type: 'boolean',
    group: 'diagnostics',
    help:
      "Also refuse what TAFC PB201214's jcompile refuses and jbcc takes by default, such as empty " +
      'parentheses in SUBROUTINE NAME() and CALL NAME(), THEN or ELSE after WRITE, and OSBREAD without AT.',
  },
  'defer-unassigned-reads': {
    type: 'boolean',
    group: 'diagnostics',
    help:
      'The default: when jbcc cannot prove that a variable is assigned before it is read, it warns ' +
      "and checks the read at runtime, which warns and uses '', as TAFC does.",
  },
  'reject-unassigned-reads': {
    type: 'boolean',
    group: 'diagnostics',
    help:
      'Reject a program that reads a variable jbcc cannot prove is assigned, instead of checking ' +
      'the read at runtime.',
  },
  'memory-file': {
    type: 'string',
    multiple: true,
    value: 'NAME',
    group: 'in-memory test backend',
    help: 'Provide an empty in-memory file NAME. Repeatable.',
  },
  'memory-dict': {
    type: 'string',
    multiple: true,
    value: 'NAME',
    group: 'in-memory test backend',
    help: 'Provide an empty dictionary section for file NAME. Repeatable.',
  },
  'memory-lock': {
    type: 'pair',
    value: ['FILE', 'KEY'],
    group: 'in-memory test backend',
    help:
      'Make record KEY of in-memory file FILE look locked by another process, to exercise LOCKED ' +
      'clauses. FILE must also be given with --memory-file. Repeatable.',
  },
} as const satisfies Record<string, Option>;

function jbccCommand(name: string): Command<typeof OPTIONS> {
  return {
    name,
    usage: '[OPTION ...] SOURCE ... [-o OUTPUT] [-- ARGUMENT ...]',
    description: 'Translate a subset of jBC to standalone C99.',
    options: OPTIONS,
    positionals: {
      name: 'SOURCE ...',
      min: 1,
      max: Infinity,
      help:
        'jBC source files. The first is the main program; the others are the subroutines and ' +
        'functions it calls, linked into one program.',
    },
    groups: {
      'in-memory test backend': 'Programs that OPEN files can run against empty in-memory files, without a database.',
    },
    epilog: HELP_EPILOG,
    version: packageJson.version,
  };
}

// ------------------------------------------------------------------ main

/** An error main reports as a message and status 1. */
function isReportedError(error: unknown): boolean {
  return (
    error instanceof Diagnostic ||
    error instanceof OSError ||
    error instanceof SourceEncodingError ||
    error instanceof Utf8DecodeError
  );
}

export function main(argv: readonly string[], system: CliSystem = nodeSystem): number {
  argv = [...argv];
  // Everything after the first -- belongs to the program that --run
  // starts, so split it off before parsing, which would take it as more
  // source files.
  let programArguments: string[] = [];
  if (argv.includes('--')) {
    const split = argv.indexOf('--');
    [argv, programArguments] = [argv.slice(0, split), argv.slice(split + 1)];
  }
  const command = jbccCommand(system.prog);
  const { values, positionals } = parseCommandLine(command, argv, host());
  // Paths print in diagnostics as the compiler joins them.
  const o = values.o === undefined ? null : joinPath(values.o);
  const source = positionals.map((p) => joinPath(p));
  if (o === null && !values.run) usageError(command, '-o OUTPUT is required unless --run is given', host());
  if (values['tafc-strict'] && values['tafj-syntax']) {
    usageError(command, '--tafc-strict and --tafj-syntax cannot be used together', host());
  }
  if (programArguments.length && !values.run) usageError(command, 'arguments after -- need --run', host());
  try {
    if (o !== null && source.some((p) => host().resolve(o) === host().resolve(p))) {
      throw new Diagnostic('source and output paths must differ');
    }
    let result: string;
    let libraries: string[];
    try {
      [result, libraries] = compileProgram(
        source,
        values.I.map((directory) => joinPath(directory)),
        values['memory-file'],
        values['memory-dict'],
        values['memory-lock'] satisfies MemoryLock[],
        {
          sourceEncoding: values['source-encoding'],
          deferUnassignedReads: !values['reject-unassigned-reads'],
          builtinIncludes: !values['no-builtin-includes'],
          emulation: values.emulation,
          unitOptions: {
            ...(values['tafj-syntax'] ? { tafjSyntax: true } : {}),
            ...(values['tafc-strict'] ? { tafcStrict: true } : {}),
          },
        },
      );
    } catch (error) {
      system.onProgram?.({ error });
      throw error;
    }
    system.onProgram?.({ source: result, libraries });
    if (values.exe || values.run) {
      const directory = o === null ? system.makeTempDir({ prefix: 'jbcc-' }) : null;
      try {
        const binary = o ?? joinPath(directory!, 'program');
        buildExecutable(result, binary, libraries, { verbose: values.verbose }, system);
        if (values.run) {
          const completed = runDriverCommand(
            [system.absolute(binary), ...programArguments],
            { verbose: values.verbose },
            system,
          );
          const status = completed.returncode;
          return status >= 0 ? status : 128 - status;
        }
      } finally {
        if (directory !== null) system.removeDir(directory);
      }
      return 0;
    }
    system.writeFileAtomic(o!, result);
  } catch (error) {
    if (isReportedError(error)) {
      printStderr((error as Error).message);
      return 1;
    }
    throw error;
  }
  return 0;
}
