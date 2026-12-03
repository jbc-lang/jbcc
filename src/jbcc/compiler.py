"""Translate a subset of jBC to standalone C99."""

import argparse
import math
import os
import re
import shlex
import subprocess
import sys
import tempfile
import textwrap
from collections import deque
from contextlib import nullcontext
from fractions import Fraction
from pathlib import Path
from typing import NamedTuple, Optional

SOURCE_ENCODINGS = {'utf-8': 'utf-8', 'bytes': 'latin-1'}
BARE_ROUTINE_NAME = re.compile(r"[ \t]*([^ \t(;]+)")
QUOTED_ROUTINE_NAME = re.compile(r"""[ \t]*("[^"]*"|'[^']*'|\\[^\\]*\\)""")


NAME_PATTERN = r"[A-Za-z][A-Za-z0-9._$%]*"
TOKEN = re.compile(
    rf"""(?P<space>[ \t]+)|(?P<name>{NAME_PATTERN})|(?P<number>[0-9]+(?:\.[0-9]*)?|\.[0-9]+)|(?P<string>"[^"]*"|'[^']*'|\\[^\\]*\\)|(?P<compound_assign>[:+*/-][ \t]*=)|(?P<symbol>=<|=>|#[<>]|(?<=[ \t])><|\*\*|\+\+|--|.)"""
)
SOURCE_CONTINUATION = re.compile(r"(?:\\|\.\.\.)[ \t]*(?:;.*)?$")
# PROGRAM names follow the reference call-name delimiters. Reserve assignment
# operators and postfix indexing for uses of PROGRAM as a variable.
PROGRAM_NAME = re.compile(
    r"""[ \t]+(?![=(<\[]|[:+*/-][ \t]*=|\+\+|--)("[^"]*"|'[^']*'|\\[^\\]*\\|[^\s(;'"\\]+)"""
)
ASSIGNMENTS = {'=', '+=', '-=', '*=', '/=', ':='}
STEP_OPERATORS = {'++', '--'}
ASSIGNMENT_PREFIXES = ASSIGNMENTS | STEP_OPERATORS | {'[', '<'}
EQUATE_OPERATORS = {'TO', 'LIT', 'LITERALLY'}
C_FUNCTION_TYPES = {'INT', 'FLOAT', 'VAR', 'STRING'}
XML_TRANSFORMS = {'DYNTOXML', 'DYNTOXMLEXT', 'XMLTODYN', 'XMLTOXML'}
# JBC.h's in-memory cache. The runtime implements these DEFC functions, so
# a declaration with this VAR signature lowers to jbcc's cache.
RUNTIME_C_FUNCTIONS = {
    'CachePut': ('VAR', 'VAR', 'VAR'),
    'CacheGet': ('VAR', 'VAR'),
    'CacheDelete': ('VAR', 'VAR'),
    'CacheExists': ('VAR', 'VAR'),
    'CacheClear': ('VAR',),
    'CacheClearAll': (),
    'CacheKeyList': ('VAR', 'VAR'),
    'CacheBucketList': ('VAR',),
    'CacheStats': ('VAR', 'VAR'),
    'CacheClearStats': ('VAR',),
    'CacheSetOption': ('VAR', 'VAR', 'VAR'),
    'CacheGetOption': ('VAR', 'VAR'),
}
EXPRESSION_WRITES = {'GETENV', 'GETCWD', 'IOCTL', 'REMOVE'} | XML_TRANSFORMS
COMPARISONS = {
    "=": "==",
    "EQ": "==",
    "#": "!=",
    "<>": "!=",
    "><": "!=",
    "NE": "!=",
    "LT": "<",
    "<": "<",
    "LE": "<=",
    "<=": "<=",
    "=<": "<=",
    "GT": ">",
    "#>": "<=",
    ">": ">",
    ">=": ">=",
    "=>": ">=",
    "GE": ">=",
    "#<": ">=",
}
PRECEDENCE = {
    op: 2 if cmp in ("==", "!=") else 3 for op, cmp in COMPARISONS.items()
}
LOGICAL = {"AND", "&", "OR", "!"}
CONCATENATION = {":", "CAT"}
PRECEDENCE.update(dict.fromkeys(LOGICAL, 1))
PRECEDENCE.update(dict.fromkeys(CONCATENATION, 5))
PRECEDENCE.update(
    {"MATCH": 4, "MATCHES": 4, "+": 7, "-": 7, "*": 8, "/": 8, "^": 9, "**": 9}
)
FORMAT_PRECEDENCE = 6  # Identifier precedence in the reference grammar.
REUSE_OPERATORS = {
    '+': ('addition', "jbc_reuse_operator('+', "),
    '-': ('subtraction', "jbc_reuse_operator('-', "),
    '*': ('multiplication', "jbc_reuse_operator('*', "),
    '/': ('division', "jbc_reuse_operator('/', "),
}


# The jBASE emulations jbcc translates for, as JBCEMULATE names them. T24
# runs under prime, the default. jbcc fixes the emulation when it
# translates; TAFC reads some of its switches at compile time and some at
# run time (TAFC-CROSSCHECK.md, "Emulation").
EMULATIONS = ('prime', 'jbase')

# A unit without a PRECISION statement computes at 4 decimal places.
DEFAULT_PRECISION = 4


BUILTINS = {
    "ENCRYPT": (3,),
    "DECRYPT": (3,),
    "BITOR": (2,),
    "BITAND": (2,),
    "BITNOT": (1,),
    "JBASECOREDUMP": (2,),
    "VALIDATE_PRODUCT_LICENSE": (1,),
    "DATELOCALETOGREGORIAN": (5,),
    "DATEGREGORIANTOLOCALE": (5,),
    "CHECKSUM": (1,),
    "CALLONEXIT": (1,),
    "PUTENV": (1,),
    "CHDIR": (1,),
    "LN": (1,),
    "EXP": (1,),
    "SQRT": (1,),
    "PWR": (2,),
    "RND": (1,),
    "BITXOR": (2,),
    "DTX": (1,),
    "XTD": (1,),
    "DROUND": (1, 2),
    "ADDS": (2,),
    "SUBS": (2,),
    "MULS": (2,),
    "SMUL": (2, 3),
    "SDIV": (2, 3),
    "DIVS": (2,),
    "COMPARE": (2, 3),
    "CATS": (2,),
    "NES": (2,),
    "EQS": (2,),
    "LES": (2,),
    "LTS": (2,),
    "GES": (2,),
    "GTS": (2,),
    "SORT": (1,),
    "MATCHFIELD": (3,),
    "RECORDLOCKED": (2,),
    "FILEINFO": (2,),
    "ALPHA": (1,),
    "ISALPHA": (1,),
    "ISDIGIT": (1,),
    "ISALNUM": (1,),
    "ISUPPER": (1,),
    "ISLOWER": (1,),
    "ISSPACE": (1,),
    "ASCII": (1,),
    "EBCDIC": (1,),
    "UTF8": (1,),
    "LATIN1": (1,),
    "NUM": (1,),
    "NUMS": (1,),
    "NOTS": (1,),
    "LENS": (1,),
    "FSUB": (2,),
    "CHANGE": (3, 4, 5),
    "EREPLACE": (3, 4, 5),
    "SWAP": (3, 4, 5),
    "DELETE": (2, 3, 4),
    "EXTRACT": (2, 3, 4),
    "TIMEDATE": (0,),
    "TIMESTAMP": (0,),
    "MAKETIMESTAMP": (3,),
    "LOCALDATE": (2,),
    "LOCALTIME": (2,),
    "TIMEDIFF": (3,),
    "UNIQUEKEY": (0,),
    "TIME": (0,),
    "DATE": (0,),
    "ITYPE": (1,),
    "ICONV": (2,),
    "ICONVS": (2,),
    "OCONV": (2,),
    "OCONVS": (2,),
    "TRIM": (1, 2, 3),
    "TRIMS": (1,),
    "TRIMBS": (1,),
    "TRIMFS": (1,),
    "TRIMF": (1,),
    "TRIMB": (1,),
    "ABS": (1,),
    "ABSS": (1,),
    "NEG": (1,),
    "NEGS": (1,),
    "DIV": (2,),
    "MOD": (2,),
    "REM": (2,),
    "SUM": (1,),
    "SUMMATION": (1,),
    "MAXIMUM": (1,),
    "MINIMUM": (1,),
    "SPACE": (1,),
    "SPACES": (1,),
    "STR": (2,),
    "COS": (1,),
    "SIN": (1,),
    "INT": (1,),
    "SYSTEM": (1,),
    "SENTENCE": (0, 1),
    "KEYIN": (0,),
    "IN": (0,),
    "STATUS": (0,),
    "CHAR": (1,),
    "TRANS": (4,),
    "XLATE": (4,),
    "SEQ": (1,),
    "LEN": (1,),
    "BYTELEN": (1,),
    "LENDP": (1,),
    "LEFT": (2,),
    "FOLD": (2,),
    "RIGHT": (2,),
    "SUBSTRINGS": (3,),
    "SPLICE": (3,),
    "INDEX": (3,),
    "FMT": (2,),
    "FMTS": (2,),
    "CONVERT": (3,),
    "QUOTE": (1,),
    "DQUOTE": (1,),
    "SQUOTE": (1,),
    "UPCASE": (1,),
    "DOWNCASE": (1,),
    "LOWCASE": (1,),
    "RAISE": (1,),
    "LOWER": (1,),
    "FIELD": (3, 4),
    "FIELDS": (3, 4),
    "GROUP": (3, 4),
    "COL1": (0,),
    "COL2": (0,),
    "COUNT": (2,),
    "COUNTS": (2,),
    "DCOUNT": (2,),
    "NOT": (1,),
    "TAN": (1,),
    "ASIN": (1,),
    "ACOS": (1,),
    "ATAN": (1,),
    "FADD": (2,),
    "FMUL": (2,),
    "FDIV": (2,),
    "FCMP": (2,),
    "SADD": (2, 3),
    "SSUB": (2, 3),
    "SCMP": (2,),
    "BITSET": (1,),
    "BITRESET": (1,),
    "BITCHANGE": (1,),
    "BITCHECK": (1,),
    "BITLOAD": (0, 1),
    "ISCNTRL": (1,),
    "ISGRAPH": (1,),
    "ISPRINT": (1,),
    "ISPUNCT": (1,),
    "ISXDIGIT": (1,),
    "ANDS": (2,),
    "ORS": (2,),
    "MODS": (2,),
    "IFS": (3,),
    "SEQS": (1,),
    "CHARS": (1,),
    "STRS": (2,),
    "LENSDP": (1,),
    "SOUNDEX": (1,),
    "REGEXP": (2,),
    "CHANGETIMESTAMP": (2,),
    "DELENV": (1,),
    "DIR": (1,),
    "GETUSERNAME": (1,),
    "GETUSERGROUP": (1,),
}


REUSE_POSITIONS = {
    "ADDS": (0, 1),
    "SUBS": (0, 1),
    "MULS": (0, 1),
    "DIVS": (0, 1),
    "CATS": (0, 1),
    "SPLICE": (0, 2),
    "EQS": (0, 1),
    "NES": (0, 1),
    "LES": (0, 1),
    "LTS": (0, 1),
    "GES": (0, 1),
    "GTS": (0, 1),
}


RECORD_VARIABLES = {
    'ID': 'jbc_record_id',
    'RECORD': 'jbc_record',
    'FILENAME': 'jbc_filename',
}


# Session values that a program can read and assign, shared across routines.
# T24 R19 sets @COMPANYNO from the company record; neither the guide nor the
# 2011 reference defines it, so jbcc starts it empty (provisional).
# @USER.RETURN.CODE (0 at start) and @APPLICATION.ID are values TAFC
# PB201214 keeps for the program (tests/tafc/at-rare-names.b).
SESSION_VARIABLES = {
    'COMPANYNO': 'jbc_company_no',
    'USER.RETURN.CODE': 'jbc_user_return_code',
    'APPLICATION.ID': 'jbc_application_id',
}

# @ names jbcc takes from the guide or from TAFJ that TAFC PB201214's jbccom
# does not know ("Unknown @ system constant"); R19 and unit tests keep them.
TAFJ_SYSTEM_NAMES = {'COMPANYNO', 'SYS_BELL', 'USER_NO'}


SYSTEM_CONSTANTS = {
    'TRUE': '"1"',
    'FALSE': '"0"',
    'IM': r'"\377"',
    'RM': r'"\377"',
    'AM': r'"\376"',
    'FM': r'"\376"',
    'VM': r'"\375"',
    'SM': r'"\374"',
    'SVM': r'"\374"',
    'TM': r'"\373"',
    'SYS.BELL': r'"\007"',
    'TAB': r'"\011"',
    'LF': r'"\012"',
    'FF': r'"\014"',
    'CR': r'"\015"',
    'ESC': r'"\033"',
    'SYS_BELL': r'"\007"',
    # As TAFC PB201214 gives them in a main program (tests/tafc/
    # at-variables.b): end of file is CHAR(4); jbcc runs no EXECUTE level,
    # call stack, locale or code page, and keeps DATA in its own queue.
    'EOF': r'"\004"',
    'LEVEL': '"0"',
    'CODEPAGE': '""',
    'LOCALE': '""',
    'USER.THREAD': '""',
    'CALLSTACK': '""',
}


# SELECTV and SSELECTV name the variable form and SELECTN and SSELECTN the
# numbered-list form of SELECT and SSELECT; jbcc's SELECT takes both kinds
# of list, so they select the same way (guide, SSELECT).
SELECT_WORDS = {
    'SELECT',
    'SSELECT',
    'SELECTV',
    'SSELECTV',
    'SELECTN',
    'SSELECTN',
}

LOOP_BOUNDARIES = {'WHILE', 'UNTIL', 'REPEAT', 'NEXT'}
# The words jbccom never takes as a name. Its lexer (jbc_lexer.l, key_lookup)
# returns a keyword token for every word in its reserved-word table, whatever
# follows it, so `DATE = 5` or `KEY<1> = 2` is a syntax error in TAFC
# PB201214 (tests/tafc/reserved-names.b). The table is jbc-language's
# spec/keywords.tsv, which maps jbccom's 453 reserved words; EQU and EQUATE
# are jpp's.
# Functions jbcc takes from later releases that PB201214 does not have.
TAFC_MISSING_FUNCTIONS = frozenset(
    ('DATEGREGORIANTOLOCALE', 'DATELOCALETOGREGORIAN', 'DYNTOXMLEXT')
)
# With a file and a key, TAFC PB201214 takes only a variable or a matrix
# element as the file of these; READV, WRITEV and DELETE take a literal too.
TAFC_FILE_VARIABLE_STATEMENTS = frozenset(
    ('READ', 'READU', 'WRITE', 'WRITEU', 'MATREAD', 'MATREADU', 'MATWRITE')
    + ('MATWRITEU',)
)
RESERVED_WORDS = frozenset(
    {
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
    }
)


# Reads of a record file: given a variable that holds no file and no ON
# ERROR, TAFC PB201214 stops with NOT_FILE_VAR.
RECORD_READS = {
    'READ',
    'READU',
    'READL',
    'READV',
    'READVU',
    'READVL',
    'MATREAD',
    'MATREADU',
}
# Sequential statements whose NOT_FILE_VAR message has no Var line.
SEQUENTIAL_CHECKED = {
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
}


class NumericConstant(str):
    """The C text of an expression made only of number literals, with its
    value, so a division by a constant 0 can be refused as jbccom refuses
    it: "Constant expression divides by 0" for 1 / 0 or 1 / (2 - 2), not for
    X / 0 or 1 / '0' (TAFC PB201214, tests/test_diagnostics.py)."""

    def __new__(cls, text, value):
        constant = super().__new__(cls, text)
        constant.value = value
        return constant


def fold_constants(op, left, right):
    """The value of left op right when both are NumericConstant, or None."""
    if not (
        isinstance(left, NumericConstant) and isinstance(right, NumericConstant)
    ):
        return None
    a, b = left.value, right.value
    try:
        if op == '+':
            return a + b
        if op == '-':
            return a - b
        if op == '*':
            return a * b
        if op == '/':
            return a / b
        if (
            op in ('^', '**')
            and b.denominator == 1
            and abs(b) <= 64
            and (a or b >= 0)
        ):
            return a ** int(b)
    except ZeroDivisionError:
        return None
    return None


OUTPUT_END = {";", "\n", "ELSE", "WHILE", "UNTIL", "REPEAT", "NEXT"}
FORMAT_BOUNDARIES = OUTPUT_END | {
    "APPEND",
    "BEFORE",
    "BY",
    "CAPTURING",
    "CASE",
    "DO",
    "END",
    "ERROR",
    "FOR",
    "FROM",
    "GO",
    "GOSUB",
    "GOTO",
    "IN",
    "LOCKED",
    "ON",
    "READONLY",
    "RETURNING",
    "SETTING",
    "STEP",
    "THEN",
    "TO",
    "USING",
    "WAIT",
    "WITH",
    "WRITEONLY",
}


class Token(NamedTuple):
    word: str
    kind: str
    line: int
    column: int
    path: Path


def angle_tokens(words):
    # jpp pairs angle brackets within an expression, excluding logical and
    # statement boundaries. Parenthesized expressions have their own pairs.
    scopes = [[]]
    for i, token in enumerate(words):
        word = token.word
        prev = words[i - 1] if i else None
        following = words[i + 1] if i + 1 < len(words) else None
        adjacent = (
            following
            and token.line == following.line
            and token.column + 1 == following.column
        )
        if token.kind == 'routine_name':
            continue
        if word in ('(', '['):
            scopes.append([])
        elif word in (')', ']'):
            if len(scopes) > 1:
                scopes.pop()
        elif word in ('THEN', 'ELSE', ';'):
            scopes[-1].clear()
        elif word in LOGICAL:
            scopes[-1].clear()
        elif word == '<' and prev:
            if prev.kind in (
                'name',
                'system_name',
                'number',
                'string',
            ) or prev.word in (')', ']', '>'):
                tight = (
                    prev.line == token.line
                    and prev.column + len(prev.word) == token.column
                )
                if not (adjacent and following.word in ('=', '>')):
                    scopes[-1].append((i, tight))
        elif word == '>' and scopes[-1] and prev.word != '<':
            j, tight = scopes[-1].pop()
            # TAFC PB201214 reads a spaced A < B > C as the extraction A<B>
            # with C an implicit format, and A < B >= C as A<B> = C
            # (tests/tafc/comparison-chains.b); a logical operator, THEN,
            # ELSE or a bracket between them ends the pairing.
            words[j] = words[j]._replace(kind='array_open')
            words[i] = token._replace(kind='array_close')
    i = 0
    while i < len(words):
        token = words[i]
        i += 1
        if (
            i < len(words)
            and token.kind == words[i].kind == 'symbol'
            and token.line == words[i].line
        ):
            following = words[i]
            pair = token.word + following.word
            adjacent = following.column == token.column + 1
            # Form >= only after selector closers have been classified.
            if pair == '>=' or (adjacent and pair in ('<=', '<>')):
                token = token._replace(word=pair)
                i += 1
        yield token


def is_label(name, colon):
    return name.kind == 'line_label' or (
        name.kind in ('name', 'number')
        and name.word not in ('CRT', 'DISPLAY', 'PRINT')
        and colon.kind == 'symbol'
        and colon.word == ':'
        and colon.column == name.column + len(name.word)
    )


def routine_name_at(line, offset, n, path, call):
    bare = BARE_ROUTINE_NAME.match(line, offset)
    if not bare:
        return None, offset
    name = bare[1]
    token = Token(name, 'routine_name', n, bare.start(1) + 1, path)
    if call and name[0] == '@':
        return None, offset
    if call and name[0] in "\"'\\":
        quoted = QUOTED_ROUTINE_NAME.match(line, offset)
        if not quoted:
            directive_error(token, "unterminated quoted routine name")
        name = quoted[1][1:-1]
        if not name:
            directive_error(token, "expected a subroutine name")
        return token._replace(word=name), quoted.end()
    if name == '!' or (
        not call
        and (plain := TOKEN.fullmatch(name))
        and plain.lastgroup == 'name'
    ):
        # Ordinary headers retain EQUATE expansion.
        return None, offset
    return token, bare.end()


def lex_line(line, n, path, words, parentheses, *, source_line=False):
    if line.strip() == "//":
        return parentheses, False
    continued = False
    first_on_line = len(words)
    statement_start = 0
    offset = 0
    nul = line.find('\0')
    while offset < len(line):
        match = TOKEN.match(line, offset)
        offset = match.end()
        word = match[0]
        if match.lastgroup == 'space':
            continue
        # TAFC PB201214 takes // outside a string as a comment to the end of
        # the line, anywhere on it: Y = 6 // 3 assigns 6
        # (tests/tafc/slash-comments.b).
        if word == '/' and line.startswith('/', offset):
            break
        if (
            len(words) in (first_on_line, statement_start)
            and (word.startswith('*') or word == '!')
        ) or (word == 'REM' and len(words) == statement_start):
            # A comma continues the expression onto this physical line.
            # jpp's leading REM comment rule requires whitespace or end of line.
            if not (
                word == 'REM'
                and words
                and words[-1].word == ','
                and line.startswith('(', offset)
            ):
                break
        # jpp treats the rest of a line after comma-semicolon as a comment.
        if (
            word == ';'
            and words
            and words[-1].kind == 'symbol'
            and words[-1].word == ','
            and words[-1].line == n
        ):
            break
        kind = match.lastgroup
        if (
            word == '.'
            and not words
            and DOTS_LINE.fullmatch(line, match.start())
        ):
            # A line of dots is a label named by its dots, as a lone period
            # is: TAFC PB201214 rejects ..... twice in a program
            # (tests/tafc/source-lines.b).
            words.append(
                Token(line.strip(), 'line_label', n, match.start() + 1, path)
            )
            break
        if (
            word == '.'
            and words
            and len(words) == statement_start
            and DOTS_LINE.fullmatch(line, match.start())
        ):
            # Dots in place of a statement are skipped, not a continuation:
            # TAFC PB201214 runs CRT 'a' ; ... and the next line apart.
            break
        if (
            source_line
            and word in ('\\', '.')
            and SOURCE_CONTINUATION.fullmatch(line, match.start())
        ):
            continued = True
            break
        if not words and (
            word == '.'
            or (
                source_line
                and kind == 'number'
                and word.isdigit()
                and line[offset : offset + 1]
                in ('', ' ', '\t', ':', ';', '*', '!')
            )
        ):
            kind = 'line_label'
            if line.startswith(':', offset):
                offset += 1
        if (
            word == '!'
            and offset < len(line)
            and TOKEN.match(line, offset).lastgroup == 'name'
        ):
            kind = 'bang_prefix'
        if kind == 'compound_assign':
            word = word[0] + '='
            kind = 'symbol'
        if kind == 'name' and words and words[-1].word == '@':
            # jpp expands equates in CALL @ targets but protects system names.
            if len(words) < 2 or words[-2].word != 'CALL':
                kind = 'system_name'
        # TESTCASE name heads a T24 unit test (*.tut), a program that drives
        # the UTF framework (TUT.md); it names the program as PROGRAM does.
        if (
            word == 'PROGRAM'
            and (
                len(words) == statement_start
                or words[-1].word in ('THEN', 'ELSE')
            )
        ) or (word == 'TESTCASE' and not words):
            name = PROGRAM_NAME.match(line, offset)
            if name:
                kind = 'program_header'
                offset = name.end()
        if word == '(':
            parentheses += 1
        elif word == ')' and parentheses:
            parentheses -= 1
        elif word == ';' and parentheses:
            kind = 'argument_separator'
        call = word == 'CALL'
        is_routine_header = (
            word in ('SUB', 'SUBROUTINE') and len(words) == first_on_line
        )
        name = None
        if not parentheses and (call or is_routine_header):
            starts_statement = (
                len(words) in (first_on_line, statement_start)
                or words[-1].word
                in ('THEN', 'ELSE', 'ERROR', 'LOCKED', 'DO', 'LOOP')
                or words[statement_start].word == 'CASE'
            )
            if starts_statement and not line.startswith(':', offset):
                name, offset = routine_name_at(line, offset, n, path, call)
        if 0 <= nul < offset:
            source_nul_error(path, n, nul)
        words.append(Token(word, kind, n, match.start() + 1, path))
        if name:
            words.append(name)
        if (
            kind == 'line_label'
            or (word == ';' and not parentheses)
            or (
                len(words) == statement_start + 2
                and is_label(words[statement_start], words[-1])
            )
        ):
            statement_start = len(words)
    while words and words[-1].kind == 'symbol' and words[-1].word == ';':
        words.pop()
    return parentheses, continued


INCLUDE = re.compile(
    r"""\s*[$#]?(?:INSERT|INCLUDE)\s+(?:"([^"]+)"|'([^']+)'|([^;\s]+))\s*(?:;\s*(?:[*!]|REM\b).*)?"""
)
DIRECTIVE = re.compile(
    r"^[#$][ \t]*(IFDEF|IFNDEF|ELSE|ENDIF|END|DEFINE)\b",
    re.IGNORECASE | re.ASCII,
)
DIRECTIVE_SYMBOL = re.compile(rf"[ \t]+({NAME_PATTERN})")
PACKAGE_DIRECTIVE = re.compile(
    r"^[ \t]*\$(PACKAGE|USING)\b", re.IGNORECASE | re.ASCII
)
# jpp ends the source at a line that starts with a $ directive it does not
# know, such as $TAFC_HOME/config/policy.all in the guide, and drops the
# rest (TAFC PB201214, tests/tafc/source-lines.b).
UNKNOWN_DOLLAR_DIRECTIVE = re.compile(
    r"^[ \t]*\$(?!(?:INSERT|INCLUDE|OPTIONS|PACKAGE|USING)\b)",
    re.IGNORECASE | re.ASCII,
)
# A run of dots alone, the guide's mark for code left out.
DOTS_LINE = re.compile(r"[ \t]*\.+[ \t]*$")
PACKAGE_ARGUMENT = re.compile(
    r"[ \t]+([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*)"
    r"[ \t]*(?:;[ \t]*(?:(?:[*!]|REM\b).*)?)?",
    re.IGNORECASE | re.ASCII,
)


class ConditionalDirective(NamedTuple):
    opening: Token
    active: bool
    has_else: bool = False


def branch_continuations(lines):
    # jpp joins the preceding line to a branch keyword, skipping comment lines.
    joined = set()
    previous = 0
    for n, line in enumerate(lines, 1):
        content = line.lstrip(' \t')
        if not content or content.startswith(('*', '!')):
            continue
        if re.match(r'(?:THEN|ELSE|LOCKED)(?:[ \t]|$)', content):
            joined.update(range(previous, n))
        previous = n
    return joined


def directive_error(token, message):
    raise Diagnostic(f"{token.path}:{token.line}:{token.column}: {message}")


def source_nul_error(path, line, offset):
    raise Diagnostic(
        f"{path}:{line}:{offset + 1}: NUL bytes in source are unsupported"
    )


def split_statements(tokens):
    start = 0
    separator = None
    for i, token in enumerate(tokens):
        if token.word == ';' and token.kind == 'symbol':
            yield separator, tokens[start:i]
            separator = token
            start = i + 1
    yield separator, tokens[start:]


def is_equate(statement):
    if not statement or statement[0].word not in ('EQU', 'EQUATE'):
        return False
    # EQU and EQUATE can also be assignment targets.
    return len(statement) == 1 or statement[
        1
    ].word not in ASSIGNMENT_PREFIXES | {'('}


