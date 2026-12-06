/** Translate individual corpus units and ask cc to validate their generated C.
 * A port of tools/check_corpus.py.
 *
 *   bun tools/check_corpus.ts CORPUS [options] > report.json
 *
 * Python's ProcessPoolExecutor is a pool of worker processes running this
 * script with --worker: each reads the parent's arguments, sets itself up
 * as initialize_worker does, then takes tasks (a chunk of entries) one at
 * a time from its stdin and answers each with one JSON line. Tasks are cut
 * as pool.map cuts them (16 entries, or 4 batches with --c-batch) and their
 * results are put back in order, so the report is Python's. With -j 1 the
 * units are checked in this process. Python's dicts are Maps or plain
 * objects with fixed keys, tuples arrays; the report is written as
 * json.dumps writes it (tools/corpus_py.ts). */

import { Database, SQLiteError } from 'bun:sqlite';
import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import nodePath from 'node:path';

import {
  Diagnostic,
  encodeUtf8,
  host,
  printStderr,
  PyUnicodeDecodeError,
  SourceEncodingError,
  setHost,
  type Token,
} from '../src/core.ts';
import { ArgumentParser, BlockHelpFormatter, CliExit, option_help, type Action, type Group } from '../src/cli.ts';
import { directive_error } from '../src/lexer.ts';
import { compile_program, compile_unit, read_runtime, runtime_features } from '../src/linker.ts';
import { nodeHost } from '../src/node-host.ts';
import { PyPath } from '../src/path.ts';
import { casefold, PyError, PyOSError, pyEquals, rsplit, sorted } from '../src/py.ts';
import {
  compatible_call_kinds,
  render_empty_arguments,
  render_exit_callbacks,
  render_indirect_calls,
  render_subroutine_exists,
  render_utf_targets,
  routine_signature,
} from '../src/render.ts';
import { SOURCE_ENCODINGS } from '../src/tables.ts';
import * as c_batch from './c_batch.ts';
import * as runtime_object from './runtime_object.ts';
import {
  Coverage,
  read_catalogues,
  record_calls,
  relative_to,
  ValueError as CatalogueValueError,
  type Call,
} from './api_coverage.ts';
import { read_component_members, ValueError, type OwnedMember } from './t24_components.ts';
import { BOL, Counter, end, EOL, jsonDumps, NS, Re, splitlines, start, W } from './corpus_py.ts';

setHost(nodeHost);

export const ROOT = new PyPath(realpathSync(nodePath.resolve(import.meta.dir, '..')));
/** The compiler's API, as Python's check_corpus.COMPILER module. */
export const COMPILER = {
  compile_unit,
  compile_program,
  read_runtime,
  runtime_features,
  routine_signature,
  compatible_call_kinds,
  render_indirect_calls,
  render_utf_targets,
  render_exit_callbacks,
  render_subroutine_exists,
  render_empty_arguments,
  directive_error,
  option_help,
  BlockHelpFormatter,
  SOURCE_ENCODINGS,
  Diagnostic,
  SourceEncodingError,
};
export const RUNTIME = COMPILER.read_runtime();
// The checks every unit's C passes, as jbcc's native builds compile it.
export const C_CHECK_FLAGS = ['-std=c99', '-Wall', '-Wextra', '-Werror', '-pedantic'];
// Units per cc run (--c-batch). Past about 32 the time no longer falls.
export const C_BATCH = 32;
export const R07_LA_PARAMETER_STUB = ROOT.join('tools/corpus_stubs/r07/I_F.LA.PARAMETER');

/** A source fix: the pattern, whose group "edit" is replaced, and the
 * replacement or a function of the replaced text. */
export type SourceFix = readonly [Re, string | ((value: string) => string)];

export const T24_SOURCE_FIXES: ReadonlyMap<string, SourceFix> = new Map<string, SourceFix>([
  [
    'STEST.AZ.PD.DATES.CHK',
    [
      // r"^[ \t]*[\w.]+[ \t]*=[ \t]*[\w.]+<(?P<edit>\.AZ\.SLS\.TYPE\.I)(?=[ \t]*,)", re.M
      new Re(
        `${BOL}[ \\t]*[${W.slice(1, -1)}.]+[ \\t]*=[ \\t]*[${W.slice(1, -1)}.]+<(?<edit>\\.AZ\\.SLS\\.TYPE\\.I)(?=[ \\t]*,)`,
        'u',
      ),
      'AZ.SLS.TYPE.I',
    ],
  ],
  [
    'TK.VALIDATE.SYSGEN.FILES',
    [
      // r"^[ \t]*(?:IF[ \t]+)?(?P<edit>1ST\.RECORD)(?=[ \t]*=|[ \t]+THEN\b)", re.M
      new Re(`${BOL}[ \\t]*(?:IF[ \\t]+)?(?<edit>1ST\\.RECORD)(?=[ \\t]*=|[ \\t]+THEN(?!${W}))`, 'u'),
      'FIRST.RECORD',
    ],
  ],
  [
    'LIST.DATA',
    [
      // r'^[ \t]*THE\.ARGS[ \t]*=[ \t]*"F\.\.\.":[ \t]*(?P<edit>FM)(?=[ \t]*:"F\.\.\.")', re.M
      new Re(`${BOL}[ \\t]*THE\\.ARGS[ \\t]*=[ \\t]*"F\\.\\.\\.":[ \\t]*(?<edit>FM)(?=[ \\t]*:"F\\.\\.\\.")`, 'u'),
      '@FM',
    ],
  ],
]);

/** format(Decimal(value), "f") for a number written with an exponent. */
export function decimal_f(value: string): string {
  const m = /^([+-]?)([0-9]*)(?:\.([0-9]*))?[Ee]([+-]?[0-9]+)$/.exec(value)!;
  const sign = m[1] === '-' ? '-' : '';
  const fraction = m[3] ?? '';
  const digits = (m[2]! + fraction).replace(/^0+(?=.)/, '') || '0';
  const exponent = Number(m[4]) - fraction.length;
  if (exponent >= 0) return sign + (digits === '0' ? '0' : digits + '0'.repeat(exponent));
  const point = digits.length + exponent;
  if (point > 0) return sign + digits.slice(0, point) + '.' + digits.slice(point);
  return sign + '0.' + '0'.repeat(-point) + digits;
}

export const R07_DECIMAL_COEFFICIENT: SourceFix = [
  // r"^[ \t]*[A-Za-z]+[0-9]+[ \t]*=[ \t]*"
  // r"(?P<edit>[+-]?[0-9]+\.[0-9]+[Ee][+-]?[0-9]{1,3})[ \t]*$", re.M
  new Re(
    `${BOL}[ \\t]*[A-Za-z]+[0-9]+[ \\t]*=[ \\t]*` + `(?<edit>[+-]?[0-9]+\\.[0-9]+[Ee][+-]?[0-9]{1,3})[ \\t]*${EOL}`,
    'u',
  ),
  (value: string) => decimal_f(value),
];

export const R07_SOURCE_FIXES: ReadonlyMap<string, SourceFix> = new Map<string, SourceFix>([
  ['STEST.AZ.PD.DATES.CHK', T24_SOURCE_FIXES.get('STEST.AZ.PD.DATES.CHK')!],
  [
    'COMPARE.DB.JBASE',
    [
      // r"^[ \t]*\$INCLUDE[ \t]+(?P<edit>/usr/jbc/include/JBC\.h)(?=[ \t]*(?:;|$))", re.M
      new Re(`${BOL}[ \\t]*\\$INCLUDE[ \\t]+(?<edit>/usr/jbc/include/JBC\\.h)(?=[ \\t]*(?:;|${EOL}))`, 'u'),
      'JBC.h',
    ],
  ],
  [
    'MG.EOD.REDEFINE.CONTRACT.RATES',
    [
      // r"^[ \t]*CHECK\.DATE[ \t]*=[ \t]*CR\.REC\(CR\.EVENT\.DATE"
      // r"(?P<edit>,[ \t]*1)(?=\)<1,[ \t]*I>)", re.M
      new Re(
        `${BOL}[ \\t]*CHECK\\.DATE[ \\t]*=[ \\t]*CR\\.REC\\(CR\\.EVENT\\.DATE` + `(?<edit>,[ \\t]*1)(?=\\)<1,[ \\t]*I>)`,
        'u',
      ),
      '',
    ],
  ],
  ['TU.LIB.STD.CDF', R07_DECIMAL_COEFFICIENT],
  ['TU.LIB.STD.INV', R07_DECIMAL_COEFFICIENT],
]);

export const R13_SOURCE_FIXES: ReadonlyMap<string, SourceFix> = new Map([
  ['STEST.AZ.PD.DATES.CHK', T24_SOURCE_FIXES.get('STEST.AZ.PD.DATES.CHK')!],
]);

export const R12_SOURCE_FIXES: ReadonlyMap<string, SourceFix> = new Map([
  ['STEST.AZ.PD.DATES.CHK', T24_SOURCE_FIXES.get('STEST.AZ.PD.DATES.CHK')!],
]);

