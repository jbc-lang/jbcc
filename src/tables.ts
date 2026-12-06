// compiler.py lines 1-938: the constants, sets, dicts and compiled regular
// expressions the compiler shares, and fold_constants. NumericConstant
// (lines 868-877) lives in src/core.ts.
//
// Python sets are ReadonlySet<string> and dicts ReadonlyMap, in the order
// the Python source writes them. Each regular expression keeps its Python
// source in a comment above the translation (PORTING.md, "Regular
// expressions").

import { NumericConstant } from './core.ts';
import { PyError, Rational, truthy } from './py.ts';

// ------------------------------------------------- Python re, as needed

// Not in py.ts: a small rendering of re.Pattern.match/fullmatch and the
// match object, so that the callers read like the Python. Indices are
// UTF-16 units, as everywhere in the port (PORTING.md, "Strings").

/** A match object: group(), start(), end() and lastgroup as in Python. */
export class PyMatch {
  constructor(private readonly m: RegExpExecArray) {}

  /** m.group(n) or m[n]: null for a group that did not take part. */
  group(n: number | string = 0): string | null {
    const value = typeof n === 'number' ? this.m[n] : this.m.groups?.[n];
    return value ?? null;
  }

  private span(n: number | string): [number, number] | undefined {
    const indices = this.m.indices!;
    return typeof n === 'number' ? indices[n] : indices.groups?.[n];
  }

  /** m.start(n): -1 for a group that did not take part. */
  start(n: number | string = 0): number {
    return this.span(n)?.[0] ?? -1;
  }

  /** m.end(n): -1 for a group that did not take part. */
  end(n: number | string = 0): number {
    return this.span(n)?.[1] ?? -1;
  }

  /** m.lastgroup: the name of the group that closed last. Exact for
   * patterns whose named groups do not nest and whose unnamed groups are
   * non-capturing (TOKEN, the only pattern whose lastgroup is read). */
  get lastgroup(): string | null {
    const groups = this.m.indices?.groups;
    if (!groups) return null;
    let best: string | null = null;
    let bestStart = 0;
    let bestEnd = -1;
    for (const [name, span] of Object.entries(groups)) {
      if (!span) continue;
      if (span[1] > bestEnd || (span[1] === bestEnd && span[0] < bestStart)) {
        best = name;
        bestStart = span[0];
        bestEnd = span[1];
      }
    }
    return best;
  }
}

/** re.compile(pattern): match(s, pos) anchors at pos with a sticky regex,
 * fullmatch(s, pos) also at the end of s. `source` is the JavaScript
 * translation of the Python pattern. It is a RegExp itself (with the given
 * flags only, not sticky), so code that reads .source and .flags to build
 * its own sticky regex works as well. */
export class PyPattern extends RegExp {
  private readonly matcher: RegExp;
  private readonly fullmatcher: RegExp;

  constructor(source: string, flags: string = '') {
    super(source, flags);
    this.matcher = new RegExp(source, flags + 'dy');
    this.fullmatcher = new RegExp(`(?:${source})$`, flags + 'dy');
  }

  private run(regex: RegExp, s: string, pos: number): PyMatch | null {
    regex.lastIndex = Math.min(Math.max(pos, 0), s.length);
    const m = regex.exec(s);
    return m ? new PyMatch(m) : null;
  }

  /** pattern.match(s, pos) */
  match(s: string, pos = 0): PyMatch | null {
    return this.run(this.matcher, s, pos);
  }

  /** pattern.fullmatch(s, pos) */
  fullmatch(s: string, pos = 0): PyMatch | null {
    return this.run(this.fullmatcher, s, pos);
  }
}

/** Python's \s for str patterns (Unicode, without re.ASCII), as the inside
 * of a character class: the characters for which str.isspace() is true.
 * JavaScript's \s differs (it has U+FEFF and lacks U+001C-U+001F and
 * U+0085). */
export const PY_SPACE_CLASS =
  '\\t\\n\\x0b\\x0c\\r\\x1c-\\x1f \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000';

/** Python's Unicode \w (str.isalnum() or '_') as the inside of a
 * character class; needs the u flag. */
export const PY_WORD_CLASS = '\\p{L}\\p{N}_';

// compiler.py:18
export const SOURCE_ENCODINGS: ReadonlyMap<string, string> = new Map<string, string>([
  ['utf-8', 'utf-8'],
  ['bytes', 'latin-1'],
]);

// compiler.py:19
// BARE_ROUTINE_NAME = re.compile(r"[ \t]*([^ \t(;]+)")
export const BARE_ROUTINE_NAME = new PyPattern(String.raw`[ \t]*([^ \t(;]+)`);