class Preprocessor:
    def __init__(
        self,
        directories,
        encoding='utf-8',
        *,
        source_filter=None,
        include_resolver=None,
        package_directives=None,
        include_depth=None,
        expansion_steps=None,
        builtin_includes=True,
        builtin_used=None,
        tafj_syntax=False,
        tafc_strict=False,
    ):
        self.tafj_syntax = tafj_syntax
        self.tafc_strict = tafc_strict
        self.builtin_includes = builtin_includes
        self.builtin_used = set() if builtin_used is None else builtin_used
        self.include_depth = include_depth
        self.expansion_steps = expansion_steps
        self.directories = directories
        self.encoding = encoding
        self.source_filter = source_filter
        self.include_resolver = include_resolver
        self.package_directives = (
            [] if package_directives is None else package_directives
        )
        self.package = None
        self.equates = {}
        self.direct_definitions = set()

    def define(self, words):
        i = 1
        while i < len(words):
            name = words[i]
            if (
                name.kind == 'name'
                and i + 1 < len(words)
                and words[i + 1].word in EQUATE_OPERATORS
                and i + 2 >= len(words)
            ):
                break  # jpp takes EQU X TO with nothing after it, and defines nothing
            if (
                name.kind != 'name'
                or i + 2 >= len(words)
                or words[i + 1].word not in EQUATE_OPERATORS
            ):
                directive_error(name, "expected EQUATE name TO expression")
            end = i + 2
            while end < len(words):
                if (
                    words[end].word == ','
                    and end + 2 < len(words)
                    and words[end + 1].kind == 'name'
                    and words[end + 2].word in EQUATE_OPERATORS
                ):
                    break
                end += 1
            if end == i + 2:
                directive_error(name, "empty EQUATE expression")
            replacement = words[i + 2 : end]
            literal = replacement[0]
            if (
                words[i + 1].word != 'TO'
                and len(replacement) == 1
                and literal.kind == 'string'
                and literal.word[0] in "\"'"
            ):
                replacement = [literal._replace(kind='equate_text')]
            self.equates[name.word] = replacement
            self.direct_definitions.discard(name.word)
            i = end + 1
        if len(words) == 1:
            directive_error(words[0], "missing EQUATE definition")

    def expand(self, words, stack=()):
        for i, token in enumerate(words):
            if self.expansion_steps is not None:
                self.expansion_steps -= 1
                if self.expansion_steps < 0 or len(stack) > 128:
                    raise SourceLimitError(
                        f"{token.path}:{token.line}:{token.column}: "
                        "EQUATE expansion limit exceeded"
                    )
            if token.kind == 'equate_text':
                replacement = []
                # Preserve the column within the quoted text, including for lexer errors.
                text = ' ' * token.column + token.word[1:-1]
                lex_line(text, token.line, token.path, replacement, 0)
                yield from self.expand(list(angle_tokens(replacement)), stack)
            elif token.kind == 'name' and token.word in self.equates:
                # The reference preprocessor skips EQUATE lookup for direct CALL names.
                if (i > 0 and words[i - 1].word == 'CALL') or (
                    i > 1
                    and words[i - 1].kind == 'bang_prefix'
                    and words[i - 2].word == 'CALL'
                ):
                    yield token
                    continue
                if token.word in stack:
                    # As in the local reference (and the C preprocessor), a
                    # name inside its own expansion stays a plain name: R19
                    # writes EQU LC.Contract.LetterOfCredit.TfLcAdviseThurRef
                    # TO LC.Contract.LetterOfCredit.TfLcAdviseThurRef.
                    yield token
                    continue
                replacement = self.equates[token.word]
                if token.word in self.direct_definitions:
                    yield from replacement
                else:
                    yield from self.expand(replacement, stack + (token.word,))
            else:
                yield token

    def expand_line(self, tokens):
        emitted = False
        for separator, statement in split_statements(tokens):
            if is_equate(statement):
                self.define(statement)
            elif statement:
                if emitted:
                    yield separator
                if separator is None and len(statement) == 1:
                    expanded = list(self.expand(statement))
                    if (
                        len(expanded) == 1
                        and expanded[0].kind == 'number'
                        and expanded[0].word.isdigit()
                    ):
                        # A standalone EQUATE can expand to a bare numeric label.
                        expanded[0] = statement[0]._replace(
                            word=expanded[0].word, kind='line_label'
                        )
                    yield from expanded
                else:
                    yield from self.expand(statement)
                emitted = True

    def directive(self, match, line, path, n, conditions):
        name = match[1].upper()
        opening = Token('#' + name, 'directive', n, 1, path)
        active = not conditions or conditions[-1].active
        if name == 'DEFINE' and not active:
            return
        offset = match.end()
        symbol = None
        if name in ('IFDEF', 'IFNDEF', 'DEFINE'):
            operand = DIRECTIVE_SYMBOL.match(line, offset)
            if not operand:
                directive_error(
                    opening, f"expected a symbol after {opening.word}"
                )
            symbol = operand[1]
            offset = operand.end()
        args = []
        lex_line(' ' * offset + line[offset:], n, path, args, 0)
        if name == 'DEFINE':
            if not args:
                directive_error(
                    opening, "expected a replacement after #DEFINE symbol"
                )
            if symbol not in self.equates:
                # The reference expands existing substitutions while reading #DEFINE.
                self.equates[symbol] = list(self.expand(angle_tokens(args)))
                self.direct_definitions.add(symbol)
        else:
            if args:
                directive_error(
                    args[0], f"unexpected text after {opening.word}"
                )
            if symbol is not None:
                matched = (symbol in self.equates) == (name == 'IFDEF')
                conditions.append(
                    ConditionalDirective(opening, active and matched)
                )
            elif not conditions:
                directive_error(
                    opening,
                    f"{opening.word} without matching #IFDEF or #IFNDEF",
                )
            else:
                previous = conditions.pop()
                if name == 'ELSE':
                    if previous.has_else:
                        directive_error(opening, "duplicate #ELSE")
                    parent_active = not conditions or conditions[-1].active
                    conditions.append(
                        ConditionalDirective(
                            previous.opening,
                            parent_active and not previous.active,
                            True,
                        )
                    )

    def package_directive(self, directive, line, path, number):
        kind = directive[1].lower()
        opening = Token(
            '$' + kind.upper(), 'directive', number, line.index('$') + 1, path
        )
        name = PACKAGE_ARGUMENT.fullmatch(line, directive.end())
        if not name:
            directive_error(
                opening, f"expected a package name after {opening.word}"
            )
        # jpp takes a second $PACKAGE too; the first one names the unit.
        token = Token(name[1], kind, number, name.start(1) + 1, path)
        if kind == 'package' and self.package is None:
            self.package = token
        self.package_directives.append(token)

    def strict_inactive_include(self, line, path, number):
        """jpp looks for the file of an $INSERT or INCLUDE in a branch it
        skips too, and stops when there is none (TAFC PB201214)."""
        include = INCLUDE.fullmatch(line)
        if not include or line.lstrip()[:1] == '#':
            return
        name = include[include.lastindex]
        opening = Token('\n', 'newline', number, 1, path)
        if self.include_resolver is None:
            found = any(
                (directory / name).is_file()
                for directory in (path.parent, *self.directories)
            )
        else:
            found = (
                self.include_resolver(path, name, self.directories, opening)
                is not None
            )
        if not found and not (
            self.builtin_includes and name in BUILTIN_INCLUDES
        ):
            directive_error(
                opening,
                f"TAFC rejects include file '{name}' not found in a skipped "
                "branch (--tafc-strict)",
            )

    def read(self, path, parents=()):
        try:
            source = path.read_text(encoding=self.encoding)
        except UnicodeDecodeError as error:
            prefix = error.object[: error.start].decode(self.encoding)
            lines = prefix.replace('\r\n', '\n').replace('\r', '\n').split('\n')
            byte = error.object[error.start]
            raise SourceEncodingError(
                f"{path}:{len(lines)}:{len(lines[-1]) + 1}: invalid UTF-8 at byte 0x{byte:02x}"
            ) from error
        if self.source_filter is not None:
            source = self.source_filter(path, source)
        words = []
        parentheses = 0
        conditions = []
        lines = source.split('\n')
        joined = branch_continuations(lines)
        for n, line in enumerate(lines, 1):
            newline = Token('\n', 'newline', n, len(line) + 1, path)
            directive = DIRECTIVE.match(line)
            if directive:
                self.directive(directive, line, path, n, conditions)
                continue
            if conditions and not conditions[-1].active:
                if self.tafc_strict and not words:
                    self.strict_inactive_include(line, path, n)
                continue
            if not words and not self.tafj_syntax:
                if UNKNOWN_DOLLAR_DIRECTIVE.match(line):
                    break
            package = PACKAGE_DIRECTIVE.match(line)
            if package and not words:
                self.package_directive(package, line, path, n)
                continue
            include = INCLUDE.fullmatch(line)
            if include and not words:
                group = include.lastindex
                name = include[group]
                if (
                    self.tafc_strict
                    and line.lstrip()[:1] != '#'
                    and line[include.end(group) :][:1] == ';'
                ):
                    # jpp takes a ';' right after the name, and the comment
                    # it starts, as part of the file name; after a space
                    # the comment is a comment (TAFC PB201214).
                    directive_error(
                        newline._replace(column=include.end(group) + 1),
                        "TAFC rejects ';' right after an include file name "
                        "(--tafc-strict)",
                    )
                nul = name.find('\0')
                if nul >= 0:
                    source_nul_error(path, n, include.start(group) + nul)
                if self.encoding == 'latin-1':
                    name = os.fsdecode(name.encode(self.encoding))
                opening = newline._replace(column=1)
                if self.include_resolver is None:
                    candidates = (
                        directory / name
                        for directory in (path.parent, *self.directories)
                    )
                    child = next(
                        (
                            candidate
                            for candidate in candidates
                            if candidate.is_file()
                        ),
                        None,
                    )
                else:
                    child = self.include_resolver(
                        path, name, self.directories, opening
                    )
                if child is None and self.builtin_includes:
                    child = BUILTIN_INCLUDES.get(name)
                    if child is not None:
                        self.builtin_used.add(name)
                if child is None:
                    directive_error(opening, f"include file '{name}' not found")
                if (
                    self.include_depth is not None
                    and len(parents) >= self.include_depth
                ):
                    raise SourceLimitError(
                        f"{path}:{n}:{opening.column}: include depth limit exceeded"
                    )
                ancestors = parents + (path.resolve(),)
                if child.resolve() in ancestors:
                    directive_error(
                        newline._replace(column=1),
                        f"recursive include '{name}'",
                    )
                yield from self.read(child, ancestors)
                continue
            parentheses, continued = lex_line(
                line, n, path, words, parentheses, source_line=True
            )
            if continued or (
                words and words[-1].kind == 'symbol' and words[-1].word == ','
            ):
                continue
            tokens = list(angle_tokens(words))
            yield from self.expand_line(tokens)
            if n not in joined:
                yield newline
            words = []
            parentheses = 0
        if conditions:
            directive_error(conditions[-1].opening, "missing #ENDIF")
        if words:
            last = list(split_statements(words))[-1][1]
            # jpp ends an EQUATE list at a trailing comma (EQU X TO 2,).
            if parentheses or not any(
                token.kind == 'name'
                and token.word in ('CRT', 'DISPLAY', 'PRINT', 'EQU', 'EQUATE')
                for token in last
            ):
                directive_error(words[-1], "unfinished comma continuation")
            yield from self.expand_line(list(angle_tokens(words)))
            yield newline
        if not parents:
            yield newline._replace(word='', kind='eof')


class Diagnostic(Exception):
    pass


class SourceLimitError(Diagnostic):
    pass


class SourceEncodingError(UnicodeError):
    pass


# ISO C99 compilers need only accept string literals of 4,095 bytes; some
# T24 tests write longer ones (TUT.md).
C_LITERAL_LIMIT = 4000


def long_string(value, encoding='utf-8'):
    """A jBC string literal as a C expression: a C string literal, or for a
    longer one, its pieces joined at run time."""
    data = value.encode(encoding, errors='surrogateescape')
    if len(data) <= C_LITERAL_LIMIT:
        return c_string(value, encoding)
    pieces = [
        c_string(data[i : i + C_LITERAL_LIMIT].decode('latin-1'), 'latin-1')
        for i in range(0, len(data), C_LITERAL_LIMIT)
    ]
    joined = pieces[-1]
    for piece in reversed(pieces[:-1]):
        joined = f"jbc_concat({piece}, {joined})"
    return joined


def c_string(value, encoding='utf-8'):
    # Octal escapes have a fixed upper bound of three digits in C. Escaping
    # question marks also prevents trigraph substitution on C99 compilers.
    return (
        '"'
        + ''.join(
            chr(b) if 32 <= b < 127 and b not in b'"\\?' else '\\%03o' % b
            for b in value.encode(encoding, errors='surrogateescape')
        )
        + '"'
    )


class CommonBlock:
    def __init__(self, field, token):
        self.field = field
        self.token = token
        self.shapes = []
        self.matrix_slots = {}
        self.scalar_slots = {}
        self.initializers = []


class Matrix(NamedTuple):
    field: str
    shape: Optional[tuple]  # A caller supplies the shape of a MAT parameter.
    common_block: Optional[str] = None

    @property
    def base(self):
        if self.shape is None:
            return f"frame->{self.field}.values"
        return f"frame->{self.field}->values"

    # The storage holds the dimensions: a local DIM run again resizes it,
    # and a COMMON matrix keeps the dimensions it was first given.
    @property
    def limits(self):
        if self.shape is None:
            return f"frame->{self.field}.bounds"
        return f"frame->{self.field}->bounds"

    @property
    def count(self):
        if self.shape is None:
            return f"frame->{self.field}.count"
        return f"frame->{self.field}->count"

    @property
    def rank(self):
        return (
            f"frame->{self.field}.rank"
            if self.shape is None
            else len(self.shape)
        )

    def argument(self):
        if self.shape is None:
            return f"frame->{self.field}"
        return f"(jbc_matrix){{{self.base}, {self.limits}, {self.rank}, {self.count}}}"


def compatible_dimensions(a, b):
    return len(a) == len(b) and all(
        x is None or y is None or x == y for x, y in zip(a, b)
    )


def constant_dimension(tokens, start, end):
    token = tokens[start]
    if (
        end == start + 1
        and token.kind == 'number'
        and token.word.isdigit()
        and 0 < len(token.word) <= 9
    ):
        return int(token.word)
    return None


def dimension_shape(tokens, opening):
    """Read the rank and literal bounds without evaluating any expressions."""
    stack = [')']
    shape = []
    start = opening + 1
    for i in range(start, len(tokens)):
        token = tokens[i]
        if token.kind == 'array_open':
            stack.append('>')
        elif token.word in ('(', '['):
            stack.append(')' if token.word == '(' else ']')
        elif token.word == stack[-1] and (
            token.word != '>' or token.kind == 'array_close'
        ):
            stack.pop()
            if not stack:
                shape.append(constant_dimension(tokens, start, i))
                return tuple(shape), i + 1
        elif token.word == ',' and len(stack) == 1:
            shape.append(constant_dimension(tokens, start, i))
            start = i + 1
    return (), len(tokens) - 1


def is_common_block_name(token):
    return token.kind == 'name' or (
        token.kind == 'number' and token.word.isdigit()
    )


def matrix_declarations(tokens):
    """Index the dimensions of each member before generating code."""
    members = {}
    for i, opening in enumerate(tokens):
        if opening.kind != 'name' or opening.word not in (
            'DIM',
            'DIMENSION',
            'COM',
            'COMMON',
        ):
            continue
        if (
            i
            and tokens[i - 1].kind != 'line_label'
            and tokens[i - 1].word
            not in ('\n', ';', 'THEN', 'ELSE', 'ERROR', 'LOCKED')
            and not (
                i > 1
                and tokens[i - 1].word == ':'
                and is_label(tokens[i - 2], tokens[i - 1])
            )
        ):
            continue
        i += 1
        block_name = None
        if opening.word in ('COM', 'COMMON'):
            block_name = ''
            if tokens[i].word == '/':
                i += 1
                if is_common_block_name(tokens[i]):
                    block_name = tokens[i].word
                    i += 1
                if tokens[i].word != '/':
                    continue
                i += 1
        while tokens[i].kind == 'name':
            member = tokens[i]
            i += 1
            shape = ()
            if tokens[i].word == '(':
                shape, i = dimension_shape(tokens, i)
            elif block_name is None:
                break
            previous = members.get(member.word)
            if previous is None or (
                shape
                and block_name is not None
                and not previous[1]
                and previous[2] == block_name
            ):
                members[member.word] = member, shape, block_name
            if tokens[i].word != ',':
                break
            i += 1
            while tokens[i].word == '\n':
                i += 1
    return (
        (token, shape, block)
        for token, shape, block in members.values()
        if shape
    )


class ForAssignments(NamedTuple):
    initializers: set
    reads: list