// R19 keeps each source in a module tree, so its fixes name the path from
// the extract root.
export const R19_SOURCE_FIXES: ReadonlyMap<string, SourceFix> = new Map<string, SourceFix>([
  // Two assignments on one line without a separator.
  [
    'CALEND/CALEND_ReserveAccounts/Source/Private/CALEND.PAY.RESERVE.ACCOUNT.LOAD.b',
    [
      // r"^[ \t]*CalendParameterRecord[ \t]*=[ \t]*''(?P<edit>[ \t]+)(?=ParamError[ \t]*=)", re.M
      new Re(`${BOL}[ \\t]*CalendParameterRecord[ \\t]*=[ \\t]*''(?<edit>[ \\t]+)(?=ParamError[ \\t]*=)`, 'u'),
      '; ',
    ],
  ],
  // PRINT ... : '      :     ' FMT(...) lacks the : before the second FMT.
  [
    'ATMFRM/ATMFRM_Mapping/Source/Private/AT.GEN.ISO.RES.MSG.b',
    [
      // r"^[ \t]*PRINT FMT\(CURR\.HEAD\.ELEMENT, '3\" \"L'\)[ \t]*:[ \t]*'      :     '(?P<edit>[ \t]+)(?=FMT\()", re.M
      new Re(
        `${BOL}[ \\t]*PRINT FMT\\(CURR\\.HEAD\\.ELEMENT, '3" "L'\\)[ \\t]*:[ \\t]*'      :     '(?<edit>[ \\t]+)(?=FMT\\()`,
        'u',
      ),
      ' : ',
    ],
  ],
  // The leading-dot selector seen in R07, R10 and R13, in the SEAT test.
  ['SE/SE_TestRetail/Source/Private/STEST.AZ.PD.DATES.CHK.b', T24_SOURCE_FIXES.get('STEST.AZ.PD.DATES.CHK')!],
  // Two DAS inserts end an EQU with a comma and start the next line with
  // EQU again. The local reference (jpp, 201015.001) reports a syntax
  // error, while R19's own compiler evidently accepts it. Drop the comma.
  ...(
    [
      ['AA_ProductManagement', 'AA.PRODUCT.DESIGNER'],
      ['AA_ProductFramework', 'AA.PRODUCT.LINE'],
    ] as const
  ).map(
    ([module, table]): [string, SourceFix] => [
      `AA/${module}/Source/Public/I_DAS.${table}`,
      [
        // r"^[ \t]*EQU[ \t]+\S+[ \t]+TO[ \t]+\S+?(?P<edit>,)[ \t]*\r?$(?=\n[ \t]*EQU\b)", re.M
        new Re(`${BOL}[ \\t]*EQU[ \\t]+${NS}+[ \\t]+TO[ \\t]+${NS}+?(?<edit>,)[ \\t]*\\r?${EOL}(?=\\n[ \\t]*EQU(?!${W}))`, 'u'),
        '',
      ],
    ],
  ),
]);

// Release extracts with the folder that holds the fixed files (null when
// fixes name paths from the root) and the fixes for that release.
export const RELEASE_SOURCE_FIXES: ReadonlyMap<string, readonly [PyPath | null, ReadonlyMap<string, SourceFix>]> = new Map<
  string,
  readonly [PyPath | null, ReadonlyMap<string, SourceFix>]
>([
  ['200707-R07', [new PyPath('GLOBUS.BP'), R07_SOURCE_FIXES]],
  ['201201-R12', [new PyPath('BP'), R12_SOURCE_FIXES]],
  ['201307-R13', [new PyPath('T24.BP'), R13_SOURCE_FIXES]],
  ['201809-R19', [null, R19_SOURCE_FIXES]],
]);

// R19's test framework components (SE_TestFramework, SE_TestBankingFramework,
// SE_TestOtherApplication, SE_TestRetail, SE_TestToolsFramework) hold the
// SEAT test harness and its tests, which are out of scope for production
// translation.
// re.compile(r"^SE/SE_Test[^/]*/") (match)
export const TEST_FRAMEWORK = /^SE\/SE_Test[^/]*\//;
export const TEST_FRAMEWORK_REASON = 'T24 test framework component';

export function excluded_reason(release: string, relative: string): string {
  const local = LOCAL_ROUTINES.get(release) ?? new Map<string, string>();
  return local.get(relative) ?? TEST_FRAMEWORK_REASON;
}

// Component members stubbed for testing with --t24-stub-members: each
// accepts any arguments, as scalars or matrices, and every use is reported.
export const T24_MEMBER_STUBS: ReadonlyMap<string, string> = new Map<string, string>([
  // A Java varargs helper: declared with 3 parameters, called by the SEAT
  // tests with 2 to 8 (instance, "getTermRate", currency, ...).
  ['TF.L3Helper.testPublishedMethod', 'function'],
  // Declarations that omit the () matrix marker on a parameter every
  // caller passes with MAT, as in TransferBalance's "MatrAccount string"
  // for MAT R.MATACCOUNT.
  ...[
    'AA.ActivityMessaging.FullScheduleDetails',
    'AU.API.TransferBalance',
    'GA.Foundation.OfsPublishUpdate',
    'MI.AverageBalances.BookDatePcEntriesBuild',
  ].map((name): [string, string] => [name, 'subroutine']),
  // Methods R19 calls that no component definition in the dump declares.
  ...[
    'OA.Decision.DecisionDefaultValues',
    'PP.InwardCreditTransferInitiationService.mapSingleToPORTransaction',
    'PP.InwardGenericTransactions.PpInCreditTransferWrite',
    'PP.OutwardInterfaceService.doOutwardInstMapping',
    'PP.StaticDataGUI.LanguageMapping',
    'PP.StaticDataGUI.WritePPCompany',
    'PW.Foundation.ProcessDefCatalogueCheckFields',
    'TF.Core.DumpCommon',
    'USREGS.RegD.RegdGenerateDealslip',
    // EB.CODE.DIAGNOSTICS.ACTION drives TF.Core's coverage and call
    // recording; TF.Core declares none of these.
    'TF.Core.CoverageReport',
    'TF.Core.CoverageReset',
    'TF.Core.CoverageStop',
    'TF.Core.DumpCalls',
    'TF.Core.StartRecordCalls',
    'TF.Core.StopRecordCalls',
    // MessageAcceptanceService.processInward writes each inward
    // message type through PP.InwardGenericTransactions.
    ...[
      'CancellationRequest',
      'DdReversalInitiation',
      'DirectDebit',
      'DirectDebitInit',
      'DirectDebitReturn',
      'DirectDebitReversal',
      'Return',
      'Roi',
    ].map((table) => `PP.InwardGenericTransactions.PpIn${table}Write`),
    'PP.InwardCreditTransferInitiationService.mapSingleToPORPartyDebit',
    'PP.LocalClearingService.doOutwardMapping',
    'PP.OutwardInterfaceService.doOutwardRTGSMapping',
  ].map((name): [string, string] => [name, 'subroutine']),
  // The OB_PMT mapping routines call 40 mappers, map<message>toPOR<part>;
  // the only PP.InwardGenericTransactions definition in the dump declares
  // none of them. Names as the sources spell them.
  ...Object.entries({
    CT: 'AdditionalInf PartyCredit PartyDebit RemInfStruct',
    DD: 'AdditionalInf DebitAuthInfo PartyCredit PartyDebit RemInfStruct',
    DDR: 'AdditionalInfo DebitAuthInf PartyCredit PartyDebit RemInfStruct',
    DDRDRF: 'AdditionalInfo DebitAuthInf PartyCredit PartyDebit RemInfStruct',
    RDDI: 'AdditionalInf DebitAuthInfo PartyCredit PartyDebit RemInfStruct',
    RT: 'AdditionalInf PartyCredit PartyDebit RemInfStruct',
  }).flatMap(([message, parts]) =>
    ['Transaction', 'Information', ...parts.split(' ')].map((part): [string, string] => [
      `PP.InwardGenericTransactions.map${message}toPOR${part}`,
      'subroutine',
    ]),
  ),
]);

export function stub_component_members(members: Map<string, OwnedMember>): Map<string, OwnedMember> {
  for (const [name, kind] of T24_MEMBER_STUBS) {
    const owner = casefold(rsplit(name, '.', 1)[0]!);
    members.set(casefold(name), ['public', kind, null, owner]);
  }
  return members;
}

// Files kept in an extract that are not part of the Temenos release.
export const LOCAL_ROUTINES: ReadonlyMap<string, ReadonlyMap<string, string>> = new Map([
  [
    '201307-R13',
    new Map([
      // Its own header and CVS log name Raiffeisen Bank Polska, and its
      // I_F.PL.* includes are not in the dump.
      ['T24.BP/V.PL.B2LIM.NET', 'Raiffeisen Bank Polska local routine'],
    ]),
  ],
]);

/** A source fix as the report lists it. */
export type Fix = { file: string; line: number; column: number; before: string; after: string };