// compiler.py:20
// QUOTED_ROUTINE_NAME = re.compile(r"""[ \t]*("[^"]*"|'[^']*'|\\[^\\]*\\)""")
export const QUOTED_ROUTINE_NAME = new PyPattern(String.raw`[ \t]*("[^"]*"|'[^']*'|\\[^\\]*\\)`);

// compiler.py:23
// NAME_PATTERN = r"[A-Za-z][A-Za-z0-9._$%]*"
export const NAME_PATTERN = String.raw`[A-Za-z][A-Za-z0-9._$%]*`;

// compiler.py:24
// TOKEN = re.compile(
//     rf"""(?P<space>[ \t]+)|(?P<name>{NAME_PATTERN})|(?P<number>[0-9]+(?:\.[0-9]*)?|\.[0-9]+)|(?P<string>"[^"]*"|'[^']*'|\\[^\\]*\\)|(?P<compound_assign>[:+*/-][ \t]*=)|(?P<symbol>=<|=>|#[<>]|(?<=[ \t])><|\*\*|\+\+|--|.)"""
// )
// Python's final `.` is [^\n]; the u flag makes it take one code point, as
// Python does, not half of a surrogate pair.
export const TOKEN = new PyPattern(
  String.raw`(?<space>[ \t]+)|(?<name>${NAME_PATTERN})|(?<number>[0-9]+(?:\.[0-9]*)?|\.[0-9]+)|(?<string>"[^"]*"|'[^']*'|\\[^\\]*\\)|(?<compound_assign>[:+*/-][ \t]*=)|(?<symbol>=<|=>|#[<>]|(?<=[ \t])><|\*\*|\+\+|--|[^\n])`,
  'u',
);

// compiler.py:27
// SOURCE_CONTINUATION = re.compile(r"(?:\\|\.\.\.)[ \t]*(?:;.*)?$")
// Python's `$` may match before a final newline: (?=\n?$).
export const SOURCE_CONTINUATION = new PyPattern(String.raw`(?:\\|\.\.\.)[ \t]*(?:;[^\n]*)?(?=\n?$)`);

// PROGRAM names follow the reference call-name delimiters. Reserve assignment
// operators and postfix indexing for uses of PROGRAM as a variable.
// compiler.py:30
// PROGRAM_NAME = re.compile(
//     r"""[ \t]+(?![=(<\[]|[:+*/-][ \t]*=|\+\+|--)("[^"]*"|'[^']*'|\\[^\\]*\\|[^\s(;'"\\]+)"""
// )
// Python's Unicode \s is PY_SPACE_CLASS.
export const PROGRAM_NAME = new PyPattern(
  String.raw`[ \t]+(?![=(<\[]|[:+*/-][ \t]*=|\+\+|--)("[^"]*"|'[^']*'|\\[^\\]*\\|[^${PY_SPACE_CLASS}(;'"\\]+)`,
);

// compiler.py:33
export const ASSIGNMENTS: ReadonlySet<string> = new Set([
  '=',
  '+=',
  '-=',
  '*=',
  '/=',
  ':=',
]);

// compiler.py:34
export const STEP_OPERATORS: ReadonlySet<string> = new Set([
  '++',
  '--',
]);

// compiler.py:35
// ASSIGNMENT_PREFIXES = ASSIGNMENTS | STEP_OPERATORS | {'[', '<'}
export const ASSIGNMENT_PREFIXES: ReadonlySet<string> = new Set([...ASSIGNMENTS, ...STEP_OPERATORS, '[', '<']);

// compiler.py:36
export const EQUATE_OPERATORS: ReadonlySet<string> = new Set([
  'TO',
  'LIT',
  'LITERALLY',
]);

// compiler.py:37
export const C_FUNCTION_TYPES: ReadonlySet<string> = new Set([
  'INT',
  'FLOAT',
  'VAR',
  'STRING',
]);

// compiler.py:38
export const XML_TRANSFORMS: ReadonlySet<string> = new Set([
  'DYNTOXML',
  'DYNTOXMLEXT',
  'XMLTODYN',
  'XMLTOXML',
]);

// JBC.h's in-memory cache. The runtime implements these DEFC functions, so
// a declaration with this VAR signature lowers to jbcc's cache.
// compiler.py:41
export const RUNTIME_C_FUNCTIONS: ReadonlyMap<string, readonly string[]> = new Map<string, readonly string[]>([
  ['CachePut', ['VAR', 'VAR', 'VAR']],
  ['CacheGet', ['VAR', 'VAR']],
  ['CacheDelete', ['VAR', 'VAR']],
  ['CacheExists', ['VAR', 'VAR']],
  ['CacheClear', ['VAR']],
  ['CacheClearAll', []],
  ['CacheKeyList', ['VAR', 'VAR']],
  ['CacheBucketList', ['VAR']],
  ['CacheStats', ['VAR', 'VAR']],
  ['CacheClearStats', ['VAR']],
  ['CacheSetOption', ['VAR', 'VAR', 'VAR']],
  ['CacheGetOption', ['VAR', 'VAR']],
]);