class Compiler:
    def __init__(
        self,
        path,
        unit=0,
        encoding='utf-8',
        *,
        separate_external_arities=False,
        defer_unassigned_reads=False,
        next_warning=None,
        api_call=None,
        component_members=None,
        browser=False,
        stub_void_results=False,
        relax_access=False,
        emulation='prime',
        stub_c_functions=False,
        tafj_literals=False,
        tafj_syntax=False,
        tafc_strict=False,
    ):
        # --tafc-strict: refuse what TAFC PB201214's jcompile refuses and
        # jbcc otherwise takes (UT-TAFC-COMPILE-CHECK.md).
        self.tafc_strict = tafc_strict
        # The argument position in each enclosing built-in function call.
        self.argument_positions = []
        if emulation not in EMULATIONS:
            raise Diagnostic(f"unknown emulation '{emulation}'")
        self.emulation = emulation
        self.prime = emulation == 'prime'
        self.relax_access = relax_access
        self.browser = browser
        self.stub_void_results = stub_void_results
        # Unit test builds only (tools/run_tuts.py): a DEFC function the
        # runtime lacks answers from the UTF stubs.
        self.stub_c_functions = stub_c_functions
        # Unit test builds only: T24 R19's tests were written for TAFJ,
        # which writes a number literal as its value (1.0 is 1), where TAFC
        # keeps it as written.
        self.tafj_literals = tafj_literals
        # R19 scans and unit tests only: TAFJ, for which R19 was written,
        # takes some syntax jbccom refuses (--tafj-syntax).
        self.tafj_syntax = tafj_syntax
        self.path = path
        self.unit = unit
        self.encoding = encoding
        self.separate_external_arities = separate_external_arities
        self.defer_unassigned_reads = defer_unassigned_reads
        self.next_warning = next_warning
        self.api_call = api_call
        self.component_members = component_members or {}
        self.undeclared_tables = set()
        self.undeclared_accessors = set()
        self.warned_tables = set()
        self.package = ""
        self.warnings = []
        self.routine = None
        self.is_function = False
        self.functions = {}
        self.c_functions = {}
        self.formals = {}  # Parameter name to matrix/scalar kind, in declaration order.
        self.labels = {}
        self.targets = {}
        self.calls = []
        self.has_indirect_call = False
        self.uses_utf = False
        self.uses_callonexit = False
        self.uses_subroutine_exists = False
        self.opens_local_files = False
        self.references = []
        self.goto_sites = {}
        self.return_targets = {}
        self.gosub_sites = {}
        self.has_unstructured_jumps = False
        self.for_stack = []
        self.for_assignments = []
        self.saved_steps = {}
        self.for_candidates = []
        self.recording = None
        self.names = {}
        self.scalar_fields = 0
        self.matrices = {}
        self.pending_matrices = {}
        self.local_arrays = {}
        self.mat_parameter_storage = set()
        self.commons = {}
        self.common_scalars = {}
        self.body = []
        self.temporaries = 0
        self.loop_stack = []
        self.continued_loops = set()
        self.loop_exit_assignments = {}
        self.loops = 0
        self.needs_arguments = False
        self.uses_session = False
        self.uses_userstats = False
        self.uses_startup_clock = False
        self.uses_math = False
        self.terminal = False
        self.uses_sequential = False
        self.uses_saved_lists = False
        self.uses_hashed_files = False
        self.uses_report = False
        self.uses_hush = False
        self.uses_sleep = False
        self.uses_timestamp = False
        self.uses_execute = False
        self.uses_putenv = False
        self.uses_regexp = False
        self.uses_xml = False
        self.uses_host_info = False
        self.uses_cache = False
        self.uses_chdir = False
        self.has_goto = False
        self.sets_precision = False
        # The first PRECISION in a unit is its default from the start, as
        # TAFC compiles it into the unit's static data; later ones run.
        self.default_precision = None
        self.clear_assignments = None

        self.depth = 0
        self.assigned = set()
        self.maybe_assigned = set()
        self.assignment_facts = {}
        self.statement_stops = set()
        self.omitted_concatenations = 0

    @property
    def word(self):
        return self.current.word

    @property
    def following(self):
        return self.tokens[0] if self.tokens else None

    def advance(self):
        if self.recording is not None:
            self.recording.append(self.current)
        self.previous = getattr(self, "current", None)
        self.current = self.tokens.popleft()

    def recorded_expression(self):
        """Parse an expression and return its C text and its tokens."""
        self.recording = []
        try:
            expression = self.expression()
        finally:
            tokens, self.recording = self.recording, None
        return expression, tokens + [self.current]

    def replayed_expression(self, tokens):
        """Parse again an expression recorded by recorded_expression."""
        self.tokens.appendleft(self.current)
        self.tokens.extendleft(reversed(tokens[1:]))
        self.current = tokens[0]
        expression = self.expression()
        self.advance()  # the token that ended it in the original
        return expression

    def expect(self, word):
        if self.word != word:
            self.error(f"expected '{word}'")
        self.advance()

    def error(self, message, token=None):
        token = token or self.current
        directive_error(token, message)

    def tafc_arm(self, statement):
        """Whether THEN or ELSE here is an arm of a statement that takes
        one in jbcc and none in TAFC PB201214. An ELSE that an enclosing
        one-line arm is waiting for belongs to that arm's statement, as in
        TAFC, where it goes to the IF on either line of:
            IF A THEN WRITE R ON F, K
            ELSE WRITE R ON G, K
        Any other is the statement's own, and an error with --tafc-strict."""
        if self.word not in ('THEN', 'ELSE'):
            return False
        if self.word == 'ELSE' and 'ELSE' in self.statement_stops:
            return False
        self.tafc_rejects(f"{self.word} after {statement}")
        return True

    def tafc_rejects(self, what, token=None):
        """With --tafc-strict, the error for a construct that TAFC
        PB201214's jcompile refuses and jbcc takes."""
        if self.tafc_strict:
            self.error(f"TAFC rejects {what} (--tafc-strict)", token)

    def host_only(self, token, operation=None):
        if self.browser:
            self.error(
                f"{operation or token.word} is unavailable in the browser",
                token,
            )

    def emit(self, line):
        self.body.append("    " * self.depth + line)

    def uses_matrix(self, name, next_word=None):
        matrix = self.matrices.get(name)
        return matrix is not None and (
            next_word == '('
            or name not in self.pending_matrices
            or matrix.common_block is not None
        )

    def known_system_name(self):
        """Reject an @ name TAFC PB201214 does not know, as jbccom does."""
        if not self.tafj_syntax and self.word in TAFJ_SYSTEM_NAMES:
            self.error(f"unknown @ system constant '@{self.word}'")

    def reserved_name(self, name, token=None):
        """Reject a word jbccom reserves as a variable, matrix or parameter
        name, as TAFC PB201214 does (RESERVED_WORDS)."""
        if not self.tafj_syntax and name in RESERVED_WORDS:
            self.error(
                f"'{name}' is a reserved word and cannot be a name", token
            )

    def variable(self, name):
        if self.uses_matrix(name):
            self.error(f"array '{name}' requires subscripts")
        if name not in self.names:
            self.reserved_name(name)
            self.names[name] = f"frame->v{self.scalar_fields}"
            self.scalar_fields += 1
        return self.names[name]

    def assignment_error(self, message, token, *, warn=False):
        if self.for_assignments:
            self.for_assignments[-1].reads.append((message, token, warn))
            return
        if warn:
            self.warnings.append(
                f"{token.path}:{token.line}:{token.column}: warning: {message}"
            )
            return
        if not self.possible_go:
            self.error(message, token)
        if self.pending_assignment_error is None:
            self.pending_assignment_error = (message, token)

    def unassigned_read(self, token, message, *, possible_function=False):
        if self.defer_unassigned_reads and not possible_function:
            self.assignment_error(
                f"read of '{token.word}' before assignment is deferred to runtime",
                token,
                warn=True,
            )
        else:
            self.assignment_error(message, token)

    def read_variable(self, token, *, possible_function=False):
        if (
            token.word not in self.assigned
            and token.word not in self.maybe_assigned
            and not self.has_unstructured_jumps
        ):
            self.unassigned_read(
                token,
                f"unknown variable or unsupported function '{token.word}'",
                possible_function=possible_function,
            )
        var = self.variable(token.word)
        return self.checked_read(var, token)

    def checked_read(self, var, token):
        read = f"jbc_read(&({var}), {c_string(token.word)}, {self.location(token)})"
        # Capture the value before a later operand can overwrite this slot.
        return (
            self.temporary(read)
            if self.functions or self.has_expression_writes
            else read
        )

    def location(self, token):
        return f"{c_string(str(token.path))}, {token.line}, {token.column}"

    def record_api_call(self, token, arity, kind='expression', form=None):
        if self.api_call is not None:
            self.api_call(token, arity, kind, form)

    def cursor_expression(self, opening):
        self.host_only(opening, 'terminal cursor operations')
        self.terminal = True
        self.expect('(')
        col = self.expression()
        row = "NULL"
        if self.word == ',':
            self.advance()
            row = self.expression()
        self.expect(')')
        self.record_api_call(opening, 1 if row == "NULL" else 2)
        return self.temporary(
            f"jbc_cursor({col}, {row}, {self.location(opening)})"
        )

    def primary(self, locate_source=False):
        word = self.word
        if word in STEP_OPERATORS:
            return self.postfix(self.prefix_step(), locate_source)
        if word in ('-', '+'):
            operator = self.current
            self.advance()
            operand = self.expression(
                PRECEDENCE["*"], locate_source=locate_source
            )
            if word == '+':
                return operand
            negated = self.temporary(
                f"jbc_negate({operand}, {self.location(operator)})"
            )
            if isinstance(operand, NumericConstant):
                return NumericConstant(negated, -operand.value)
            return negated
        if word == '(':
            self.advance()
            value = self.expression()
            if self.word != ')':
                self.error("expected ')'")
        elif word == '@':
            target = self.current
            self.advance()
            self.known_system_name()
            if self.word == '(':
                return self.postfix(
                    self.cursor_expression(target), locate_source
                )
            if self.word == 'SYSTEM.RETURN.CODE':
                self.advance()
                return self.postfix(
                    self.temporary("jbc_system_return_code()"), locate_source
                )
            if self.word == 'SELECTED':
                self.advance()
                return self.postfix(
                    self.temporary("jbc_selected()"), locate_source
                )
            if self.word in RECORD_VARIABLES or self.word in SESSION_VARIABLES:
                slot = (
                    RECORD_VARIABLES.get(self.word)
                    or SESSION_VARIABLES[self.word]
                )
                self.advance()
                return self.postfix(
                    self.temporary(f"{slot}.value"), locate_source
                )
            if self.word in ('DAY', 'MONTH', 'YEAR'):
                # The day of the month, the month and the two-digit year of
                # @DATE, as TAFC PB201214 gives them.
                self.uses_startup_clock = True
                part = self.word[0]
                self.advance()
                value = self.temporary(
                    f"jbc_startup_date_part('{part}', {self.location(target)})"
                )
                return self.postfix(value, locate_source)
            if self.word == 'UID':
                self.uses_session = True
                self.advance()
                return self.postfix(self.temporary("jbc_uid()"), locate_source)
            if self.word in ('DATE', 'TIME'):
                self.uses_startup_clock = True
                function = f"jbc_startup_{self.word.lower()}"
                self.advance()
                value = self.temporary(f"{function}({self.location(target)})")
                return self.postfix(value, locate_source)
            if self.word == 'WHO':
                self.uses_session = True
                self.advance()
                return self.postfix(
                    self.temporary("jbc_login_name()"), locate_source
                )
            if self.word in ('LOGNAME', 'ACCOUNT'):
                self.uses_session = True
                self.advance()
                return self.postfix(
                    self.temporary("jbc_account_name()"), locate_source
                )
            if self.word in ('TERM.TYPE', 'TERM_TYPE', 'TERMTYPE'):
                if self.word != 'TERM.TYPE':
                    self.tafc_rejects(f"@{self.word}")
                self.uses_session = True
                self.advance()
                return self.postfix(
                    self.temporary("jbc_terminal_type()"), locate_source
                )
            if self.word in ('TTY', 'USER.TYPE'):
                self.uses_session = True
                self.advance()
                return self.postfix(
                    self.temporary("jbc_terminal_name()"), locate_source
                )
            if self.word == 'LPTRHIGH':
                self.host_only(self.current, '@LPTRHIGH')
                self.uses_report = True
                self.advance()
                return self.postfix(
                    self.temporary("jbc_lptrhigh()"), locate_source
                )
            if self.word == 'PATH':
                self.uses_session = True
                self.advance()
                return self.postfix(
                    self.temporary(
                        f"jbc_account_path({self.location(target)})"
                    ),
                    locate_source,
                )
            if self.word == 'PID':
                self.uses_session = True
                self.advance()
                return self.postfix(
                    self.temporary("jbc_process_id()"), locate_source
                )
            if self.word == 'USER.ROOT':
                self.uses_session = True
                self.advance()
                return self.postfix(
                    self.temporary("jbc_user_root()"), locate_source
                )
            if self.word == 'USERSTATS':
                self.host_only(self.current, '@USERSTATS')
                self.uses_session = True
                self.uses_userstats = True
                self.needs_arguments = True
                self.advance()
                call = f"jbc_userstats({self.location(target)})"
                return self.postfix(self.temporary(call), locate_source)
            if self.word in ('USERNO', 'USER.NO', 'USER_NO', 'UDTNO'):
                self.uses_session = True
                self.advance()
                value = self.temporary(
                    f"jbc_port_number({self.location(target)})"
                )
                return self.postfix(value, locate_source)
            if self.word in ('SENTENCE', 'COMMAND'):
                self.needs_arguments = True
                self.advance()
                return self.postfix("jbc_command_line", locate_source)
            if self.word == 'TIMEZONE':
                self.advance()
                return self.postfix(
                    self.temporary("jbc_timezone()"), locate_source
                )
            if self.word == 'PARASENTENCE':
                self.uses_session = True
                self.needs_arguments = True
                self.advance()
                return self.postfix("jbc_para_sentence()", locate_source)
            if self.word == 'DATA':
                # @DATA takes what DATA queued, a newline after each item,
                # and empties the queue (TAFC PB201214, tests/tafc/data-stack.b).
                self.advance()
                return self.postfix(
                    self.temporary("jbc_take_data()"), locate_source
                )
            if self.word not in SYSTEM_CONSTANTS:
                if self.current.kind in ('name', 'system_name'):
                    self.error(f"unsupported system variable '@{self.word}'")
                self.error("expected a system variable name")
            value = SYSTEM_CONSTANTS[self.word]
        elif self.uses_matrix(word, self.following.word):
            target = self.current
            self.advance()
            slot = self.matrix_slot(target, reading=True)
            return self.variable_expression(target, slot, locate_source)
        elif word in self.functions and self.following.word == '(':
            return self.postfix(self.function_call(), locate_source)
        elif (
            self.tafc_strict
            and word in self.functions
            and word not in self.names
        ):
            self.tafc_rejects(f"the function '{word}' without parentheses")
        elif self.is_utf_call(word):
            return self.postfix(self.utf_call(), locate_source)
        elif self.following.word == '(' and self.component_call_member(word):
            return self.postfix(
                self.component_call(self.identifier(), expression=True),
                locate_source,
            )
        elif word in self.c_functions and self.following.word == '(':
            return self.postfix(
                self.temporary(self.c_function_call()), locate_source
            )
        elif word == 'GETENV' and self.following.word == '(':
            opening = self.current
            self.advance()
            self.advance()
            name = self.expression()
            output = 'NULL'
            target = None
            if self.word == ',':
                self.advance()
                target = self.identifier()
                output = '&' + self.variable_slot(target)
            self.expect(')')
            self.record_api_call(opening, 2 if target else 1)
            value = self.temporary(f'jbc_getenv({name}, {output})')
            if target and target.word not in self.matrices:
                self.assigned.add(target.word)
                for truth in (True, False):
                    self.assignment_facts[value, truth] = {target.word}
            return self.postfix(value, locate_source)
        elif word == 'GETCWD' and self.following.word == '(':
            opening = self.current
            self.host_only(opening)
            self.uses_chdir = True
            self.advance()
            self.advance()
            target = self.identifier()
            output = '&' + self.variable_slot(target)
            self.expect(')')
            self.record_api_call(opening, 1)
            value = self.temporary(f'jbc_getcwd({output})')
            if target.word not in self.matrices:
                self.assignment_facts[value, True] = {target.word}
            return self.postfix(value, locate_source)
        elif word == 'IOCTL' and self.following.word == '(':
            return self.postfix(self.ioctl_expression(), locate_source)
        elif word == 'CALLC' and self.following.word == 'JBASESubroutineExist':
            return self.postfix(
                self.temporary(self.subroutine_exists_call()), locate_source
            )
        elif word in XML_TRANSFORMS and self.following.word == '(':
            return self.postfix(self.xml_transform_expression(), locate_source)
        elif word == 'REMOVE' and self.following.word == '(':
            return self.postfix(self.remove_expression(), locate_source)
        elif word == 'INDICES' and self.following.word == '(':
            opening = self.current
            self.advance()
            self.expect('(')
            target = self.identifier()
            if target.word in self.matrices:
                handle = self.checked_read(
                    self.matrix_slot(target, reading=True), target
                )
            else:
                handle = self.read_variable(target)
            index = 'NULL'
            if self.word == ',':
                self.advance()
                index = self.expression()
            self.expect(')')
            self.record_api_call(opening, 1 if index == 'NULL' else 2)
            call = f"jbc_indices({handle}, {index}, {self.location(opening)})"
            return self.postfix(self.temporary(call), locate_source)
        elif word == 'INMAT' and self.following.word == '(':
            opening = self.current
            if self.argument_positions and self.argument_positions[-1]:
                self.tafc_rejects("INMAT() in a later argument of a function")
            self.advance()
            self.expect('(')
            args = "0, NULL"
            if self.word != ')':
                matrix = self.checked_matrix(self.matrix_name())
                args = f"{matrix.rank}, {matrix.limits}"
            self.expect(')')
            self.record_api_call(opening, 0 if args == "0, NULL" else 1)
            return self.postfix(
                self.temporary(f"jbc_inmat({args})"), locate_source
            )
        elif word == 'READNEXT' and (
            self.following.kind == 'name' or self.following.word == '@'
        ):
            call = self.readnext_call()
            return self.postfix(
                self.temporary(f'{call} ? "1" : "0"'), locate_source
            )
        elif word in ('ASSIGNED', 'UNASSIGNED') and self.following.word == '(':
            opening = self.current
            self.advance()
            self.expect('(')
            if (
                self.current.kind != 'name'
                or self.following.word not in (')', '(', '<')
                or (
                    self.following.word == '<'
                    and self.word not in self.matrices
                    or self.following.word == '('
                    and self.component_call_member(self.word)
                )
            ):
                # An expression that is not a variable is assigned, as TAFC
                # PB201214 gives ASSIGNED(2) as 1 and UNASSIGNED(X + 1) as 0.
                # The reference applies ASSIGNED_IB to the extracted value,
                # which is always assigned. jbcc accepts only extractions,
                # as in T24 R13 RAISE.PENDING.ENTRIES, and component calls
                # such as R19's UNASSIGNED(IN.Config.getBicDetails()), whose
                # generated accessor the dump does not define (provisional).
                value = self.expression()
                self.expect(')')
                self.record_api_call(opening, 1)
                result = '"1"' if word == 'ASSIGNED' else '"0"'
                return self.postfix(
                    self.temporary(f'((void){value}, {result})'), locate_source
                )
            target = self.identifier()
            slot = self.variable_slot(target)
            self.expect(')')
            self.record_api_call(opening, 1)
            assigned = word == 'ASSIGNED'
            value = self.temporary(
                f'jbc_unassigned_value({slot}.value) ? '
                f'{chr(34) + ("0" if assigned else "1") + chr(34)} : '
                f'{chr(34) + ("1" if assigned else "0") + chr(34)}'
            )
            if target.word not in self.matrices:
                self.assignment_facts[value, assigned] = {target.word}
            return self.postfix(value, locate_source)
        elif word in ('INSERT', 'REPLACE') and self.following.word == '(':
            value = self.array_update_function()
            return self.postfix(value, locate_source)
        elif word in BUILTINS and self.following.word == '(':
            target = self.current
            if word in TAFC_MISSING_FUNCTIONS:
                self.tafc_rejects(f"the function {word}")
            self.advance()
            self.advance()
            args = []
            reuse_positions = REUSE_POSITIONS.get(word, ())
            reuse = [0, 0, 0]
            if self.word != ')':
                while True:
                    index = len(args)
                    if word == 'FILEINFO':
                        self.uses_session = True  # field 30 is the user
                    if (
                        word == 'FILEINFO'
                        and index == 0
                        and self.current.kind == 'name'
                        and self.following.word == ','
                        and self.word not in self.matrices
                    ):
                        # A bare file variable can be unassigned when probed.
                        slot = self.variable(self.identifier().word)
                        args.append(self.temporary(f"{slot}.value"))
                    elif index in reuse_positions and self.is_reuse_call():
                        args.append(self.reuse_scalar(word))
                        reuse[index] = 1
                    else:
                        self.argument_positions.append(index)
                        args.append(self.expression())
                        self.argument_positions.pop()
                    if self.word != ',':
                        break
                    self.advance()
            if self.word != ')':
                self.error("expected ')' after function arguments")
            if len(args) not in BUILTINS[word]:
                self.error(f"wrong argument count for '{word}'", target)
            if self.api_call is not None:
                form = None
                if word in ('ENCRYPT', 'DECRYPT'):
                    method = re.fullmatch(r'"([0-9]{1,4})"', args[2])
                    form = (
                        f"method {method[1]}" if method else "computed method"
                    )
                self.record_api_call(target, len(args), form=form)
            args.extend(str(reuse[i]) for i in reuse_positions)
            if word == 'CONVERT' and self.prime:
                # Prime emulation reads CONVERT(from, to, text); TAFC fixes
                # the order at compile time. Arguments are already
                # evaluated left to right into temporaries.
                args = [args[2], args[0], args[1]]
            if word in ('DELETE', 'EXTRACT'):
                indices = args[1:]
                args = [
                    args[0],
                    f"(const char *[]){{{', '.join(indices)}}}",
                    str(len(indices)),
                ]
            if word in ('CHANGE', 'EREPLACE', 'SWAP'):
                if len(args) == 3:
                    args.append('"-1"')
                if len(args) == 4:
                    args.append('"1"')
                args.append(
                    c_string(f"{word} requires integer occurrence arguments")
                )
                word = 'CHANGE'
            if word in ('FIELD', 'FIELDS', 'GROUP') and len(args) == 3:
                args.append('"1"')
            if word == 'GROUP':
                word = 'FIELD'
            if (word, len(args)) in (
                ('DROUND', 1),
                ('SMUL', 2),
                ('SDIV', 2),
                ('SADD', 2),
                ('SSUB', 2),
            ):
                args.append('NULL')
            if word == 'BITLOAD' and not args:
                args.append('NULL')
            if word == 'COMPARE' and len(args) == 2:
                args.append('"L"')
            if word in ('TRIMS', 'TRIMBS', 'TRIMFS'):
                args.append(
                    {'TRIMS': "'R'", 'TRIMBS': "'E'", 'TRIMFS': "'F'"}[word]
                )
                word = 'TRIM_ARRAY'
            if word in ('TRIMF', 'TRIMB'):
                args.extend(['" "', '"L"' if word == 'TRIMF' else '"T"'])
                word = 'TRIM'
            elif word == 'TRIM':
                if len(args) == 1:
                    args.append('" "')
                if len(args) == 2:
                    args.append('"R"')
            if word in ('MOD', 'REM'):
                args.append(c_string(f"{word} requires numeric operands"))
                word = 'MOD'
            if word in (
                "SIN",
                "COS",
                "TAN",
                "ASIN",
                "ACOS",
                "ATAN",
                "PWR",
                "SQRT",
                "EXP",
                "LN",
                "FSUB",
                "FADD",
                "FMUL",
                "FDIV",
                "FCMP",
            ):
                self.uses_math = True
            if word == "REGEXP":
                self.uses_regexp = True
            if word == "DELENV":
                self.host_only(target)
                self.uses_putenv = True
            if word in ("DIR", "GETUSERNAME", "GETUSERGROUP"):
                self.host_only(target)
                self.uses_host_info = True
            if word == "CALLONEXIT":
                self.uses_callonexit = True
            if word == "PUTENV":
                self.host_only(target)
                self.uses_putenv = True
            if word == "CHDIR":
                self.host_only(target)
                self.uses_chdir = True
            if word == "SENTENCE":
                self.needs_arguments = True
                if not args:
                    args.append("NULL")
                args.append(self.location(target))
            if word in ("KEYIN", "IN"):
                self.host_only(target)
                self.terminal = True
                word = "KEYIN"
                args.append(self.location(target))
            if word in (
                "TIMESTAMP",
                "MAKETIMESTAMP",
                "LOCALDATE",
                "LOCALTIME",
                "TIMEDIFF",
                "CHANGETIMESTAMP",
            ):
                self.uses_timestamp = True
            if word == "SYSTEM":
                self.host_only(target)
                self.terminal = True
                self.uses_session = True
                self.needs_arguments = True
            if word in (
                "JBASECOREDUMP",
                "VALIDATE_PRODUCT_LICENSE",
                "DATELOCALETOGREGORIAN",
                "DATEGREGORIANTOLOCALE",
                "CHECKSUM",
                "LN",
                "EXP",
                "SQRT",
                "PWR",
                "RND",
                "BITOR",
                "BITAND",
                "BITNOT",
                "BITXOR",
                "DTX",
                "LATIN1",
                "DROUND",
                "MATCHFIELD",
                "COMPARE",
                "FILEINFO",
                "CHANGE",
                "DELETE",
                "EXTRACT",
                "TIMEDATE",
                "TIMESTAMP",
                "MAKETIMESTAMP",
                "LOCALDATE",
                "LOCALTIME",
                "TIMEDIFF",
                "UNIQUEKEY",
                "TIME",
                "DATE",
                "ITYPE",
                "ICONV",
                "ICONVS",
                "OCONV",
                "OCONVS",
                "TRIM",
                "ABS",
                "ABSS",
                "FSUB",
                "NEG",
                "NEGS",
                "ADDS",
                "SUBS",
                "MULS",
                "SMUL",
                "SDIV",
                "DIVS",
                "DIV",
                "MOD",
                "SUM",
                "SUMMATION",
                "LEFT",
                "RIGHT",
                "FOLD",
                "SUBSTRINGS",
                "CHAR",
                "FIELD",
                "FIELDS",
                "FMT",
                "FMTS",
                "INDEX",
                "SPACE",
                "SPACES",
                "STR",
                "INT",
                "SIN",
                "COS",
                "SYSTEM",
                "TAN",
                "ASIN",
                "ACOS",
                "ATAN",
                "FADD",
                "FMUL",
                "FDIV",
                "FCMP",
                "SADD",
                "SSUB",
                "SCMP",
                "BITSET",
                "BITRESET",
                "BITCHANGE",
                "BITCHECK",
                "MODS",
                "CHARS",
                "STRS",
                "CHANGETIMESTAMP",
                "TRANS",
                "XLATE",
            ):
                args.append(self.location(target))
            if word in ('ENCRYPT', 'DECRYPT'):
                args.extend(
                    (str(int(word == 'DECRYPT')), self.location(target))
                )
                word = 'CRYPT'
            if word in ('TRANS', 'XLATE'):
                self.uses_hashed_files = True
            if word == 'XLATE':
                word = 'TRANS'
            if word == 'LOWCASE':
                word = 'DOWNCASE'
            elif word == 'DQUOTE':
                word = 'QUOTE'
            elif word in ('BYTELEN', 'LENDP'):
                word = 'LEN'
            elif word == 'LENSDP':
                word = 'LENS'
            elif word == 'ISALPHA':
                word = 'ALPHA'
            elif word == 'COMPARE':
                word = 'COMPARE_STRINGS'
            value = self.temporary(f"jbc_{word.lower()}({', '.join(args)})")
            if word == 'NOT':
                for truth in (True, False):
                    if (args[0], truth) in self.assignment_facts:
                        self.assignment_facts[value, not truth] = (
                            self.assignment_facts[args[0], truth]
                        )
        elif word == 'IF' and word not in self.assigned:
            return self.postfix(self.conditional_expression(), locate_source)
        elif (
            self.current.kind == 'name'
            and self.following.word in STEP_OPERATORS
        ):
            target = self.identifier()
            return self.variable_expression(
                target, self.variable(target.word), locate_source
            )
        elif self.component_constant(word):
            access, _, literal, owner = self.component_members[word.casefold()]
            self.check_component_access(self.current, access, owner)
            value = c_string(literal)
        elif self.current.kind == 'name':
            value = self.read_variable(
                self.current, possible_function=self.following.word == '('
            )
        elif self.current.kind == 'number':
            whole, dot, fraction = word.partition('.')
            # TAFC PB201214 keeps a literal with a point as written (.5,
            # 1.50) and writes an integer without leading zeros (007 is 7)
            # (tests/tafc/literals-and-trim.b).
            if dot and self.tafj_literals:
                fraction = fraction.rstrip('0')
                word = (whole.lstrip('0') or '0') + (
                    dot + fraction if fraction else ''
                )
            value = NumericConstant(
                c_string(word if dot else (whole.lstrip('0') or '0')),
                Fraction(word if word[0] != '.' else '0' + word),
            )
        elif self.current.kind == 'string':
            value = long_string(word[1:-1], self.encoding)
        else:
            self.error(
                "expected a variable, integer, string or parenthesized expression"
            )
        self.advance()
        return self.postfix(value, locate_source)

    def variable_expression(self, target, slot, locate_source=False):
        if self.word in STEP_OPERATORS:
            operator = self.current
            self.advance()
            value = self.step_value(target, operator, slot, postfix=True)
        else:
            value = self.checked_read(slot, target)
        return self.postfix(value, locate_source)

    def postfix(self, value, locate_source=False):
        while self.current.kind == 'array_open' or self.word == '[':
            if self.word == '[':
                location = self.location(self.current)
                args = self.bracket_arguments(1, 3)
                operands = ", ".join(args)
                if len(args) == 1:
                    value = self.temporary(
                        f"jbc_right({value}, {operands}, {location})"
                    )
                elif len(args) == 2:
                    value = self.temporary(
                        f"jbc_substring({value}, {operands}, {location}, NULL)"
                    )
                else:
                    value = self.temporary(
                        f"jbc_field({value}, {operands}, {location})"
                    )
            else:
                if locate_source:
                    break
                indices = self.array_indices()
                value = self.temporary(f"jbc_array({value}, {indices}, NULL)")
        return value

    def bracket_arguments(self, minimum, maximum):
        self.expect('[')
        args = [self.expression()]
        while len(args) < minimum or (len(args) < maximum and self.word == ','):
            self.expect(',')
            args.append(self.expression())
        self.expect(']')
        return args

    def index_expressions(self):
        token = self.current
        self.advance()
        indices = [self.expression()]
        while self.word == ',':
            self.advance()
            indices.append(self.expression())
        if self.current.kind != 'array_close' or len(indices) > 3:
            self.error("expected one to three dynamic-array indices", token)
        self.advance()
        return indices

    def assignment_indices(self):
        if self.word != '<':
            return None
        if self.current.kind != 'array_open':
            # A spaced < on an assignment target opens a selector. Mark its
            # terminator before parsing the indices with expression precedence.
            depth = 0
            for i, token in enumerate(self.tokens):
                if (
                    token.word in ('\n', '')
                    or (depth == 0 and token.word in ('THEN', 'ELSE'))
                    or (token.word == ';' and token.kind == 'symbol')
                ):
                    self.error(
                        "expected closing '>' for dynamic-array assignment"
                    )
                if token.kind == 'array_open' or token.word in ('(', '['):
                    depth += 1
                elif token.kind == 'array_close' or token.word in (')', ']'):
                    depth -= 1
                elif depth == 0 and token.word in ('>', '>='):
                    self.tokens[i] = token._replace(
                        kind='array_close', word='>'
                    )
                    if token.word == '>=':
                        self.tokens.insert(
                            i + 1,
                            token._replace(word='=', column=token.column + 1),
                        )
                    break
        return self.array_indices()

    def array_indices(self):
        indices = self.index_expressions()
        return f'(const char *[]){{{", ".join(indices)}}}, {len(indices)}'

    def is_reuse_call(self):
        return (
            self.word == 'REUSE'
            and self.following.word == '('
            and 'REUSE' not in self.functions
            and 'REUSE' not in self.matrices
        )

    def reuse_scalar(self, context=None):
        wrapper = self.current
        self.advance()
        self.expect('(')
        scalar = self.expression()
        self.expect(')')
        self.record_api_call(wrapper, 1)
        if context is None:
            context = REUSE_OPERATORS.get(
                self.word, ('an infix expression', None)
            )[0]
        message = c_string(f"REUSE in {context} requires a scalar")
        return self.temporary(
            f"jbc_reuse_scalar({scalar}, {message}, {self.location(wrapper)})"
        )

    def expression(
        self, minimum=1, colon_stops=(), locate_source=False, format_stops=()
    ):
        reuse_left = self.is_reuse_call()
        if reuse_left:
            left = self.reuse_scalar()
            if (
                self.word not in REUSE_OPERATORS
                or minimum > PRECEDENCE[self.word]
            ):
                # Elsewhere REUSE of a value is the value, as TAFC PB201214
                # gives REUSE(2) + 3 as 5 (tests/tafc/reuse-scalars.b).
                reuse_left = False
        else:
            left = self.primary(locate_source)
        return self.expression_tail(
            left, minimum, colon_stops, locate_source, reuse_left, format_stops
        )

    def is_format_mask(self):
        if self.current.kind in ('string', 'number'):
            return True
        if self.current.kind != 'name' or self.word in FORMAT_BOUNDARIES:
            return False
        if self.following.word == '(':
            return self.word in self.matrices
        return self.word in self.names or self.has_unstructured_jumps

    def missing_concat_operand(self):
        if self.current.kind == 'array_close' or self.word in (
            '',
            ':',
            ',',
            ')',
            ']',
            ';',
            '\n',
        ):
            return True
        if self.word in PRECEDENCE:
            return self.word not in ('+', '-')
        # jbccom's grammar ends an expression at a colon (resultant ':'), so
        # a reserved word after one, not called, starts the next clause:
        # EXECUTE 'X': PASSLIST L passes L (T24 EB.COMPILE).
        if (
            not self.tafj_syntax
            and self.current.kind == 'name'
            and self.word in RESERVED_WORDS
            and self.following.word != '('
        ):
            return True
        # IN with a parenthesized operand can also be a statement delimiter.
        if (
            self.word == 'IN'
            and self.following.word == '('
            and self.tokens[1].word == ')'
        ):
            return False
        return (
            self.word in FORMAT_BOUNDARIES
            and self.word not in self.names
            and self.word not in self.matrices
            and self.word not in self.functions
        )

    def expression_tail(
        self,
        left,
        minimum=1,
        colon_stops=(),
        locate_source=False,
        reuse_left=False,
        format_stops=(),
    ):
        while self.current.kind not in ('array_open', 'array_close'):
            operator = self.word
            token = self.current
            precedence = PRECEDENCE.get(operator)
            if precedence is None:
                if (
                    minimum > FORMAT_PRECEDENCE
                    or operator in format_stops
                    or not self.is_format_mask()
                ):
                    break
                mask = self.primary()
                left = self.temporary(
                    f"jbc_fmt({left}, {mask}, {self.location(token)})"
                )
                continue
            concatenating = operator in CONCATENATION
            if precedence < minimum or (
                concatenating and self.following.word in colon_stops
            ):
                break
            self.advance()
            if concatenating and self.missing_concat_operand():
                self.omitted_concatenations += 1
                continue
            if operator in LOGICAL:
                left = self.logical_expression(
                    left, operator, colon_stops, locate_source, format_stops
                )
                continue
            reuse_operator = REUSE_OPERATORS.get(operator)
            reuse_right = reuse_operator and self.is_reuse_call()
            if reuse_right:
                context, _ = reuse_operator
                right = self.reuse_scalar(context)
                if PRECEDENCE.get(self.word, 0) > precedence:
                    # A tighter operator after it takes the value: TAFC
                    # gives 2 * REUSE(3) ^ 4 as 162.
                    right = self.expression_tail(
                        right,
                        precedence + 1,
                        colon_stops,
                        locate_source,
                        False,
                        format_stops,
                    )
                    reuse_right = False
            else:
                right = self.expression(
                    precedence + 1, colon_stops, locate_source, format_stops
                )
            if reuse_left or reuse_right:
                _, function = reuse_operator
                left = self.temporary(
                    f"{function}{left}, {right}, {int(reuse_left)}, "
                    f"{int(reuse_right)}, {self.location(token)})"
                )
                reuse_left = False
                continue
            if operator in COMPARISONS:
                call = f'(jbc_compare({left}, {right}, jbc_precision) {COMPARISONS[operator]} 0 ? "1" : "0")'
            elif operator in ('MATCH', 'MATCHES'):
                call = f"jbc_matches({left}, {right})"
            elif operator in ('^', '**'):
                self.uses_math = True
                call = f"jbc_pwr({left}, {right}, {self.location(token)})"
                folded = fold_constants(operator, left, right)
                if folded is not None:
                    left = NumericConstant(self.temporary(call), folded)
                    continue
            elif concatenating:
                call = f"jbc_concat({left}, {right})"
            else:
                if (
                    operator == '/'
                    and isinstance(left, NumericConstant)
                    and isinstance(right, NumericConstant)
                    and right.value == 0
                ):
                    self.error("constant expression divides by 0", token)
                folded = fold_constants(operator, left, right)
                left = self.arithmetic(token, left, right, operator)
                if folded is not None:
                    left = NumericConstant(left, folded)
                continue
            left = self.temporary(call)
        return left

    def logical_expression(
        self, left, operator, colon_stops, locate_source, format_stops
    ):
        result = self.temporary(f'jbc_truth({left}) ? "1" : "0"')
        evaluate_at = '0' if operator in ('OR', '!') else '1'
        self.emit(f"if (*{result} == '{evaluate_at}') {{")
        self.depth += 1
        # A call on the skipped path cannot definitely initialize an argument.
        before = self.assigned.copy()
        both = evaluate_at == '1'  # AND needs both true, OR needs both false.
        left_facts = self.assignment_facts.get((left, both), set())
        self.assigned.update(left_facts)
        right = self.expression(
            PRECEDENCE[operator] + 1, colon_stops, locate_source, format_stops
        )
        facts = left_facts | self.assignment_facts.get((right, both), set())
        if facts:
            self.assignment_facts[result, both] = facts
        self.assigned = before
        self.emit(f'{result} = jbc_truth({right}) ? "1" : "0";')
        self.depth -= 1
        self.emit("}")
        return result

    def conditional_expression(self):
        self.advance()
        condition = self.expression()
        self.expect('THEN')
        result = self.temporary("NULL")
        before = self.assigned.copy()
        self.emit(f"if (jbc_truth({condition})) {{")
        self.depth += 1
        self.assigned.update(self.assignment_facts.get((condition, True), ()))
        yes = self.expression()
        self.expect('ELSE')
        self.emit(f"{result} = {yes};")
        yes_assigned = self.assigned
        self.depth -= 1
        self.emit("} else {")
        self.depth += 1
        self.assigned = before.union(
            self.assignment_facts.get((condition, False), ())
        )
        # The reference grammar gives ELSE the left-associative precedence of ^.
        no = self.expression(PRECEDENCE['^'] + 1)
        self.emit(f"{result} = {no};")
        self.depth -= 1
        self.emit("}")
        no_assigned = self.assigned
        self.assigned = yes_assigned & no_assigned
        for truth in (True, False):
            yes_facts = yes_assigned.union(
                self.assignment_facts.get((yes, truth), ())
            )
            no_facts = no_assigned.union(
                self.assignment_facts.get((no, truth), ())
            )
            facts = (yes_facts & no_facts) - self.assigned
            if facts:
                self.assignment_facts[result, truth] = facts
        return result

    def temporary(self, call):
        name = f"expr_{self.temporaries}"
        self.temporaries += 1
        self.emit(f"const char *{name} = {call};")
        return name

    def arithmetic(self, token, left, right, op):
        location = self.location(token)
        return self.temporary(
            f"jbc_operator('{op}', {left}, {right}, {location})"
        )

    def clause(self, opening, inline_stops=None):
        if self.word == 'END' and not self.statement_boundary_is_target():
            self.advance()
            return
        # A multiline arm has its own END. An inline arm can also end
        # where the enclosing loop resumes.
        self.depth += 1
        if self.word == '\n':
            self.advance()
            self.sequence({'END'}, opening)
            self.expect('END')
        else:
            stops = (inline_stops or {'ELSE', '\n'}) | (
                self.statement_stops & LOOP_BOUNDARIES
            )
            self.sequence(stops, opening)
        self.depth -= 1

    def conditional(self):
        opening = self.current
        self.advance()
        condition = self.expression()
        self.conditional_arms(opening, f"jbc_truth({condition})", condition)

    def conditional_arms(
        self, opening, condition, expression=None, default_else=None
    ):
        if opening.word == 'MATREAD' and self.word == 'LOCKED':
            # MATREAD takes no lock, so TAFC PB201214 compiles a LOCKED
            # clause that never runs.
            self.advance()
            before = self.assigned.copy()
            self.emit("if (0) {")
            self.clause(opening, {'THEN', 'ELSE', '\n'})
            self.emit("}")
            self.assigned = before
        if self.word not in ('THEN', 'ELSE'):
            self.error("expected THEN or ELSE")
        inverted = self.word == 'ELSE'
        self.advance()
        self.emit(f"if ({'!' if inverted else ''}{condition}) {{")
        before = self.assigned.copy()
        before_maybe = self.maybe_assigned.copy()
        self.assigned.update(
            self.assignment_facts.get((expression, not inverted), ())
        )
        self.clause(opening)
        taken = self.assigned
        taken_maybe = self.maybe_assigned
        self.assigned = before
        self.maybe_assigned = before_maybe
        self.assigned.update(
            self.assignment_facts.get((expression, inverted), ())
        )
        if not inverted and self.word == 'ELSE':
            self.advance()
            self.emit("} else {")
            # Only an enclosing one-line arm can take an ELSE after this one.
            waiting = 'ELSE' in self.statement_stops
            self.clause(opening, None if waiting else {'\n'})
        elif not inverted and default_else is not None:
            self.emit("} else {")
            self.depth += 1
            default_else()
            self.depth -= 1
        # A later guard can protect a read after conditional initialization.
        possible = taken | self.assigned
        if expression in ('""', '"0"', '"1"'):
            if (expression == '"1"') != inverted:
                possible, self.maybe_assigned = taken, taken_maybe
            else:
                possible = self.assigned
        else:
            self.maybe_assigned.update(taken_maybe)
        self.assigned = taken & self.assigned
        # CLEAR anticipates names even when no variable slot exists yet.
        self.maybe_assigned.update(
            (possible - self.assigned) & self.names.keys()
        )
        self.emit("}")

    def variable_slot(self, token):
        if token.word in self.matrices:
            return self.matrix_slot(token)
        return self.variable(token.word)

    def change_or_convert_statement(self):
        change = self.word != 'CONVERT'
        self.advance()
        search = self.expression()
        if change and self.word == 'WITH':
            self.advance()
        else:
            self.expect('TO')
        replacements = self.expression()
        self.expect('IN')
        target = self.identifier()
        slot = self.variable_slot(target)
        scalar = target.word not in self.matrices
        if (
            scalar
            and target.word not in self.assigned
            and target.word not in self.maybe_assigned
            and not self.has_unstructured_jumps
        ):
            # CONVERT and CHANGE read their target, so --defer-unassigned-reads
            # applies, as in R19 IN2BMT's CONVERT ... IN V$DISPLAY.VAL.
            self.unassigned_read(target, f"unassigned variable '{target.word}'")
        indices = (
            self.array_indices() if self.current.kind == 'array_open' else None
        )
        value = self.checked_read(slot, target)
        if indices:
            value = self.temporary(f"jbc_array({value}, {indices}, NULL)")
        if change:
            value = self.temporary(
                f"jbc_change_substrings({value}, {search}, {replacements}, -1, 1)"
            )
        else:
            value = self.temporary(
                f"jbc_convert({value}, {search}, {replacements})"
            )
        if indices:
            value = self.temporary(
                f"jbc_array({slot}.value, {indices}, {value})"
            )
        self.emit(f"jbc_assign_value(&{slot}, {value});")
        if scalar:
            self.assigned.add(target.word)

    def array_update_function(self):
        target = self.current
        self.advance()
        self.expect('(')
        source = self.expression()
        self.expect(',')
        indices = [self.expression()]
        while self.word == ',' and len(indices) < 3:
            self.advance()
            indices.append(self.expression())
        if self.word == ',' and len(indices) == 3:
            self.advance()
        else:
            self.expect(';')
        value = self.expression()
        self.expect(')')
        self.record_api_call(target, len(indices) + 2)
        positions = ", ".join(indices)
        inserting = int(target.word == 'INSERT')
        return self.temporary(
            f"jbc_update_array({source}, {value}, (const char *[]){{{positions}}}, "
            f"{len(indices)}, {inserting}, {self.location(target)})"
        )

    def ins_statement(self):
        self.advance()
        value = self.expression()
        self.expect('BEFORE')
        target = self.identifier()
        slot = self.variable_slot(target)
        if self.current.kind != 'array_open':
            self.error("expected dynamic-array indices after INS target")
        indices = self.array_indices()
        self.emit(
            f"jbc_ins(&{slot}, {value}, {indices}, {self.location(target)});"
        )
        if target.word not in self.matrices:
            self.assigned.add(target.word)

    def del_statement(self):
        self.advance()
        target = self.identifier()
        slot = self.variable_slot(target)
        if (
            target.word not in self.matrices
            and target.word not in self.assigned
            and not self.has_unstructured_jumps
        ):
            self.unassigned_read(target, f"unassigned variable '{target.word}'")
        if self.current.kind != 'array_open':
            self.error("expected dynamic-array indices after DEL target")
        indices = self.array_indices()
        self.emit(
            f"jbc_del(&{slot}, {indices}, {c_string(target.word)}, {self.location(target)});"
        )

    def remove_source_slot(self, source):
        if (
            source.word not in self.matrices
            and source.word not in self.assigned
            and source.word not in self.maybe_assigned
            and not self.has_unstructured_jumps
        ):
            self.unassigned_read(source, f"unassigned variable '{source.word}'")
        return self.variable_slot(source)

    def remove_expression(self):
        opening = self.current
        self.advance()
        self.expect('(')
        token = self.current
        if self.word in self.matrices:
            slot = self.matrix_slot(self.identifier())
            if self.word == ',':
                source = '&' + slot
            else:
                value = self.expression_tail(
                    self.postfix(self.checked_read(slot, token))
                )
                source = self.value_argument(value)
        elif token.kind == 'name' and self.following.word == ',':
            source = '&' + self.remove_source_slot(self.identifier())
        else:
            source = self.value_argument(self.expression())
        self.expect(',')
        status = self.identifier()
        setting = self.variable_slot(status)
        self.expect(')')
        self.record_api_call(opening, 2)
        if status.word not in self.matrices:
            self.assigned.add(status.word)
        return self.temporary(
            f"jbc_remove(NULL, {source}, &{setting}, "
            f"{c_string(token.word)}, {self.location(token)})"
        )

    def remove_statement(self):
        self.advance()
        target = self.identifier()
        out = self.variable_slot(target)
        self.expect('FROM')
        source = self.identifier()
        array = self.remove_source_slot(source)
        self.expect('SETTING')
        status = self.identifier()
        setting = self.variable_slot(status)
        self.emit(
            f"jbc_remove(&{out}, &{array}, &{setting}, "
            f"{c_string(source.word)}, {self.location(source)});"
        )
        self.assigned.update((target.word, status.word))

    def find_statement(self):
        opening = self.current
        self.advance()
        needle = self.expression()
        self.expect('IN')
        source = self.expression()
        occurrence = '"1"'
        if self.word == ',':
            self.advance()
            occurrence = self.expression()
        self.expect('SETTING')
        slots = []
        targets = []
        while True:
            target = self.identifier()
            slots.append('&' + self.variable_slot(target))
            targets.append(target.word)
            if self.word != ',':
                break
            if len(slots) == 3:
                self.error(
                    f"{opening.word} accepts at most three SETTING variables"
                )
            self.advance()
        slots.extend(['NULL'] * (3 - len(slots)))
        # A miss leaves the slots untouched. Reads still check them at runtime.
        self.assigned.update(targets)
        substring = int(opening.word == 'FINDSTR')
        call = (
            f"jbc_find({substring}, {needle}, {source}, {occurrence}, {', '.join(slots)}, "
            f"{self.location(opening)})"
        )
        self.conditional_arms(opening, call)

    def statement_word(self, word):
        """The current word starts statement word, not an assignment to a
        variable or matrix of that name."""
        return (
            self.word == word
            and self.current.kind == 'name'
            and (
                self.following is None
                or self.following.word not in ASSIGNMENT_PREFIXES
            )
            and not (self.word in self.matrices and self.following.word == '(')
        )

    def groupstore_statement(self):
        # GROUPSTORE from IN to USING start, replace{, delimiter} (guide).
        opening = self.current
        self.advance()
        value = self.expression()
        self.expect('IN')
        target = self.identifier()
        slot = self.variable_slot(target)
        self.expect('USING')
        start = self.expression()
        self.expect(',')
        replace = self.expression()
        delimiter = '"\\376"'
        if self.word == ',':
            self.advance()
            delimiter = self.expression()
        self.emit(
            f"jbc_assign_value(&{slot}, jbc_groupstore(jbc_read(&{slot}, "
            f"{c_string(target.word)}, {self.location(target)}), {value}, {start}, "
            f"{replace}, {delimiter}, {self.location(opening)}));"
        )
        if target.word not in self.matrices:
            self.assigned.add(target.word)

    def locate_statement(self):
        opening = self.current
        self.advance()
        if self.word == '(' and self.locate_function_ahead():
            self.locate_function(opening)
            return
        needle = self.expression()
        self.expect('IN')
        source = self.expression(locate_source=True)
        coordinates = []
        if self.current.kind == 'array_open':
            coordinates = self.index_expressions()
        start = None
        if self.word == ',':
            if not self.prime and len(coordinates) == 3:
                self.error(
                    "LOCATE with both a subvalue start and a separate start is unsupported"
                )
            self.advance()
            start = self.expression()
        order = '""'
        if self.word == 'BY':
            self.advance()
            order = self.expression()
        self.expect('SETTING')
        target = self.identifier()
        self.locate_call(
            opening, needle, source, coordinates, start, order, target
        )

    def locate_function_ahead(self):
        """True when LOCATE( starts the function form, LOCATE(x, A; pos),
        rather than a parenthesized needle: a ';' at the top level of the
        parentheses."""
        depth = 1
        for token in self.tokens:
            if token.word in ('(', '['):
                depth += 1
            elif token.word in (')', ']'):
                depth -= 1
                if not depth:
                    return False
            elif token.word == ';' and depth == 1:
                return True
            elif token.word == '\n':
                return False
        return False

    def locate_function(self, opening):
        # LOCATE(needle, array{, field{, value}}; position{; order}). The
        # coordinates mean the same as in LOCATE needle IN array<...>.
        self.advance()
        needle = self.expression()
        self.expect(',')
        source = self.expression()
        coordinates = []
        while self.word == ',':
            self.advance()
            coordinates.append(self.expression())
        if len(coordinates) > 3:
            self.error("LOCATE takes at most three coordinates")
        self.expect(';')
        target = self.identifier()
        order = '""'
        if self.word == ';':
            self.advance()
            order = self.expression()
        self.expect(')')
        self.locate_call(
            opening, needle, source, coordinates, None, order, target
        )

    def locate_call(
        self, opening, needle, source, coordinates, start, order, target
    ):
        if target.word in self.matrices:
            slot = self.matrix_slot(target)
        else:
            slot = self.variable(target.word)
            self.assigned.add(target.word)
        # The runtime reads the coordinates as the emulation does, as TAFC
        # decides LOCATE at run time (TAFC-CROSSCHECK.md section 1).
        if coordinates:
            array = f"(const char *[]){{{', '.join(coordinates)}}}"
        else:
            array = 'NULL'
        call = (
            f"jbc_locate_at({needle}, {source}, {array}, {len(coordinates)}, "
            f"{start or chr(34) + '1' + chr(34)}, {order}, &{slot}, "
            f"{self.location(opening)})"
        )
        self.conditional_arms(opening, call)

    def delete_statement(self):
        opening = self.current
        self.advance()
        handle, key = self.file_key()
        setting = self.file_setting()
        self.file_error_and_lock_arms(
            opening, f"jbc_delete_record({handle}, {key}, {setting})", setting
        )

    def clearfile_statement(self):
        opening = self.current
        self.advance()
        handle = self.optional_file_handle()
        setting = self.file_setting()
        self.file_error_and_lock_arms(
            opening, f"jbc_clear_file({handle}, {setting})", setting
        )

    def handle_name(self, start=None):
        """The name TAFC gives a file variable in NOT_FILE_VAR: the
        variable's, or (UNKNOWN) for the default file or an expression."""
        if (
            start is not None
            and self.previous == start
            and start.kind == "name"
        ):
            self.file_handle_name = c_string(start.word)
        else:
            self.file_handle_name = c_string('(UNKNOWN)')

    def file_handle_expression(self):
        start = self.current
        handle = self.expression()
        self.handle_name(start)
        return handle

    def optional_file_handle(self):
        if self.word in OUTPUT_END or self.word in (
            '',
            'SETTING',
            'ON',
            'LOCKED',
        ):
            self.handle_name()
            return "jbc_default_file.value"
        self.file_handle_name = c_string(
            self.word if self.following.word != '(' else '(UNKNOWN)'
        )
        target = self.identifier()
        if target.word in self.matrices:
            return self.checked_read(
                self.matrix_slot(target, reading=True), target
            )
        return self.read_variable(target)

    def file_lock_statement(self):
        opening = self.current
        self.advance()
        handle = self.optional_file_handle()
        if opening.word == 'FILEUNLOCK':
            self.file_error_arm(opening, f"jbc_fileunlock({handle})", 'NULL')
        else:
            setting = self.file_setting()
            self.file_error_and_lock_arms(
                opening, f"jbc_filelock({handle}, {setting})", setting
            )

    def file_error_and_lock_arms(self, opening, call, setting):
        before = self.assigned.copy()
        switch = len(self.body)
        self.emit(f"switch ({call}) {{")
        self.emit("case 0: break;")
        self.emit("default: {")
        if self.word == 'ON':
            self.advance()
            self.expect('ERROR')
            self.clause(opening, {'LOCKED', 'ELSE', '\n'})
            self.assigned = before.copy()
        elif setting == "NULL":
            self.emit(f'    {self.file_failed(opening)}')
        self.emit("    break;")
        self.emit("}")
        if self.word == 'LOCKED':
            self.advance()
            self.emit("case JBC_LOCKED: {")
            self.emit("    jbc_file_result(JBC_LOCKED);")
            if setting != "NULL":
                self.emit(f'    jbc_assign_value({setting}, "-2");')
            self.clause(opening)
            self.emit("    break;")
            self.emit("}")
            self.assigned = before
        elif opening.word == 'FILELOCK':
            # Without LOCKED it waits for another process (the runtime
            # clears the flag).
            self.body[switch] = (
                f"jbc_lock_waits = 1; {self.body[switch].lstrip()}"
            )
        self.emit("}")

    def file_error_arm(self, opening, call, setting):
        if self.word == 'ON':
            self.advance()
            self.expect('ERROR')
            self.emit(f"if (!{call}) {{")
            before = self.assigned.copy()
            self.clause(opening)
            self.assigned &= before
            self.emit("}")
        elif setting == "NULL":
            self.emit(f'if (!{call}) {self.file_failed(opening)}')
        else:
            self.emit(f"{call};")

    def at_program_end(self):
        """Whether only END and line ends are left in the source."""
        for token in (self.current, *self.tokens):
            if token.kind == 'eof':
                return True
            if token.kind != 'newline' and token.word != 'END':
                return False
        return True

    def file_failed(self, opening):
        """A failed file statement without ON ERROR: TAFC PB201214 stops with
        NOT_FILE_VAR when the variable holds no file (tests/tafc/
        runtime-errors.b), and jbcc reports other failures."""
        return f"jbc_file_failed({self.file_failure_arguments(opening)});"

    def file_failure_arguments(self, opening):
        name = getattr(self, 'file_handle_name', None) or c_string('(UNKNOWN)')
        if opening.word in SEQUENTIAL_CHECKED:
            name = 'NULL'
        return f'{name}, "{opening.word} failed", {self.location(opening)}'

    def file_setting(self):
        setting = "NULL"
        if self.word == 'SETTING':
            self.advance()
            target = self.identifier()
            setting = '&' + self.variable_slot(target)
            self.assigned.add(target.word)
        return setting

    def callj_statement(self):
        opening = self.current
        self.advance()
        class_name = self.temporary(self.expression())
        self.expect(',')
        method = self.temporary(self.expression())
        self.expect(',')
        argument = self.temporary(self.expression())
        self.expect('SETTING')
        target = self.identifier()
        result = '&' + self.variable_slot(target)
        self.assigned.add(target.word)
        call = f"jbc_callj({class_name}, {method}, {argument}, {result}, {self.location(opening)})"
        self.file_error_arm(opening, call, result)

    def transaction_statement(self):
        opening = self.current
        self.advance()
        name = opening.word
        sync = False
        note = 'NULL'
        if name == 'TRANSACTION':
            name += ' ' + self.word
            self.tafc_rejects(f"{name}", opening)
            self.advance()
        else:
            sync = name == 'TRANSTART' and self.word == 'SYNC'
            if sync:
                self.advance()
            if self.word not in OUTPUT_END and self.word not in ('', 'THEN'):
                note = self.expression()
        message = c_string(f"{name} requires a transaction backend")
        call = f"jbc_transaction({int(sync)}, {note}, {self.location(opening)}, {message})"
        if name == 'TRANSACTION ABORT':
            self.emit(call + ";")
        else:
            self.conditional_arms(opening, call)

    def execute_statement(self, stops):
        opening = self.current
        self.host_only(opening)
        self.advance()
        self.uses_execute = self.uses_hashed_files = True
        clauses = (
            'CAPTURING',
            'RETURNING',
            'SETTING',
            'RTNLIST',
            'PASSLIST',
            'PASSDATA',
            'RTNDATA',
        )
        command = self.expression(format_stops=clauses)
        outputs = {}
        assigned = []
        while self.word in clauses:
            clause = 'RETURNING' if self.word == 'SETTING' else self.word
            if clause in outputs:
                self.error(f"duplicate {clause} clause")
            self.advance()
            if clause == 'PASSDATA':
                outputs[clause] = self.expression(format_stops=clauses)
                continue
            if clause == 'PASSLIST':
                # Without an expression, the default select list, which
                # the child shares anyway.
                if (
                    self.word
                    and self.word not in OUTPUT_END
                    and self.word not in stops
                    and self.word not in clauses
                ):
                    outputs[clause] = self.expression(format_stops=clauses)
                continue
            if clause == 'RTNLIST':
                if (
                    not self.word
                    or self.word in OUTPUT_END
                    or self.word in stops
                    or self.word in clauses
                ):
                    outputs[clause] = "&jbc_select_lists[0]"
                    continue
                if self.current.kind in ('number', 'string'):
                    outputs[clause] = self.value_argument(self.primary())
                    continue
            target = self.identifier()
            outputs[clause] = '&' + self.variable_slot(target)
            assigned.append(target.word)
        self.assigned.update(assigned)
        self.emit(
            f"jbc_execute({command}, {outputs.get('CAPTURING', 'NULL')}, "
            f"{outputs.get('RETURNING', 'NULL')}, {outputs.get('RTNLIST', 'NULL')}, "
            f"{outputs.get('PASSLIST', 'NULL')}, "
            f"{outputs.get('PASSDATA', 'NULL')}, {outputs.get('RTNDATA', 'NULL')}, "
            f"{self.location(opening)});"
        )

    def tape_unit(self):
        if self.word != 'UNIT':
            return None
        self.advance()
        self.expect('(')
        unit = self.expression()
        self.expect(')')
        return unit

    def tape_channel(self, unit, keywords=('ON', 'FROM')):
        if self.word not in keywords:
            return unit if unit is not None else '"0"'
        self.advance()
        if unit is None:
            return self.expression()
        # The reference generator uses UNIT in preference to a trailing channel.
        self.ignored_expression()
        return unit

    def ignored_expression(self):
        before = self.assigned.copy()
        self.emit("if (0) {")
        self.depth += 1
        self.emit(f"(void){self.expression()};")
        self.depth -= 1
        self.emit("}")
        self.assigned = before

    def tape_statement(self):
        opening = self.current
        self.advance()
        unit = self.tape_unit()
        if opening.word == 'READT':
            target = self.identifier()
            slot = self.variable_slot(target)
            channel = self.tape_channel(unit)
            self.assigned.add(target.word)
            call = f"jbc_readt(&{slot}, {channel}, {self.location(opening)})"
        elif opening.word == 'WRITET':
            record = self.temporary(self.expression())
            # jbccom's tape channel is ON or FROM (on_from); the guide's TO
            # is TAFJ syntax.
            channel = self.tape_channel(
                unit,
                ('ON', 'TO', 'FROM') if self.tafj_syntax else ('ON', 'FROM'),
            )
            call = f"jbc_writet({record}, {channel}, {self.location(opening)})"
        else:
            channel = self.tape_channel(unit)
            call = f"jbc_{opening.word.lower()}({channel}, {self.location(opening)})"
        self.conditional_arms(opening, call)

    def sequential_statement(self):
        opening = self.current
        self.host_only(opening)
        op = opening.word
        self.advance()
        self.uses_sequential = True
        if op in ('OPENSEQ', 'OPENDEV', 'OSOPEN'):
            osopen = op == 'OSOPEN'
            existing = self.word == 'EXISTING'
            if existing:
                self.advance()
            append = self.word == 'APPEND'
            if append:
                self.advance()
            path = self.expression()
            name = 'NULL'
            if self.word == ',':
                self.advance()
                path = self.temporary(path)
                name = self.expression()
            mode = 'SEQ_READ_WRITE'
            if self.word == 'READONLY' or (osopen and self.word == 'WRITEONLY'):
                mode = (
                    'SEQ_READ_ONLY'
                    if self.word == 'READONLY'
                    else 'SEQ_WRITE_ONLY'
                )
                self.advance()
            self.expect('TO')
            target = self.identifier()
            slot = self.variable_slot(target)
            self.assigned.add(target.word)
            call = f'jbc_openseq({path}, {name}, {int(existing)}, {int(append)}, {mode}, {int(osopen)}, &{slot})'
        elif op in ('READSEQ', 'READBLK'):
            target = self.identifier()
            slot = self.variable_slot(target)
            self.expect('FROM')
            handle = self.expression()
            self.assigned.add(target.word)
            if op == 'READBLK':
                self.expect(',')
                size = self.expression()
                call = f'jbc_readblk({handle}, {size}, &{slot}, {self.location(opening)})'
            else:
                call = f'jbc_readseq({handle}, &{slot})'
        elif op == 'OSBREAD':
            target, slot = self.record_read_destination()
            self.expect('FROM')
            handle = self.temporary(
                self.expression(format_stops=('AT', 'LENGTH'))
            )
            offset = 'NULL'
            if self.word != 'AT':
                self.tafc_rejects("OSBREAD without AT")
            if self.word == 'AT':
                self.advance()
                offset = self.temporary(
                    self.expression(format_stops=('LENGTH',))
                )
            self.expect('LENGTH')
            length = self.expression()
            if target is not None:
                self.assigned.add(target)
            call = f'jbc_osbread({handle}, {offset}, {length}, &{slot})'
        elif op == 'OSBWRITE':
            value = self.temporary(self.expression())
            if self.word not in ('ON', 'TO'):
                self.error("expected ON or TO after OSBWRITE value")
            self.advance()
            handle = self.temporary(
                self.expression(format_stops=('AT', 'NODELAY'))
            )
            offset = 'NULL'
            if self.word != 'AT':
                self.tafc_rejects("OSBWRITE without AT")
            if self.word == 'AT':
                self.advance()
                offset = self.expression(format_stops=('NODELAY',))
            nodelay = self.word == 'NODELAY'
            if nodelay:
                self.advance()
            call = f'jbc_osbwrite({handle}, {offset}, {value}, {int(nodelay)})'
        elif op == 'OSWRITE':
            value = self.temporary(self.expression())
            append = self.word == 'APPEND'
            if append:
                self.advance()
            if self.word not in ('ON', 'TO'):
                self.error("expected ON or TO after OSWRITE value")
            self.advance()
            path = self.expression()
            call = f'jbc_oswrite({path}, {value}, {int(append)})'
        elif op == 'OSDELETE':
            path = self.expression()
            call = f'jbc_osdelete({path})'
        elif op == 'DELETESEQ':
            path = self.expression()
            name = 'NULL'
            if self.word == ',':
                self.advance()
                path = self.temporary(path)
                name = self.expression()
            call = f'jbc_deleteseq({path}, {name})'
        elif op == 'TTYGET':
            target = self.identifier()
            slot = self.variable_slot(target)
            self.expect('FROM')
            handle = self.expression()
            self.assigned.add(target.word)
            call = f'jbc_ttyget({handle}, &{slot})'
        elif op == 'TTYSET':
            value = self.temporary(self.expression())
            self.expect('ON')
            handle = self.expression()
            call = f'jbc_ttyset({handle}, {value})'
        elif op == 'OSREAD':
            target, slot = self.record_read_destination()
            self.expect('FROM')
            path = self.expression()
            if target is not None:
                self.assigned.add(target)
            call = f'jbc_osread({path}, &{slot})'
        elif op == 'TIMEOUT':
            handle = self.temporary(self.expression())
            self.expect(',')
            seconds = self.expression()
            self.emit(
                f'jbc_timeout({handle}, {seconds}, {self.location(opening)});'
            )
            return
        elif op == 'SEEK':
            handle = self.expression()
            offset = origin = '"0"'
            if self.word == ',':
                self.advance()
                offset = self.expression()
                if self.word == ',':
                    self.advance()
                    origin = self.expression()
            call = f'jbc_seek({handle}, {offset}, {origin}, {self.location(opening)})'
        elif op == 'CREATE':
            call = (
                f'jbc_createseq({self.expression()}, {self.location(opening)})'
            )
        elif op == 'FLUSH':
            call = (
                f'jbc_flushseq({self.expression()}, {self.location(opening)})'
            )
        elif op == 'NOBUF':
            call = f'jbc_nobuf({self.expression()})'
        elif op == 'WEOFSEQ':
            target = self.identifier()
            if target.word in self.matrices:
                handle = self.checked_read(
                    self.matrix_slot(target, reading=True), target
                )
            else:
                handle = self.read_variable(target)
            call = f'jbc_weofseq({handle})'
        elif op in ('CLOSESEQ', 'OSCLOSE'):
            target = self.identifier()
            slot = self.variable_slot(target)
            call = f'jbc_closeseq(&{slot})'
            if self.word == 'ON':
                self.advance()
                self.expect('ERROR')
                before = self.assigned.copy()
                self.emit(f"if (!{call}) {{")
                self.clause(opening)
                self.assigned &= before
                self.emit("}")
            elif self.tafc_arm(op):
                self.conditional_arms(opening, call)
            elif self.at_program_end():
                # TAFC PB201214 reports a failed CLOSESEQ when the next
                # statement starts, so one that ends the program is silent
                # (tests/tafc/closeseq-last.b).
                self.emit(f"{call};")
            else:
                self.emit(f'if (!{call}) {self.file_failed(opening)}')
            return
        else:
            value = self.expression()
            append = op != 'WRITEBLK' and self.word == 'APPEND'
            if append:
                self.advance()
            if self.word not in ('ON', 'TO'):
                self.error(f"expected ON or TO after {op} value")
            self.advance()
            handle = self.expression()
            if op == 'WRITEBLK':
                call = (
                    f'jbc_writeblk({handle}, {value}, {self.location(opening)})'
                )
            else:
                call = f"jbc_writeseq({handle}, {value}, {int(append)}, {int(op == 'WRITESEQF')})"
        setting = self.file_setting()
        status = f'seq_status_{self.temporaries}'
        self.temporaries += 1
        self.emit(f'int {status} = {call};')
        if setting != 'NULL':
            self.emit(f'jbc_seq_setting({setting}, {status});')
        if op == 'OSDELETE' and self.word != 'ON':
            # A failed OSDELETE without ON ERROR runs on (TAFC PB201214,
            # tests/tafc/os-file-status.b).
            self.emit(f'(void){status};')
        elif op in ('OSBREAD', 'OSBWRITE', 'OSWRITE', 'OSDELETE'):
            self.file_error_arm(opening, f"!{status}", 'NULL')
        elif op in ('CREATE', 'SEEK'):
            if op == 'SEEK':
                # SEEK of a handle that holds no open file stops (TAFC
                # PB201214, tests/tafc/seek-pending.b).
                arguments = self.file_failure_arguments(opening)
                self.emit(f'if ({status} > 128) jbc_check_file({arguments});')
            self.conditional_arms(opening, f"!{status}")
        else:
            self.record_read_arms(opening, status, setting)

    def record_read_destination(self):
        if self.word == '@':
            self.advance()
            if self.word not in RECORD_VARIABLES:
                self.error(
                    "expected @ID, @RECORD or @FILENAME as a record read destination"
                )
            slot = RECORD_VARIABLES[self.word]
            self.advance()
            return None, slot
        target = self.identifier()
        return target.word, self.variable_slot(target)

    def readv_statement(self):
        opening = self.current
        self.advance()
        target, out = self.record_read_destination()
        self.expect('FROM')
        handle, key, field = self.field_file_key()
        setting = self.file_setting()
        status = f"readv_status_{self.temporaries}"
        self.temporaries += 1
        update = {'READVU': 1, 'READVL': 2}.get(opening.word, 0)
        self.emit(
            f"int {status} = jbc_read_field({handle}, {key}, {field}, &{out}, "
            f"{setting}, {update}, {self.location(opening)});"
        )
        if target is not None:
            self.assigned.add(target)
        self.record_read_arms(opening, status)

    def matrix_file_statement(self):
        opening = self.current
        self.advance()
        target = self.matrix_name()
        matrix = self.checked_matrix(target)
        writing = opening.word in ('MATWRITE', 'MATWRITEU')
        if writing:
            if self.word not in ('TO', 'ON'):
                self.error("expected TO or ON after MATWRITE matrix")
            self.advance()
        else:
            self.expect('FROM')
        handle, key = self.file_key(opening)
        setting = self.file_setting()
        args = f"{handle}, {key}, {matrix.base}, {matrix.rank}, {matrix.limits}"
        if not writing:
            status = f"matread_status_{self.temporaries}"
            self.temporaries += 1
            update = int(opening.word == 'MATREADU')
            self.emit(
                f"int {status} = jbc_matread({args}, {matrix.count}, {setting}, {update});"
            )
            self.record_read_arms(opening, status)
            return
        keep_lock = int(opening.word == 'MATWRITEU')
        call = f"jbc_matwrite({args}, {setting}, {keep_lock}, {c_string(target.word)}, {self.location(opening)})"
        if self.word == 'ON':
            self.advance()
            self.expect('ERROR')
            status = f"matwrite_status_{self.temporaries}"
            self.temporaries += 1
            self.emit(f"int {status} = {call};")
            self.emit(f"if ({status} != 0 && {status} != 128) {{")
            before = self.assigned.copy()
            self.clause(opening)
            self.assigned &= before
            self.emit("}")
        elif setting == "NULL":
            self.emit(f'if ({call}) {self.file_failed(opening)}')
        else:
            self.emit(f"{call};")

    def file_key(self, opening=None):
        start = self.current
        key = self.expression()
        if self.word == ',':
            if (
                opening is not None
                and opening.word in TAFC_FILE_VARIABLE_STATEMENTS
                and not (
                    start.kind == 'name'
                    and (
                        self.previous == start
                        or (
                            start.word in self.matrices
                            and self.previous.word == ')'
                        )
                    )
                )
            ):
                self.tafc_rejects(
                    f"a file after {opening.word} that is not a variable",
                    start,
                )
            self.handle_name(start)
            self.advance()
            return key, self.expression()
        self.handle_name()
        return "jbc_default_file.value", key

    def field_file_key(self):
        start = self.current
        key = self.expression()
        previous = self.previous
        self.expect(',')
        field = self.expression()
        handle = "jbc_default_file.value"
        self.handle_name()
        if self.word == ',':
            self.advance()
            self.file_handle_name = (
                c_string(start.word)
                if previous == start and start.kind == "name"
                else c_string('(UNKNOWN)')
            )
            handle, key, field = key, field, self.expression()
        return handle, key, field

    def read_record_statement(self):
        opening = self.current
        self.advance()
        target, out = self.record_read_destination()
        self.expect('FROM')
        handle, key = self.file_key(opening)
        setting = self.file_setting()
        # READL takes a shared lock; within one process it holds the record
        # as READU does (TAFC PB201214, tests/tafc/shared-locks.b).
        update = opening.word in ('READU', 'READXMLU', 'READL')
        if update and self.word == 'WAIT':
            self.error("READU WAIT requires a backend with timed locks")
        status = f"read_status_{self.temporaries}"
        self.temporaries += 1
        if opening.word in ('READXML', 'READXMLU'):
            # The transform uses the file's DICT @READXML style sheet.
            reason = c_string(f"{opening.word} requires an XML backend")
            self.emit(
                f"int {status} = jbc_readxml({handle}, {key}, &{out}, {setting}, "
                f"{reason}, {self.location(opening)});"
            )
            if target is not None:
                self.assigned.add(target)
            self.record_read_arms(opening, status)
            return
        function = (
            'jbc_readl'
            if opening.word == 'READL'
            else 'jbc_readu'
            if update
            else 'jbc_read_record'
        )
        self.emit(
            f"int {status} = {function}({handle}, {key}, &{out}, {setting});"
        )
        if target is not None:
            self.assigned.add(target)
        self.record_read_arms(opening, status)

    def record_read_arms(self, opening, status, setting="NULL"):
        before = self.assigned.copy()
        branches = []
        if self.word == 'ON':
            self.advance()
            self.expect('ERROR')
            self.emit(f"if ({status} > 128) {{")
            self.clause(opening, {'LOCKED', 'THEN', 'ELSE', '\n'})
            branches.append(self.assigned)
            self.assigned = before.copy()
            self.emit("} else {")
            self.depth += 1
        elif opening.word == 'OSREAD':
            self.emit(
                f'if ({status} > 128) jbc_numeric_error({self.location(opening)}, "OSREAD failed");'
            )
        elif opening.word in RECORD_READS or opening.word in SEQUENTIAL_CHECKED:
            arguments = self.file_failure_arguments(opening)
            self.emit(f"if ({status} > 128) jbc_check_file({arguments});")
        sequential_open = opening.word in (
            'OPENSEQ',
            'OPENDEV',
            'OSOPEN',
            'DELETESEQ',
        )
        if sequential_open or opening.word in (
            'READU',
            'READL',
            'READXMLU',
            'READVU',
            'READVL',
            'MATREADU',
            'RECORDLOCKU',
        ):
            if self.word == 'LOCKED':
                self.advance()
                self.emit(f"if ({status} == JBC_LOCKED) {{")
                self.clause(opening, {'THEN', 'ELSE', '\n'})
                branches.append(self.assigned)
                self.assigned = before.copy()
                self.emit("} else {")
                self.depth += 1
            elif not sequential_open:
                # Without LOCKED the statement waits for another process.
                # The call was emitted before the arms were seen, so the
                # flag goes around it now, on its line: the jump sites
                # count the lines of the body.
                declaration = f"int {status} = "
                for at in range(len(self.body) - 1, -1, -1):
                    if self.body[at].lstrip().startswith(declaration):
                        self.body[at] = (
                            f"jbc_lock_waits = 1; {self.body[at].lstrip()} "
                            "jbc_lock_waits = 0;"
                        )
                        break
                self.emit(
                    f'if ({status} == JBC_LOCKED) jbc_numeric_error({self.location(opening)}, '
                    f'"{opening.word} cannot wait for a simulated foreign lock");'
                )
        if opening.word == 'RECORDLOCKU' and not self.tafc_arm('RECORDLOCKU'):
            if setting == 'NULL':
                self.emit(f'if ({status}) {self.file_failed(opening)}')
        elif opening.word in (
            'WEOFSEQ',
            'FLUSH',
            'NOBUF',
        ) and self.word not in ('THEN', 'ELSE'):
            if setting == 'NULL':
                self.emit(f'if ({status}) {self.file_failed(opening)}')
        else:
            self.conditional_arms(opening, f"!{status}")
        for branch in reversed(branches):
            self.depth -= 1
            self.emit("}")
            self.assigned &= branch

    def select_list(self, keyword, *, quoted_number=False):
        if self.word != keyword:
            return "&jbc_select_lists[0]"
        self.advance()
        return self.list_operand(
            assigning=keyword == 'TO', quoted_number=quoted_number
        )

    def list_operand(self, assigning=False, maximum=10, *, quoted_number=False):
        quoted = quoted_number and self.current.kind == 'string'
        if self.current.kind == 'number' or quoted:
            text = self.word[1:-1] if quoted else self.word
            number = text.lstrip('0') or '0'
            if not text or not number.isascii() or not number.isdigit():
                self.error(
                    f"select list number must be between 0 and {maximum}"
                )
            if assigning and (len(number) > 2 or int(number) > maximum):
                # TAFC PB201214 compiles a list number past 10 and, at
                # runtime, warns that it cannot change a constant and goes
                # on (AMEND_CONSTANT): the list goes nowhere.
                self.advance()
                return "&jbc_constant_list"
            if len(number) > 2 or int(number) > maximum:
                self.error(
                    f"select list number must be between 0 and {maximum}"
                )
            self.advance()
            return f"&jbc_select_lists[{number}]"
        target = self.identifier()
        slot = self.variable_slot(target)
        if assigning:
            self.assigned.add(target.word)
        return '&' + slot

    def clearselect_statement(self):
        opening = self.current
        self.advance()
        slot = "&jbc_select_lists[0]"
        if self.word == 'ALL' and self.following.word in OUTPUT_END | {''}:
            # CLEARSELECT ALL clears every numbered list (TAFC PB201214,
            # tests/tafc/select-lists.b).
            self.advance()
            self.emit("jbc_clearselect_all();")
            return
        if self.word and self.word not in OUTPUT_END:
            slot = self.list_operand(maximum=11)
        self.emit(f"jbc_clearselect({slot}, {self.location(opening)});")

    def saved_list_statement(self):
        opening = self.current
        self.host_only(opening)
        self.advance()
        self.uses_saved_lists = True
        if opening.word == 'DELETELIST':
            self.emit(
                f"jbc_deletelist({self.expression()}, {self.location(opening)});"
            )
            return
        if opening.word == 'GETLIST':
            name = self.temporary(self.expression())
            dest = self.select_list('TO')
            setting = self.file_setting()
            self.conditional_arms(
                opening, f"jbc_readlist({name}, {dest}, {setting})"
            )
            return
        if opening.word == 'WRITELIST':
            value = self.temporary(self.expression())
            if self.word not in ('ON', 'TO'):
                self.error("expected ON or TO after WRITELIST value")
            self.advance()
            name = self.expression()
            setting = self.file_setting()
            self.file_error_arm(
                opening, f"jbc_writelist({value}, {name}, {setting})", setting
            )
            return
        target = self.identifier()
        slot = self.variable_slot(target)
        name = '""'
        if self.word == 'FROM':
            self.advance()
            if self.word == '0' and self.following.word in (
                'THEN',
                'ELSE',
                'SETTING',
            ):
                self.advance()
            else:
                name = self.expression()
        setting = self.file_setting()
        self.assigned.add(target.word)
        self.conditional_arms(
            opening, f"jbc_readlist_from({name}, &{slot}, {setting})"
        )

    def select_statement(self):
        opening = self.current
        self.advance()
        source = "NULL"
        sorted_selection = opening.word.startswith('SS')
        if self.word not in OUTPUT_END and self.word not in (
            '',
            'TO',
            'SETTING',
        ):
            if self.word != 'ON' or self.following.word != 'ERROR':
                # jbccom's SELECT takes a variable (ident_options), not an
                # expression: SELECT '10' TO L is a syntax error in TAFC.
                if not self.tafj_syntax and self.current.kind != 'name':
                    self.error(
                        f"{opening.word} takes a variable, not '{self.word}'"
                    )
                source = self.expression()
        dest = self.select_list('TO')
        setting = self.file_setting()
        if sorted_selection:
            self.file_error_arm(
                opening, f"jbc_sselect({source}, {dest}, {setting})", setting
            )
            return
        call = f"jbc_select({source}, {dest}, {setting})"
        if self.word == 'ON':
            # TAFC PB201214 takes ON ERROR after SELECT too.
            self.file_error_arm(opening, call, setting)
        elif setting == 'NULL':
            self.emit(
                f'if (!{call}) jbc_numeric_error({self.location(opening)}, "SELECT requires an open default file");'
            )
        else:
            self.emit(f"{call};")

    def readnext_call(self):
        opening = self.current
        self.advance()
        key = None
        if self.word == '@':
            self.advance()
            self.expect('ID')
            out = 'jbc_record_id'
        else:
            key = self.identifier()
            out = self.variable_slot(key)
        mv = 'NULL'
        if self.word == ',':
            self.advance()
            target = self.identifier()
            mv = '&' + self.variable_slot(target)
            self.assigned.add(target.word)
        source = self.select_list('FROM')
        setting = self.file_setting()
        if key:
            self.assigned.add(key.word)
        return f"jbc_readnext({source}, &{out}, {mv}, {setting}, {self.location(opening)})"

    def close_statement(self):
        opening = self.current
        self.advance()
        multiple = False
        while True:
            target = self.identifier()
            slot = self.variable_slot(target)
            call = f'jbc_close_file(&{slot})'
            if not multiple and self.word == 'ON':
                self.advance()
                self.expect('ERROR')
                self.emit(f'if (!{call}) {{')
                before = self.assigned.copy()
                self.clause(opening)
                self.assigned &= before
                self.emit("}")
                return
            # CLOSE of a variable that holds no file does nothing, as in
            # TAFC PB201214 (tests/tafc/close-not-file.b).
            self.emit(f'{call};')
            if self.word != ',':
                return
            self.advance()
            multiple = True

    def status_statement(self):
        opening = self.current
        self.advance()
        target = self.identifier()
        slot = self.variable_slot(target)
        self.expect('FROM')
        handle = self.expression()
        setting = self.file_setting()
        self.assigned.add(target.word)
        self.uses_session = True  # field 30 is the user
        call = f'jbc_file_status({handle}, &{slot}, {setting}, {self.location(opening)})'
        self.conditional_arms(opening, call)

    def open_statement(self):
        opening = self.current
        self.uses_hashed_files = True
        self.advance()
        section = '""'
        name = self.expression()
        if self.word == ',':
            self.advance()
            section = self.temporary(name)
            name = self.expression()
        slot = 'jbc_default_file'
        scope = 'NULL'
        if self.word == 'TO':
            self.advance()
            setting_clause = (
                self.word == 'SETTING'
                and self.following.kind == 'name'
                and self.following.word not in ('THEN', 'ELSE', 'SETTING', 'ON')
            )
            error_clause = self.word == 'ON' and self.following.word == 'ERROR'
            if (
                self.word not in ('THEN', 'ELSE')
                and not setting_clause
                and not error_clause
            ):
                target = self.identifier()
                slot = self.variable_slot(target)
                self.assigned.add(target.word)
                matrix = self.matrices.get(target.word)
                if (
                    self.routine
                    and target.word not in self.formals
                    and target.word not in self.common_scalars
                    and not (matrix and matrix.common_block is not None)
                ):
                    self.opens_local_files = True
                    scope = 'frame'
        setting = self.file_setting()
        status = f'open_status_{self.temporaries}'
        self.temporaries += 1
        self.emit(
            f'int {status} = jbc_open_file({section}, {name}, &{slot}, {scope}, {setting});'
        )
        self.record_read_arms(opening, status)

    def write_statement(self):
        opening = self.current
        self.advance()
        op = opening.word
        value = self.expression()
        if self.word not in ('ON', 'TO'):
            self.error(f"expected ON or TO after {op} value")
        self.advance()
        if op in ('WRITEV', 'WRITEVU'):
            handle, key, field = self.field_file_key()
            setting = self.file_setting()
            keep_lock = int(op == 'WRITEVU')
            call = (
                f"jbc_write_field({handle}, {key}, {field}, {value}, {setting}, "
                f"{keep_lock}, {self.location(opening)})"
            )
            self.file_error_arm(opening, call, setting)
            return
        handle, key = self.file_key(opening)
        setting = self.file_setting()
        keep_lock = int(op == 'WRITEU')
        call = f"jbc_write_record({handle}, {key}, {value}, {setting}, {keep_lock})"
        if op == 'WRITE' and self.tafc_arm('WRITE'):
            self.conditional_arms(opening, call)
        else:
            self.file_error_arm(opening, call, setting)

    def case_statement(self):
        opening = self.current
        self.advance()
        self.expect('CASE')
        if self.word in (';', '\n'):
            while self.word in (';', '\n'):
                self.advance()
            if self.word == 'END':
                self.advance()
                self.expect('CASE')
                return
        if self.word != 'CASE':
            self.error("expected CASE clause", opening)
        before = self.assigned.copy()
        before_maybe = self.maybe_assigned.copy()
        outcomes = []
        possible = before_maybe.copy()
        exhaustive = False
        self.emit("do {")
        self.depth += 1
        while self.word == 'CASE':
            self.advance()
            self.assigned = before.copy()
            self.maybe_assigned = before_maybe.copy()
            condition = self.expression()
            if self.word not in (';', '\n') and not (
                self.current.kind == 'name'
                and self.word not in RESERVED_WORDS
                and self.following.word in ('=', '(', '<')
            ):
                self.tafc_rejects(
                    "a statement other than an assignment after a CASE "
                    "condition without ';'"
                )
            self.emit(f"if (jbc_truth({condition})) {{")
            self.depth += 1
            self.assigned.update(
                self.assignment_facts.get((condition, True), ())
            )
            self.sequence({'CASE', 'END'}, opening)
            if not exhaustive and condition not in ('""', '"0"'):
                outcomes.append(self.assigned)
                possible.update(self.assigned)
                possible.update(self.maybe_assigned)
                exhaustive = condition == '"1"'
            self.emit("break;")
            self.depth -= 1
            self.emit("}")
        self.expect('END')
        self.expect('CASE')
        self.depth -= 1
        self.emit("} while (0);")
        if not exhaustive:
            outcomes.append(before)
        self.assigned = set.intersection(*outcomes)
        self.maybe_assigned = (possible - self.assigned) & self.names.keys()

    def report_statement(self):
        opening = self.current
        self.host_only(opening)
        self.advance()
        self.uses_report = True
        unit = 'NULL'
        if self.word == 'ON':
            self.advance()
            unit = self.temporary(self.primary())
        location = self.location(opening)
        if opening.word == 'PAGE':
            number = (
                'NULL'
                if not self.word or self.word in OUTPUT_END
                else self.expression()
            )
            self.emit(f"jbc_page({unit}, {number}, {location});")
        elif opening.word == 'FOOTING':
            self.emit(f"jbc_footing({unit}, {self.expression()}, {location});")
        else:
            heading = self.expression()
            self.emit(
                f"jbc_heading({unit}, {heading}, {int(opening.word == 'HEADINGN')}, {location});"
            )

    def printer_statement(self):
        opening = self.current
        self.host_only(opening)
        self.advance()
        mode = self.word
        self.advance()
        unit = 'NULL'
        if self.word == 'ON':
            self.advance()
            unit = self.primary()
        self.uses_report = True
        self.emit(
            f'jbc_printer(JBC_PRINTER_{mode}, {unit}, {self.location(opening)});'
        )

    def print_statement(self):
        opening = self.current
        location = self.location(opening)
        omitted_before = self.omitted_concatenations
        self.advance()
        destination = (
            'jbc_print_channel' if opening.word == 'PRINT' else 'JBC_SCREEN'
        )
        if opening.word == 'PRINT' and self.word == 'ON':
            self.host_only(opening, 'PRINT ON')
            self.uses_report = True
            self.advance()
            unit = self.primary()
            while self.word in ('+', '-'):
                op = self.current
                self.advance()
                unit = self.arithmetic(op, unit, self.primary(), op.word)
            destination = f'jbc_report_channel({unit}, {location})'
        if opening.word == 'PRINT':
            channel = f'channel_{self.temporaries}'
            self.temporaries += 1
            self.emit(f'int {channel} = {destination};')
            if self.word == ':':
                self.emit(f'(void){channel};')
            destination = channel
        while self.word and self.word not in OUTPUT_END:
            if self.word not in (':', ','):
                value = self.expression(colon_stops=OUTPUT_END)
                self.emit(f"jbc_output({destination}, {value}, {location});")
            if self.word in CONCATENATION:
                self.advance()
                return
            if self.word != ',':
                break
            self.emit(f'jbc_output({destination}, "\\t", {location});')
            self.advance()
        if self.omitted_concatenations == omitted_before:
            self.emit(f'jbc_output({destination}, "\\n", {location});')

    def begin_loop(self):
        self.loops += 1
        self.loop_stack.append(self.loops)
        self.emit("for (;;) {")
        self.depth += 1

    def end_loop_body(self):
        loop = self.loop_stack[-1]
        if loop in self.continued_loops:
            self.emit(f"continue_{loop}: ;")

    def continue_statement(self):
        token = self.current
        self.advance()
        if self.loop_stack:
            loop = self.loop_stack[-1]
            self.continued_loops.add(loop)
            self.emit(f"goto continue_{loop};")
        else:
            print(
                f"{token.path}:{token.line}:{token.column}: warning: CONTINUE outside a loop ignored",
                file=sys.stderr,
            )

    def exit_statement(self):
        token = self.current
        self.advance()
        if self.word == '(':
            self.advance()
            status = self.expression()
            self.expect(')')
            self.emit(f"jbc_exit({status}, {self.location(token)});")
        elif self.loop_stack:
            loop = self.loop_stack[-1]
            if loop in self.loop_exit_assignments:
                self.loop_exit_assignments[loop].intersection_update(
                    self.assigned
                )
            else:
                self.loop_exit_assignments[loop] = self.assigned.copy()
            self.emit(f"goto exit_loop_{loop};")
        else:
            print(
                f"{token.path}:{token.line}:{token.column}: warning: {token.word} outside a loop ignored",
                file=sys.stderr,
            )

    def clear_statement(self):
        self.advance()
        if self.clear_assignments is None:
            # Locals first mentioned after CLEAR also get a slot at routine entry.
            self.clear_assignments = set(self.names)
            self.clear_assignments.update(
                token.word
                for token in self.tokens
                if token.kind == 'name' and token.word != 'IF'
            )
        self.assigned.update(self.clear_assignments)
        self.emit(f"clear_locals_{self.unit}(frame);")

    def termination_statement(self, stops):
        aborting = int(self.word == 'ABORT')
        self.advance()
        if not self.word or self.word in OUTPUT_END or self.word in stops:
            self.emit(f"jbc_stop({aborting}, NULL, 0);")
            return
        args = [self.temporary(self.expression())]
        while self.word == ',':
            self.advance()
            args.append(self.temporary(self.expression()))
        self.emit(
            f"jbc_stop({aborting}, (const char *[]){{{', '.join(args)}}}, {len(args)});"
        )

    def end_loop(self):
        self.emit("jbc_collect(entry_mark, live);")
        self.depth -= 1
        self.emit("}")
        loop = self.loop_stack.pop()
        exit_assigned = self.loop_exit_assignments.pop(loop, None)
        if exit_assigned is not None:
            self.emit(f"exit_loop_{loop}: ;")
        self.emit("jbc_collect(entry_mark, live);")
        return exit_assigned

    def guard(self):
        until = self.word == 'UNTIL'
        self.advance()
        condition = self.expression()
        self.emit(f"if ({'' if until else '!'}jbc_truth({condition})) break;")
        exit_assigned = self.assigned.union(
            self.assignment_facts.get((condition, until), ())
        )
        self.assigned.update(
            self.assignment_facts.get((condition, not until), ())
        )
        return exit_assigned

    def for_statement(self):
        opening = self.current
        self.advance()
        counter = self.current
        if counter.kind != 'name':
            self.error("expected FOR variable")
        self.advance()
        self.expect('=')
        initial = self.expression()
        symbol = self.variable(counter.word)
        # Under prime, TAFC PB201214 assigns each value only once it passes
        # the bounds check: a loop that does not run leaves the variable
        # alone, and the variable ends at its last value, not one step past
        # it (tests/tafc/for-step.b). jbase assigns first and checks after.
        candidate = f"for_next_{self.loops + 1}"
        self.for_candidates.append(candidate)
        self.emit(
            f"{candidate} = jbc_for_start({initial}); "
            f"if (!jbc_emulation_prime) jbc_assign_value(&{symbol}, {candidate});"
        )
        was_assigned = counter.word in self.assigned
        self.assigned.add(counter.word)
        self.expect('TO')
        self.begin_loop()
        self.for_assignments.append(ForAssignments(set(), []))
        limit = self.expression()
        self.for_stack.append(self.loops)
        step = '"1"'
        step_tokens = None
        if self.word == 'STEP':
            self.advance()
            # Capture even a plain variable before the loop body can change it.
            step = f"step_{self.loops}"
            self.saved_steps[self.loops] = step
            expression, step_tokens = self.recorded_expression()
            self.emit(f"{step} = {expression};")
        location = self.location(opening)
        self.emit(
            f"if (!jbc_for_test(jbc_emulation_prime ? {candidate} : {symbol}.value, "
            f"{limit}, {step}, {location})) break;"
        )
        self.emit(
            f"if (jbc_emulation_prime) jbc_assign_value(&{symbol}, {candidate});"
        )
        before = (
            self.assigned.copy()
        )  # The bounds check can exit before the guard.
        if self.word in ('WHILE', 'UNTIL'):
            self.guard()
        if self.word not in (';', '\n'):
            self.error("expected statement separator after FOR")
        self.guarded_body(opening, 'NEXT')
        terminator = self.current
        self.advance()
        if self.current.kind == 'name' and self.word not in OUTPUT_END:
            if self.word != counter.word:
                name = self.current
                message = (
                    f"{name.path}:{name.line}:{name.column}: warning: NEXT {name.word} "
                    f"closes FOR {counter.word}"
                )
                if self.next_warning is None:
                    print(message, file=sys.stderr)
                else:
                    self.next_warning(message)
            self.advance()
        self.end_loop_body()
        if self.for_stack[-1] in self.saved_steps:
            self.emit(
                f'if (!{step}) jbc_numeric_error({self.location(terminator)}, '
                '"NEXT requires the STEP expression from the FOR header");'
            )
        if step_tokens is not None:
            # NEXT adds the STEP as it is now: TAFC PB201214 reads it again,
            # as it reads the TO limit on each pass (tests/tafc/for-step.b).
            self.emit(f"{step} = {self.replayed_expression(step_tokens)};")
        value = self.checked_read(symbol, counter)
        increment = self.arithmetic(opening, value, step, '+')
        self.emit(
            f"{candidate} = {increment}; "
            f"if (!jbc_emulation_prime) jbc_assign_value(&{symbol}, {candidate});"
        )
        self.for_stack.pop()
        self.end_loop()
        # A plain assignment in the loop can supply a read on a later iteration.
        assignments = self.for_assignments.pop()
        if self.for_assignments:
            self.for_assignments[-1].initializers.update(
                assignments.initializers
            )
        for message, token, warn in assignments.reads:
            if token.word not in assignments.initializers:
                self.assignment_error(message, token, warn=warn)
        # The first bounds check can skip the body, so check its new scalars on read.
        self.maybe_assigned.update((self.assigned - before) & self.names.keys())
        self.assigned = before
        if not was_assigned:
            # Under prime a loop that does not run leaves it unassigned.
            self.assigned.discard(counter.word)
            self.maybe_assigned.add(counter.word)

    def guarded_body(self, opening, terminator):
        exits = None
        while True:
            self.sequence({'WHILE', 'UNTIL', terminator}, opening)
            if self.word == terminator:
                return exits
            exit_assigned = self.guard()
            exits = exit_assigned if exits is None else exits & exit_assigned
            if self.word == 'DO':
                self.advance()

    def loop_statement(self):
        opening = self.current
        self.advance()
        self.begin_loop()
        exits = self.guarded_body(opening, 'REPEAT')
        self.advance()
        self.end_loop_body()
        bare_exits = self.end_loop()
        if bare_exits is not None:
            exits = bare_exits if exits is None else exits & bare_exits
        if exits is not None:
            # A later iteration can exit before revisiting an assignment.
            self.maybe_assigned.update(
                (self.assigned - exits) & self.names.keys()
            )
            self.assigned = exits

    def identifier(self):
        token = self.current
        if token.kind != 'name':
            self.error("expected a name")
        self.advance()
        return token

    def value_argument(self, expression):
        # Capture the expression before a later argument can change its value.
        value = self.temporary(expression)
        return f"&(jbc_variable){{{value}, 0, 0}}"

    def scalar_argument(self):
        if self.uses_matrix(self.word, self.following.word):
            target = self.identifier()
            slot = self.matrix_slot(target)
            if self.word in (',', ')'):
                return '&' + slot, None
            value = self.variable_expression(target, slot)
            return self.value_argument(self.expression_tail(value)), None
        if (
            self.current.kind == 'name'
            and self.following.word in (',', ')')
            and not self.component_constant(self.word)
        ):
            name = self.identifier().word
            return '&' + self.variable(name), name
        return self.value_argument(self.expression()), None

    def ioctl_expression(self):
        opening = self.identifier()
        self.expect('(')
        if (
            self.current.kind == 'name'
            and self.following.word == ','
            and self.word not in self.matrices
        ):
            slot = self.variable(self.identifier().word)
            handle = self.temporary(f"{slot}.value")
        else:
            handle = self.temporary(self.expression())
        self.expect(',')
        command = self.temporary(self.expression())
        self.expect(',')
        output, name = self.scalar_argument()
        self.expect(')')
        self.record_api_call(opening, 3)
        value = self.temporary(
            f"jbc_ioctl({handle}, {command}, {output}, {self.location(opening)})"
        )
        if name is not None:
            self.assignment_facts[value, True] = {name}
        return value

    def subroutine_exists_call(self):
        opening = self.current
        self.advance()
        function = self.current
        self.expect('JBASESubroutineExist')
        self.expect('(')
        name = self.expression()
        self.expect(',')
        info, target = self.scalar_argument()
        self.expect(')')
        self.record_api_call(opening, 2, form=function.word)
        self.record_api_call(function, 2)
        if target is not None:
            self.assigned.add(target)
        self.uses_subroutine_exists = True
        return f"jbc_subroutine_exists({name}, {info})"

    def function_call(self):
        target = self.identifier()
        args, kinds = self.call_arguments()
        declared = self.functions[target.word]
        if (
            declared
            and (any(declared) or any(kinds))
            and not compatible_call_kinds(kinds, declared)
        ):
            self.error(
                f"arguments disagree with DEFFUN for '{target.word}'", target
            )
        return self.emit_direct_call(target, args, kinds, is_function=True)

    def emit_direct_call(self, target, args, kinds, *, is_function=False):
        self.calls.append((target, kinds, is_function))
        symbol = self.call_symbol(target.word, kinds)
        args = direct_arguments(symbol, args, kinds)
        result = None
        if is_function:
            result = self.temporary("NULL")
            args.insert(0, '&' + result)
        self.emit(f"{symbol}({', '.join(args)});")
        return result

    def component_call_member(self, word):
        if not self.component_members:
            return None
        member = self.component_members.get(word.casefold())
        if member is None and word.count('.') >= 3:
            # A standard operation on a table the export does not declare,
            # with a known component: see read_component_members. Generated
            # names are mixed case (PptSodeodjoblist.Read); an upper-case
            # routine name such as EB.CONVERSION.LOG.WRITE never matches.
            component, table, operation = word.rsplit('.', 2)
            if table != table.upper() and operation != operation.upper():
                member = self.component_members.get(
                    f"{component.casefold()}.*.{operation.casefold()}"
                )
            if member is not None:
                self.undeclared_tables.add(word.rsplit('.', 1)[0])
        if member is None and word.count('.') >= 2:
            # A get/set/clear accessor of a property the export does not
            # declare, on a catalogued component (one with table entries),
            # as in R19 LC.Foundation.getFDrawings(): accept its arguments
            # as given and report it.
            component, accessor = word.rsplit('.', 1)
            prefix = re.match(r'(get|set|clear)(?=[A-Z])', accessor)
            owner = component.casefold()
            if (
                prefix
                and f"{owner}.*.read" in self.component_members
                and f"{owner}.!{accessor.casefold()}"
                not in self.component_members
            ):
                member = (
                    "public",
                    "function" if prefix[1] == "get" else "subroutine",
                    None,
                    owner,
                )
                self.undeclared_accessors.add(word)
        return member if member and member[1] != "constant" else None

    def component_constant(self, word):
        member = (
            self.component_members.get(word.casefold())
            if self.component_members
            else None
        )
        return member if member and member[1] == "constant" else None

    def check_component_access(self, target, access, owner):
        if (
            access == "public"
            or owner == self.package
            or access == "module"
            and owner.split('.')[0] == self.package.split('.')[0]
        ):
            return
        message = f"component member '{target.word}' has {access} access"
        if self.relax_access:
            # Corpus testing only (--t24-relax-access).
            self.warnings.append(
                f"{target.path}:{target.line}:{target.column}: warning: "
                f"{message}; allowed for testing"
            )
            return
        self.error(message, target)

    def is_utf_call(self, word):
        """UTF.method(...): a call into the T24 unit-test framework that
        .tut files drive (TUT.md)."""
        return (
            word.startswith('UTF.')
            and len(word) > 4
            and self.following.word == '('
            and not self.uses_matrix(word, '(')
        )

    def utf_call(self, *, statement=False):
        """Each argument is passed by reference when it is a variable, as
        UTF.addParam(X) needs: the test reads X back after UTF.runTest()."""
        target = self.identifier()
        self.uses_utf = True
        args = self.utf_arguments()
        vector = (
            f"(jbc_utf_argument[]){{{', '.join(args)}}}" if args else "NULL"
        )
        call = (
            f"jbc_utf({c_string(target.word[4:])}, {len(args)}, {vector}, "
            f"{self.location(target)})"
        )
        return call if statement else self.temporary(call)

    def utf_arguments(self):
        """UTF arguments: a scalar by reference, or a whole matrix, written
        MAT X or, as the tests often do, just X when X is dimensioned."""
        args = []
        self.expect('(')
        while self.word != ')':
            if self.word == 'MAT' or (
                self.current.kind == 'name'
                and self.word in self.matrices
                and self.following.word in (',', ')')
            ):
                if self.word == 'MAT':
                    self.advance()
                matrix = self.checked_matrix(self.matrix_name())
                args.append(f"{{NULL, {matrix.argument()}, 0}}")
            else:
                argument, name = self.scalar_argument()
                if name is not None:
                    self.assigned.add(name)
                # An expression's temporary lives only for this statement,
                # so the runtime copies it before keeping it.
                by_value = int(argument.startswith('&(jbc_variable)'))
                args.append(f"{{{argument}, {{0}}, {by_value}}}")
            if self.word != ',':
                break
            self.advance()
        self.expect(')')
        return args

    def component_call(self, target, *, expression=False):
        access, kind, signature, owner = self.component_call_member(target.word)
        table = target.word.rsplit('.', 1)[0]
        if table in self.undeclared_tables and table not in self.warned_tables:
            self.warned_tables.add(table)
            self.warnings.append(
                f"{target.path}:{target.line}:{target.column}: warning: table "
                f"'{table}' is not declared by its component; "
                "using the standard table operations"
            )
        self.check_component_access(target, access, owner)
        is_function = kind == "function"
        stub_result = False
        if expression and not is_function:
            if not self.stub_void_results:
                self.error(
                    f"component method '{target.word}' has no return value",
                    target,
                )
            # Corpus testing only: R19 uses a few methods without a result
            # as values, as in AF = EB.SystemTables.setAf(X). Call the method
            # and use 0, and report it.
            stub_result = True
            self.warnings.append(
                f"{target.path}:{target.line}:{target.column}: warning: "
                f"component method '{target.word}' has no return value; "
                "using 0 for testing"
            )
        args, kinds = self.call_arguments()
        if signature is None:
            # An undeclared accessor, or a member stubbed for corpus testing
            # (--t24-stub-members): accept the arguments as given and report.
            signature = tuple(bool(kind) for kind in kinds)
            detail = (
                "is not declared by its component; accepting its arguments"
                if target.word in self.undeclared_accessors
                else "is stubbed for testing"
            )
            self.warnings.append(
                f"{target.path}:{target.line}:{target.column}: warning: "
                f"component member '{target.word}' {detail}"
            )
        # R19 passes a placeholder scalar for a matrix parameter it does not
        # use, as in ST.CompanyCreation.EbReadParameter(file, lock, DIM.REC,
        # R.REC, ...) where the caller reads only the dynamic record. The
        # scalar is passed as an empty matrix, like '', and keeps its value.
        placeholders = tuple(
            None
            if actual is False and i < len(signature) and signature[i]
            else actual
            for i, actual in enumerate(kinds)
        )
        if not compatible_call_kinds(placeholders, signature):
            self.error(
                f"arguments disagree with component declaration for '{target.word}'",
                target,
            )
        for i, (actual, matrix) in enumerate(zip(placeholders, signature)):
            if actual is None and matrix:
                args[i] = '((jbc_matrix){0})'
        result = self.emit_direct_call(
            target._replace(word=target.word.casefold()),
            args,
            signature,
            is_function=is_function,
        )
        return '"0"' if stub_result else result

    def call_symbol(self, name, kinds):
        symbol = routine_symbol(name)
        if self.separate_external_arities and (
            not self.routine or self.routine.word != name
        ):
            return f"{symbol}_arity_{len(kinds)}"
        return symbol

    def c_function_declaration(self):
        keyword = self.current
        self.expect('DEFC')
        if self.word in C_FUNCTION_TYPES:
            self.advance()
        function = self.identifier()
        self.expect('(')
        argument_types = []
        if self.word != ')':
            while True:
                if self.word not in C_FUNCTION_TYPES:
                    self.error("expected a DEFC argument type")
                argument_types.append(self.word)
                self.advance()
                if self.word != ',':
                    break
                self.advance()
        self.expect(')')
        if RUNTIME_C_FUNCTIONS.get(function.word) != tuple(argument_types):
            self.host_only(keyword)
        # The reference retains the original declaration when it sees a duplicate.
        self.c_functions.setdefault(function.word, argument_types)

    def c_function_call(self):
        target = self.identifier()
        types = self.c_functions[target.word]
        if RUNTIME_C_FUNCTIONS.get(target.word) == tuple(types):
            return self.runtime_c_function_call(target, len(types))
        self.expect('(')
        index = 0
        stub_args = []
        if self.word != ')':
            while True:
                if index >= len(types):
                    self.error(
                        f"too many arguments for DEFC '{target.word}'", target
                    )
                if types[index] == 'VAR':
                    argument, name = self.scalar_argument()
                    if name is not None:
                        self.assigned.add(name)
                    stub_args.append(f"{{{argument}, {{0}}, 0}}")
                else:
                    argument = self.expression()
                    if self.stub_c_functions:
                        stub_args.append(
                            f"{{{self.value_argument(argument)}, {{0}}, 1}}"
                        )
                self.emit(f"(void)({argument});")
                index += 1
                if self.word != ',':
                    break
                self.advance()
                if self.word == ')':
                    self.error("expected call argument")
        self.expect(')')
        if index != len(types):
            self.error(f"too few arguments for DEFC '{target.word}'", target)
        self.record_api_call(target, index, kind='defc')
        if self.stub_c_functions:
            vector = (
                f"(jbc_utf_argument[]){{{', '.join(stub_args)}}}"
                if stub_args
                else "NULL"
            )
            return self.temporary(
                f"jbc_utf_c_function({c_string(target.word)}, {len(stub_args)}, {vector})"
            )
        reason = c_string(
            f"C function '{target.word}' requires the jBASE C runtime"
        )
        return f"(jbc_numeric_error({self.location(target)}, {reason}), (const char *)NULL)"

    def runtime_c_function_call(self, target, count):
        self.expect('(')
        args = []
        while self.word != ')':
            if args:
                self.expect(',')
            args.append(self.expression())
        self.expect(')')
        if len(args) != count:
            many = 'many' if len(args) > count else 'few'
            self.error(f"too {many} arguments for DEFC '{target.word}'", target)
        self.record_api_call(target, count, kind='defc')
        self.uses_cache = True
        name = re.sub(r'(?<!^)(?=[A-Z])', '_', target.word[5:]).lower()
        return self.temporary(f"jbc_cache_{name}({', '.join(args)})")

    def xml_transform_expression(self):
        opening = self.identifier()
        self.expect('(')
        value = self.expression()
        self.expect(',')
        stylesheet = self.expression()
        status = 'NULL'
        if self.word == ',':
            self.advance()
            target = self.identifier()
            status = '&' + self.variable_slot(target)
            if target.word not in self.matrices:
                self.assigned.add(target.word)
        elif opening.word != 'DYNTOXMLEXT':
            self.tafc_rejects(f"{opening.word} with two arguments", opening)
        if opening.word == 'DYNTOXMLEXT':
            self.tafc_rejects("the function DYNTOXMLEXT", opening)
        self.expect(')')
        self.record_api_call(opening, 2 if status == 'NULL' else 3)
        reason = c_string(f"{opening.word} requires an XML backend")
        if opening.word != 'DYNTOXMLEXT':
            self.uses_xml = True
        return self.temporary(
            f"jbc_xml_transform({value}, {stylesheet}, {status}, {reason}, {self.location(opening)})"
        )

    def call_arguments(self, statement=False):
        args = []
        kinds = []
        if self.word == '(':
            self.advance()
            if statement and self.word == ')':
                self.tafc_rejects("empty parentheses after CALL name")
            while self.word != ')':
                matrix_argument = self.word == 'MAT'
                if matrix_argument:
                    kinds.append(True)
                    self.advance()
                    matrix = self.checked_matrix(self.matrix_name())
                    args.append(matrix.argument())
                elif (
                    self.current.kind == 'string'
                    and len(self.word) == 2
                    and self.following.word in (',', ')')
                ):
                    kinds.append(None)
                    self.advance()
                    args.append(EMPTY_SCALAR_ARGUMENT)
                else:
                    kinds.append(False)
                    argument, name = self.scalar_argument()
                    args.append(argument)
                    if name is not None:
                        self.assigned.add(name)
                if self.word != ',':
                    break
                self.advance()
                if self.word == ')':
                    self.error("expected call argument")
            self.expect(')')
        return args, tuple(kinds)

    def subroutine_name(self):
        if self.current.kind == 'routine_name':
            target = self.current
            self.advance()
            return target
        if self.word != '!':
            return self.identifier()
        prefix = self.current
        self.advance()
        if prefix.kind != 'bang_prefix' or self.current.kind != 'name':
            self.error("expected a routine name immediately after '!'", prefix)
        return prefix._replace(word='!' + self.identifier().word, kind='name')

    def call_statement(self):
        self.advance()
        if self.word == '@' and self.current.kind != 'routine_name':
            opening = self.current
            self.advance()
            target = self.current
            if target.kind not in ('name', 'system_name'):
                self.error("expected a variable after CALL @")
            self.advance()
            if self.uses_matrix(target.word, self.word):
                value = self.checked_read(
                    self.matrix_slot(target, reading=True), target
                )
            else:
                value = self.read_variable(target)
            name = self.temporary(value)
            args, kinds = self.call_arguments(statement=True)
            values = [
                f"{{.{field} = {arg}}}"
                for field, arg in zip(argument_fields(kinds), args)
            ]
            packed = (
                "(jbc_argument[]){" + ", ".join(values) + "}"
                if values
                else "NULL"
            )
            self.has_indirect_call = True
            self.emit(
                f"jbc_call_indirect({name}, {kind_string(kinds)}, {packed}, {self.location(opening)});"
            )
            return
        target = self.subroutine_name()
        if self.word == '(' and self.component_call_member(target.word):
            self.component_call(target)
            return
        args, kinds = self.call_arguments(statement=True)
        self.emit_direct_call(target, args, kinds)

    def label_number(self, name):
        return self.targets.setdefault(name, len(self.targets) + 1)

    def local_label(self):
        if self.current.kind not in ('name', 'number', 'line_label'):
            self.error("expected a label")
        token = self.current
        self.advance()
        if token.kind != 'line_label' and self.word == ':':
            self.advance()
        return token

    def emit_jump(self, target, jump):
        number = self.label_number(target.word)
        self.references.append(target)
        if jump:
            self.has_goto = True
            self.emit("jbc_collect(entry_mark, live);")
            self.goto_sites[len(self.body)] = (
                target.word,
                tuple(self.for_stack),
            )
            self.emit(f"goto label_{number};")
        else:
            self.gosub_sites[len(self.body)] = tuple(self.for_stack)
            self.emit(f"body_{self.unit}(frame, {number});")
            if self.is_function:
                self.emit("if (frame->result) return 0;")

    def jump_operator(self):
        operator = self.current
        self.advance()
        if (
            operator.word == 'GO'
            and self.word == 'TO'
            and self.following.word != ':'
        ):
            self.advance()
        return operator.word != 'GOSUB'

    def indexed_jump(self):
        opening = self.current
        self.advance()
        index = self.expression()
        if self.word not in ('GO', 'GOTO', 'GOSUB'):
            self.error("expected GOTO or GOSUB")
        jump = self.jump_operator()
        targets = [self.local_label()]
        while self.word == ',':
            self.advance()
            targets.append(self.local_label())
        self.emit(
            f"switch (jbc_jump_index({index}, {len(targets)}, {0 if jump else 1}, "
            f"{self.location(opening)})) {{"
        )
        for position, target in enumerate(targets, 1):
            self.emit(f"case {position}:")
            self.depth += 1
            self.emit_jump(target, jump)
            if not jump:
                self.emit("break;")
            self.depth -= 1
        self.emit("}")

    def dimension_bounds(self):
        self.expect('(')
        bounds = []
        while True:
            token = self.current
            if (
                token.kind == 'number'
                and token.word.isdigit()
                and self.following.word in (',', ')')
            ):
                if len(token.word) > 9 or int(token.word) == 0:
                    self.error("expected a positive constant dimension")
                bounds.append(int(token.word))
                self.advance()
            else:
                value = self.expression()
                bound = f"bound_{self.temporaries}"
                self.temporaries += 1
                self.emit(
                    f"int {bound} = jbc_dimension({value}, {self.location(token)});"
                )
                bounds.append(bound)
            if self.word != ',':
                break
            self.advance()
        self.expect(')')
        if math.prod(n + 1 for n in bounds if isinstance(n, int)) > 2147483647:
            self.error("dimensioned array is too large", token)
        return tuple(bounds)

    def declaration(self):
        opening = self.current
        common = self.word in ('COM', 'COMMON')
        self.advance()
        block_name = None
        block = None
        if common:
            name = ''
            if self.word == '/':
                self.advance()
                if self.word != '/':
                    if not is_common_block_name(self.current):
                        self.error("expected a name")
                    name = self.word
                    self.advance()
                self.expect('/')
            if name not in self.commons:
                self.commons[name] = CommonBlock(
                    f"common{len(self.commons)}", opening
                )
            block_name = name
            block = self.commons[name]
        while True:
            self.declaration_member(block_name, block)
            if self.word != ',':
                break
            self.advance()
            while self.word == '\n':
                self.advance()

    def declaration_member(self, block_name, block):
        common = block is not None
        token = self.identifier()
        name = token.word
        self.reserved_name(name, token)
        matrix = self.matrices.get(name)
        pending = self.pending_matrices.get(name) == token
        if common and self.word != '(':
            if self.common_scalars.get(name) == block_name:
                return
            if matrix and matrix.common_block == block_name:
                if name not in block.matrix_slots:
                    # Reserve the first slot. The dimensioned occurrence supplies its bounds.
                    block.matrix_slots[name] = len(block.shapes)
                    block.shapes.append(matrix.shape)
                return
        if (
            matrix
            and not pending
            and matrix.shape is not None
            and self.word == '('
            and (not common or matrix.common_block == block_name)
        ):
            self.redeclare_matrix(token, matrix, resize=not common)
            return
        if not common and name in self.common_scalars and self.word == '(':
            self.dimension_common_scalar(token)
            return
        if not common and self.formals.get(name):
            bounds = self.dimension_bounds()
            matrix = self.matrices[name]
            field = f"{matrix.field}_storage"
            self.mat_parameter_storage.add(field)
            self.emit(
                f"jbc_dimension_mat_parameter(&frame->{matrix.field}, &frame->{field}, "
                f"{len(bounds)}, (const int[]){{{', '.join(map(str, bounds))}}}, {self.location(token)});"
            )
            return
        if (name in self.names and (common or not pending)) or (
            matrix and not pending
        ):
            self.error(f"duplicate declaration of '{name}'", token)
        bounds = (
            self.dimension_bounds() if self.word == '(' or not common else ()
        )
        shape = tuple(n if isinstance(n, int) else None for n in bounds)
        if common:
            member = block.matrix_slots.get(name, len(block.shapes))
            if member == len(block.shapes):
                block.shapes.append(shape)
            else:
                block.shapes[member] = shape
            if not bounds:
                self.common_scalars[name] = block_name
                block.scalar_slots[name] = member
                self.names[name] = f"frame->{block.field}[{member}]"
                self.assigned.add(name)
                return
            block.matrix_slots[name] = member
            field = matrix.field if pending else f"{block.field}_m{member}"
        else:
            field = (
                matrix.field if pending else f"matrix{len(self.local_arrays)}"
            )
            self.local_arrays[field] = (
                None if None in shape else (bounds, self.location(token))
            )

        if common or None in shape:
            key = c_string(f"{block_name}:{member}") if common else "NULL"
            previous = "NULL" if common else f"frame->{field}"
            call = self.matrix_storage_call(previous, key, bounds, token)
            if None in shape:
                self.emit(f"frame->{field} = {call};")
            else:
                block.initializers.append(f"frame.{field} = {call};")
        self.matrices[name] = Matrix(field, shape, block_name)
        if pending:
            del self.pending_matrices[name]

    def dimension_common_scalar(self, token):
        # The local jbccom 201015.001 reference accepts DIM of a scalar
        # COMMON member and dimensions the member's COMMON slot in place
        # (DECLARE_DYN_DIM), as T24 R13 AM.RECOMMEND.ALERT does. jbcc keys
        # the matrix by the block and member, so units that DIM the member
        # share it. The member's scalar slot is no longer used here.
        name = token.word
        block_name = self.common_scalars.pop(name)
        block = self.commons[block_name]
        member = block.scalar_slots[name]
        del self.names[name]
        bounds = self.dimension_bounds()
        shape = tuple(n if isinstance(n, int) else None for n in bounds)
        block.matrix_slots[name] = member
        field = f"{block.field}_m{member}"
        key = c_string(f"{block_name}:{member}")
        call = self.matrix_storage_call("NULL", key, bounds, token)
        if None in shape:
            self.emit(f"frame->{field} = {call};")
        else:
            block.initializers.append(f"frame.{field} = {call};")
        self.matrices[name] = Matrix(field, shape, block_name)

    def matrix_storage_call(
        self, previous, key, bounds, token, mismatch='NULL'
    ):
        return (
            f"jbc_matrix_storage({previous}, {key}, {len(bounds)}, "
            f"(const int[]){{{', '.join(map(str, bounds))}}}, {mismatch}, {self.location(token)})"
        )

    def redeclare_matrix(self, token, matrix, resize):
        bounds = self.dimension_bounds()
        shape = tuple(
            bound if isinstance(bound, int) else None for bound in bounds
        )
        block_name = matrix.common_block
        kind = "local" if block_name is None else "COMMON"
        message = f"incompatible {kind} matrix dimensions"
        # Only the rank must agree: the storage resizes a local matrix and
        # keeps a COMMON matrix's first dimensions (jbc_matrix_storage).
        if len(matrix.shape) != len(shape):
            if block_name is not None:
                self.error(message, token)
            # A local DIM can change the number of dimensions; the code after
            # it takes the new ones (TAFC PB201214, tests/tafc/matrix-shapes.b).
            self.matrices[token.word] = matrix._replace(shape=shape)
        if None not in shape and matrix.shape == shape:
            return

        mismatch = 'NULL'
        slot = f"frame->{matrix.field}"
        key = "NULL"
        if block_name is not None:
            member = self.commons[block_name].matrix_slots[token.word]
            key = c_string(f"{block_name}:{member}")
        call = self.matrix_storage_call(slot, key, bounds, token, mismatch)
        self.emit(f"{slot} = {call};")

    def matrix_name(self):
        token = self.identifier()
        if token.word not in self.matrices:
            self.error(f"expected a dimensioned array '{token.word}'", token)
        return token

    def checked_matrix(self, token):
        matrix = self.matrices[token.word]
        if matrix.shape is None:
            self.emit(
                f'if (!{matrix.rank}) jbc_numeric_error({self.location(token)}, '
                '"MAT parameter requires a matrix argument or DIM");'
            )
        elif None in matrix.shape:
            kind = "COMMON" if matrix.common_block is not None else "local"
            if kind == "local":
                # In a unit test, a matrix used before its DIM runs is
                # allocated (inferred: R19 tests write MAT R = '' before
                # DIM R(...), which TAFC stops at but TAFJ runs); the DIM
                # then resizes it.
                rank = len(matrix.shape)
                bound = {1: 1000, 2: 200}.get(rank, 20)
                call = self.matrix_storage_call(
                    "NULL", "NULL", [bound] * rank, token
                )
                self.emit("#ifdef JBC_UTF")
                self.emit(
                    f"if (!frame->{matrix.field}) frame->{matrix.field} = {call};"
                )
                self.emit("#endif")
            self.emit(
                f'if (!frame->{matrix.field}) jbc_numeric_error({self.location(token)}, '
                f'"{kind} matrix declaration has not executed");'
            )
        return matrix

    def matrix_range(self):
        start = end = 'NULL'
        if self.word == ',':
            self.advance()
            start = self.expression()
            if self.word == ',':
                self.advance()
                end = self.expression()
        return start, end

    def matrix_delimiter(self):
        delimiter = SYSTEM_CONSTANTS['FM']
        if self.word in ('USING', ','):
            self.advance()
            delimiter = self.expression()
        return delimiter

    def matbuild_statement(self):
        opening = self.current
        self.advance()
        target = self.identifier()
        dest = self.variable_slot(target)
        self.expect('FROM')
        source = self.matrix_name()
        matrix = self.checked_matrix(source)
        start, end = self.matrix_range()
        delimiter = self.matrix_delimiter()
        result = self.temporary(
            f"jbc_matbuild({matrix.base}, {matrix.rank}, {matrix.limits}, "
            f"{start}, {end}, {delimiter}, {c_string(source.word)}, {self.location(opening)})"
        )
        # A start past the end leaves the variable alone.
        self.emit(f"if ({result}) jbc_assign_value(&{dest}, {result});")
        if target.word not in self.matrices:
            self.assigned.add(target.word)

    def matparse_statement(self):
        opening = self.current
        self.advance()
        matrix = self.checked_matrix(self.matrix_name())
        start, end = self.matrix_range()
        self.expect('FROM')
        source = self.expression()
        delimiter = self.matrix_delimiter()
        setting = 'NULL'
        if self.word == 'SETTING':
            self.advance()
            target = self.identifier()
            setting = '&' + self.variable_slot(target)
            if target.word not in self.matrices:
                self.assigned.add(target.word)
        self.emit(
            f"jbc_matparse({matrix.base}, {matrix.rank}, {matrix.limits}, "
            f"{start}, {end}, {source}, {delimiter}, {setting}, {self.location(opening)});"
        )

    def matrix_assignment(self):
        self.advance()
        target = self.matrix_name()
        dest = self.checked_matrix(target)
        self.expect('=')
        if self.word == 'MAT':
            self.advance()
            source = self.matrix_name()
            src = self.checked_matrix(source)
            self.emit(
                f"jbc_matrix_copy({dest.argument()}, {src.argument()}, "
                f"{c_string(source.word)}, {self.location(source)});"
            )
        else:
            self.emit(
                f"jbc_matrix_assign({dest.base}, {dest.rank}, {dest.limits}, "
                f"{self.expression()});"
            )

    def matrix_slot(self, token, reading=False, assigning=False):
        """The element a subscripted matrix names. A read takes a negative
        subscript as 1, as TAFC PB201214 does; an assignment stops."""
        matrix = self.checked_matrix(token)
        rank = matrix.rank
        self.expect('(')
        subscripts = [self.expression()]
        while self.word == ',':
            self.advance()
            subscripts.append(self.expression())
        self.expect(')')
        if matrix.shape is None:
            self.emit(
                f'if ({rank} < {len(subscripts)}) jbc_numeric_error({self.location(token)}, '
                '"wrong number of MAT parameter subscripts");'
            )
        elif matrix.common_block is not None:
            self.emit(
                f'if ({rank} != {len(subscripts)}) jbc_numeric_error({self.location(token)}, '
                '"COMMON matrix subscript count is unsupported");'
            )
        elif len(subscripts) > rank:
            self.error(f"expected {rank} subscripts for '{token.word}'", token)
        if (
            assigning
            and matrix.shape is not None
            and (len(subscripts) > rank or (rank, len(subscripts)) == (2, 1))
        ):
            self.tafc_rejects(
                f"an assignment to '{token.word}' with {len(subscripts)} "
                f"of {rank} subscripts",
                token,
            )
        # Fewer subscripts take the rest as 1: V(1,2) of DIM V(2,3,4) is
        # V(1,2,1) (TAFC PB201214, tests/tafc/matrix-shapes.b).
        index = f"index_{self.temporaries}"
        self.temporaries += 1
        self.emit(
            f"size_t {index} = jbc_matrix_{'read_' if reading else ''}index({rank}, {matrix.limits}, {len(subscripts)}, "
            f"(const char *[]){{{', '.join(subscripts)}}}, {self.location(token)});"
        )
        return f"(*jbc_element({matrix.base}, {index}))"

    def prefix_step(self, statement=False):
        operator = self.current
        self.advance()
        target = self.identifier()
        slot = self.variable_slot(target)
        if statement and self.word in ('<', '['):
            self.error(
                "increment and decrement require a variable or matrix element"
            )
        return self.step_value(target, operator, slot)

    def get_argument_statement(self):
        opening = self.current
        self.advance()
        self.expect('(')
        self.expect('ARG.')
        position = 'NULL'
        if self.word == ',':
            self.advance()
            position = self.temporary(self.expression())
        self.expect(')')
        target = self.identifier()
        slot = self.variable_slot(target)
        self.needs_arguments = True
        value = self.temporary(
            f"jbc_get_argument({position}, {self.location(opening)})"
        )
        scalar = target.word not in self.matrices
        if self.word in ('THEN', 'ELSE'):
            self.emit(f"if ({value}) jbc_assign_value(&{slot}, {value});")
            if scalar:
                self.assignment_facts[value, True] = {target.word}

            def assign_empty():
                self.emit(f'jbc_assign_value(&{slot}, "");')
                if scalar:
                    self.assigned.add(target.word)

            self.conditional_arms(
                opening, value, value, default_else=assign_empty
            )
        else:
            self.emit(f'jbc_assign_value(&{slot}, {value} ? {value} : "");')
            if scalar:
                self.assigned.add(target.word)

    def step_value(self, target, operator, slot, postfix=False):
        scalar = target.word not in self.matrices
        if (
            scalar
            and target.word not in self.assigned
            and not self.has_unstructured_jumps
        ):
            self.unassigned_read(target, f"unassigned variable '{target.word}'")
        old = self.checked_read(slot, target)
        value = self.arithmetic(operator, old, '"1"', operator.word[0])
        self.emit(f"jbc_assign_value(&{slot}, {value});")
        if scalar:
            self.assigned.add(target.word)
        return old if postfix else value

    def statement(self, stops):
        if self.current.kind == 'program_header':
            self.advance()
        elif self.word == 'PROGRAM' and self.following.word in (';', '\n', ''):
            self.error("expected a program name", self.following)
        elif self.word == 'MAT':
            self.matrix_assignment()
        elif self.word == 'MATPARSE':
            self.matparse_statement()
        elif (
            self.word in ('MATREAD', 'MATREADU', 'MATWRITE', 'MATWRITEU')
            and self.word not in self.matrices
            and self.following.word not in ASSIGNMENT_PREFIXES
        ):
            self.matrix_file_statement()
        elif self.word == 'MATBUILD':
            self.matbuild_statement()
        elif self.word == 'CONVERT' or (
            self.word in ('CHANGE', 'EREPLACE', 'SWAP')
            and self.word not in self.matrices
            and self.following.word not in ASSIGNMENT_PREFIXES
        ):
            self.change_or_convert_statement()
        elif self.word == 'INS':
            self.ins_statement()
        elif self.word == 'DEL':
            self.del_statement()
        elif self.word == 'REMOVE':
            self.remove_statement()
        elif (
            self.word in ('FIND', 'FINDSTR')
            and self.word not in self.matrices
            and self.following.word not in ASSIGNMENT_PREFIXES
        ):
            self.find_statement()
        elif self.word == 'LOCATE':
            self.locate_statement()
        elif self.word == 'NULL':
            self.advance()
        elif self.word == 'PRECISION':
            token = self.current
            self.advance()
            self.sets_precision = True
            if (
                self.default_precision is None
                and self.current.kind == 'number'
                and self.word.isdigit()
                and self.following is not None
                and self.following.word in ('\n', ';', '')
            ):
                self.default_precision = int(self.word)
                self.advance()
            else:
                self.emit(
                    f"jbc_set_precision({self.expression()}, {self.location(token)});"
                )
        elif self.word == 'DEFFUN':
            self.advance()
            function = self.identifier()
            kinds = []
            self.expect('(')
            if self.word != ')':
                kinds.append(self.parameter()[1])
                while self.word == ',':
                    self.advance()
                    kinds.append(self.parameter()[1])
            self.functions[function.word] = tuple(kinds)
            self.expect(')')
        elif self.word == 'DEFC':
            self.c_function_declaration()
        elif self.word in ('DIM', 'DIMENSION', 'COM', 'COMMON'):
            self.declaration()
        elif self.word in ('GOSUB', 'GOTO') or (
            self.word == 'GO'
            and self.following.word not in ASSIGNMENT_PREFIXES
            and self.following.word != '('
        ):
            jump = self.jump_operator()
            self.emit_jump(self.local_label(), jump)
        elif (
            self.word == 'ON'
            and self.following.word not in ASSIGNMENT_PREFIXES
            and not (self.word in self.matrices and self.following.word == '(')
        ):
            self.indexed_jump()
        elif self.word == 'RETURN':
            opening = self.current
            self.advance()
            if self.word == 'TO':
                if self.is_function:
                    self.error(
                        "RETURN TO is not allowed in a FUNCTION", opening
                    )
                self.advance()
                target = self.local_label()
                if not self.routine:
                    self.emit(
                        f'if (!entry) jbc_numeric_error({self.location(opening)}, '
                        '"RETURN TO without an outstanding GOSUB");'
                    )
                self.return_targets[target.word] = target
                self.emit(f"return {self.label_number(target.word)};")
                return
            if (
                self.is_function
                and self.word not in OUTPUT_END
                and self.word != ''
            ):
                if self.word == '(' and self.following.word == ')':
                    self.advance()
                    self.advance()
                    value = '""'
                else:
                    value = self.expression()
                self.emit(f"frame->result = {value};")
            self.emit("return 0;")
        elif self.word == 'EXIT' or (
            self.word == 'BREAK'
            and (
                self.following.word in (';', '\n')
                or self.following.word in stops
            )
        ):
            self.exit_statement()
        elif (
            self.word == 'BREAK'
            and self.following.word in ('ON', 'OFF')
            and self.word not in self.matrices
        ):
            opening = self.current
            self.advance()
            self.host_only(opening)
            enabled = int(self.word == 'ON')
            self.advance()
            self.terminal = True
            self.emit(f"jbc_break_key({enabled}, {self.location(opening)});")
        elif (
            self.word == 'DEBUG'
            and self.word not in self.matrices
            and self.following.word not in ASSIGNMENT_PREFIXES
        ):
            opening = self.current
            self.advance()
            self.emit(
                f'jbc_numeric_error({self.location(opening)}, "DEBUG requires a jBC debugger");'
            )
        elif (
            self.word == 'CALLJ'
            and self.following.word not in ASSIGNMENT_PREFIXES
            and not (self.word in self.matrices and self.following.word == '(')
        ):
            self.callj_statement()
        elif (
            self.word in ('TRANSTART', 'TRANSEND', 'TRANSABORT')
            and self.following.word not in ASSIGNMENT_PREFIXES
            and not (self.word in self.matrices and self.following.word == '(')
        ):
            self.transaction_statement()
        elif self.word == 'TRANSACTION' and self.following.word in (
            'START',
            'COMMIT',
            'ABORT',
        ):
            self.transaction_statement()
        elif (
            self.word in ('STOP', 'ABORT')
            and self.following.word not in ASSIGNMENT_PREFIXES
            and not (self.word in self.matrices and self.following.word == '(')
        ):
            self.termination_statement(stops)
        elif (
            self.word in ('DELETE', 'DELETEU', 'CLEARFILE')
            and self.word not in self.matrices
            and self.following.word not in ASSIGNMENT_PREFIXES
        ):
            if self.word in ('DELETE', 'DELETEU'):
                self.delete_statement()
            else:
                self.clearfile_statement()
        elif (
            self.word in ('FILELOCK', 'FILEUNLOCK')
            and self.word not in self.matrices
            and self.following.word not in ASSIGNMENT_PREFIXES
        ):
            self.file_lock_statement()
        elif (
            self.word == 'RELEASE'
            and self.word not in self.matrices
            and self.following.word not in ASSIGNMENT_PREFIXES
        ):
            opening = self.current
            self.advance()
            on_error = self.word == 'ON' and self.following.word == 'ERROR'
            handle, key = (
                ("NULL", "NULL")
                if on_error or not self.word or self.word in OUTPUT_END
                else self.file_key()
            )
            call = f"jbc_release_lock({handle}, {key})"
            if self.word == 'ON':
                self.file_error_arm(
                    opening, f"jbc_file_succeeded({call})", "NULL"
                )
            else:
                self.emit(f"{call};")
        elif (
            self.word == 'RECORDLOCKU'
            and self.word not in self.matrices
            and self.following.word not in ASSIGNMENT_PREFIXES
        ):
            opening = self.current
            self.advance()
            handle, key = self.file_key()
            setting = self.file_setting()
            status = f"lock_status_{self.temporaries}"
            self.temporaries += 1
            self.emit(
                f"int {status} = jbc_recordlocku({handle}, {key}, {setting});"
            )
            self.record_read_arms(opening, status, setting)
        elif self.word == 'READ' or (
            self.word in ('READU', 'READL', 'READXML', 'READXMLU')
            and self.word not in self.matrices
            and self.following.word not in ASSIGNMENT_PREFIXES
        ):
            self.read_record_statement()
        elif (
            self.word in ('READV', 'READVU', 'READVL')
            and self.word not in self.matrices
            and self.following.word not in ASSIGNMENT_PREFIXES
        ):
            self.readv_statement()
        elif (
            self.word in ('READLIST', 'WRITELIST', 'GETLIST', 'DELETELIST')
            and self.word not in self.matrices
            and self.following.word not in ASSIGNMENT_PREFIXES
        ):
            self.saved_list_statement()
        elif (
            self.word == 'FORMLIST'
            and self.word not in self.matrices
            and self.following.word not in ASSIGNMENT_PREFIXES
        ):
            self.advance()
            source = self.temporary(self.expression())
            dest = self.select_list('TO', quoted_number=True)
            setting = self.file_setting()
            self.emit(f"jbc_formlist({source}, {dest}, {setting});")
        elif (
            self.word == 'SELECTE'
            and self.word not in self.matrices
            and self.following.word not in ASSIGNMENT_PREFIXES
        ):
            self.advance()
            dest = self.select_list('TO', quoted_number=True)
            setting = self.file_setting()
            self.emit(f"jbc_selecte({dest}, {setting});")
        elif (
            self.word in SELECT_WORDS | {'READNEXT', 'CLEARSELECT'}
            and self.word not in self.matrices
            and self.following.word not in ASSIGNMENT_PREFIXES
        ):
            if self.word in SELECT_WORDS:
                self.select_statement()
            elif self.word == 'CLEARSELECT':
                self.clearselect_statement()
            else:
                opening = self.current
                self.conditional_arms(opening, self.readnext_call())
        elif (
            self.word in ('READT', 'REWIND', 'WEOF', 'WRITET')
            and self.word not in self.matrices
            and self.following.word not in ASSIGNMENT_PREFIXES
        ):
            self.tape_statement()
        elif (
            self.word
            in (
                'OPENSEQ',
                'OPENDEV',
                'READSEQ',
                'READBLK',
                'WRITESEQ',
                'WRITESEQF',
                'WRITEBLK',
                'CLOSESEQ',
                'CREATE',
                'WEOFSEQ',
                'SEEK',
                'FLUSH',
                'NOBUF',
                'TIMEOUT',
                'OSREAD',
                'OSOPEN',
                'OSCLOSE',
                'OSBREAD',
                'OSBWRITE',
                'OSWRITE',
                'OSDELETE',
                'DELETESEQ',
                'TTYGET',
                'TTYSET',
            )
            and self.word not in self.matrices
            and self.following.word not in ASSIGNMENT_PREFIXES
        ):
            self.sequential_statement()
        elif self.word == 'OPEN' or (
            self.word == 'OPENPATH'
            and self.word not in self.matrices
            and self.following.word not in ASSIGNMENT_PREFIXES
        ):
            self.open_statement()
        elif (
            self.word == 'CLOSE'
            and self.word not in self.matrices
            and self.following.word not in ASSIGNMENT_PREFIXES
        ):
            self.close_statement()
        elif (
            self.word == 'STATUS'
            and self.following.kind == 'name'
            and self.word not in self.matrices
        ):
            self.status_statement()
        elif self.word == 'WRITE' or (
            self.word in ('WRITEU', 'WRITEV', 'WRITEVU')
            and self.word not in self.matrices
            and self.following.word not in ASSIGNMENT_PREFIXES
        ):
            self.write_statement()
        elif self.word == 'BEGIN':
            self.case_statement()
        elif self.word == 'CALL':
            self.call_statement()
        elif self.word == 'IF':
            self.conditional()
        elif self.word == 'FOR':
            self.for_statement()
        elif self.word == 'CONTINUE':
            self.continue_statement()
        elif self.word == 'LOOP':
            self.loop_statement()
        elif (
            self.word == 'ASSIGN'
            and self.following.word not in ASSIGNMENT_PREFIXES
            and not (self.word in self.matrices and self.following.word == '(')
        ):
            opening = self.current
            self.advance()
            value = self.temporary(self.expression())
            self.expect('TO')
            self.expect('SYSTEM')
            self.expect('(')
            key = self.expression()
            self.expect(')')
            self.emit(
                f"jbc_assign_system({value}, {key}, {self.location(opening)});"
            )
        elif (
            self.word == 'CLEARDATA'
            and self.word not in self.matrices
            and self.following.word not in ASSIGNMENT_PREFIXES
        ):
            self.advance()
            self.emit("jbc_cleardata();")
        elif (
            self.word == 'CLEARCOMMON'
            and self.word not in self.matrices
            and self.following.word not in ASSIGNMENT_PREFIXES
        ):
            self.advance()
            self.emit("jbc_clearcommon();")
        elif (
            self.word == 'CLEAR'
            and self.following.word not in ASSIGNMENT_PREFIXES
            and not (self.word in self.matrices and self.following.word == '(')
        ):
            self.clear_statement()
        elif (
            self.word == 'DATA'
            and self.following.word not in ASSIGNMENT_PREFIXES
            and not (self.word in self.matrices and self.following.word == '(')
        ):
            self.advance()
            while True:
                self.emit(f"jbc_data({self.expression()});")
                if self.word != ',':
                    break
                self.advance()
        elif (
            self.word in ('EXECUTE', 'EXEC', 'PERFORM')
            and self.following.word not in ASSIGNMENT_PREFIXES
            and not (self.word in self.matrices and self.following.word == '(')
        ):
            self.execute_statement(stops)
        elif (
            self.word == 'HUSH'
            and self.following.word not in ASSIGNMENT_PREFIXES
            and not (self.word in self.matrices and self.following.word == '(')
        ):
            opening = self.current
            self.host_only(opening)
            self.advance()
            self.uses_hush = True
            if self.word in ('ON', 'OFF'):
                state = '"1"' if self.word == 'ON' else '"0"'
                self.advance()
            elif not self.word or self.word in OUTPUT_END or self.word in stops:
                # jbccom's HUSH takes ON, OFF or an expression.
                if not self.tafj_syntax:
                    self.error(
                        "HUSH requires ON, OFF or an expression", opening
                    )
                state = 'NULL'
            else:
                state = self.expression()
            self.emit(f"jbc_hush({state}, {self.location(opening)});")
        elif (
            self.word == 'ECHO'
            and self.following.word not in ASSIGNMENT_PREFIXES
            and not (self.word in self.matrices and self.following.word == '(')
        ):
            self.host_only(self.current)
            self.advance()
            self.terminal = True
            if self.word in ('ON', 'OFF'):
                state = int(self.word == 'ON')
                self.advance()
            else:
                state = f"jbc_truth({self.expression()})"
            self.emit(f"jbc_echo({state});")
        elif (
            self.word == 'SLEEP'
            and self.following.word not in ASSIGNMENT_PREFIXES
            and not (self.word in self.matrices and self.following.word == '(')
        ):
            opening = self.current
            self.host_only(opening)
            self.advance()
            self.uses_sleep = True
            duration = (
                '"1"'
                if not self.word or self.word in OUTPUT_END
                else self.expression()
            )
            self.emit(f"jbc_sleep({duration}, {self.location(opening)});")
        elif self.statement_word('RQM'):
            # RQM is SLEEP under another name (guide, RQM).
            opening = self.current
            self.host_only(opening)
            self.advance()
            self.uses_sleep = True
            duration = (
                '"1"'
                if not self.word or self.word in OUTPUT_END
                else self.expression()
            )
            self.emit(f"jbc_sleep({duration}, {self.location(opening)});")
        elif self.statement_word('OUT'):
            opening = self.current
            self.advance()
            self.emit(
                f"jbc_out({self.expression()}, {self.location(opening)});"
            )
        elif self.statement_word('INPUTNULL'):
            self.advance()
            self.emit(f"jbc_inputnull({self.expression()});")
        elif self.statement_word('LOCK'):
            # One process holds every execution lock it asks for, as TAFC
            # PB201214 lets a program take the same lock twice.
            opening = self.current
            self.advance()
            lock = self.expression()
            self.emit(f"(void)({lock});")
            if self.word in ('THEN', 'ELSE'):
                self.conditional_arms(opening, "1")
        elif self.statement_word('UNLOCK'):
            self.advance()
            if self.word and self.word not in OUTPUT_END:
                self.emit(f"(void)({self.expression()});")
        elif self.statement_word('PROCREAD'):
            # No jCL program starts a jbcc program, so PROCREAD takes ELSE.
            opening = self.current
            self.advance()
            self.identifier()
            if self.word in ('THEN', 'ELSE'):
                self.conditional_arms(opening, "0")
        elif self.statement_word('PROCWRITE'):
            self.advance()
            self.emit(f"(void)({self.expression()});")
        elif self.statement_word('PAUSE'):
            opening = self.current
            self.host_only(opening)
            self.advance()
            self.uses_sleep = True
            timeout = (
                'NULL'
                if not self.word or self.word in OUTPUT_END
                else self.expression()
            )
            self.emit(f"jbc_pause({timeout}, {self.location(opening)});")
        elif self.statement_word('WAKE'):
            self.advance()
            self.emit(f"jbc_wake({self.expression()});")
        elif self.statement_word('IN'):
            opening = self.current
            self.host_only(opening, 'IN')
            self.terminal = True
            self.advance()
            target = self.identifier()
            slot = self.variable_slot(target)
            timeout = 'NULL'
            timed = self.word == 'FOR'
            if timed:
                self.advance()
                timeout = self.expression()
            call = f"jbc_in(&{slot}, {timeout}, {self.location(opening)})"
            if target.word not in self.matrices:
                self.assigned.add(target.word)
            # TAFC PB201214 takes THEN and ELSE only after IN ... FOR,
            # and requires one of them there.
            if timed and self.word in ('THEN', 'ELSE'):
                self.conditional_arms(opening, call)
            elif not timed and self.tafc_arm('IN'):
                self.conditional_arms(opening, call)
            else:
                if timed:
                    self.tafc_rejects('IN FOR without THEN or ELSE', opening)
                self.emit(f"{call};")
        elif self.statement_word('CHAIN') or self.statement_word('ENTER'):
            opening = self.current
            self.host_only(opening)
            self.uses_execute = self.uses_hashed_files = True
            self.advance()
            if opening.word == 'ENTER' and self.word == '@':
                # ENTER @name: the program name is in the variable name.
                self.advance()
                token = self.current
                self.advance()
                command = self.read_variable(token)
            elif (
                opening.word == 'ENTER'
                and self.current.kind == 'name'
                and (self.word not in self.names)
            ):
                command = c_string(self.word)
                self.advance()
            else:
                command = self.expression()
            self.emit(f"jbc_chain({command}, {self.location(opening)});")
        elif self.statement_word('COLLECTDATA'):
            # The PASSDATA of the EXECUTE that ran this program, else ''.
            self.advance()
            target = self.identifier()
            slot = self.variable_slot(target)
            if target.word not in self.matrices:
                self.assigned.add(target.word)
            self.emit(f"jbc_assign_value(&{slot}, jbc_collectdata());")
        elif self.statement_word('RTNDATA'):
            # For the RTNDATA clause of the EXECUTE that ran this program.
            self.advance()
            self.emit(f"jbc_rtndata({self.expression()});")
        elif self.statement_word('PRINTERR'):
            opening = self.current
            self.advance()
            self.emit(
                f"jbc_printerr({self.expression()}, {self.location(opening)});"
            )
        elif self.statement_word('GROUPSTORE'):
            self.groupstore_statement()
        elif (
            self.word == 'MSLEEP'
            and self.following.word not in ASSIGNMENT_PREFIXES
            and not (self.word in self.matrices and self.following.word == '(')
        ):
            opening = self.current
            self.host_only(opening)
            self.advance()
            self.uses_sleep = True
            duration = (
                '"1"'
                if not self.word or self.word in OUTPUT_END
                else self.expression()
            )
            self.emit(f"jbc_msleep({duration}, {self.location(opening)});")
        elif (
            self.word == 'RANDOMIZE'
            and self.following.word not in ASSIGNMENT_PREFIXES
            and self.word not in self.matrices
        ):
            self.advance()
            if self.word == '(':
                self.advance()
                if self.word != ')':
                    self.ignored_expression()
                self.expect(')')
        elif (
            self.word in ('INPUTCLEAR', 'CLEARINPUT')
            and self.word not in self.matrices
            and self.following.word not in ASSIGNMENT_PREFIXES
        ):
            opening = self.current
            self.advance()
            self.terminal = True
            self.host_only(opening)
            self.emit(f"jbc_inputclear({self.location(opening)});")
        elif (
            self.word == 'GET'
            and self.word not in self.matrices
            and self.following.word == '('
            and len(self.tokens) > 1
            and self.tokens[1].word == 'ARG.'
        ):
            self.get_argument_statement()
        elif (
            self.word in ('INPUT', 'PROMPT')
            and self.word not in self.matrices
            and self.following.word not in ASSIGNMENT_PREFIXES
        ):
            opening = self.current
            self.advance()
            self.terminal = True
            if opening.word == 'PROMPT':
                self.emit(f"jbc_input_prompt = {self.expression()};")
            else:
                cursor = 'NULL'
                if self.word == '@' and self.following.word == '(':
                    position = self.current
                    self.advance()
                    cursor = self.cursor_expression(position)
                    if self.word == ':':
                        self.advance()
                target = self.identifier()
                slot = self.variable_slot(target)
                limit = 'NULL'
                omitted_before = self.omitted_concatenations
                if self.word == ',':
                    self.advance()
                    limit = self.expression(
                        colon_stops=OUTPUT_END | {'FOR', '_'}
                    )
                    if self.word == ',':
                        # The fill characters of the input field, as in
                        # INPUT @(17,2):X,50,'_..':_ (TAFC PB201214 compiles
                        # it); jbcc reads the line without drawing them.
                        self.advance()
                        fill = self.expression(
                            colon_stops=OUTPUT_END | {'FOR', '_'}
                        )
                        self.emit(f"(void){fill};")
                suppress = self.omitted_concatenations != omitted_before
                if self.word in CONCATENATION:
                    suppress = True
                    self.advance()
                discard_excess = self.word == '_'
                if discard_excess:
                    # Without a length TAFC PB201214 takes the underscore
                    # and reads a whole line.
                    if limit == 'NULL':
                        discard_excess = False
                    self.advance()
                    if not suppress and self.word in CONCATENATION:
                        suppress = True
                        self.advance()
                timeout = 'NULL'
                if self.word == 'FOR':
                    self.host_only(opening, 'timed INPUT')
                    self.advance()
                    timeout = self.expression()
                call = (
                    f"jbc_input(&{slot}, {cursor}, {limit}, {int(suppress)}, {int(discard_excess)}, "
                    f"{timeout}, {self.location(opening)})"
                )
                self.assigned.add(target.word)
                if timeout == 'NULL':
                    self.emit(call + ";")
                else:
                    self.conditional_arms(opening, call)
        elif (
            self.word in ('HEADING', 'HEADINGE', 'HEADINGN', 'FOOTING', 'PAGE')
            and self.word not in self.matrices
            and self.following.word not in ASSIGNMENT_PREFIXES
        ):
            self.report_statement()
        elif self.word == 'PRINTER' and self.following.word in (
            'ON',
            'OFF',
            'CLOSE',
            'RESET',
        ):
            self.printer_statement()
        elif self.word in ('CRT', 'PRINT') or (
            self.word == 'DISPLAY'
            and self.following.word not in ASSIGNMENT_PREFIXES
            and not (self.word in self.matrices and self.following.word == '(')
        ):
            self.print_statement()
        elif self.word == '@' and (
            self.following.word in RECORD_VARIABLES
            or self.following.word in SESSION_VARIABLES
        ):
            self.advance()
            self.known_system_name()
            slot = (
                RECORD_VARIABLES.get(self.word) or SESSION_VARIABLES[self.word]
            )
            self.advance()
            self.expect('=')
            self.emit(f"jbc_assign_value(&{slot}, {self.expression()});")
        elif self.word == '@' and self.following.word == 'USER.ROOT':
            target = self.current
            self.uses_session = True
            self.advance()
            self.advance()
            self.expect('=')
            self.emit(
                f"jbc_set_user_root({self.expression()}, {self.location(target)});"
            )
        elif (
            self.word == 'CALLC'
            and self.following.word == 'JBASESubroutineExist'
        ):
            self.emit(f"(void){self.subroutine_exists_call()};")
        elif (
            self.word in self.functions
            and self.following.word == '('
            and not self.uses_matrix(self.word, self.following.word)
        ):
            self.function_call()
        elif self.is_utf_call(self.word):
            self.emit(f"(void){self.utf_call(statement=True)};")
        elif (
            self.following.word == '('
            and self.component_call_member(self.word)
            and not self.uses_matrix(self.word, '(')
        ):
            self.component_call(self.identifier())
        elif self.word in self.c_functions and self.following.word == '(':
            self.emit(f"(void){self.c_function_call()};")
        elif self.word in STEP_OPERATORS:
            self.prefix_step(statement=True)
        elif self.current.kind == 'name':
            start = self.current
            assignments = (
                self.for_assignments[-1] if self.for_assignments else None
            )
            first_read = len(assignments.reads) if assignments else 0
            self.advance()
            matrix = self.uses_matrix(start.word, self.word)
            var = self.matrix_slot(start, assigning=True) if matrix else None
            indices = self.assignment_indices()
            substring = None
            delimited = False
            if self.word == '[':
                location = self.location(self.current)
                bounds = self.bracket_arguments(1, 3)
                delimited = len(bounds) == 3
                if len(bounds) == 1:
                    bounds.insert(0, 'NULL')
                substring = f"{', '.join(bounds)}, {location}"
            operator = self.current
            if self.word in STEP_OPERATORS:
                if indices or substring:
                    self.error(
                        "increment and decrement require a variable or matrix element"
                    )
                self.advance()
                self.step_value(
                    start, operator, var or self.variable(start.word)
                )
                return
            if self.word not in ASSIGNMENTS:
                self.error(f"unsupported statement '{start.word}'", start)
            self.advance()
            value = self.expression()
            var = var or self.variable(start.word)
            base = f'({var}.value ? {var}.value : "")'
            # TAFC PB201214 compiles Text[1] += 1 too: the substring is read,
            # changed and written back.
            compound = operator.word != '='
            text = base
            previous = base
            if compound:
                if (
                    not matrix
                    and start.word not in self.assigned
                    and start.word not in self.maybe_assigned
                    and not self.has_unstructured_jumps
                ):
                    self.unassigned_read(
                        start, f"unassigned variable '{start.word}'"
                    )
                previous = self.checked_read(var, start)
            if indices and (substring or compound):
                text = self.temporary(f"jbc_array({previous}, {indices}, NULL)")
            if compound:
                old = text if indices else previous
                if delimited:
                    text = old
                else:
                    if substring:
                        old = self.temporary(
                            f"jbc_substring({old}, {substring}, NULL)"
                        )
                        if operator.word != ':=':
                            # TAFC PB201214 takes text in the substring as 0
                            # without a warning: 'abc'[1] += 1 gives ab1.
                            old = self.temporary(f"jbc_quiet_number({old})")
                    if operator.word == ':=':
                        value = self.temporary(f"jbc_concat({old}, {value})")
                    else:
                        value = self.arithmetic(
                            operator, old, value, operator.word[0]
                        )
            if delimited:
                append = int(operator.word == ':=')
                value = self.temporary(
                    f"jbc_field_replace({text}, {substring}, {value}, {append})"
                )
            elif substring:
                value = self.temporary(
                    f"jbc_substring({text}, {substring}, {value})"
                )
            if indices:
                value = self.temporary(f"jbc_array({base}, {indices}, {value})")
            self.emit(f"jbc_assign_value(&{var}, {value});")
            if not matrix:
                self.assigned.add(start.word)
                if (
                    assignments
                    and not compound
                    and not any(
                        token.word == start.word
                        for _, token, _ in assignments.reads[first_read:]
                    )
                ):
                    assignments.initializers.add(start.word)
        else:
            self.error("expected an assignment, CRT or IF")

    def statement_boundary_is_target(self):
        # Assignments and labels can use words that also end a statement sequence.
        return (
            self.following.word in ASSIGNMENT_PREFIXES
            or (self.word in self.matrices and self.following.word == '(')
            or is_label(self.current, self.following)
        )

    def sequence(self, stops, opening=None):
        enclosing_stops = self.statement_stops
        self.statement_stops = stops
        while self.word not in stops or (
            self.word == 'END'
            and is_label(self.current, self.following)
            or self.word in LOOP_BOUNDARIES
            and opening.word != 'LOOP'
            and self.statement_boundary_is_target()
        ):
            if self.word == '':
                self.error(f"unterminated {opening.word}", opening)
            if self.word in (';', '\n'):
                self.advance()
                continue
            if is_label(self.current, self.following):
                # jbccom takes a label only at the start of a line, not after
                # a semicolon (TAFC PB201214: X = 1; L: Y = 2 is an error).
                before = getattr(self, 'previous', None)
                if (
                    not self.tafj_syntax
                    and before is not None
                    and before.word == ';'
                    and before.line == self.current.line
                ):
                    self.error("a label must start a line")
                token = self.local_label()
                if token.word in self.labels:
                    self.error("duplicate label", token)
                self.labels[token.word] = tuple(self.for_stack)
                self.emit(f"label_{self.label_number(token.word)}: ;")
                continue
            self.statement(stops)
            if self.word not in stops and self.word not in (';', '\n'):
                self.error(f"unexpected '{self.word}'")
        self.statement_stops = enclosing_stops

    def parameter(self):
        is_matrix = self.word == 'MAT'
        if is_matrix:
            self.advance()
        return self.identifier(), is_matrix

    def parse(self, tokens):
        self.has_expression_writes = any(
            t.kind == 'symbol'
            and t.word in STEP_OPERATORS
            or t.kind == 'name'
            and t.word in EXPRESSION_WRITES
            and tokens[i + 1].word == '('
            or self.component_members
            and t.kind == 'name'
            and tokens[i + 1].word == '('
            and self.component_call_member(t.word)
            or t.word == 'CALLC'
            and tokens[i + 1].word == 'JBASESubroutineExist'
            for i, t in enumerate(tokens)
        )
        self.has_unstructured_jumps = any(
            t.kind == 'name'
            and (
                t.word in ('GOTO', 'GOSUB')
                or (
                    t.word == 'RETURN'
                    and n + 1 < len(tokens)
                    and tokens[n + 1].word == 'TO'
                )
            )
            for n, t in enumerate(tokens)
        )
        # GO is also a legal identifier. Resolve tentative assignment diagnostics
        # once we know whether any use actually emitted a jump.
        self.possible_go = any(
            t.word == 'GO' and tokens[i + 1].kind in ('name', 'number')
            for i, t in enumerate(tokens)
            if t.kind == 'name'
        )
        self.pending_assignment_error = None
        self.tokens = deque(tokens)
        self.advance()
        while self.word == '\n':
            self.advance()
        if self.word in ('SUBROUTINE', 'SUB', 'FUNCTION'):
            header = self.word
            self.is_function = header == 'FUNCTION'
            self.advance()
            self.routine = (
                self.identifier()
                if self.is_function
                else self.subroutine_name()
            )
            if self.routine.word[:1] == '"':
                self.tafc_rejects(
                    f"a double-quoted {header} name", self.routine
                )
            if self.word == '(':
                self.advance()
                if self.word == ')':
                    self.tafc_rejects(f"empty parentheses after {header} name")
                while self.word != ')':
                    param, is_matrix = self.parameter()
                    if param.word in self.formals:
                        self.error("duplicate parameter", param)
                    i = len(self.formals)
                    self.formals[param.word] = is_matrix
                    if is_matrix:
                        self.reserved_name(param.word, param)
                        self.matrices[param.word] = Matrix(f"arg{i}", None)
                    else:
                        self.reserved_name(param.word, param)
                        self.names[param.word] = f"(*frame->arg{i})"
                        self.assigned.add(param.word)
                    if self.word != ',':
                        break
                    self.advance()
                    if self.word == ')':
                        self.error("expected parameter")
                self.expect(')')
            if self.word not in (';', '\n'):
                self.error(f"expected separator after {header} declaration")
        for index, (token, shape, block) in enumerate(
            matrix_declarations(tokens)
        ):
            if token.word not in self.formals:
                self.matrices[token.word] = Matrix(
                    f"declared_matrix{index}", shape, block
                )
                self.pending_matrices[token.word] = token
        self.sequence({'', 'END'})
        if self.word == 'END':
            self.advance()
            while self.word in (';', '\n'):
                self.advance()
            # The reference warns about a stray END after the final END
            # ("END is misplaced", warning 47) and compiles the unit, as
            # in T24 R19 CRS.CHECK.SKIP.ACCOUNT. Other text is an error.
            while self.word == 'END':
                token = self.current
                print(
                    f"{token.path}:{token.line}:{token.column}: warning: END after the final END ignored",
                    file=sys.stderr,
                )
                self.advance()
                while self.word in (';', '\n'):
                    self.advance()
            if self.word:
                self.error("unexpected text after final END")
        if self.pending_assignment_error and not self.has_goto:
            self.error(*self.pending_assignment_error)
        if self.has_goto:
            # GOTO makes the deferred-read warnings unreliable; keep the
            # component warnings, which do not depend on control flow.
            self.warnings[:] = [
                w
                for w in self.warnings
                if "warning: table '" in w
                or "for testing" in w
                or "not declared by its component" in w
            ]
        for token in self.pending_matrices.values():
            self.error(f"expected a declaration of '{token.word}'", token)
        for name, target in self.return_targets.items():
            if name not in self.labels:
                self.error(f"unknown label '{name}'", target)
        for target in self.references:
            if target.word not in self.labels:
                self.error(f"unknown label '{target.word}'", target)

    def reset_skipped_steps(self, target, active_fors):
        # A jump can enter a loop that ran before. Discard its stale STEP.
        entered = self.labels[target]
        return "".join(
            f"{self.saved_steps[loop]} = NULL; "
            for depth, loop in enumerate(entered, 1)
            if loop in self.saved_steps
            and entered[:depth] != active_fors[:depth]
        )

    def signature(self):
        if not self.routine:
            return (
                "int main(int argc, char **argv)"
                if self.needs_arguments
                else "int main(void)"
            )
        return routine_signature(
            routine_symbol(self.routine.word),
            self.formals.values(),
            self.is_function,
        )

    def render(self, memory_files=(), memory_dicts=(), memory_locks=()):
        u = self.unit
        fields = [
            arg + ";" for arg in routine_parameters(self.formals.values())
        ]
        if self.is_function:
            fields.append("const char *result;")
        local_scalars = [
            var
            for name, var in self.names.items()
            if name not in self.formals and name not in self.common_scalars
        ]
        fields += [
            f"jbc_variable {var.split('->')[1]};" for var in local_scalars
        ]
        fields += [f"jbc_variable *{b.field};" for b in self.commons.values()]
        fields += [
            f"struct jbc_slots *{m.field};"
            for m in self.matrices.values()
            if m.shape is not None
        ]
        fields += [
            f"struct jbc_slots *{field};"
            for field in sorted(self.mat_parameter_storage)
        ]
        lines = (
            [f"struct frame_{u} {{"]
            + ["    " + f for f in fields or ["char unused;"]]
            + ["};"]
        )
        if self.clear_assignments is not None:
            lines.extend(
                [
                    f"static void clear_locals_{u}(struct frame_{u} *frame)",
                    "{",
                    "    (void)frame;",
                ]
            )
            lines.extend(
                f'    jbc_assign_value(&{var}, "0");' for var in local_scalars
            )
            for field in self.local_arrays:
                lines.append(
                    f'    if (frame->{field}) jbc_matrix_fill(frame->{field}->values, '
                    f'frame->{field}->count, "0");'
                )
            lines.append("}")
        lines += [
            f"static int body_{u}(struct frame_{u} *frame, int entry)",
            "{",
        ]
        lines += ["    (void)frame;", "    (void)entry;"]
        if (
            self.loops
            or self.has_goto
            or (self.return_targets and self.gosub_sites)
        ):
            lines.append("    struct jbc_buffer *entry_mark = jbc_buffers;")
            for step in [*self.saved_steps.values(), *self.for_candidates]:
                lines.append(f"    const char *{step} = NULL;")
            roots = ["&" + var + ".value" for var in self.names.values()]
            roots.extend("&" + step for step in self.saved_steps.values())
            roots.extend("&" + name for name in self.for_candidates)
            roots.append("NULL")
            lines.append(
                "    const char **live[] = {" + ", ".join(roots) + "};"
            )
        if self.labels:
            lines.append("    switch (entry) {")
            for name in self.labels:
                n = self.targets[name]
                lines.append(f"    case {n}: goto label_{n};")
            lines.append("    }")
        for i, line in enumerate(self.body):
            if i in self.gosub_sites and self.return_targets:
                indent = "    " + line[: len(line) - len(line.lstrip())]
                lines.append(indent + "{")
                lines.append(indent + "    int resume = " + line.lstrip())
                lines.append(indent + "    if (resume) {")
                lines.append(indent + "        jbc_collect(entry_mark, live);")
                lines.append(indent + "        switch (resume) {")
                active_fors = self.gosub_sites[i]
                for name in self.return_targets:
                    n = self.targets[name]
                    resets = self.reset_skipped_steps(name, active_fors)
                    lines.append(
                        indent + f"        case {n}: {resets}goto label_{n};"
                    )
                lines.extend(
                    [indent + "        }", indent + "    }", indent + "}"]
                )
            else:
                if i in self.goto_sites:
                    resets = self.reset_skipped_steps(*self.goto_sites[i])
                    if resets:
                        indent = " " * (len(line) - len(line.lstrip()))
                        line = indent + resets + line.lstrip()
                lines.append("    " + line)
        lines.append("    return 0;")
        lines += [
            "}",
            self.signature(),
            "{",
            f"    struct frame_{u} frame = {{0}};",
        ]
        for i in range(len(self.formals)):
            lines.append(f"    frame.arg{i} = arg{i};")
        # Before any COMMON storage exists, whose start depends on it.
        if not self.routine and not self.prime:
            lines.append("    jbc_emulation_prime = 0;")
        for name, block in self.commons.items():
            lines.append(
                f"    frame.{block.field} = jbc_storage({len(block.shapes)}, {c_string(name)});"
            )
            lines.extend("    " + init for init in block.initializers)
        for field, static in self.local_arrays.items():
            if static is not None:
                bounds, location = static
                lines.append(
                    f"    frame.{field} = jbc_matrix_storage(NULL, NULL, {len(bounds)}, "
                    f"(const int[]){{{', '.join(map(str, bounds))}}}, NULL, {location});"
                )
        if not self.routine:
            # The default select list an EXECUTE caller passed.
            lines.append("    jbc_init_lists();")
            if self.uses_startup_clock:
                lines.append("    jbc_init_startup_clock();")
            if self.uses_session:
                lines.append("    jbc_init_session();")
            if self.needs_arguments:
                lines.append("    jbc_init_arguments(argc, argv);")
            for section, names in (('', memory_files), ('DICT', memory_dicts)):
                for name in names:
                    lines.append(
                        f"    jbc_create_memory_file({c_string(section)}, {c_string(name)});"
                    )
            for name, key in memory_locks:
                lines.append(
                    f"    jbc_seed_memory_lock({c_string(name)}, {c_string(key)});"
                )
        # Each unit runs at its own precision: the first PRECISION in it, or
        # 4. A routine restores its caller's on return (observed TAFC run).
        if self.routine:
            lines.append("    int saved_precision = jbc_precision;")
        precision = (
            DEFAULT_PRECISION
            if self.default_precision is None
            else self.default_precision
        )
        lines.append(f"    jbc_precision = {precision};")
        seq_scope = self.routine and (
            self.uses_sequential or self.calls or self.has_indirect_call
        )
        if seq_scope:
            lines.extend(
                ["#ifdef JBC_SEQUENTIAL", "    ++jbc_seq_depth;", "#endif"]
            )
        lines.append(f"    body_{u}(&frame, 0);")
        if self.opens_local_files:
            lines.append("    jbc_close_local_files(&frame);")
        if self.routine:
            lines.append("    jbc_precision = saved_precision;")
        if self.is_function:
            lines.append('    *result = frame.result ? frame.result : "";')
        for field in self.local_arrays:
            lines.append(
                f"    if (frame.{field}) jbc_release(frame.{field}->values);"
            )
        for field in sorted(self.mat_parameter_storage):
            lines.append(
                f"    if (frame.{field}) jbc_release(frame.{field}->values);"
            )
        if seq_scope:
            roots = [
                f"&arg{i}->value"
                for i, matrix in enumerate(self.formals.values())
                if not matrix
            ]
            if self.is_function:
                roots.append("result")
            roots.append("NULL")
            lines.extend(
                [
                    "#ifdef JBC_SEQUENTIAL",
                    "    jbc_leave_sequential((const char **[]){"
                    + ", ".join(roots)
                    + "});",
                    "#endif",
                ]
            )
        if not self.routine:
            lines.extend(["    jbc_finish();", "    return 0;"])
        return "\n".join(lines + ["}", ""])