export function fix_t24_source(
  path: PyPath,
  source: string,
  { root, fixes }: { root: PyPath; fixes: Fix[] },
): string {
  if (
    !T24_SOURCE_FIXES.has(path.name) &&
    ![...RELEASE_SOURCE_FIXES.values()].some(
      ([, release_fixes]) =>
        release_fixes.has(path.name) || [...release_fixes.keys()].some((key) => new PyPath(key).name === path.name),
    )
  ) {
    return source;
  }
  const relative = relative_to(host().resolve(path), root);
  if (relative === null) return source;
  let rule: SourceFix | undefined;
  if (String(relative) === String(new PyPath(path.name))) {
    rule = T24_SOURCE_FIXES.get(path.name);
  } else if (RELEASE_SOURCE_FIXES.has(root.name)) {
    const [folder, release_fixes] = RELEASE_SOURCE_FIXES.get(root.name)!;
    if (folder === null) {
      rule = release_fixes.get(String(relative));
    } else if (
      String(relative.parent) === String(folder) &&
      (path.name !== 'COMPARE.DB.JBASE' || host().isFile(root.join(folder, 'JBC.h')))
    ) {
      rule = release_fixes.get(path.name);
    }
  }
  if (rule === undefined) return source;
  const [pattern, replacement] = rule;

  const replace = (match: RegExpExecArray): string => {
    const at = start(match, 'edit');
    const before = match.groups!.edit!;
    const after = typeof replacement === 'function' ? replacement(before) : replacement;
    const newline = at > 0 ? source.lastIndexOf('\n', at - 1) : -1;
    const fix: Fix = {
      file: String(relative),
      line: source.slice(0, at).split('\n').length,
      // Python counts code points.
      column: [...source.slice(newline + 1, at)].length + 1,
      before,
      after,
    };
    if (!fixes.some((other) => (Object.keys(fix) as (keyof Fix)[]).every((k) => other[k] === fix[k]))) {
      fixes.push(fix);
    }
    return source.slice(match.index, at) + after + source.slice(end(match, 'edit'), match.index + match[0].length);
  };

  return pattern.sub(replace, source);
}

export function group(message: string): string {
  // Preserve keyword spellings for unsupported statements. Group arbitrary
  // user identifiers together and retain full diagnostics in the file report.
  for (const prefix of [
    'unknown variable or unsupported function',
    'unknown label',
    'include file',
    'ambiguous include file',
    'unassigned variable',
  ]) {
    if (message.startsWith(prefix)) return prefix;
  }
  return message;
}

/** sqlite3.connect(catalogue.resolve().as_uri() + "?mode=ro", uri=True) */
function connect(catalogue: PyPath): Database {
  return new Database(String(host().resolve(catalogue)), { readonly: true });
}

export function read_file_kinds(catalogue: PyPath, extract: string): Map<string, string> {
  const db = connect(catalogue);
  let kinds: Map<string, string>;
  try {
    kinds = new Map(
      db.query('SELECT rel, kind FROM file_path WHERE extract = ?').values(extract) as [string, string][],
    );
  } finally {
    db.close();
  }
  if (!kinds.size) throw new ValueError(`no files for extract '${extract}' in ${catalogue}`);
  return kinds;
}

export function display_path(path: PyPath, root: PyPath): string {
  const relative = relative_to(path, root);
  return relative === null ? String(path) : String(relative);
}

// re.compile(r"I_([A-Za-z0-9]+)_([A-Za-z0-9]+)") (fullmatch)
export const DOMAIN_INSERT = /^I_([A-Za-z0-9]+)_([A-Za-z0-9]+)$/;

/** (service, class) -> {relative: [field, ...]} */
export type DomainClasses = Map<string, Map<string, string[]>>;

function service_class(service: string, cls: string): string {
  return JSON.stringify([service, cls]);
}

/** Map (service, class) to the field lists of matching .domain classes.
 *
 * T24 generates I_<Service>_<Class> from the class in the .domain model of
 * the component whose name ends in <Service>. A component's .component and
 * .domain files share a folder, normally Definition. The catalog lists the
 * fields in declaration order; associations count as fields. */
export function read_domain_classes(db: Database, extract: string): DomainClasses {
  const services = new Map<string, Set<string>>();
  for (const [relative, name] of db
    .query("SELECT rel, component_name FROM file_path WHERE extract = ? AND kind = 'component'")
    .values(extract) as [string, string | null][]) {
    if (name) {
      const folder = String(new PyPath(relative).parent);
      if (!services.has(folder)) services.set(folder, new Set());
      services.get(folder)!.add(rsplit(name, '.', 1).at(-1)!);
    }
  }
  const fields: DomainClasses = new Map();
  for (const [relative, cls, name] of db
    .query(
      'SELECT f.rel, d.class, d.name FROM domain_field d ' +
        'JOIN file_path f ON f.id = d.file_id WHERE f.extract = ? ' +
        'ORDER BY f.rel, d.class, d.position',
    )
    .values(extract) as [string, string, string][]) {
    for (const service of services.get(String(new PyPath(relative).parent)) ?? []) {
      const k = service_class(service, cls);
      if (!fields.has(k)) fields.set(k, new Map());
      const models = fields.get(k)!;
      if (!models.has(relative)) models.set(relative, []);
      models.get(relative)!.push(name);
    }
  }
  return fields;
}

export function domain_insert_text(
  name: string,
  cls: string,
  service: string,
  relative: string,
  fields: readonly string[],
): string {
  void name;
  const lines = [
    '*' + '-'.repeat(88),
    `* Insert describing the complex type: ${cls} used by the service: ${service}`,
    `* Generated by the jbcc corpus checker from ${relative}`,
    '*' + '-'.repeat(88),
  ];
  fields.forEach((field, i) => lines.push(`EQU ${cls}.${field} TO ${i + 1}`));
  return lines.join('\n') + '\n';
}

/** An include lookup as the report lists it. */
export type Lookup = Record<string, unknown>;

export class IncludeIndex {
  readonly scopes = new Map<string, readonly [string | null, string | null]>();
  readonly includes = new Map<string, PyPath[]>();
  readonly domain_inserts: PyPath | null;
  domain_classes: DomainClasses = new Map();

  constructor(
    catalogue: PyPath,
    readonly root: PyPath,
    domain_inserts: PyPath | null = null,
  ) {
    this.domain_inserts = domain_inserts ? host().resolve(domain_inserts) : null;
    const db = connect(catalogue);
    try {
      if (domain_inserts !== null) this.domain_classes = read_domain_classes(db, root.name);
      const rows = db
        .query(
          'SELECT rel, kind, module, component FROM file_path WHERE extract = ? ' +
            "AND kind IN ('jbc_source', 'jbc_include') ORDER BY rel",
        )
        .values(root.name) as [string, string, string | null, string | null][];
      for (const [relative, kind, module, component] of rows) {
        const path = new PyPath(relative);
        if (component) this.scopes.set(String(path), [module, component]);
        if (kind === 'jbc_include') {
          if (!this.includes.has(path.name)) this.includes.set(path.name, []);
          this.includes.get(path.name)!.push(path);
        }
      }
    } finally {
      db.close();
    }
  }

  resolve(path: PyPath, name: string, directories: readonly PyPath[], token: Token, lookups: Lookup[]): PyPath | null {
    const source = display_path(path, this.root);
    const entry: Lookup = { file: source, line: token.line, column: token.column, target: name };
    lookups.push(entry);

    const found = (candidate: PyPath, rule: string): PyPath => {
      candidate = host().resolve(candidate);
      Object.assign(entry, { status: 'resolved', rule, resolved: display_path(candidate, this.root) });
      return candidate;
    };

    const choose = (candidates: readonly PyPath[], rule: string): PyPath => {
      if (candidates.length === 1) return found(this.root.join(candidates[0]!), rule);
      const names = candidates.map((candidate) => String(candidate));
      // Byte-identical copies, as R19's two I_DAS.POR.CLG.IN.SETTLEMENT
      // .PENDING, make the choice irrelevant: take the first, report all.
      const contents = new Set(candidates.map((c) => Buffer.from(host().readBytes(this.root.join(c))).toString('latin1')));
      if (contents.size === 1) {
        const result = found(this.root.join(candidates[0]!), rule);
        Object.assign(entry, { identical_copies: names });
        return result;
      }
      Object.assign(entry, { status: 'ambiguous', rule, candidates: names });
      return COMPILER.directive_error(token, `ambiguous include file '${name}': ${names.join(', ')}`);
    };

    let candidate = path.parent.join(name);
    if (host().isFile(candidate)) {
      return found(candidate, !new PyPath(name).isAbsolute() ? 'source directory' : 'absolute path');
    }
    const candidates = (this.includes.get(name) ?? []).filter((relative) => host().isFile(this.root.join(relative)));
    const scope = this.scopes.get(String(new PyPath(source)));
    const local = candidates.filter((relative) => scope && pyEquals(this.scopes.get(String(relative)) ?? null, scope));
    if (local.length) return choose(local, 'component');
    for (const directory of directories) {
      candidate = directory.join(name);
      if (host().isFile(candidate)) return found(candidate, 'include search path');
    }
    if (candidates.length) return choose(candidates, 'release index');
    const generated = this.generate_domain_insert(name, token, entry);
    if (generated !== null) return generated;
    Object.assign(entry, { status: 'missing' });
    if (this.domain_inserts !== null && DOMAIN_INSERT.test(name)) {
      // A generated insert whose class no catalogued .domain declares.
      Object.assign(entry, { domain_class: 'absent' });
    }
    return null;
  }