// compiler.py:55
// EXPRESSION_WRITES = {'GETENV', 'GETCWD', 'IOCTL', 'REMOVE'} | XML_TRANSFORMS
export const EXPRESSION_WRITES: ReadonlySet<string> = new Set([
  'GETENV',
  'GETCWD',
  'IOCTL',
  'REMOVE',
  ...XML_TRANSFORMS,
]);

// compiler.py:56
export const COMPARISONS: ReadonlyMap<string, string> = new Map<string, string>([
  ['=', '=='],
  ['EQ', '=='],
  ['#', '!='],
  ['<>', '!='],
  ['><', '!='],
  ['NE', '!='],
  ['LT', '<'],
  ['<', '<'],
  ['LE', '<='],
  ['<=', '<='],
  ['=<', '<='],
  ['GT', '>'],
  ['#>', '<='],
  ['>', '>'],
  ['>=', '>='],
  ['=>', '>='],
  ['GE', '>='],
  ['#<', '>='],
]);

// compiler.py:76
// PRECEDENCE = {
//     op: 2 if cmp in ("==", "!=") else 3 for op, cmp in COMPARISONS.items()
// }
export const PRECEDENCE: ReadonlyMap<string, number> = new Map<string, number>(
  [...COMPARISONS].map(([op, cmp]): [string, number] => [op, cmp === '==' || cmp === '!=' ? 2 : 3]),
);

// compiler.py:79
export const LOGICAL: ReadonlySet<string> = new Set([
  'AND',
  '&',
  'OR',
  '!',
]);

// compiler.py:80
export const CONCATENATION: ReadonlySet<string> = new Set([
  ':',
  'CAT',
]);

// compiler.py:81
// PRECEDENCE.update(dict.fromkeys(LOGICAL, 1))
// (Python inserts these keys in set order; no caller iterates PRECEDENCE.)
for (const key of LOGICAL) (PRECEDENCE as Map<string, number>).set(key, 1);

// compiler.py:82
// PRECEDENCE.update(dict.fromkeys(CONCATENATION, 5))
for (const key of CONCATENATION) (PRECEDENCE as Map<string, number>).set(key, 5);

// compiler.py:83
// PRECEDENCE.update(
//     {"MATCH": 4, "MATCHES": 4, "+": 7, "-": 7, "*": 8, "/": 8, "^": 9, "**": 9}
// )
for (const [key, value] of [
  ['MATCH', 4],
  ['MATCHES', 4],
  ['+', 7],
  ['-', 7],
  ['*', 8],
  ['/', 8],
  ['^', 9],
  ['**', 9],
] as const) {
  (PRECEDENCE as Map<string, number>).set(key, value);
}

// compiler.py:86
export const FORMAT_PRECEDENCE = 6;

// compiler.py:87
export const REUSE_OPERATORS: ReadonlyMap<string, readonly [string, string]> = new Map<string, readonly [string, string]>([
  ['+', ['addition', "jbc_reuse_operator('+', "]],
  ['-', ['subtraction', "jbc_reuse_operator('-', "]],
  ['*', ['multiplication', "jbc_reuse_operator('*', "]],
  ['/', ['division', "jbc_reuse_operator('/', "]],
]);

// The jBASE emulations jbcc translates for, as JBCEMULATE names them. T24
// runs under prime, the default. jbcc fixes the emulation when it
// translates; TAFC reads some of its switches at compile time and some at
// run time (TAFC-CROSSCHECK.md, "Emulation").
// compiler.py:99
export const EMULATIONS = ['prime', 'jbase'] as const;

// A unit without a PRECISION statement computes at 4 decimal places.
// compiler.py:102
export const DEFAULT_PRECISION = 4;