def routine_symbol(name):
    return "routine_" + name.encode("utf8").hex()


def routine_parameters(kinds):
    return [
        f"jbc_matrix arg{i}" if matrix else f"jbc_variable *arg{i}"
        for i, matrix in enumerate(kinds)
    ]


def routine_signature(symbol, kinds, is_function):
    params = ["const char **result"] if is_function else []
    params.extend(routine_parameters(kinds))
    return f"void {symbol}({', '.join(params) or 'void'})"


def argument_fields(kinds):
    return ["matrix" if matrix else "scalar" for matrix in kinds]


EMPTY_SCALAR_ARGUMENT = '(&(jbc_variable){"", 0, 0})'


def empty_argument_name(symbol, index):
    return f"JBCC_EMPTY_{symbol}_{index}"


def direct_arguments(symbol, args, kinds):
    return [
        empty_argument_name(symbol, i) if kind is None else arg
        for i, (arg, kind) in enumerate(zip(args, kinds))
    ]


def compatible_call_kinds(actual, expected):
    return len(actual) == len(expected) and all(
        a is None or a == b for a, b in zip(actual, expected)
    )


def render_empty_arguments(units, signatures):
    definitions = {}
    for unit in units:
        for target, kinds, _ in unit.calls:
            symbol = unit.call_symbol(target.word, kinds)
            for i, kind in enumerate(kinds):
                if kind is None:
                    matrix = signatures[symbol][i]
                    definitions[empty_argument_name(symbol, i)] = (
                        '((jbc_matrix){0})' if matrix else EMPTY_SCALAR_ARGUMENT
                    )
    return "\n".join(
        f"#define {name} {value}" for name, value in definitions.items()
    )