  generate_domain_insert(name: string, token: Token, entry: Lookup): PyPath | null {
    const match = DOMAIN_INSERT.exec(name);
    if (this.domain_inserts === null || !match) return null;
    const [, service, cls] = match as unknown as [string, string, string];
    const models = this.domain_classes.get(service_class(service, cls)) ?? new Map<string, string[]>();
    const layouts = new Set([...models.values()].map((fields) => JSON.stringify(fields)));
    if (layouts.size > 1) {
      const names = sorted(models.keys());
      Object.assign(entry, { status: 'ambiguous', rule: 'domain model', candidates: names });
      COMPILER.directive_error(token, `ambiguous domain class for '${name}': ${names.join(', ')}`);
    }
    if (!layouts.size) return null;
    const relative = sorted(models.keys())[0]!;
    const path = this.domain_inserts.join(name);
    const text = domain_insert_text(name, cls, service, relative, models.get(relative)!);
    if (!host().isFile(path) || read_text(path) !== text) {
      mkdirSync(String(path.parent), { recursive: true });
      const temporary = path.withName(`.${name}.${process.pid}`);
      writeFileSync(String(temporary), encodeUtf8(text));
      renameSync(String(temporary), String(path));
    }
    Object.assign(entry, { status: 'generated', rule: 'domain model', domain: relative });
    return host().resolve(path);
  }
}

/** Path.read_text(): UTF-8, universal newlines. */
function read_text(path: PyPath): string {
  const text = readFileSync(String(path), 'utf8');
  return text.includes('\r') ? text.replace(/\r\n?/g, '\n') : text;
}

export let worker_include_index: IncludeIndex | null = null;
export let worker_component_members: Map<string, OwnedMember> | null = null;

let worker_runtime_objects: runtime_object.RuntimeObjects | null = null;
let worker_header_names: Set<string> | null = null;

export function initialize_worker(
  include_index: IncludeIndex | null,
  component_members: Map<string, OwnedMember> | null,
  runtime_directory: PyPath | null = null,
): void {
  worker_include_index = include_index;
  worker_component_members = component_members;
  if (runtime_directory) {
    worker_runtime_objects = new runtime_object.RuntimeObjects(String(runtime_directory), C_CHECK_FLAGS);
  }
}

/** subprocess.run(command, input=data, capture_output=True): the status
 * and stderr. */
function run_cc(command: readonly string[], data: Uint8Array): [number, Buffer] {
  const result = Bun.spawnSync([...command], { stdin: data, stdout: 'pipe', stderr: 'pipe' });
  return [result.exitCode ?? 1, Buffer.from(result.stderr)];
}

/** cc's result for a unit's generated C. The runtime part, the same for
 * every unit with the same feature macros, is compiled once into an
 * object with a precompiled header (tools/runtime_object.ts), so each
 * unit's check parses only its own code; the runtime gets the same checks
 * there once. */
export function check_c(generated: string): [number, string] {
  let data: Buffer = Buffer.from(encodeUtf8(generated));
  const command = ['cc', ...C_CHECK_FLAGS, '-fsyntax-only', '-x', 'c', '-'];
  const parts = worker_runtime_objects ? worker_runtime_objects.split(data) : null;
  const built = parts ? worker_runtime_objects!.for_features(parts[0]) : null;
  if (built) {
    const [directory, hooks] = built;
    data = runtime_object.thin_program(parts![1], hooks);
    command.splice(1, 0, ...runtime_object.include_flags(directory));
  }
  const [returncode, stderr] = run_cc(command, data);
  return [returncode, new TextDecoder('utf-8').decode(stderr)];
}

/** A directive's metadata, as the report lists it. */
export type DirectiveMetadata = { kind: string; name: string; line: number; column: number; file: string };

/** check()'s result: (relative, status, diagnostic, warnings, fixes,
 * suppressed FOR/NEXT warnings, calls, include stubs, include lookups,
 * package directives). */
export type CheckResult<D = Token> = [
  relative: string,
  status: string,
  diagnostic: string,
  warnings: string[],
  fixes: Fix[],
  suppressed: number,
  calls: Call[],
  stubs: string[],
  lookups: Lookup[],
  package_directives: D[],
];

export type Checked = (returncode: number, stderr: string) => CheckResult;

export type CheckOptions = {
  catalog_kind?: string | null;
  stub_r07_la_parameter?: boolean;
  stub_void_results?: boolean;
  tafc_strict?: boolean;
  relax_access?: boolean;
  exclude_local_routines?: boolean;
  exclude_test_framework?: boolean;
  exclude_missing_domains?: boolean;
  t24_tests?: boolean;
  include_index?: IncludeIndex | null;
  component_members?: Map<string, OwnedMember> | null;
  defer_c?: boolean;
};

/** The file's result. With defer_c, a translated unit gives its
 * generated C and a function from cc's (returncode, stderr) to the
 * result instead, so check_chunk can check several units at once. */