// compiler.py:105
export const BUILTINS: ReadonlyMap<string, readonly number[]> = new Map<string, readonly number[]>([
  ['ENCRYPT', [3]],
  ['DECRYPT', [3]],
  ['BITOR', [2]],
  ['BITAND', [2]],
  ['BITNOT', [1]],
  ['JBASECOREDUMP', [2]],
  ['VALIDATE_PRODUCT_LICENSE', [1]],
  ['DATELOCALETOGREGORIAN', [5]],
  ['DATEGREGORIANTOLOCALE', [5]],
  ['CHECKSUM', [1]],
  ['CALLONEXIT', [1]],
  ['PUTENV', [1]],
  ['CHDIR', [1]],
  ['LN', [1]],
  ['EXP', [1]],
  ['SQRT', [1]],
  ['PWR', [2]],
  ['RND', [1]],
  ['BITXOR', [2]],
  ['DTX', [1]],
  ['XTD', [1]],
  ['DROUND', [1, 2]],
  ['ADDS', [2]],
  ['SUBS', [2]],
  ['MULS', [2]],
  ['SMUL', [2, 3]],
  ['SDIV', [2, 3]],
  ['DIVS', [2]],
  ['COMPARE', [2, 3]],
  ['CATS', [2]],
  ['NES', [2]],
  ['EQS', [2]],
  ['LES', [2]],
  ['LTS', [2]],
  ['GES', [2]],
  ['GTS', [2]],
  ['SORT', [1]],
  ['MATCHFIELD', [3]],
  ['RECORDLOCKED', [2]],
  ['FILEINFO', [2]],
  ['ALPHA', [1]],
  ['ISALPHA', [1]],
  ['ISDIGIT', [1]],
  ['ISALNUM', [1]],
  ['ISUPPER', [1]],
  ['ISLOWER', [1]],
  ['ISSPACE', [1]],
  ['ASCII', [1]],
  ['EBCDIC', [1]],
  ['UTF8', [1]],
  ['LATIN1', [1]],
  ['NUM', [1]],
  ['NUMS', [1]],
  ['NOTS', [1]],
  ['LENS', [1]],
  ['FSUB', [2]],
  ['CHANGE', [3, 4, 5]],
  ['EREPLACE', [3, 4, 5]],
  ['SWAP', [3, 4, 5]],
  ['DELETE', [2, 3, 4]],
  ['EXTRACT', [2, 3, 4]],
  ['TIMEDATE', [0]],
  ['TIMESTAMP', [0]],
  ['MAKETIMESTAMP', [3]],
  ['LOCALDATE', [2]],
  ['LOCALTIME', [2]],
  ['TIMEDIFF', [3]],
  ['UNIQUEKEY', [0]],
  ['TIME', [0]],
  ['DATE', [0]],
  ['ITYPE', [1]],
  ['ICONV', [2]],
  ['ICONVS', [2]],
  ['OCONV', [2]],
  ['OCONVS', [2]],
  ['TRIM', [1, 2, 3]],
  ['TRIMS', [1]],
  ['TRIMBS', [1]],
  ['TRIMFS', [1]],
  ['TRIMF', [1]],
  ['TRIMB', [1]],
  ['ABS', [1]],
  ['ABSS', [1]],
  ['NEG', [1]],
  ['NEGS', [1]],
  ['DIV', [2]],
  ['MOD', [2]],
  ['REM', [2]],
  ['SUM', [1]],
  ['SUMMATION', [1]],
  ['MAXIMUM', [1]],
  ['MINIMUM', [1]],
  ['SPACE', [1]],
  ['SPACES', [1]],
  ['STR', [2]],
  ['COS', [1]],
  ['SIN', [1]],
  ['INT', [1]],
  ['SYSTEM', [1]],
  ['SENTENCE', [0, 1]],
  ['KEYIN', [0]],
  ['IN', [0]],
  ['STATUS', [0]],
  ['CHAR', [1]],
  ['TRANS', [4]],
  ['XLATE', [4]],
  ['SEQ', [1]],
  ['LEN', [1]],
  ['BYTELEN', [1]],
  ['LENDP', [1]],
  ['LEFT', [2]],
  ['FOLD', [2]],
  ['RIGHT', [2]],
  ['SUBSTRINGS', [3]],
  ['SPLICE', [3]],
  ['INDEX', [3]],
  ['FMT', [2]],
  ['FMTS', [2]],
  ['CONVERT', [3]],
  ['QUOTE', [1]],
  ['DQUOTE', [1]],
  ['SQUOTE', [1]],
  ['UPCASE', [1]],
  ['DOWNCASE', [1]],
  ['LOWCASE', [1]],
  ['RAISE', [1]],
  ['LOWER', [1]],
  ['FIELD', [3, 4]],
  ['FIELDS', [3, 4]],
  ['GROUP', [3, 4]],
  ['COL1', [0]],
  ['COL2', [0]],
  ['COUNT', [2]],
  ['COUNTS', [2]],
  ['DCOUNT', [2]],
  ['NOT', [1]],
  ['TAN', [1]],
  ['ASIN', [1]],
  ['ACOS', [1]],
  ['ATAN', [1]],
  ['FADD', [2]],
  ['FMUL', [2]],
  ['FDIV', [2]],
  ['FCMP', [2]],
  ['SADD', [2, 3]],
  ['SSUB', [2, 3]],
  ['SCMP', [2]],
  ['BITSET', [1]],
  ['BITRESET', [1]],
  ['BITCHANGE', [1]],
  ['BITCHECK', [1]],
  ['BITLOAD', [0, 1]],
  ['ISCNTRL', [1]],
  ['ISGRAPH', [1]],
  ['ISPRINT', [1]],
  ['ISPUNCT', [1]],
  ['ISXDIGIT', [1]],
  ['ANDS', [2]],
  ['ORS', [2]],
  ['MODS', [2]],
  ['IFS', [3]],
  ['SEQS', [1]],
  ['CHARS', [1]],
  ['STRS', [2]],
  ['LENSDP', [1]],
  ['SOUNDEX', [1]],
  ['REGEXP', [2]],
  ['CHANGETIMESTAMP', [2]],
  ['DELENV', [1]],
  ['DIR', [1]],
  ['GETUSERNAME', [1]],
  ['GETUSERGROUP', [1]],
]);