def kind_string(kinds):
    return c_string(
        "".join(
            "E" if matrix is None else "M" if matrix else "S"
            for matrix in kinds
        )
    )


def render_indirect_calls(units):
    if not any(unit.has_indirect_call for unit in units):
        return ""
    lines = [
        "typedef union { jbc_variable *scalar; jbc_matrix matrix; } jbc_argument;",
        "int jbc_match_call_kinds(const char *actual, const char *expected)",
        "{",
        "    for (; *actual && *expected; ++actual, ++expected)",
        "        if (*actual != 'E' && *actual != *expected) return 0;",
        "    return *actual == *expected;",
        "}",
        "static void jbc_call_indirect(const char *name, const char *kinds, const jbc_argument *args,",
        "                              const char *file, int line, int column)",
        "{",
        "    (void)kinds;",
        "    (void)args;",
        '    const char *message = "unknown subroutine";',
    ]
    for unit in units:
        if not unit.routine or unit.is_function:
            continue
        name = unit.routine.word
        kinds = tuple(unit.formals.values())
        args = ", ".join(
            f"(kinds[{i}] == 'E' ? (jbc_matrix){{0}} : args[{i}].matrix)"
            if matrix
            else f"args[{i}].scalar"
            for i, matrix in enumerate(kinds)
        )
        lines.extend(
            [
                f"    if (strcmp(name, {c_string(name, unit.encoding)}) == 0) {{",
                f"        if (jbc_match_call_kinds(kinds, {kind_string(kinds)})) {{",
                f"            {routine_symbol(name)}({args});",
                "            return;",
                "        }",
                '        message = "incompatible arguments for subroutine";',
                "    }",
            ]
        )
    # In a unit test build, a routine the program lacks answers from the
    # test's stubs, as T24 code CALLs @methodName with a name the test
    # stubs (PP InwardMappingFramework.executeBulkLevel, 'ack.api').
    lines.extend(
        [
            "#ifdef JBC_UTF",
            "    if (!strcmp(message, \"unknown subroutine\")) {",
            "        int count = (int)strlen(kinds);",
            "        jbc_utf_argument utf_args[count ? count : 1];",
            "        for (int i = 0; i < count; ++i)",
            "            utf_args[i] = kinds[i] == 'M' ? (jbc_utf_argument){NULL, args[i].matrix, 0}",
            "                          : kinds[i] == 'S' ? (jbc_utf_argument){args[i].scalar, {0}, 0}",
            "                                            : (jbc_utf_argument){NULL, {0}, 0};",
            "        jbc_utf_stub(name, count, utf_args);",
            "        return;",
            "    }",
            "#endif",
        ]
    )
    lines.extend(
        [
            """    fprintf(stderr, "%s:%d:%d: %s '%s'\\n", file, line, column, message, name);""",
            "    jbc_terminate(EXIT_FAILURE);",
            "}",
        ]
    )
    return "\n".join(lines)