export function check(
  relative: string,
  root: PyPath,
  directories: readonly PyPath[],
  source_encoding = 'utf-8',
  defer_unassigned_reads = false,
  t24_source_fixes = false,
  quiet_next_warnings = false,
  collect_apis = false,
  {
    catalog_kind = null,
    stub_r07_la_parameter = false,
    stub_void_results = false,
    tafc_strict = false,
    relax_access = false,
    exclude_local_routines = false,
    exclude_test_framework = false,
    exclude_missing_domains = false,
    t24_tests = false,
    include_index = null,
    component_members = null,
    defer_c = false,
  }: CheckOptions = {},
): CheckResult | [string, Checked] {
  const path = root.join(relative);
  const fixes: Fix[] = [];
  const calls: Call[] = [];
  const stubs: string[] = [];
  const lookups: Lookup[] = [];
  const package_directives: Token[] = [];
  if (catalog_kind === 'jbc_include' || (catalog_kind === null && path.name.startsWith('I_'))) {
    return [relative, 'include fragment', '', [], fixes, 0, calls, stubs, lookups, package_directives];
  }
  if (catalog_kind === 'c_header') {
    return [relative, 'C header', '', [], fixes, 0, calls, stubs, lookups, package_directives];
  }
  if (
    (exclude_local_routines && (LOCAL_ROUTINES.get(root.name) ?? new Map()).has(relative)) ||
    (exclude_test_framework && TEST_FRAMEWORK.test(relative))
  ) {
    return [relative, 'excluded', '', [], fixes, 0, calls, stubs, lookups, package_directives];
  }
  if (catalog_kind !== null && catalog_kind !== (t24_tests ? 'jbc_test' : 'jbc_source')) {
    return [relative, 'other catalog file', '', [], fixes, 0, calls, stubs, lookups, package_directives];
  }
  let suppressed_next_warnings = 0;

  const count_next_warning = (_message: string): void => {
    suppressed_next_warnings += 1;
  };

  const filter_source = (source_path: PyPath, source: string): string => {
    if (
      stub_r07_la_parameter &&
      source_path.name === R07_LA_PARAMETER_STUB.name &&
      String(host().resolve(source_path)) === String(R07_LA_PARAMETER_STUB) &&
      !stubs.length
    ) {
      stubs.push(source_path.name);
    }
    if (t24_source_fixes) return fix_t24_source(source_path, source, { root, fixes });
    return source;
  };

  try {
    if (stub_r07_la_parameter) directories = [...directories, R07_LA_PARAMETER_STUB.parent];
    const source_filter = t24_source_fixes || stub_r07_la_parameter ? filter_source : null;
    const resolver =
      include_index !== null
        ? (p: PyPath, name: string, dirs: readonly PyPath[], token: Token) =>
            include_index.resolve(p, name, dirs, token, lookups)
        : null;
    const unit = COMPILER.compile_unit(path, directories, 0, {
      source_encoding,
      separate_external_arities: true,
      defer_unassigned_reads,
      source_filter,
      include_resolver: resolver,
      package_directives,
      component_members,
      // Corpus results reflect the headers given with -I, never
      // jbcc's built-in JBC.h.
      builtin_includes: false,
      stub_void_results,
      tafc_strict,
      relax_access,
      // R19, written for TAFJ, may use a word jbccom reserves as a name;
      // the pre-component corpora follow jbccom.
      tafj_syntax: component_members !== null,
      next_warning: quiet_next_warnings ? count_next_warning : null,
      api_call: collect_apis ? record_calls(calls) : null,
    });
    type Kinds = readonly (boolean | null)[];
    const externals = new Map<string, [Kinds, boolean]>();
    const first_signatures = new Map<string, [number, boolean]>();
    let linkage_diagnostic = '';
    for (let [target, kinds, is_function] of unit.calls as [Token, Kinds, boolean][]) {
      if (unit.routine && unit.routine.word === target.word) {
        const formals = [...unit.formals.values()];
        if (is_function !== unit.is_function || !COMPILER.compatible_call_kinds(kinds, formals)) {
          unit.error('recursive call has incompatible signature', target);
        }
        kinds = formals;
      } else {
        if (!first_signatures.has(target.word)) first_signatures.set(target.word, [kinds.length, is_function]);
        const [first_arity, first_is_function] = first_signatures.get(target.word)!;
        if (is_function !== first_is_function) unit.error('external calls disagree on signature', target);
        if (kinds.length !== first_arity && !linkage_diagnostic) {
          linkage_diagnostic =
            `${target.path}:${target.line}:${target.column}: calls to '${target.word}' ` +
            `use different argument counts (${first_arity} and ${kinds.length})`;
          linkage_diagnostic = linkage_diagnostic.replaceAll(String(root) + '/', '');
        }
      }
      const symbol = unit.call_symbol(target.word, kinds);
      if (externals.has(symbol)) {
        const [previous] = externals.get(symbol)!;
        const n = Math.min(previous.length, kinds.length);
        let disagree = false;
        for (let i = 0; i < n; i++) {
          const a = previous[i];
          const b = kinds[i];
          if (a !== null && a !== undefined && b !== null && b !== undefined && a !== b) disagree = true;
        }
        if (disagree) unit.error('external calls disagree on signature', target);
        const merged: (boolean | null)[] = [];
        for (let i = 0; i < n; i++) merged.push(previous[i] === null || previous[i] === undefined ? kinds[i]! : previous[i]!);
        kinds = merged;
      }
      externals.set(symbol, [kinds, is_function]);
    }
    const prototypes = [...externals].map(
      ([symbol, [kinds, is_function]]) => COMPILER.routine_signature(symbol, kinds, is_function) + ';',
    );
    if (unit.routine && (unit.has_indirect_call || unit.uses_callonexit)) prototypes.push(unit.signature() + ';');
    prototypes.push(COMPILER.render_indirect_calls([unit]));
    prototypes.push(COMPILER.render_utf_targets([unit]));
    prototypes.push(COMPILER.render_exit_callbacks([unit]));
    prototypes.push(COMPILER.render_subroutine_exists([unit]));
    prototypes.push(
      COMPILER.render_empty_arguments(
        [unit],
        new Map([...externals].map(([name, [kinds]]) => [name, kinds as readonly boolean[]])),
      ),
    );
    const generated = [COMPILER.runtime_features([unit]), RUNTIME, ...prototypes, String(unit.render())].join('\n');

    const checked: Checked = (returncode, stderr) => {
      if (returncode) {
        return [
          relative,
          'C diagnostic',
          first_line(stderr),
          [],
          fixes,
          suppressed_next_warnings,
          calls,
          stubs,
          lookups,
          package_directives,
        ];
      }
      const warnings = unit.warnings.map((warning) => warning.replaceAll(String(root) + '/', ''));
      return [
        relative,
        'translated',
        linkage_diagnostic,
        warnings,
        fixes,
        suppressed_next_warnings,
        calls,
        stubs,
        lookups,
        package_directives,
      ];
    };

    if (defer_c) return [generated, checked];
    return checked(...check_c(generated));
  } catch (error) {
    if (error instanceof Diagnostic) {
      const detail = String(error).replaceAll(String(root) + '/', '');
      const absent = lookups.filter((lookup) => lookup.domain_class === 'absent').map((lookup) => lookup.target);
      if (exclude_missing_domains && absent.length) {
        return [
          relative,
          'excluded',
          `generated insert ${absent[0]} has no .domain class in the dump`,
          [],
          fixes,
          suppressed_next_warnings,
          calls,
          stubs,
          lookups,
          package_directives,
        ];
      }
      return [relative, 'rejected', detail, [], fixes, suppressed_next_warnings, calls, stubs, lookups, package_directives];
    }
    if (error instanceof SourceEncodingError) {
      const detail = String(error).replaceAll(String(root) + '/', '');
      return [relative, 'encoding', detail, [], fixes, suppressed_next_warnings, calls, stubs, lookups, package_directives];
    }
    if (error instanceof PyOSError) {
      return [
        relative,
        'I/O error',
        String(error.message),
        [],
        fixes,
        suppressed_next_warnings,
        calls,
        stubs,
        lookups,
        package_directives,
      ];
    }
    throw error;
  }
}

/** stderr.splitlines()[0], raising IndexError as Python does. */
function first_line(stderr: string): string {
  const lines = splitlines(stderr);
  if (!lines.length) throw new PyError('IndexError', 'list index out of range');
  return lines[0]!;
}

export function with_directive_metadata(result: CheckResult, root: PyPath): CheckResult<DirectiveMetadata> {
  const directives = result[9];
  const metadata = directives.map((token) => ({
    kind: token.kind,
    name: token.word,
    line: token.line,
    column: token.column,
    file: display_path(token.path, root),
  }));
  return [...result.slice(0, 9), metadata] as unknown as CheckResult<DirectiveMetadata>;
}

/** The keywords main gives every check: Python's partial(check_entry, ...). */
export type ScanOptions = {
  root: PyPath;
  directories: PyPath[];
  source_encoding: string;
  defer_unassigned_reads: boolean;
  t24_source_fixes: boolean;
  quiet_next_warnings: boolean;
  collect_apis: boolean;
  stub_r07_la_parameter: boolean;
  stub_void_results: boolean;
  tafc_strict: boolean;
  relax_access: boolean;
  exclude_local_routines: boolean;
  exclude_test_framework: boolean;
  exclude_missing_domains: boolean;
  t24_tests: boolean;
};

function check_with(relative: string, kind: string | null, options: ScanOptions, defer_c: boolean) {
  return check(
    relative,
    options.root,
    options.directories,
    options.source_encoding,
    options.defer_unassigned_reads,
    options.t24_source_fixes,
    options.quiet_next_warnings,
    options.collect_apis,
    {
      catalog_kind: kind,
      stub_r07_la_parameter: options.stub_r07_la_parameter,
      stub_void_results: options.stub_void_results,
      tafc_strict: options.tafc_strict,
      relax_access: options.relax_access,
      exclude_local_routines: options.exclude_local_routines,
      exclude_test_framework: options.exclude_test_framework,
      exclude_missing_domains: options.exclude_missing_domains,
      t24_tests: options.t24_tests,
      include_index: worker_include_index,
      component_members: worker_component_members,
      defer_c,
    },
  );
}

export function check_entry(relative: string, kind: string | null, options: ScanOptions): CheckResult<DirectiveMetadata> {
  const result = check_with(relative, kind, options, false) as CheckResult;
  return with_directive_metadata(result, options.root);
}

/** check_entry's results for (relative, kind) entries, and counts of
 * the cc runs they took. The C of up to batch_size units with the same
 * feature macros goes to cc together (tools/c_batch.ts). A batch cc
 * accepts passes its units; one it rejects is checked unit by unit, as
 * is a unit that can't be batched. */
export function check_chunk(
  entries: readonly (readonly [string, string | null])[],
  batch_size: number,
  options: ScanOptions,
): [CheckResult<DirectiveMetadata>[], Counter] {
  if (worker_header_names === null) {
    worker_header_names = c_batch.identifiers(readFileSync(nodePath.join(runtime_object.SOURCE_DIRECTORY, 'jbc.h')));
  }
  const results: (CheckResult | null)[] = Array(entries.length).fill(null);
  type Unit = [index: number, generated: string, program: Buffer, names: c_batch.Declared, checked: Checked];
  const batches = new Map<string, [Buffer, Unit[]]>(); // feature macros -> units
  const counts = new Counter();

  const alone = (index: number, generated: string, checked: Checked): void => {
    counts.add('cc runs');
    results[index] = checked(...check_c(generated));
  };

  const flush = (features: string): void => {
    const [feature_bytes, units] = batches.get(features)!;
    batches.delete(features);
    if (units.length > 1) {
      const [directory] = worker_runtime_objects!.for_features(feature_bytes);
      const command = ['cc', ...runtime_object.include_flags(directory), ...C_CHECK_FLAGS, '-fsyntax-only', '-x', 'c', '-'];
      const data = runtime_object.thin_program(c_batch.join(units.map(([, , program, names]) => [program, names] as const)));
      counts.add('cc runs');
      if (!run_cc(command, data)[0]) {
        counts.add('units passed in a batch', units.length);
        for (const [index, , , , checked] of units) results[index] = checked(0, '');
        return;
      }
      counts.add('batches rejected');
    }
    for (const [index, generated, , , checked] of units) alone(index, generated, checked);
  };

  entries.forEach(([relative, kind], index) => {
    const result = check_with(relative, kind, options, true);
    if (result.length !== 2) {
      results[index] = result;
      return;
    }
    counts.add('units');
    const [generated, checked] = result;
    const parts = worker_runtime_objects!.split(Buffer.from(encodeUtf8(generated)));
    const names = parts && c_batch.declared(parts[1], worker_header_names!);
    if (!names) {
      counts.add('units not batchable');
      alone(index, generated, checked);
      return;
    }
    const [features, program] = parts!;
    const key = features.toString('latin1');
    if (!batches.has(key)) batches.set(key, [features, []]);
    batches.get(key)![1].push([index, generated, program, names, checked]);
    if (batches.get(key)![1].length === batch_size) flush(key);
  });
  for (const features of [...batches.keys()]) flush(features);
  const root = options.root;
  return [results.map((result) => with_directive_metadata(result!, root)), counts];
}