// compiler.py:281
export const REUSE_POSITIONS: ReadonlyMap<string, readonly [number, number]> = new Map<string, readonly [number, number]>([
  ['ADDS', [0, 1]],
  ['SUBS', [0, 1]],
  ['MULS', [0, 1]],
  ['DIVS', [0, 1]],
  ['CATS', [0, 1]],
  ['SPLICE', [0, 2]],
  ['EQS', [0, 1]],
  ['NES', [0, 1]],
  ['LES', [0, 1]],
  ['LTS', [0, 1]],
  ['GES', [0, 1]],
  ['GTS', [0, 1]],
]);

// compiler.py:297
export const RECORD_VARIABLES: ReadonlyMap<string, string> = new Map<string, string>([
  ['ID', 'jbc_record_id'],
  ['RECORD', 'jbc_record'],
  ['FILENAME', 'jbc_filename'],
]);

// Session values that a program can read and assign, shared across routines.
// T24 R19 sets @COMPANYNO from the company record; neither the guide nor the
// 2011 reference defines it, so jbcc starts it empty (provisional).
// @USER.RETURN.CODE (0 at start) and @APPLICATION.ID are values TAFC
// PB201214 keeps for the program (tests/tafc/at-rare-names.b).
// compiler.py:309
export const SESSION_VARIABLES: ReadonlyMap<string, string> = new Map<string, string>([
  ['COMPANYNO', 'jbc_company_no'],
  ['USER.RETURN.CODE', 'jbc_user_return_code'],
  ['APPLICATION.ID', 'jbc_application_id'],
]);

// @ names jbcc takes from the guide or from TAFJ that TAFC PB201214's jbccom
// does not know ("Unknown @ system constant"); R19 and unit tests keep them.
// compiler.py:317
export const TAFJ_SYSTEM_NAMES: ReadonlySet<string> = new Set([
  'COMPANYNO',
  'SYS_BELL',
  'USER_NO',
]);

// compiler.py:320
export const SYSTEM_CONSTANTS: ReadonlyMap<string, string> = new Map<string, string>([
  ['TRUE', '"1"'],
  ['FALSE', '"0"'],
  ['IM', '"\\377"'],
  ['RM', '"\\377"'],
  ['AM', '"\\376"'],
  ['FM', '"\\376"'],
  ['VM', '"\\375"'],
  ['SM', '"\\374"'],
  ['SVM', '"\\374"'],
  ['TM', '"\\373"'],
  ['SYS.BELL', '"\\007"'],
  ['TAB', '"\\011"'],
  ['LF', '"\\012"'],
  ['FF', '"\\014"'],
  ['CR', '"\\015"'],
  ['ESC', '"\\033"'],
  ['SYS_BELL', '"\\007"'],
  // As TAFC PB201214 gives them in a main program (tests/tafc/
  // at-variables.b): end of file is CHAR(4); jbcc runs no EXECUTE level,
  // call stack, locale or code page, and keeps DATA in its own queue.
  ['EOF', '"\\004"'],
  ['LEVEL', '"0"'],
  ['CODEPAGE', '""'],
  ['LOCALE', '""'],
  ['USER.THREAD', '""'],
  ['CALLSTACK', '""'],
]);

// SELECTV and SSELECTV name the variable form and SELECTN and SSELECTN the
// numbered-list form of SELECT and SSELECT; jbcc's SELECT takes both kinds
// of list, so they select the same way (guide, SSELECT).
// compiler.py:353
export const SELECT_WORDS: ReadonlySet<string> = new Set([
  'SELECT',
  'SSELECT',
  'SELECTV',
  'SSELECTV',
  'SELECTN',
  'SSELECTN',
]);

// compiler.py:362
export const LOOP_BOUNDARIES: ReadonlySet<string> = new Set([
  'WHILE',
  'UNTIL',
  'REPEAT',
  'NEXT',
]);