def render_utf_targets(units, aliases=None, tables=None, routines=None):
    """jbc_utf_call_target for UTF.runTest: each SUBROUTINE or FUNCTION of
    the program by name, with the test's parameters as its arguments.
    aliases maps other target names, such as an R19 component method
    (AA.Account.AccountMaintain), to the routine that implements it.
    tables maps R19 component tables, as component calls name them, to
    their T24 files, for the UTF records (jbc_utf_table_file), and
    routines maps R19 component methods, as component calls name them, to
    the routines that implement them, which stubs may name instead
    (jbc_utf_routine_name)."""
    if not any(unit.uses_utf for unit in units):
        return ""
    lines = [
        "const char *jbc_utf_table_file(const char *table)",
        "{",
        "    (void)table;",
        *(
            f"    if (!strcmp(table, {c_string(name)})) return {c_string(file)};"
            for name, file in sorted((tables or {}).items())
        ),
        "    return NULL;",
        "}",
        "const char *jbc_utf_routine_name(const char *method)",
        "{",
        "    (void)method;",
        *(
            f"    if (!strcmp(method, {c_string(name)})) return {c_string(routine)};"
            for name, routine in sorted((routines or {}).items())
        ),
        "    return NULL;",
        "}",
        "int jbc_utf_call_target(const char *name, int count, const jbc_utf_argument *params,",
        "                        const char **result)",
        "{",
        "    (void)name;",
        "    (void)count;",
        "    (void)params;",
        "    (void)result;",
    ]
    aliases_of = {}
    for alias, routine in (aliases or {}).items():
        aliases_of.setdefault(routine, []).append(alias)
    for unit in units:
        if not unit.routine:
            continue
        kinds = tuple(unit.formals.values())
        # A scalar parameter for a MAT formal gives the routine a matrix of
        # its fields (jbc_utf_scalar_matrix).
        fits = " && ".join(
            [f"count <= {len(kinds)}"]
            + [
                f"(count <= {i} || params[{i}].scalar)"
                for i, matrix in enumerate(kinds)
                if not matrix
            ]
        )
        args = [
            f"matrices[{i}]"
            if matrix
            else f"(count > {i} ? params[{i}].scalar : &spare[{i}])"
            for i, matrix in enumerate(kinds)
        ]
        loose = [i for i, matrix in enumerate(kinds) if matrix]
        if unit.is_function:
            args.insert(0, "result")
        names = [unit.routine.word] + sorted(
            aliases_of.get(unit.routine.word, ())
        )
        matches = " || ".join(
            f"strcmp(name, {c_string(n, unit.encoding)}) == 0" for n in names
        )
        lines.extend(
            [
                f"    if ({matches}) {{",
                f"        if (!({fits})) return -1;",
                *(
                    [
                        f"        jbc_variable spare[{len(kinds)}];",
                        f"        for (int i = 0; i < {len(kinds)}; ++i) spare[i] = (jbc_variable){{\"\", 0, 0}};",
                    ]
                    if any(not matrix for matrix in kinds)
                    else []
                ),
                *(
                    [f"        jbc_matrix matrices[{len(kinds)}] = {{{{0}}}};"]
                    + [
                        f"        if (count > {i}) matrices[{i}] = params[{i}].scalar"
                        f" ? jbc_utf_scalar_matrix(params[{i}].scalar) : params[{i}].matrix;"
                        for i in loose
                    ]
                    if loose
                    else []
                ),
                f"        {routine_symbol(unit.routine.word)}({', '.join(args)});",
                *(
                    f"        if (count > {i} && params[{i}].scalar) jbc_utf_scalar_back(params[{i}].scalar, matrices[{i}]);"
                    for i in loose
                ),
                "        return 1;",
                "    }",
            ]
        )
    lines.extend(["    return 0;", "}"])
    return "\n".join(lines)