// ------------------------------------------------------------------- main

const DESCRIPTION = 'Translate individual corpus units and ask cc to validate their generated C.';

const h = COMPILER.option_help;

function option(
  parser: ArgumentParser,
  group: Group | null,
  option_strings: string[],
  fields: Partial<Action> & { dest: string },
): void {
  parser.add_argument(group, {
    option_strings,
    nargs: fields.kind === 'store_true' ? 0 : null,
    kind: 'store',
    required: false,
    ...(fields.kind === 'store_true' ? { default: false } : {}),
    ...fields,
  } as Action);
}

function build_parser(): ArgumentParser {
  const parser = new ArgumentParser(
    nodePath.basename(process.argv[1] ?? 'check_corpus.ts'),
    DESCRIPTION,
    h(`
            T24 flags:
              The T24 extracts carry typos, files missing from the dump,
              generated code the dump does not define and inconsistent
              component exports. The T24 flags let a scan use as much of
              those sources as possible. They affect only this checker,
              never edit the extract, and report every use in the JSON
              report. The README section "T24 corpus flags" describes each
              one and every source fix.

            example (full R19 scan with every testing flag):
              python3 tools/check_corpus.py ../t24-extract/201809-R19 \\
                -I .cache/PB201214/include \\
                --t24-catalog ../t24-extract/catalog.sqlite \\
                --t24-indexed-includes \\
                --t24-domain-inserts .cache/domain-inserts/201809-R19 \\
                --t24-component-calls --t24-stub-members \\
                --t24-stub-void-results --t24-relax-access \\
                --source-encoding bytes --defer-unassigned-reads \\
                --quiet-next-warnings --t24-source-fixes -j 8 > report.json
            `),
  );
  option(parser, null, [], {
    dest: 'directory',
    type: 'path',
    required: true,
    help: h(`
            Corpus root. Every file under it is scanned, or with
            --t24-catalog the catalogued production sources. The report, in
            JSON, goes to stdout.
            `),
  });
  const general = parser.add_argument_group('general');
  option(parser, general, ['-I'], {
    dest: 'includes',
    kind: 'append',
    type: 'path',
    default: [],
    metavar: 'DIR',
    help: h(`
            Search DIR for $INSERT and INCLUDE files, after the corpus root.
            Repeatable. jbcc's built-in JBC.h is never used here, so give the
            real headers, such as .cache/PB201214/include.
            `),
  });
  option(parser, general, ['-j'], {
    dest: 'j',
    type: 'int',
    default: 1,
    metavar: 'JOBS',
    help: 'Check JOBS units at a time (default: 1).',
  });
  option(parser, general, ['--c-batch'], {
    dest: 'c_batch',
    type: 'int',
    metavar: 'UNITS',
    help: h(`
            Give cc the C of up to UNITS units in one run (default:
            ${C_BATCH}), each unit's names kept from the others
            (tools/c_batch.py). A run cc rejects is repeated unit by
            unit, so results are those of --c-batch 1, which checks
            every unit alone. When given, prints the cc runs it took on
            stderr.
            `),
  });
  option(parser, general, ['--no-runtime-object'], {
    dest: 'no_runtime_object',
    kind: 'store_true',
    help:
      'Check each unit with the whole runtime in its C, instead of ' +
      'against the runtime compiled once (tools/runtime_object.py).',
  });
  option(parser, general, ['--source-encoding'], {
    dest: 'source_encoding',
    choices: [...COMPILER.SOURCE_ENCODINGS.keys()],
    default: 'utf-8',
    help: h(`
            utf-8 (default) decodes sources as UTF-8. bytes keeps every
            source byte, as the T24 scans need.
            `),
  });
  option(parser, general, ['--defer-unassigned-reads'], {
    dest: 'defer_unassigned_reads',
    kind: 'store_true',
    help: h(`
            Turn a read that jbcc cannot prove is assigned, including a
            CONVERT or CHANGE target, into a runtime check and a warnings
            entry instead of a rejection. T24 relies on COMMON and on
            assignments in other routines.
            `),
  });
  option(parser, general, ['--quiet-next-warnings'], {
    dest: 'quiet_next_warnings',
    kind: 'store_true',
    help: 'Print one total on stderr for FOR/NEXT name mismatch warnings.',
  });
  option(parser, general, ['--api-catalogue'], {
    dest: 'api_catalogue',
    type: 'path',
    metavar: 'SPEC_DIR',
    help: h(`
            Add API coverage to the report, using the jbc-language spec
            directory (see COVERAGE.md).
            `),
  });
  const sources = parser.add_argument_group('T24 source handling');
  option(parser, sources, ['--t24-source-fixes'], {
    dest: 't24_source_fixes',
    kind: 'store_true',
    help: h(`
            Apply the known corrections to T24 sources in memory, each bound
            to one file of one release, and report them as source_fixes.
            `),
  });
  option(parser, sources, ['--stub-r07-la-parameter'], {
    dest: 'stub_r07_la_parameter',
    kind: 'store_true',
    help: h(`
            Supply a translation-only I_F.LA.PARAMETER, which the R07 dump
            lacks, and report each use as include_stubs.
            `),
  });
  const selection = parser.add_argument_group('T24 selection and exclusion');
  option(parser, selection, ['--t24-catalog'], {
    dest: 't24_catalog',
    type: 'path',
    metavar: 'SQLITE',
    help: h(`
            Classify files with the t24-extract catalog and scan only the
            production sources of the release named by the corpus directory.
            `),
  });
  option(parser, selection, ['--source-prefix'], {
    dest: 'source_prefix',
    kind: 'append',
    default: [],
    metavar: 'RELATIVE_PATH',
    help: h(`
            With --t24-catalog, scan only sources under RELATIVE_PATH (whole
            path segments). Repeatable.
            `),
  });
  option(parser, selection, ['--t24-exclude-local-routines'], {
    dest: 't24_exclude_local_routines',
    kind: 'store_true',
    help: h(`
            Report routines that are not Temenos code, such as R13's
            V.PL.B2LIM.NET, as excluded with a reason.
            `),
  });
  option(parser, selection, ['--t24-exclude-test-framework'], {
    dest: 't24_exclude_test_framework',
    kind: 'store_true',
    help: h(`
            Report R19's test framework components, SE/SE_Test*, as excluded
            with a reason.
            `),
  });
  const components = parser.add_argument_group('T24 R19 components');
  option(parser, components, ['--t24-indexed-includes'], {
    dest: 't24_indexed_includes',
    kind: 'store_true',
    help: h(`
            Resolve includes through the catalog: the including directory,
            its component, the include paths, then a release-wide index.
            Report each lookup; identical copies resolve to the first.
            `),
  });
  option(parser, components, ['--t24-domain-inserts'], {
    dest: 't24_domain_inserts',
    type: 'path',
    metavar: 'DIR',
    help: h(`
            With --t24-indexed-includes, generate the missing
            I_<Service>_<Class> inserts from catalogued .domain classes into
            DIR.
            `),
  });
  option(parser, components, ['--t24-tests'], {
    dest: 't24_tests',
    kind: 'store_true',
    help: h(`
            Scan the catalogued unit tests (*.tut, TESTCASE units for the
            UTF framework) instead of the production sources (TUT.md).
            `),
  });
  option(parser, components, ['--t24-exclude-missing-domains'], {
    dest: 't24_exclude_missing_domains',
    kind: 'store_true',
    help: h(`
            With --t24-domain-inserts, report a unit as excluded when it
            includes an I_<Service>_<Class> insert whose class no catalogued
            .domain file declares, naming the insert in the reason.
            `),
  });
  option(parser, components, ['--t24-component-calls'], {
    dest: 't24_component_calls',
    kind: 'store_true',
    help: h(`
            Check Component.member(...) calls against the catalogued
            .component declarations: visibility, argument count, scalar and
            matrix positions. Standard operations on undeclared tables and
            undeclared get/set/clear accessors are accepted with a warning.
            `),
  });
  const testing = parser.add_argument_group(
    'T24 testing stubs',
    h(`
            These accept code that T24 shipped but the dump cannot explain,
            so that the rest of each unit is checked. Each use is a warning.
            `),
  );
  option(parser, testing, ['--t24-stub-members'], {
    dest: 't24_stub_members',
    kind: 'store_true',
    help: h(`
            Accept any arguments for the members listed in T24_MEMBER_STUBS,
            such as the varargs TF.L3Helper.testPublishedMethod.
            `),
  });
  option(parser, testing, ['--tafc-strict'], {
    dest: 'tafc_strict',
    kind: 'store_true',
    help: h(`
            Compile with jbcc's --tafc-strict, which refuses what TAFC
            PB201214's jcompile refuses: a unit of a pre-component corpus
            that only this option rejects points at a rule to review.
            `),
  });
  option(parser, testing, ['--t24-stub-void-results'], {
    dest: 't24_stub_void_results',
    kind: 'store_true',
    help: h(`
            Where a method without a result is used as a value, as in
            AF = EB.SystemTables.setAf(X), make the call and use 0.
            `),
  });
  option(parser, testing, ['--t24-relax-access'], {
    dest: 't24_relax_access',
    kind: 'store_true',
    help: h(`
            Report a call to a private or module member from another package
            as a warning instead of an error.
            `),
  });
  return parser;
}