// The words jbccom never takes as a name. Its lexer (jbc_lexer.l, key_lookup)
// returns a keyword token for every word in its reserved-word table, whatever
// follows it, so `DATE = 5` or `KEY<1> = 2` is a syntax error in TAFC
// PB201214 (tests/tafc/reserved-names.b). The table is jbc-language's
// spec/keywords.tsv, which maps jbccom's 453 reserved words; EQU and EQUATE
// are jpp's.
// Functions jbcc takes from later releases that PB201214 does not have.
// compiler.py:370
export const TAFC_MISSING_FUNCTIONS: ReadonlySet<string> = new Set([
  'DATEGREGORIANTOLOCALE',
  'DATELOCALETOGREGORIAN',
  'DYNTOXMLEXT',
]);

// With a file and a key, TAFC PB201214 takes only a variable or a matrix
// element as the file of these; READV, WRITEV and DELETE take a literal too.
// compiler.py:375
export const TAFC_FILE_VARIABLE_STATEMENTS: ReadonlySet<string> = new Set([
  'READ',
  'READU',
  'WRITE',
  'WRITEU',
  'MATREAD',
  'MATREADU',
  'MATWRITE',
  'MATWRITEU',
]);

// compiler.py:379
export const RESERVED_WORDS: ReadonlySet<string> = new Set([
  'ABORT',
  'ABS',
  'ABSS',
  'ACOS',
  'ADDS',
  'ALL',
  'ALPHA',
  'AND',
  'ANDS',
  'APPEND',
  'APPENDING',
  'ARG.',
  'ASCII',
  'ASIN',
  'ASSIGN',
  'ASSIGNED',
  'AT',
  'ATAN',
  'ATKEY',
  'BEFORE',
  'BEGIN',
  'BITAND',
  'BITCHANGE',
  'BITCHECK',
  'BITLOAD',
  'BITNOT',
  'BITOR',
  'BITRESET',
  'BITSET',
  'BITXOR',
  'BLOB',
  'BREAK',
  'BY',
  'BYTELEN',
  'CALL',
  'CALLC',
  'CALLJ',
  'CALLONEXIT',
  'CALLdotNET',
  'CAPTURING',
  'CASE',
  'CAT',
  'CATS',
  'CHAIN',
  'CHANGE',
  'CHANGETIMESTAMP',
  'CHAR',
  'CHARS',
  'CHDIR',
  'CHECKSUM',
  'CLEAR',
  'CLEARCOMMON',
  'CLEARDATA',
  'CLEARFILE',
  'CLEARINPUT',
  'CLEARSELECT',
  'CLOSE',
  'CLOSESEQ',
  'COL1',
  'COL2',
  'COLLECTDATA',
  'COM',
  'COMMON',
  'COMPARE',
  'CONSUME_METRICS_LICENSE',
  'CONTINUE',
  'CONTROLCHAR',
  'CONVERT',
  'COS',
  'COUNT',
  'COUNTS',
  'CRC',
  'CREATE',
  'CRT',
  'DATA',
  'DATE',
  'DCOUNT',
  'DEBUG',
  'DECLARE',
  'DECRYPT',
  'DEFB',
  'DEFC',
  'DEFCE',
  'DEFCPP',
  'DEFFUN',
  'DEL',
  'DELENV',
  'DELETE',
  'DELETELIST',
  'DELETESEQ',
  'DELETEU',
  'DIM',
  'DIMENSION',
  'DIR',
  'DISPLAY',
  'DIV',
  'DIVS',
  'DO',
  'DOWNCASE',
  'DQUOTE',
  'DROUND',
  'DTX',
  'DYNTOXML',
  'EBCDIC',
  'ECHO',
  'ELSE',
  'ENCRYPT',
  'END',
  'ENTER',
  'EQ',
  'EQS',
  'EQU',
  'EQUATE',
  'EREPLACE',
  'ERROR',
  'ERRTEXT',
  'EXEC',
  'EXECUTE',
  'EXISTING',
  'EXIT',
  'EXP',
  'EXTRACT',
  'FADD',
  'FCMP',
  'FDIV',
  'FFIX',
  'FFLT',
  'FIELD',
  'FIELDS',
  'FILEINFO',
  'FILELOCK',
  'FILEUNLOCK',
  'FIND',
  'FINDSTR',
  'FLOAT',
  'FLUSH',
  'FMT',
  'FMTS',
  'FMUL',
  'FOLD',
  'FOOTING',
  'FOR',
  'FORMLIST',
  'FROM',
  'FSUB',
  'FUNCTION',
  'GARBAGECOLLECT',
  'GE',
  'GES',
  'GET',
  'GETCWD',
  'GETENV',
  'GETLIST',
  'GETUSERGROUP',
  'GETUSERNAME',
  'GETX',
  'GO',
  'GOSUB',
  'GOTO',
  'GROUP',
  'GROUPSTORE',
  'GT',
  'GTS',
  'HEADING',
  'HEADINGE',
  'HEADINGN',
  'HUSH',
  'ICONV',
  'ICONVS',
  'IF',
  'IFS',
  'IN',
  'INDEX',
  'INDICES',
  'INMAT',
  'INPUT',
  'INPUTCLEAR',
  'INPUTERR',
  'INPUTNULL',
  'INPUTTRAP',
  'INS',
  'INSERT',
  'INT',
  'IOCTL',
  'ISALNUM',
  'ISALPHA',
  'ISCNTRL',
  'ISDIGIT',
  'ISGRAPH',
  'ISLOWER',
  'ISPRINT',
  'ISPUNCT',
  'ISSPACE',
  'ISUPPER',
  'ISXDIGIT',
  'ITYPE',
  'JBASECOREDUMP',
  'JQLCOMPILE',
  'JQLEXECUTE',
  'JQLFETCH',
  'JQLGETPROPERTY',
  'JQLPUTPROPERTY',
  'KEY',
  'KEYIN',
  'LATIN1',
  'LE',
  'LEFT',
  'LEN',
  'LENDP',
  'LENS',
  'LENSDP',
  'LES',
  'LN',
  'LOCALDATE',
  'LOCALTIME',
  'LOCATE',
  'LOCK',
  'LOCKED',
  'LOOP',
  'LOWCASE',
  'LOWER',
  'LT',
  'LTS',
  'MAKETIMESTAMP',
  'MAT',
  'MATBUILD',
  'MATCH',
  'MATCHES',
  'MATCHFIELD',
  'MATPARSE',
  'MATREAD',
  'MATREADL',
  'MATREADU',
  'MATVAR',
  'MATWRITE',
  'MATWRITEU',
  'MAXIMUM',
  'MDPERFORM',
  'MINIMUM',
  'MOD',
  'MODS',
  'MSG.',
  'MSLEEP',
  'MTU',
  'MULS',
  'NE',
  'NEG',
  'NEGS',
  'NES',
  'NEXT',
  'NOBUF',
  'NOT',
  'NOTS',
  'NULL',
  'NUM',
  'NUMS',
  'OBJEXCALLBACK',
  'OCONV',
  'OCONVS',
  'OFF',
  'ON',
  'OPEN',
  'OPENDEV',
  'OPENINDEX',
  'OPENPATH',
  'OPENSEQ',
  'OPENSER',
  'OR',
  'ORS',
  'OSBREAD',
  'OSBWRITE',
  'OSCLOSE',
  'OSDELETE',
  'OSOPEN',
  'OSREAD',
  'OSWRITE',
  'OUT',
  'PAGE',
  'PASSDATA',
  'PASSLIST',
  'PAUSE',
  'PCPERFORM',
  'PERFORM',
  'PERROR',
  'PRECISION',
  'PRINT',
  'PRINTER',
  'PRINTERR',
  'PROCREAD',
  'PROCWRITE',
  'PROGRAM',
  'PROMPT',
  'PUTENV',
  'PWR',
  'QUOTE',
  'RAISE',
  'RANDOMIZE',
  'READ',
  'READBLK',
  'READL',
  'READLIST',
  'READNEXT',
  'READONLY',
  'READPREV',
  'READSELECT',
  'READSEQ',
  'READT',
  'READTX',
  'READU',
  'READV',
  'READVL',
  'READVU',
  'READX',
  'READXL',
  'READXML',
  'READXMLU',
  'READXU',
  'RECORDLOCKED',
  'RECORDLOCKL',
  'RECORDLOCKU',
  'REGEXP',
  'RELEASE',
  'REM',
  'REMOVE',
  'REPEAT',
  'REPLACE',
  'RESET',
  'RETURN',
  'RETURNING',
  'REUSE',
  'REWIND',
  'RIGHT',
  'RND',
  'RQM',
  'RTNDATA',
  'RTNLIST',
  'SADD',
  'SCMP',
  'SDIV',
  'SECTION',
  'SEEK',
  'SELECT',
  'SELECTE',
  'SELECTINDEX',
  'SELECTINFO',
  'SELECTN',
  'SELECTV',
  'SEND',
  'SENDX',
  'SENTENCE',
  'SEQ',
  'SEQS',
  'SETTING',
  'SIN',
  'SLEEP',
  'SMALLINT',
  'SMUL',
  'SORT',
  'SOUNDEX',
  'SPACE',
  'SPACES',
  'SPLICE',
  'SPOOLER',
  'SQL',
  'SQRT',
  'SQUOTE',
  'SSELECT',
  'SSELECTN',
  'SSELECTV',
  'SSUB',
  'STATUS',
  'STEP',
  'STOP',
  'STR',
  'STRING',
  'STRS',
  'SUB',
  'SUBR',
  'SUBROUTINE',
  'SUBS',
  'SUBSTRINGS',
  'SUM',
  'SUMMATION',
  'SWAP',
  'SYNC',
  'SYSTEM',
  'TA',
  'TABLE',
  'TAN',
  'THEN',
  'TIME',
  'TIMEDATE',
  'TIMEDIFF',
  'TIMEOUT',
  'TIMESTAMP',
  'TO',
  'TRANS',
  'TRANSABORT',
  'TRANSEND',
  'TRANSQUERY',
  'TRANSSYNC',
  'TRANSTART',
  'TRIM',
  'TRIMB',
  'TRIMBS',
  'TRIMF',
  'TRIMFS',
  'TRIMS',
  'TTYCTL',
  'TTYGET',
  'TTYSET',
  'UDTEXECUTE',
  'UNASSIGNED',
  'UNFILTERED',
  'UNIQUEKEY',
  'UNIT',
  'UNLOCK',
  'UNTIL',
  'UPCASE',
  'USING',
  'UTF8',
  'VALIDATE_METRICS_LICENSE',
  'VALIDATE_PRODUCT_LICENSE',
  'VAR',
  'VARCHAR',
  'WAITING',
  'WAKE',
  'WEOF',
  'WEOFSEQ',
  'WHILE',
  'WITH',
  'WRITE',
  'WRITEBLK',
  'WRITELIST',
  'WRITEP',
  'WRITEPU',
  'WRITESEQ',
  'WRITESEQF',
  'WRITET',
  'WRITETX',
  'WRITEU',
  'WRITEV',
  'WRITEVU',
  'WRITEX',
  'WRITEXML',
  'WRITEXMLU',
  'WRITEXU',
  'XLATE',
  'XML.ADD.NODE',
  'XML.ADD.TEXT',
  'XML.GET.TAG.VALUE',
  'XML.VALIDATE',
  'XMLTODYN',
  'XMLTOXML',
  'XTD',
]);