def render_common_sizes(layouts):
    """jbc_common_size: the most members any unit declares for each named
    COMMON block, so that its storage holds them all whichever unit runs
    first (tests/tafc/common-members.b), or 0. Every program defines it,
    as the runtime compiled once with every feature calls it (jbc.h)."""
    lines = [
        "size_t jbc_common_size(const char *name)",
        "{",
        "    (void)name;",
    ]
    for name, shapes in sorted(layouts.items()):
        lines.append(
            f"    if (!strcmp(name, {c_string(name)})) return {len(shapes)};"
        )
    lines += ["    return 0;", "}"]
    return "\n".join(lines)


def render_exit_callbacks(units):
    """jbc_find_exit_callback: the routine CALLONEXIT names, or NULL. Every
    program defines it (jbc.h)."""
    lines = [
        "jbc_exit_callback jbc_find_exit_callback(const char *name, size_t length)",
        "{",
        "    (void)name;",
        "    (void)length;",
    ]
    for unit in units if any(u.uses_callonexit for u in units) else ():
        if (
            not unit.routine
            or unit.is_function
            or tuple(unit.formals.values()) != (False,)
        ):
            continue
        name = unit.routine.word
        literal = c_string(name, unit.encoding)
        lines.append(
            f"    if (length == sizeof {literal} - 1 && !memcmp(name, {literal}, length))"
        )
        lines.append(f"        return {routine_symbol(name)};")
    lines.extend(["    return NULL;", "}"])
    return "\n".join(lines)