/** The parsed options, as main reads them. */
type Options = {
  directory: PyPath;
  includes: PyPath[];
  j: number;
  c_batch: number | null;
  no_runtime_object: boolean;
  source_encoding: string;
  defer_unassigned_reads: boolean;
  quiet_next_warnings: boolean;
  api_catalogue: PyPath | null;
  t24_source_fixes: boolean;
  stub_r07_la_parameter: boolean;
  t24_catalog: PyPath | null;
  source_prefix: string[];
  t24_exclude_local_routines: boolean;
  t24_exclude_test_framework: boolean;
  t24_indexed_includes: boolean;
  t24_domain_inserts: PyPath | null;
  t24_tests: boolean;
  t24_exclude_missing_domains: boolean;
  t24_component_calls: boolean;
  t24_stub_members: boolean;
  tafc_strict: boolean;
  t24_stub_void_results: boolean;
  t24_relax_access: boolean;
};

/** What main and each worker build from the options. */
type Setup = {
  root: PyPath;
  c_batch_size: number;
  file_kinds: Map<string, string>;
  include_index: IncludeIndex | null;
  component_members: Map<string, OwnedMember> | null;
  runtime_directory: PyPath | null;
  scan: ScanOptions;
};

function is_dir(path: PyPath): boolean {
  try {
    return statSync(String(path)).isDirectory();
  } catch {
    return false;
  }
}

/** The part of main that the workers repeat: Python's parent builds these
 * once and pickles them to each worker. */
function setup(parser: ArgumentParser, options: Options, collect_apis: boolean): Setup {
  const root = host().resolve(options.directory);
  if (!is_dir(root) || options.j < 1) parser.error('expected a corpus directory and a positive job count');
  let c_batch_size = options.c_batch;
  if (c_batch_size === null) c_batch_size = options.no_runtime_object ? 1 : C_BATCH;
  if (c_batch_size < 1 || (c_batch_size > 1 && options.no_runtime_object)) {
    parser.error('--c-batch needs a positive count and the runtime object');
  }
  if (!Bun.which('cc')) parser.error('cc is required to check generated C');
  let file_kinds = new Map<string, string>();
  let include_index: IncludeIndex | null = null;
  let component_members: Map<string, OwnedMember> | null = null;
  if ((options.source_prefix.length || options.t24_indexed_includes) && options.t24_catalog === null) {
    parser.error('--source-prefix and --t24-indexed-includes require --t24-catalog');
  }
  if (options.t24_domain_inserts !== null && !options.t24_indexed_includes) {
    parser.error('--t24-domain-inserts requires --t24-indexed-includes');
  }
  if (options.t24_component_calls && options.t24_catalog === null) {
    parser.error('--t24-component-calls requires --t24-catalog');
  }
  if (options.t24_catalog !== null) {
    try {
      file_kinds = read_file_kinds(options.t24_catalog, root.name);
      if (options.t24_indexed_includes) {
        include_index = new IncludeIndex(options.t24_catalog, root, options.t24_domain_inserts);
      }
      if (options.t24_component_calls) {
        component_members = read_component_members(options.t24_catalog, root);
        if (options.t24_stub_members) stub_component_members(component_members);
      }
    } catch (error) {
      if (error instanceof SQLiteError || error instanceof PyOSError || is_value_error(error)) {
        parser.error(String((error as Error).message));
      }
      throw error;
    }
  }
  const runtime_directory = options.no_runtime_object ? null : ROOT.join('.cache/corpus-runtime');
  return {
    root,
    c_batch_size,
    file_kinds,
    include_index,
    component_members,
    runtime_directory,
    scan: {
      root,
      directories: [root, ...options.includes],
      source_encoding: options.source_encoding,
      defer_unassigned_reads: options.defer_unassigned_reads,
      t24_source_fixes: options.t24_source_fixes,
      quiet_next_warnings: options.quiet_next_warnings,
      collect_apis,
      stub_r07_la_parameter: options.stub_r07_la_parameter,
      stub_void_results: options.t24_stub_void_results,
      tafc_strict: options.tafc_strict,
      relax_access: options.t24_relax_access,
      exclude_local_routines: options.t24_exclude_local_routines,
      exclude_test_framework: options.t24_exclude_test_framework,
      exclude_missing_domains: options.t24_exclude_missing_domains,
      t24_tests: options.t24_tests,
    },
  };
}

/** except ValueError: Python's ValueError and its subclasses. */
function is_value_error(error: unknown): boolean {
  return (
    error instanceof ValueError ||
    error instanceof CatalogueValueError ||
    error instanceof PyUnicodeDecodeError ||
    (error instanceof PyError && error.pyType === 'ValueError')
  );
}

/** Path.rglob("*") files that are not symlinks, relative to root, as
 * strings. Python 3.13+ does not follow symlinked directories. */
function walk(root: PyPath): string[] {
  const out: string[] = [];
  const visit = (directory: string, prefix: string): void => {
    let names: string[];
    try {
      names = readdirSync(directory);
    } catch {
      return;
    }
    for (const name of names) {
      const full = nodePath.join(directory, name);
      const relative = prefix ? `${prefix}/${name}` : name;
      let stat;
      try {
        stat = lstatSync(full);
      } catch {
        continue;
      }
      if (stat.isSymbolicLink()) continue;
      if (stat.isDirectory()) visit(full, relative);
      else if (stat.isFile()) out.push(relative);
    }
  };
  visit(String(root), '');
  return out;
}

/** A pool task: entries to check, as one check_chunk call or as
 * check_entry over each (pool.map's chunks of 16). */
type Task = { entries: [string, string | null][] };
type TaskResult = { results: CheckResult<DirectiveMetadata>[]; counts: [string, number][] };

function run_task(task: Task, setup: Setup): TaskResult {
  if (setup.c_batch_size > 1) {
    const [results, counts] = check_chunk(task.entries, setup.c_batch_size, setup.scan);
    return { results, counts: [...counts] };
  }
  return { results: task.entries.map(([relative, kind]) => check_entry(relative, kind, setup.scan)), counts: [] };
}

/** A result as JSON carries it: the calls' paths as strings. */
function to_json(result: TaskResult): unknown {
  return {
    counts: result.counts,
    results: result.results.map((r) => {
      const copy: unknown[] = [...r];
      copy[6] = r[6].map(([form, p, line, column]) => [form, String(p), line, column]);
      return copy;
    }),
  };
}

function from_json(value: any): TaskResult { // any: the JSON a worker wrote
  for (const r of value.results) r[6] = r[6].map(([form, p, line, column]: [unknown, string, number, number]) => [form, new PyPath(p), line, column]);
  return value as TaskResult;
}

/** Lines from a stream, as an async iterator. Only each new chunk is
 * searched for newlines, so long lines cost linear time. */
async function* lines_of(stream: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  let pending: Buffer[] = [];
  for await (const data of stream) {
    let chunk = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    let newline: number;
    while ((newline = chunk.indexOf(10)) >= 0) {
      pending.push(chunk.subarray(0, newline));
      yield Buffer.concat(pending).toString('utf8');
      pending = [];
      chunk = chunk.subarray(newline + 1);
    }
    if (chunk.length) pending.push(Buffer.from(chunk));
  }
  if (pending.length) yield Buffer.concat(pending).toString('utf8');
}

/** pool.map over the tasks with JOBS worker processes: each takes the
 * next task when it has answered the last, and the results come back in
 * task order. */
async function run_pool(tasks: readonly Task[], jobs: number, argv: readonly string[]): Promise<TaskResult[]> {
  const results: TaskResult[] = Array(tasks.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(jobs, tasks.length) }, () =>
    Bun.spawn([process.execPath, ...(process.env.JBCC_PROF ? ['--cpu-prof', '--cpu-prof-dir', process.env.JBCC_PROF] : []), import.meta.path, '--worker'], { stdin: 'pipe', stdout: 'pipe', stderr: 'inherit' }),
  );
  await Promise.all(
    workers.map(async (worker) => {
      const lines = lines_of(worker.stdout);
      worker.stdin.write(JSON.stringify({ argv }) + '\n');
      while (next < tasks.length) {
        const id = next++;
        worker.stdin.write(JSON.stringify({ id, task: tasks[id] }) + '\n');
        await worker.stdin.flush();
        const line = await lines.next();
        if (line.done) throw new Error(`check_corpus worker exited with ${await worker.exited}`);
        const reply = JSON.parse(line.value);
        results[reply.id] = from_json(reply.result);
      }
      await worker.stdin.end();
      const code = await worker.exited;
      if (code) throw new Error(`check_corpus worker exited with ${code}`);
    }),
  );
  return results;
}