// Reads of a record file: given a variable that holds no file and no ON
// ERROR, TAFC PB201214 stops with NOT_FILE_VAR.
// compiler.py:842
export const RECORD_READS: ReadonlySet<string> = new Set([
  'READ',
  'READU',
  'READL',
  'READV',
  'READVU',
  'READVL',
  'MATREAD',
  'MATREADU',
]);

// Sequential statements whose NOT_FILE_VAR message has no Var line.
// compiler.py:853
export const SEQUENTIAL_CHECKED: ReadonlySet<string> = new Set([
  'READSEQ',
  'READBLK',
  'WRITESEQ',
  'WRITESEQF',
  'WRITEBLK',
  'WEOFSEQ',
  'FLUSH',
  'NOBUF',
  'SEEK',
  'CLOSESEQ',
  'OSCLOSE',
]);

// class NumericConstant(str) (compiler.py:868-877) is in src/core.ts.

// compiler.py:880
/** The value of left op right when both are NumericConstant, or None. */
export function fold_constants(op: string, left: unknown, right: unknown): Rational | null {
  if (!(left instanceof NumericConstant && right instanceof NumericConstant)) {
    return null;
  }
  const [a, b] = [left.value, right.value];
  try {
    if (op === '+') {
      return a.add(b);
    }
    if (op === '-') {
      return a.sub(b);
    }
    if (op === '*') {
      return a.mul(b);
    }
    if (op === '/') {
      return a.div(b);
    }
    if (
      (op === '^' || op === '**') &&
      b.denominator === 1n &&
      b.abs().compare(Rational.of(64)) <= 0 &&
      (truthy(a) || b.compare(Rational.of(0)) >= 0)
    ) {
      return a.pow(b.toBigInt());
    }
  } catch (e) {
    if (e instanceof PyError && e.pyType === 'ZeroDivisionError') {
      return null;
    }
    throw e;
  }
  return null;
}

// compiler.py:908
export const OUTPUT_END: ReadonlySet<string> = new Set([
  ';',
  '\n',
  'ELSE',
  'WHILE',
  'UNTIL',
  'REPEAT',
  'NEXT',
]);

// compiler.py:909
export const FORMAT_BOUNDARIES: ReadonlySet<string> = new Set([
  ...OUTPUT_END,
  'APPEND',
  'BEFORE',
  'BY',
  'CAPTURING',
  'CASE',
  'DO',
  'END',
  'ERROR',
  'FOR',
  'FROM',
  'GO',
  'GOSUB',
  'GOTO',
  'IN',
  'LOCKED',
  'ON',
  'READONLY',
  'RETURNING',
  'SETTING',
  'STEP',
  'THEN',
  'TO',
  'USING',
  'WAIT',
  'WITH',
  'WRITEONLY',
]);