def render_subroutine_exists(units):
    if not any(unit.uses_subroutine_exists for unit in units):
        return ""
    lines = [
        "static const char *jbc_subroutine_exists(const char *name, jbc_variable *info)",
        "{",
        "    (void)name;",
        '    jbc_assign_value(info, "");',
    ]
    for unit in units:
        if unit.routine and not unit.is_function:
            name = c_string(unit.routine.word, unit.encoding)
            lines.append(f'    if (!strcmp(name, {name})) return "1";')
    lines.extend(['    return "0";', "}"])
    return "\n".join(lines)


def compile_unit(
    path,
    directories,
    index=0,
    *,
    source_encoding='utf-8',
    separate_external_arities=False,
    defer_unassigned_reads=False,
    source_filter=None,
    include_resolver=None,
    next_warning=None,
    api_call=None,
    package_directives=None,
    component_members=None,
    browser=False,
    include_depth=None,
    builtin_includes=True,
    builtin_used=None,
    stub_void_results=False,
    relax_access=False,
    emulation='prime',
    stub_c_functions=False,
    tafj_literals=False,
    tafj_syntax=False,
    tafc_strict=False,
):
    encoding = SOURCE_ENCODINGS[source_encoding]
    unit = Compiler(
        path,
        index,
        encoding,
        separate_external_arities=separate_external_arities,
        defer_unassigned_reads=defer_unassigned_reads,
        next_warning=next_warning,
        api_call=api_call,
        component_members=component_members,
        browser=browser,
        stub_void_results=stub_void_results,
        relax_access=relax_access,
        emulation=emulation,
        stub_c_functions=stub_c_functions,
        tafj_literals=tafj_literals,
        tafj_syntax=tafj_syntax,
        tafc_strict=tafc_strict,
    )
    preprocessor = Preprocessor(
        directories,
        encoding,
        source_filter=source_filter,
        include_resolver=include_resolver,
        package_directives=package_directives,
        include_depth=include_depth,
        expansion_steps=250_000 if browser else None,
        builtin_includes=builtin_includes,
        builtin_used=builtin_used,
        tafj_syntax=tafj_syntax,
        tafc_strict=tafc_strict,
    )
    tokens = list(preprocessor.read(path))
    if preprocessor.package:
        unit.package = preprocessor.package.word.casefold()
    unit.parse(tokens)
    unit.package_directives = tuple(preprocessor.package_directives)
    return unit


# Headers that jbcc supplies when the include paths have none, so that the
# guide's examples translate; see src/jbcc/include/JBC.h.
BUILTIN_INCLUDES = {'JBC.h': Path(__file__).with_name('include') / 'JBC.h'}


def builtin_include_note(names):
    return "".join(
        f"note: using jbcc's built-in {name} (definitions used by the jBC guide's "
        "examples, not the jBASE header); pass --no-builtin-includes to turn it off\n"
        for name in sorted(names)
    )


RUNTIME_INCLUDE = '#include "jbc.h"\n'


def read_header():
    """The runtime's interface (jbc.h), which a program includes when the
    runtime is compiled apart from it."""
    return Path(__file__).with_name('jbc.h').read_text(encoding='utf-8')


def read_runtime():
    """The runtime as a standalone program holds it: jbc.h, then jbc.c
    without its include of jbc.h."""
    source = Path(__file__).with_name('jbc.c').read_text(encoding='utf-8')
    if RUNTIME_INCLUDE not in source:
        raise AssertionError('jbc.c must include jbc.h')
    return read_header() + source.replace(RUNTIME_INCLUDE, '', 1)


def compile_program(
    paths,
    directories,
    memory_files=(),
    memory_dicts=(),
    memory_locks=(),
    *,
    source_encoding='utf-8',
    defer_unassigned_reads=False,
    browser=False,
    source_filter=None,
    include_resolver=None,
    include_depth=None,
    builtin_includes=True,
    emulation='prime',
    link_packages=False,
    unit_options=None,
    utf_aliases=None,
    stub_missing=False,
    utf_tables=None,
    utf_routines=None,
):
    """link_packages links units with T24 $PACKAGE directives by their
    global routine names, as tools/run_tuts.py does; unit_options are
    further compile_unit options, such as the R19 component settings;
    utf_aliases are other names UTF.setTarget may give a routine, and
    stub_missing stubs the routines no unit defines, and utf_tables and
    utf_routines name component tables' files and component methods'
    routines (link_units)."""
    for name, _ in memory_locks:
        if name not in memory_files:
            raise Diagnostic(f"--memory-lock requires --memory-file {name}")
    units = []
    routines = {}
    programs = []
    builtin_used = set()
    # A T24 unit test (*.tut) was written for TAFJ, which may take a word
    # jbccom reserves as a name; so may the routines it is built with.
    unit_options = dict(unit_options or {})
    if any(str(path).endswith('.tut') for path in paths):
        unit_options.setdefault('tafj_syntax', True)
    for i, path in enumerate(paths):
        unit = compile_unit(
            path,
            directories,
            i,
            source_encoding=source_encoding,
            defer_unassigned_reads=defer_unassigned_reads,
            browser=browser,
            source_filter=source_filter,
            include_resolver=include_resolver,
            include_depth=include_depth,
            builtin_includes=builtin_includes,
            builtin_used=builtin_used,
            emulation=emulation,
            **(unit_options or {}),
        )
        if browser and bool(i) != bool(unit.routine):
            if unit.routine:
                unit.error("entry file must be a main program", unit.routine)
            raise Diagnostic(f"{path}:1:1: linked unit must declare a routine")
        if len(paths) > 1 and unit.package_directives and not link_packages:
            unit.error(
                "package-aware linkage is unsupported",
                unit.package_directives[0],
            )
        units.append(unit)
        if unit.routine:
            name = unit.routine.word
            if name in routines:
                unit.error("duplicate routine", unit.routine)
            routines[name] = unit
        else:
            programs.append(unit)
    return link_units(
        units,
        memory_files,
        memory_dicts,
        memory_locks,
        utf_aliases=utf_aliases,
        builtin_used=builtin_used,
        stub_missing=stub_missing,
        utf_tables=utf_tables,
        utf_routines=utf_routines,
    )


def link_units(units, *args, **kwargs):
    """Check the linkage of compiled units, one main program and its
    routines, and return the program's C source and libraries (link_parts
    takes the same arguments)."""
    parts = link_parts(units, *args, **kwargs)
    source = "\n".join(
        [parts.features, parts.runtime]
        + parts.prototypes
        + [text for _, text in parts.rendered]
        + parts.stubs
    )
    return source, parts.libraries


class LinkedParts:
    """A linked program in parts, so that a caller can compile each
    routine apart from the program (unit_declarations) and reuse its
    object; link_units joins them into one C source."""

    def __init__(self, **fields):
        self.__dict__.update(fields)


def link_parts(
    units,
    memory_files=(),
    memory_dicts=(),
    memory_locks=(),
    *,
    utf_aliases=None,
    builtin_used=(),
    stub_missing=False,
    utf_tables=None,
    utf_routines=None,
):
    """link_units' checks and C, in parts (LinkedParts). utf_tables and
    utf_routines are render_utf_targets' tables and routines. Each unit
    needs a distinct index (compile_unit's index). With stub_missing, a
    routine no unit defines gets a body that answers from the UTF stubs
    of a unit test (TUT.md)."""
    routines = {}
    programs = []
    for unit in units:
        if unit.routine:
            routines[unit.routine.word] = unit
        else:
            programs.append(unit)
    stubs = {}
    if stub_missing:
        for unit in units:
            for target, kinds, is_function in unit.calls:
                if target.word not in routines:
                    stubs.setdefault(
                        target.word,
                        (tuple(bool(kind) for kind in kinds), is_function),
                    )
    if len(programs) != 1:
        raise Diagnostic("expected one main program among the input files")
    programs[0].needs_arguments = any(unit.needs_arguments for unit in units)
    programs[0].uses_session = any(unit.uses_session for unit in units)
    programs[0].uses_startup_clock = any(
        unit.uses_startup_clock for unit in units
    )
    layouts = {}
    for unit in units:
        for name, block in unit.commons.items():
            known = layouts.setdefault(name, list(block.shapes))
            # A COMMON matrix keeps the dimensions it is first given, as in
            # TAFC (tests/tafc/common-dims.b), and units that declare fewer
            # or more members share the ones they have by position
            # (tests/tafc/common-members.b); the ranks agree.
            if not all(len(a) == len(b) for a, b in zip(known, block.shapes)):
                unit.error(
                    f"incompatible COMMON layout for /{name}/", block.token
                )
            for i, shape in enumerate(block.shapes):
                if i < len(known):
                    known[i] = tuple(
                        x if x is not None else y
                        for x, y in zip(known[i], shape)
                    )
                else:
                    known.append(shape)
        for target, kinds, is_function in unit.calls:
            if target.word in stubs:
                formals, stub_is_function = stubs[target.word]
                if stub_is_function != is_function:
                    unit.error(
                        f"calls to '{target.word}' disagree on a result", target
                    )
                if not compatible_call_kinds(kinds, formals):
                    unit.error(
                        f"calls to '{target.word}' disagree on their arguments",
                        target,
                    )
                continue
            if (
                target.word not in routines
                or routines[target.word].is_function != is_function
            ):
                kind = "function" if is_function else "subroutine"
                unit.error(f"unknown {kind} '{target.word}'", target)
            if len(kinds) != len(routines[target.word].formals):
                unit.error(f"wrong argument count for '{target.word}'", target)
            if not compatible_call_kinds(
                kinds, tuple(routines[target.word].formals.values())
            ):
                unit.error(
                    f"scalar/MAT argument mismatch for '{target.word}'", target
                )
    runtime = read_runtime()
    prototypes = [u.signature() + ";" for u in routines.values()]
    prototypes += [
        routine_signature(routine_symbol(name), kinds, is_function) + ";"
        for name, (kinds, is_function) in stubs.items()
    ]
    prototypes.append(render_indirect_calls(units))
    prototypes.append(
        render_utf_targets(units, utf_aliases, utf_tables, utf_routines)
    )
    prototypes.append(render_exit_callbacks(units))
    prototypes.append(render_common_sizes(layouts))
    prototypes.append(render_subroutine_exists(units))
    signatures = {
        **{
            routine_symbol(name): tuple(u.formals.values())
            for name, u in routines.items()
        },
        **{routine_symbol(name): kinds for name, (kinds, _) in stubs.items()},
    }
    prototypes.append(render_empty_arguments(units, signatures))
    features = runtime_features(units)
    if layouts:
        # Only a linked program defines jbc_common_size (render_common_sizes);
        # a unit rendered alone, as the corpus checker does, sizes each
        # block from its own declaration.
        features = "\n".join(
            filter(None, [features, "#define JBC_COMMON_SIZES 1"])
        )
    for unit in units:
        for warning in unit.warnings:
            print(warning, file=sys.stderr)
    if builtin_used:
        print(builtin_include_note(builtin_used), end='', file=sys.stderr)
    libraries = ['-lm'] if any(unit.uses_math for unit in units) else []
    return LinkedParts(
        features=features,
        runtime=runtime,
        prototypes=prototypes,
        rendered=[
            (u, u.render(memory_files, memory_dicts, memory_locks))
            for u in units
        ],
        stubs=[render_utf_stub(name, *stub) for name, stub in stubs.items()],
        libraries=libraries,
        signatures=signatures,
        is_function={
            **{routine_symbol(n): u.is_function for n, u in routines.items()},
            **{routine_symbol(n): f for n, (_, f) in stubs.items()},
        },
    )


# What a routine compiled apart from its program declares of the program's
# own definitions (render_indirect_calls, render_subroutine_exists), which
# the program then defines without static (SEPARATE_HOOKS).
INDIRECT_CALL_DECLARATIONS = (
    "typedef union { jbc_variable *scalar; jbc_matrix matrix; } jbc_argument;\n"
    "int jbc_match_call_kinds(const char *actual, const char *expected);\n"
    "void jbc_call_indirect(const char *name, const char *kinds, const jbc_argument *args,\n"
    "                       const char *file, int line, int column);"
)
SUBROUTINE_EXISTS_DECLARATION = (
    "const char *jbc_subroutine_exists(const char *name, jbc_variable *info);"
)
SEPARATE_HOOKS = ("jbc_call_indirect", "jbc_subroutine_exists")


def unit_declarations(unit, parts):
    """What a routine's C needs before it when compiled apart from the
    rest of its program, after the runtime's header: the routines it calls
    and its empty arguments. None when it can't be compiled apart."""
    if not unit.routine:
        return None
    lines = []
    if unit.has_indirect_call:
        lines.append(INDIRECT_CALL_DECLARATIONS)
    if unit.uses_subroutine_exists:
        lines.append(SUBROUTINE_EXISTS_DECLARATION)
    empty = {}
    declared = set()
    for target, kinds, is_function in unit.calls:
        symbol = unit.call_symbol(target.word, kinds)
        if symbol not in parts.signatures:
            return None
        formals = parts.signatures[symbol]
        if symbol not in declared:
            declared.add(symbol)
            lines.append(
                routine_signature(symbol, formals, parts.is_function[symbol])
                + ";"
            )
        for i, kind in enumerate(kinds):
            if kind is None:
                empty[empty_argument_name(symbol, i)] = (
                    '((jbc_matrix){0})' if formals[i] else EMPTY_SCALAR_ARGUMENT
                )
    lines += [f"#define {name} {value}" for name, value in empty.items()]
    return "\n".join(lines)


def render_utf_stub(name, kinds, is_function):
    """The body of a routine a unit test's program calls but doesn't
    define: the UTF runtime answers from the test's stubs."""
    args = ", ".join(
        f"{{NULL, arg{i}, 0}}" if matrix else f"{{arg{i}, {{0}}, 0}}"
        for i, matrix in enumerate(kinds)
    )
    vector = "args" if kinds else "NULL"
    lines = [routine_signature(routine_symbol(name), kinds, is_function), "{"]
    if kinds:
        lines.append(f"    jbc_utf_argument args[] = {{{args}}};")
    call = f"jbc_utf_stub({c_string(name)}, {len(kinds)}, {vector})"
    lines.append(
        f"    *result = {call};" if is_function else f"    (void){call};"
    )
    lines += ["}", ""]
    return "\n".join(lines)


def runtime_features(units):
    flags = []
    if any(unit.uses_callonexit for unit in units):
        flags.append("#define JBC_CALLONEXIT 1")
    if any(unit.uses_math for unit in units):
        flags.append("#define JBC_MATH 1")
    if any(unit.uses_execute for unit in units):
        flags.append("#define JBC_EXECUTE 1")
    if any(unit.uses_putenv for unit in units):
        flags.append("#define JBC_PUTENV 1")
    if any(unit.uses_regexp for unit in units):
        flags.append("#define JBC_REGEXP 1")
    if any(getattr(unit, "uses_xml", False) for unit in units):
        flags.append("#define JBC_XML 1")
    if any(unit.uses_cache for unit in units):
        flags.append("#define JBC_CACHE 1")
    if any(unit.uses_host_info for unit in units):
        flags.append("#define JBC_HOST_INFO 1")
    if any(unit.uses_chdir for unit in units):
        flags.append("#define JBC_CHDIR 1")
    if any(unit.uses_hush for unit in units):
        flags.append("#define JBC_HUSH 1")
    if any(unit.uses_timestamp for unit in units):
        flags.append("#define JBC_TIMESTAMP 1")
    if any(unit.uses_sleep for unit in units):
        flags.append("#define JBC_SLEEP 1")
    if any(unit.uses_sequential for unit in units):
        flags.append("#define JBC_SEQUENTIAL 1")
    if any(unit.uses_saved_lists for unit in units):
        flags.append("#define JBC_SAVED_LISTS 1")
    if any(unit.uses_hashed_files for unit in units):
        flags.append("#define JBC_HASHED_FILES 1")
    if any(unit.uses_report for unit in units):
        flags.append("#define JBC_REPORT 1")
    if any(unit.terminal for unit in units):
        flags.append("#define JBC_TERMINAL 1")
    if any(unit.uses_session for unit in units):
        flags.append("#define JBC_SESSION 1")
    if any(unit.uses_userstats for unit in units):
        flags.append("#define JBC_USERSTATS 1")
    if any(unit.uses_utf for unit in units):
        flags.append("#define JBC_UTF 1")
    return "\n".join(flags)


def run_driver_command(command, *, verbose):
    if verbose:
        print(shlex.join(command), file=sys.stderr, flush=True)
    return subprocess.run(command)


def build_executable(source, output, libraries, *, verbose):
    try:
        compiler = shlex.split(os.environ.get('CC') or 'cc')
        flags = shlex.split(os.environ.get('CC_FLAGS', ''))
    except ValueError as error:
        raise Diagnostic(f"invalid CC or CC_FLAGS: {error}") from error
    if not compiler:
        raise Diagnostic("CC must name a C compiler")
    # Linking beside the destination keeps the final rename atomic.
    with tempfile.TemporaryDirectory(dir=output.parent) as directory:
        c_file = Path(directory) / 'program.c'
        binary = Path(directory) / 'program'
        c_file.write_text(source, encoding='utf-8')
        command = (
            compiler
            + ['-std=c99', str(c_file)]
            + libraries
            + flags
            + ['-o', str(binary)]
        )
        completed = run_driver_command(command, verbose=verbose)
        if completed.returncode:
            raise Diagnostic(
                f"C compiler exited with status {completed.returncode}"
            )
        os.replace(binary, output)


class BlockHelpFormatter(argparse.RawTextHelpFormatter):
    """Each option on its own line, its description indented below it and a
    blank line after it, as in cc --help."""

    def __init__(self, prog):
        super().__init__(prog, max_help_position=8, width=80)

    def _format_action(self, action):
        return super()._format_action(action) + "\n"


def option_help(text):
    """Dedent a help block written as an indented triple-quoted string."""
    return textwrap.dedent(text).strip("\n")


HELP_EPILOG = option_help(
    """
    environment:
      CC        C compiler for --exe and --run (default: cc)
      CC_FLAGS  extra flags for that compiler, split like a shell would

    examples:
      jbcc hello.b -o hello.c              translate to standalone C99
      jbcc --exe main.b util.b -o main     build a program and its routines
      jbcc --run hello.b                   build in a temporary directory and run
      jbcc --run -I include report.b       search include/ for INCLUDE files

    The README describes each statement, function and option in detail:
    https://github.com/jbc-lang/jbcc
    """
)


def main(argv=None):
    argv = sys.argv[1:] if argv is None else list(argv)
    # Everything after the first -- belongs to the program that --run
    # starts, so split it off before argparse, which would take it as more
    # source files.
    program_arguments = []
    if '--' in argv:
        split = argv.index('--')
        argv, program_arguments = argv[:split], argv[split + 1 :]
    cli = argparse.ArgumentParser(
        description=__doc__,
        epilog=HELP_EPILOG,
        formatter_class=BlockHelpFormatter,
    )
    cli.add_argument(
        'source',
        nargs='+',
        type=Path,
        help=option_help(
            """
            jBC source files. The first is the main program; the others are
            the subroutines and functions it calls, linked into one program.
            """
        ),
    )
    inputs = cli.add_argument_group('input')
    inputs.add_argument(
        '-I',
        dest='directories',
        action='append',
        type=Path,
        default=[],
        metavar='DIR',
        help=option_help(
            """
            Search DIR for $INSERT and INCLUDE files, after the including
            file's directory. Repeat it to search several directories in order.
            """
        ),
    )
    inputs.add_argument(
        '--no-builtin-includes',
        dest='builtin_includes',
        action='store_false',
        help=option_help(
            """
            Report a missing JBC.h instead of using jbcc's built-in copy. The
            built-in JBC.h defines only the constants the jBC guide's examples
            use, and jbcc says on stderr when it uses it. A JBC.h found on the
            include paths always wins.
            """
        ),
    )
    inputs.add_argument(
        '--source-encoding',
        choices=SOURCE_ENCODINGS,
        default='utf-8',
        help=option_help(
            """
            utf-8 (default) decodes the sources as UTF-8 and reports invalid
            bytes. bytes keeps every source byte as is, for older code pages
            such as the T24 sources.
            """
        ),
    )
    inputs.add_argument(
        '--emulation',
        choices=EMULATIONS,
        default='prime',
        help=option_help(
            """
            The jBASE emulation to follow, as JBCEMULATE names it. prime
            (default) is the emulation T24 runs under; jbase is jBASE's own.
            It decides, for example, the argument order of the CONVERT
            function, what LOCATE searches and the MATCH pattern codes.
            """
        ),
    )
    output = cli.add_argument_group('output and build')
    output.add_argument(
        '-o',
        type=Path,
        metavar='OUTPUT',
        help=option_help(
            """
            Write the C program, or with --exe the executable, to OUTPUT.
            Required unless --run is given.
            """
        ),
    )
    output.add_argument(
        '--exe',
        action='store_true',
        help=option_help(
            """
            Build a native executable with the C compiler named by CC, adding
            CC_FLAGS, instead of writing C.
            """
        ),
    )
    output.add_argument(
        '--run',
        action='store_true',
        help=option_help(
            """
            Build a native executable and run it, passing on its exit status.
            Without -o the executable lives in a temporary directory.
            Arguments after -- go to the program, as SENTENCE() sees them:
            jbcc --run calc.b -- 3 4 +
            """
        ),
    )
    output.add_argument(
        '-v',
        '--verbose',
        action='store_true',
        help='Print each external command, such as the C compiler, to stderr.',
    )
    diagnostics = cli.add_argument_group('diagnostics')
    diagnostics.add_argument(
        '--tafj-syntax',
        action='store_true',
        help=option_help(
            """
            Accept what TAFJ, for which T24 R19 was written, takes and TAFC's
            jbccom refuses: a reserved word such as KEY, DATE or PROGRAM as a
            name, SELECT of an expression, and @COMPANYNO, @SYS_BELL and
            @USER_NO. By default jbcc refuses them, as jbccom does.
            """
        ),
    )
    diagnostics.add_argument(
        '--tafc-strict',
        action='store_true',
        help=option_help(
            """
            Also refuse what TAFC PB201214's jcompile refuses and jbcc takes
            by default, such as empty parentheses in SUBROUTINE NAME() and
            CALL NAME(), THEN or ELSE after WRITE, and OSBREAD without AT.
            """
        ),
    )
    diagnostics.add_argument(
        '--defer-unassigned-reads',
        action='store_true',
        help=option_help(
            """
            The default: when jbcc cannot prove that a variable is assigned
            before it is read, it warns and checks the read at runtime,
            which warns and uses '', as TAFC does.
            """
        ),
    )
    diagnostics.add_argument(
        '--reject-unassigned-reads',
        action='store_true',
        help=option_help(
            """
            Reject a program that reads a variable jbcc cannot prove is
            assigned, instead of checking the read at runtime.
            """
        ),
    )
    memory = cli.add_argument_group(
        'in-memory test backend',
        option_help(
            """
            Programs that OPEN files can run against empty in-memory files,
            without a database.
            """
        ),
    )
    memory.add_argument(
        '--memory-file',
        dest='memory_files',
        action='append',
        default=[],
        metavar='NAME',
        help='Provide an empty in-memory file NAME. Repeatable.',
    )
    memory.add_argument(
        '--memory-dict',
        dest='memory_dicts',
        action='append',
        default=[],
        metavar='NAME',
        help='Provide an empty dictionary section for file NAME. Repeatable.',
    )
    memory.add_argument(
        '--memory-lock',
        dest='memory_locks',
        action='append',
        nargs=2,
        default=[],
        metavar=('FILE', 'KEY'),
        help=option_help(
            """
            Make record KEY of in-memory file FILE look locked by another
            process, to exercise LOCKED clauses. FILE must also be given with
            --memory-file. Repeatable.
            """
        ),
    )
    usage = cli.format_usage()
    cli.usage = usage[len('usage: ') :].rstrip() + ' [-- ARGUMENT ...]'
    args = cli.parse_args(argv)
    if args.o is None and not args.run:
        cli.error('the following arguments are required: -o')
    if args.tafc_strict and args.tafj_syntax:
        cli.error('--tafc-strict and --tafj-syntax cannot be used together')
    if program_arguments and not args.run:
        cli.error('arguments after -- need --run')
    try:
        if args.o is not None and any(
            args.o.resolve() == p.resolve() for p in args.source
        ):
            raise Diagnostic("source and output paths must differ")
        result, libraries = compile_program(
            args.source,
            args.directories,
            args.memory_files,
            args.memory_dicts,
            args.memory_locks,
            source_encoding=args.source_encoding,
            defer_unassigned_reads=not args.reject_unassigned_reads,
            builtin_includes=args.builtin_includes,
            emulation=args.emulation,
            unit_options={
                name: True
                for name in ('tafj_syntax', 'tafc_strict')
                if getattr(args, name)
            },
        )
        if args.exe or args.run:
            destination = (
                tempfile.TemporaryDirectory(prefix='jbcc-')
                if args.o is None
                else nullcontext()
            )
            with destination as directory:
                binary = args.o or Path(directory) / 'program'
                build_executable(
                    result, binary, libraries, verbose=args.verbose
                )
                if args.run:
                    completed = run_driver_command(
                        [str(binary.absolute()), *program_arguments],
                        verbose=args.verbose,
                    )
                    status = completed.returncode
                    return status if status >= 0 else 128 - status
            return 0
        with tempfile.NamedTemporaryFile(
            dir=args.o.parent, delete=False, mode='w', encoding='utf-8'
        ) as output:
            try:
                output.write(result)
                output.close()
                os.replace(output.name, args.o)
            finally:
                if os.path.exists(output.name):
                    os.unlink(output.name)
    except (Diagnostic, OSError, UnicodeError) as error:
        print(error, file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