/** stdout as a sink that waits for the reader instead of spinning. */
const stdout_sink = Bun.stdout.writer();

/** Write all of text to stdout. */
async function write_stdout(text: string): Promise<void> {
  stdout_sink.write(text);
  await stdout_sink.flush();
}

/** A pool worker: the parent's arguments, then tasks, one JSON line each. */
async function worker_main(): Promise<number> {
  let state: Setup | null = null;
  for await (const line of lines_of(Bun.stdin.stream())) {
    const message = JSON.parse(line);
    if (state === null) {
      const parser = build_parser();
      const options = parser.parse_args(message.argv) as Options;
      state = setup(parser, options, options.api_catalogue !== null);
      initialize_worker(state.include_index, state.component_members, state.runtime_directory);
      continue;
    }
    const result = run_task(message.task, state);
    await write_stdout(JSON.stringify({ id: message.id, result: to_json(result) }) + '\n');
  }
  return 0;
}

export async function main(argv: readonly string[]): Promise<number> {
  try {
    return await scan_corpus(argv);
  } catch (error) {
    if (error instanceof CliExit) return error.exitCode;
    throw error;
  }
}

async function scan_corpus(argv: readonly string[]): Promise<number> {
  const parser = build_parser();
  const options = parser.parse_args(argv) as Options;
  const state = setup(parser, options, options.api_catalogue !== null);
  let coverage: Coverage | null = null;
  if (options.api_catalogue !== null) {
    try {
      coverage = new Coverage(read_catalogues(options.api_catalogue), state.root);
    } catch (error) {
      if (error instanceof PyOSError || is_value_error(error)) parser.error(String((error as Error).message));
      throw error;
    }
  }
  const { root, c_batch_size, file_kinds, include_index } = state;
  const prefix_paths = options.source_prefix.map((prefix) => new PyPath(prefix));
  if (prefix_paths.some((prefix) => prefix.isAbsolute() || prefix.parts.includes('..'))) {
    parser.error('--source-prefix must be a path inside the corpus');
  }
  const prefixes = prefix_paths.map((prefix) => String(prefix));
  let paths: string[];
  if (prefixes.length || include_index !== null || options.t24_component_calls) {
    paths = sorted(
      [...file_kinds]
        .filter(
          ([relative, kind]) =>
            kind === (options.t24_tests ? 'jbc_test' : 'jbc_source') &&
            (!prefixes.length || prefixes.some((p) => p === '.' || relative === p || relative.startsWith(p + '/'))),
        )
        .map(([relative]) => relative),
    );
    if (!paths.length) {
      parser.error(
        'no catalogued ' + (options.t24_tests ? 'unit tests' : 'production sources') + ' match the selection',
      );
    }
  } else {
    paths = sorted(walk(root));
  }
  const counts = new Counter();
  const blockers = new Counter();
  const include_counts = new Counter();
  const files = new Map<string, Record<string, unknown>>();
  let suppressed_next_warnings = 0;
  const c_counts = new Counter();

  let tasks: Task[];
  if (c_batch_size > 1) {
    // Chunks several batches long, so units with rarer feature
    // macros meet others of their kind.
    const pairs: [string, string | null][] = paths.map((p) => [p, file_kinds.get(p) ?? null]);
    const length = 4 * c_batch_size;
    tasks = [];
    for (let at = 0; at < pairs.length; at += length) tasks.push({ entries: pairs.slice(at, at + length) });
  } else {
    tasks = [];
    for (let at = 0; at < paths.length; at += 16) {
      tasks.push({ entries: paths.slice(at, at + 16).map((p) => [p, file_kinds.get(p) ?? null]) });
    }
  }
  let task_results: TaskResult[];
  if (options.j === 1) {
    initialize_worker(state.include_index, state.component_members, state.runtime_directory);
    task_results = tasks.map((task) => run_task(task, state));
  } else {
    task_results = await run_pool(tasks, options.j, argv);
  }
  for (const { results, counts: chunk_counts } of task_results) {
    c_counts.update(new Map(chunk_counts));
    for (const [name, status, diagnostic_, warnings, fixes, suppressed, calls, stubs, lookups, package_directives] of results) {
      let diagnostic = diagnostic_;
      suppressed_next_warnings += suppressed;
      counts.add(status);
      if (coverage !== null) coverage.add_unit(name, status, calls);
      const file: Record<string, unknown> = { status };
      files.set(name, file);
      if (status === 'excluded') {
        file.reason = diagnostic || excluded_reason(root.name, name);
        diagnostic = '';
      }
      if (fixes.length) file.source_fixes = fixes;
      if (stubs.length) file.include_stubs = stubs;
      if (lookups.length) {
        file.include_lookups = lookups;
        include_counts.update(lookups.map((lookup) => lookup.status as string));
      }
      if (package_directives.length) file.package_directives = package_directives;
      if (warnings.length) file.warnings = warnings;
      if (status === 'translated' && diagnostic) {
        file.linkage_diagnostic = diagnostic;
      } else if (diagnostic) {
        file.diagnostic = diagnostic;
        const reason = diagnostic.replace(/^[^\n]*?:\p{Nd}+:\p{Nd}+: /u, '');
        blockers.add(status === 'rejected' ? group(reason) : status);
      }
    }
  }
  if (options.quiet_next_warnings) {
    printStderr(`Suppressed ${suppressed_next_warnings} FOR/NEXT name mismatch warnings.`);
  }
  if (options.c_batch !== null && c_batch_size > 1) {
    const n = (k: string) => c_counts.get(k) ?? 0;
    printStderr(
      `C batches: ${n('cc runs')} cc runs for ${n('units')} units; ` +
        `${n('units passed in a batch')} passed in a batch, ` +
        `${n('units not batchable')} not batchable, ` +
        `${n('batches rejected')} batches rejected.`,
    );
  }
  const report = new Map<string, unknown>([
    ['counts', counts],
    ['first_blockers', new Map(blockers.most_common())],
    ['files', files],
  ]);
  if (prefixes.length || include_index !== null || options.t24_component_calls) {
    const selection: Record<string, unknown> = {
      source_prefixes: prefixes,
      indexed_includes: include_index !== null,
    };
    report.set('selection', selection);
    if (options.t24_domain_inserts !== null) selection.domain_inserts = true;
    if (options.t24_component_calls) selection.component_calls = true;
  }
  if (include_index !== null) report.set('include_lookups', include_counts);
  if (coverage !== null) {
    const snippets = ROOT.join('tests/snippets');
    for (const name of sorted(readdirSync(String(snippets)).filter((n) => n.endsWith('.b')))) {
      const path = snippets.join(name);
      const calls: Call[] = [];
      const relative = String(relative_to(path, ROOT));
      try {
        COMPILER.compile_unit(path, [], 0, {
          api_call: record_calls(calls),
          // A snippet that tests TAFJ's syntax says so.
          tafj_syntax: readFileSync(String(path)).includes('--tafj-syntax'),
        });
      } catch (error) {
        if (
          error instanceof Diagnostic ||
          error instanceof SourceEncodingError ||
          error instanceof PyUnicodeDecodeError ||
          error instanceof PyOSError
        ) {
          coverage.fixture_scan_failures.push({ file: relative, diagnostic: String((error as Error).message) });
          continue;
        }
        throw error;
      }
      coverage.add_snippet(relative, calls);
    }
    const scan_settings: Record<string, unknown> = {
      corpus: String(root),
      includes: options.includes.map((p) => String(host().resolve(p))),
      source_encoding: options.source_encoding,
      defer_unassigned_reads: options.defer_unassigned_reads,
      t24_source_fixes: options.t24_source_fixes,
    };
    Object.assign(scan_settings, report.get('selection') ?? {});
    if (options.t24_catalog !== null) scan_settings.t24_catalog = String(host().resolve(options.t24_catalog));
    if (options.stub_r07_la_parameter) scan_settings.stub_r07_la_parameter = true;
    if (options.t24_stub_void_results) scan_settings.t24_stub_void_results = true;
    if (options.t24_stub_members) scan_settings.t24_stub_members = true;
    if (options.t24_relax_access) scan_settings.t24_relax_access = true;
    if (options.t24_exclude_local_routines) scan_settings.t24_exclude_local_routines = true;
    if (options.t24_exclude_test_framework) scan_settings.t24_exclude_test_framework = true;
    if (options.t24_exclude_missing_domains) scan_settings.t24_exclude_missing_domains = true;
    if (options.t24_tests) scan_settings.t24_tests = true;
    report.set('api_coverage', coverage.report(scan_settings));
  }
  host().writeStdout(jsonDumps(report, 2) + '\n');
  return 0;
}

if (import.meta.main) {
  process.exit(process.argv[2] === '--worker' ? await worker_main() : await main(process.argv.slice(2)));
}
