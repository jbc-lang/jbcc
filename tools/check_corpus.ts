/** Translate individual corpus units and ask cc to validate their generated C.
 *
 *   bun tools/check_corpus.ts CORPUS [options] > report.json
 *
 * With -j N, N worker processes (this script with --worker) check the
 * units: each reads the parent's arguments and the include index and
 * component members the parent built (from a file), then takes tasks (a
 * chunk of entries: 16, or 4 batches with --c-batch) one at a time from its
 * stdin and answers each with one JSON line. The results are put back in
 * task order. With -j 1 the units are checked in this process. */

import { Database, SQLiteError } from 'bun:sqlite';
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import nodePath from 'node:path';

import {
  Diagnostic,
  encodeUtf8,
  host,
  printStderr,
  Utf8DecodeError,
  SourceEncodingError,
  setHost,
  type Token,
} from '../src/core.ts';
import {
  CommandLineExit,
  parseCommandLine,
  usageError,
  type Command,
  type Option,
  type OptionValues,
} from '../src/command-line.ts';
import { OSError } from '../src/errors.ts';
import { characterLength, compareCodePoints, JBC_SPACE, JBC_WORD } from '../src/jbc-text.ts';
import { directiveError } from '../src/lexer.ts';
import { compileUnit, readRuntime, runtimeFeatures } from '../src/linker.ts';
import { nodeHost } from '../src/node-host.ts';
import { joinPath, parentPath } from '../src/paths.ts';
import {
  compatibleCallKinds,
  renderEmptyArguments,
  renderExitCallbacks,
  renderIndirectCalls,
  renderSubroutineExists,
  renderUtfTargets,
  routineSignature,
} from '../src/render.ts';
import { SOURCE_ENCODINGS } from '../src/tables.ts';
import * as c_batch from './c_batch.ts';
import * as runtime_object from './runtime_object.ts';
import { CatalogueError, Coverage, readCatalogues, recordCalls, relativeTo, type Call } from './api_coverage.ts';
import { CatalogError, readComponentMembers, type MemberDetail, type OwnedMember } from './t24_components.ts';

setHost(nodeHost);

/** The repository, its path as joinPath writes it. */
export const ROOT = joinPath(realpathSync(nodePath.resolve(import.meta.dir, '..')));

/** The absolute path, symlinks resolved, in joinPath's form. */
function resolve(path: string): string {
  return joinPath(host().resolve(path));
}

function isFile(path: string): boolean {
  return host().isFile(path);
}

export const RUNTIME = readRuntime();
// The checks every unit's C passes, as jbcc's native builds compile it.
export const C_CHECK_FLAGS = ['-std=c99', '-Wall', '-Wextra', '-Werror', '-pedantic'];
// Units per cc run (--c-batch). Past about 32 the time no longer falls.
export const C_BATCH = 32;
export const R07_LA_PARAMETER_STUB = joinPath(ROOT, 'tools/corpus_stubs/r07/I_F.LA.PARAMETER');

/** A source fix: the pattern (flags g, d and u), whose group "edit" is
 * replaced, and the replacement or a function of the replaced text. */
export type SourceFix = readonly [RegExp, string | ((value: string) => string)];

// The start and end of a line (by \n only, unlike the m flag's ^ and $,
// which also break at \r, U+2028 and U+2029), and jBC's word and
// non-space characters.
const BOL = '(?<=^|\\n)';
const EOL = '(?=\\n|$)';
const W = `[${JBC_WORD}]`;
const NS = `[^${JBC_SPACE}]`;

/** A source fix's pattern. */
function fixPattern(source: string): RegExp {
  return new RegExp(source, 'gdu');
}

export const T24_SOURCE_FIXES: ReadonlyMap<string, SourceFix> = new Map<string, SourceFix>([
  [
    'STEST.AZ.PD.DATES.CHK',
    [
      fixPattern(
        `${BOL}[ \\t]*[${JBC_WORD}.]+[ \\t]*=[ \\t]*[${JBC_WORD}.]+<(?<edit>\\.AZ\\.SLS\\.TYPE\\.I)(?=[ \\t]*,)`,
      ),
      'AZ.SLS.TYPE.I',
    ],
  ],
  [
    'TK.VALIDATE.SYSGEN.FILES',
    [fixPattern(`${BOL}[ \\t]*(?:IF[ \\t]+)?(?<edit>1ST\\.RECORD)(?=[ \\t]*=|[ \\t]+THEN(?!${W}))`), 'FIRST.RECORD'],
  ],
  [
    'LIST.DATA',
    [
      fixPattern(`${BOL}[ \\t]*THE\\.ARGS[ \\t]*=[ \\t]*"F\\.\\.\\.":[ \\t]*(?<edit>FM)(?=[ \\t]*:"F\\.\\.\\.")`),
      '@FM',
    ],
  ],
]);

/** value, a number written with an exponent, written without one. */
export function decimalF(value: string): string {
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
  fixPattern(
    `${BOL}[ \\t]*[A-Za-z]+[0-9]+[ \\t]*=[ \\t]*` + `(?<edit>[+-]?[0-9]+\\.[0-9]+[Ee][+-]?[0-9]{1,3})[ \\t]*${EOL}`,
  ),
  (value: string) => decimalF(value),
];

export const R07_SOURCE_FIXES: ReadonlyMap<string, SourceFix> = new Map<string, SourceFix>([
  ['STEST.AZ.PD.DATES.CHK', T24_SOURCE_FIXES.get('STEST.AZ.PD.DATES.CHK')!],
  [
    'COMPARE.DB.JBASE',
    [fixPattern(`${BOL}[ \\t]*\\$INCLUDE[ \\t]+(?<edit>/usr/jbc/include/JBC\\.h)(?=[ \\t]*(?:;|${EOL}))`), 'JBC.h'],
  ],
  [
    'MG.EOD.REDEFINE.CONTRACT.RATES',
    [
      fixPattern(
        `${BOL}[ \\t]*CHECK\\.DATE[ \\t]*=[ \\t]*CR\\.REC\\(CR\\.EVENT\\.DATE` +
          `(?<edit>,[ \\t]*1)(?=\\)<1,[ \\t]*I>)`,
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
    [fixPattern(`${BOL}[ \\t]*CalendParameterRecord[ \\t]*=[ \\t]*''(?<edit>[ \\t]+)(?=ParamError[ \\t]*=)`), '; '],
  ],
  // PRINT ... : '      :     ' FMT(...) lacks the : before the second FMT.
  [
    'ATMFRM/ATMFRM_Mapping/Source/Private/AT.GEN.ISO.RES.MSG.b',
    [
      fixPattern(
        `${BOL}[ \\t]*PRINT FMT\\(CURR\\.HEAD\\.ELEMENT, '3" "L'\\)[ \\t]*:[ \\t]*'      :     '(?<edit>[ \\t]+)(?=FMT\\()`,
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
  ).map(([module, table]): [string, SourceFix] => [
    `AA/${module}/Source/Public/I_DAS.${table}`,
    [
      fixPattern(
        `${BOL}[ \\t]*EQU[ \\t]+${NS}+[ \\t]+TO[ \\t]+${NS}+?(?<edit>,)[ \\t]*\\r?${EOL}(?=\\n[ \\t]*EQU(?!${W}))`,
      ),
      '',
    ],
  ]),
]);

// Release extracts with the folder that holds the fixed files (null when
// fixes name paths from the root) and the fixes for that release.
export const RELEASE_SOURCE_FIXES: ReadonlyMap<string, readonly [string | null, ReadonlyMap<string, SourceFix>]> =
  new Map<string, readonly [string | null, ReadonlyMap<string, SourceFix>]>([
    ['200707-R07', ['GLOBUS.BP', R07_SOURCE_FIXES]],
    ['201201-R12', ['BP', R12_SOURCE_FIXES]],
    ['201307-R13', ['T24.BP', R13_SOURCE_FIXES]],
    ['201809-R19', [null, R19_SOURCE_FIXES]],
  ]);

// R19's test framework components (SE_TestFramework, SE_TestBankingFramework,
// SE_TestOtherApplication, SE_TestRetail, SE_TestToolsFramework) hold the
// SEAT test harness and its tests, which are out of scope for production
// translation.
export const TEST_FRAMEWORK = /^SE\/SE_Test[^/]*\//;
export const TEST_FRAMEWORK_REASON = 'T24 test framework component';

export function excludedReason(release: string, relative: string): string {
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

export function stubComponentMembers(members: Map<string, OwnedMember>): Map<string, OwnedMember> {
  for (const [name, kind] of T24_MEMBER_STUBS) {
    const owner = name.slice(0, name.lastIndexOf('.')).toLowerCase();
    members.set(name.toLowerCase(), ['public', kind, null, owner]);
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

export function fixT24Source(path: string, source: string, { root, fixes }: { root: string; fixes: Fix[] }): string {
  const name = nodePath.basename(path);
  if (
    !T24_SOURCE_FIXES.has(name) &&
    ![...RELEASE_SOURCE_FIXES.values()].some(
      ([, releaseFixes]) =>
        releaseFixes.has(name) || [...releaseFixes.keys()].some((key) => nodePath.basename(key) === name),
    )
  ) {
    return source;
  }
  const relative = relativeTo(resolve(path), root);
  if (relative === null) return source;
  const release = nodePath.basename(root);
  let rule: SourceFix | undefined;
  if (relative === name) {
    rule = T24_SOURCE_FIXES.get(name);
  } else if (RELEASE_SOURCE_FIXES.has(release)) {
    const [folder, releaseFixes] = RELEASE_SOURCE_FIXES.get(release)!;
    if (folder === null) {
      rule = releaseFixes.get(relative);
    } else if (
      parentPath(relative) === folder &&
      (name !== 'COMPARE.DB.JBASE' || isFile(joinPath(root, folder, 'JBC.h')))
    ) {
      rule = releaseFixes.get(name);
    }
  }
  if (rule === undefined) return source;
  const [pattern, replacement] = rule;

  let fixed = '';
  let last = 0;
  for (const match of source.matchAll(pattern)) {
    const [start, end] = match.indices!.groups!.edit!;
    const before = match.groups!.edit!;
    const after = typeof replacement === 'function' ? replacement(before) : replacement;
    const newline = start > 0 ? source.lastIndexOf('\n', start - 1) : -1;
    const fix: Fix = {
      file: relative,
      line: source.slice(0, start).split('\n').length,
      column: characterLength(source.slice(newline + 1, start)) + 1,
      before,
      after,
    };
    if (!fixes.some((other) => (Object.keys(fix) as (keyof Fix)[]).every((k) => other[k] === fix[k]))) {
      fixes.push(fix);
    }
    fixed += source.slice(last, start) + after;
    last = end;
  }
  return fixed + source.slice(last);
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

/** The catalog, read-only. */
function connect(catalogue: string): Database {
  return new Database(resolve(catalogue), { readonly: true });
}

export function readFileKinds(catalogue: string, extract: string): Map<string, string> {
  const db = connect(catalogue);
  let kinds: Map<string, string>;
  try {
    kinds = new Map(
      db.query('SELECT rel, kind FROM file_path WHERE extract = ?').values(extract) as [string, string][],
    );
  } finally {
    db.close();
  }
  if (!kinds.size) throw new CatalogError(`no files for extract '${extract}' in ${catalogue}`);
  return kinds;
}

export function displayPath(path: string, root: string): string {
  return relativeTo(path, root) ?? path;
}

export const DOMAIN_INSERT = /^I_([A-Za-z0-9]+)_([A-Za-z0-9]+)$/;

/** (service, class) -> {relative: [field, ...]} */
export type DomainClasses = Map<string, Map<string, string[]>>;

function serviceClass(service: string, cls: string): string {
  return JSON.stringify([service, cls]);
}

/** Map (service, class) to the field lists of matching .domain classes.
 *
 * T24 generates I_<Service>_<Class> from the class in the .domain model of
 * the component whose name ends in <Service>. A component's .component and
 * .domain files share a folder, normally Definition. The catalog lists the
 * fields in declaration order; associations count as fields. */
export function readDomainClasses(db: Database, extract: string): DomainClasses {
  const services = new Map<string, Set<string>>();
  for (const [relative, name] of db
    .query("SELECT rel, component_name FROM file_path WHERE extract = ? AND kind = 'component'")
    .values(extract) as [string, string | null][]) {
    if (name) {
      const folder = parentPath(relative);
      if (!services.has(folder)) services.set(folder, new Set());
      services.get(folder)!.add(name.slice(name.lastIndexOf('.') + 1));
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
    for (const service of services.get(parentPath(relative)) ?? []) {
      const k = serviceClass(service, cls);
      if (!fields.has(k)) fields.set(k, new Map());
      const models = fields.get(k)!;
      if (!models.has(relative)) models.set(relative, []);
      models.get(relative)!.push(name);
    }
  }
  return fields;
}

export function domainInsertText(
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

/** An IncludeIndex as JSON. */
export type IncludeIndexState = {
  root: string;
  domainInserts: string | null;
  scopes: [string, string | null, string | null][];
  includes: [string, string[]][];
  domainClasses: [string, [string, string[]][]][];
};

export class IncludeIndex {
  readonly scopes = new Map<string, readonly [string | null, string | null]>();
  readonly includes = new Map<string, string[]>();
  readonly domainInserts: string | null;
  domainClasses: DomainClasses = new Map();

  constructor(
    catalogue: string | null,
    readonly root: string,
    domainInserts: string | null = null,
  ) {
    this.domainInserts = domainInserts ? resolve(domainInserts) : null;
    if (catalogue === null) return; // from_state fills it
    const db = connect(catalogue);
    const extract = nodePath.basename(root);
    try {
      if (domainInserts !== null) this.domainClasses = readDomainClasses(db, extract);
      const rows = db
        .query(
          'SELECT rel, kind, module, component FROM file_path WHERE extract = ? ' +
            "AND kind IN ('jbc_source', 'jbc_include') ORDER BY rel",
        )
        .values(extract) as [string, string, string | null, string | null][];
      for (const [relative, kind, module, component] of rows) {
        const path = joinPath(relative);
        if (component) this.scopes.set(path, [module, component]);
        if (kind === 'jbc_include') {
          const name = nodePath.basename(path);
          if (!this.includes.has(name)) this.includes.set(name, []);
          this.includes.get(name)!.push(path);
        }
      }
    } finally {
      db.close();
    }
  }

  /** The index as JSON, as it goes to the workers. */
  toState(): IncludeIndexState {
    return {
      root: this.root,
      domainInserts: this.domainInserts,
      scopes: [...this.scopes].map(([path, [module, component]]) => [path, module, component]),
      includes: [...this.includes],
      domainClasses: [...this.domainClasses].map(([key, models]) => [key, [...models]]),
    };
  }

  static fromState(state: IncludeIndexState): IncludeIndex {
    const index = new IncludeIndex(null, state.root, state.domainInserts);
    for (const [path, module, component] of state.scopes) index.scopes.set(path, [module, component]);
    for (const [name, paths] of state.includes) index.includes.set(name, paths);
    index.domainClasses = new Map(state.domainClasses.map(([key, models]) => [key, new Map(models)]));
    return index;
  }

  resolve(path: string, name: string, directories: readonly string[], token: Token, lookups: Lookup[]): string | null {
    const source = displayPath(path, this.root);
    const entry: Lookup = { file: source, line: token.line, column: token.column, target: name };
    lookups.push(entry);

    const found = (candidate: string, rule: string): string => {
      candidate = resolve(candidate);
      Object.assign(entry, { status: 'resolved', rule, resolved: displayPath(candidate, this.root) });
      return candidate;
    };

    const choose = (candidates: readonly string[], rule: string): string => {
      if (candidates.length === 1) return found(joinPath(this.root, candidates[0]!), rule);
      const names = [...candidates];
      // Byte-identical copies, as R19's two I_DAS.POR.CLG.IN.SETTLEMENT
      // .PENDING, make the choice irrelevant: take the first, report all.
      const contents = new Set(
        candidates.map((c) => Buffer.from(host().readBytes(joinPath(this.root, c))).toString('latin1')),
      );
      if (contents.size === 1) {
        const result = found(joinPath(this.root, candidates[0]!), rule);
        Object.assign(entry, { identical_copies: names });
        return result;
      }
      Object.assign(entry, { status: 'ambiguous', rule, candidates: names });
      return directiveError(token, `ambiguous include file '${name}': ${names.join(', ')}`);
    };

    let candidate = joinPath(parentPath(path), name);
    if (isFile(candidate)) {
      return found(candidate, !name.startsWith('/') ? 'source directory' : 'absolute path');
    }
    const candidates = (this.includes.get(name) ?? []).filter((relative) => isFile(joinPath(this.root, relative)));
    const scope = this.scopes.get(joinPath(source));
    const local = candidates.filter((relative) => {
      const other = this.scopes.get(relative);
      return scope && other && other[0] === scope[0] && other[1] === scope[1];
    });
    if (local.length) return choose(local, 'component');
    for (const directory of directories) {
      candidate = joinPath(directory, name);
      if (isFile(candidate)) return found(candidate, 'include search path');
    }
    if (candidates.length) return choose(candidates, 'release index');
    const generated = this.generateDomainInsert(name, token, entry);
    if (generated !== null) return generated;
    Object.assign(entry, { status: 'missing' });
    if (this.domainInserts !== null && DOMAIN_INSERT.test(name)) {
      // A generated insert whose class no catalogued .domain declares.
      Object.assign(entry, { domain_class: 'absent' });
    }
    return null;
  }

  generateDomainInsert(name: string, token: Token, entry: Lookup): string | null {
    const match = DOMAIN_INSERT.exec(name);
    if (this.domainInserts === null || !match) return null;
    const [, service, cls] = match as unknown as [string, string, string];
    const models = this.domainClasses.get(serviceClass(service, cls)) ?? new Map<string, string[]>();
    const layouts = new Set([...models.values()].map((fields) => JSON.stringify(fields)));
    if (layouts.size > 1) {
      const names = [...models.keys()].sort(compareCodePoints);
      Object.assign(entry, { status: 'ambiguous', rule: 'domain model', candidates: names });
      directiveError(token, `ambiguous domain class for '${name}': ${names.join(', ')}`);
    }
    if (!layouts.size) return null;
    const relative = [...models.keys()].sort(compareCodePoints)[0]!;
    const path = joinPath(this.domainInserts, name);
    const text = domainInsertText(name, cls, service, relative, models.get(relative)!);
    if (!isFile(path) || readText(path) !== text) {
      mkdirSync(parentPath(path), { recursive: true });
      const temporary = joinPath(parentPath(path), `.${name}.${process.pid}`);
      writeFileSync(temporary, encodeUtf8(text));
      renameSync(temporary, path);
    }
    Object.assign(entry, { status: 'generated', rule: 'domain model', domain: relative });
    return resolve(path);
  }
}

/** A text file, its \r\n and \r line ends read as \n. */
function readText(path: string): string {
  const text = readFileSync(path, 'utf8');
  return text.includes('\r') ? text.replace(/\r\n?/g, '\n') : text;
}

/** component_members as JSON: each distinct member once, its access,
 * kind and owner as indices into strings, so that a worker holds one copy
 * of each. */
export type MembersState = {
  strings: string[];
  values: [number, number, MemberDetail, number][];
  keys: string[];
  index: number[];
};

export function membersToState(members: Map<string, OwnedMember>): MembersState {
  const strings: string[] = [];
  const stringIds = new Map<string, number>();
  const intern = (text: string): number => {
    let id = stringIds.get(text);
    if (id === undefined) stringIds.set(text, (id = strings.push(text) - 1));
    return id;
  };
  const values: MembersState['values'] = [];
  const valueIds = new Map<string, number>();
  const index: number[] = [];
  for (const [access, kind, detail, owner] of members.values()) {
    const value: MembersState['values'][number] = [intern(access), intern(kind), detail, intern(owner)];
    const key = JSON.stringify(value);
    let id = valueIds.get(key);
    if (id === undefined) valueIds.set(key, (id = values.push(value) - 1));
    index.push(id);
  }
  return { strings, values, keys: [...members.keys()], index };
}

export function membersFromState(
  state: MembersState,
  members: Map<string, OwnedMember> = new Map(),
): Map<string, OwnedMember> {
  const { strings } = state;
  const details = new Map<string, MemberDetail>(); // signatures, shared as the strings are
  const values = state.values.map(([access, kind, detail, owner]): OwnedMember => {
    if (Array.isArray(detail)) {
      const key = JSON.stringify(detail);
      if (!details.has(key)) details.set(key, detail);
      detail = details.get(key)!;
    }
    return [strings[access]!, strings[kind]!, detail, strings[owner]!];
  });
  state.keys.forEach((key, i) => members.set(key, values[state.index[i]!]!));
  return members;
}

/** A Map that load fills when it is first used: a worker that never
 * looks in it never reads what it holds. */
export class LazyMap<K, V> extends Map<K, V> {
  #load: ((target: Map<K, V>) => void) | null;

  constructor(load: (target: Map<K, V>) => void) {
    super();
    this.#load = load;
  }

  #filled(): this {
    const load = this.#load;
    if (load) {
      this.#load = null;
      load(this);
    }
    return this;
  }

  override get size(): number {
    return this.#filled() && super.size;
  }
  override get(key: K): V | undefined {
    return this.#filled() && super.get(key);
  }
  override has(key: K): boolean {
    return this.#filled() && super.has(key);
  }
  override set(key: K, value: V): this {
    this.#filled();
    return super.set(key, value);
  }
  override delete(key: K): boolean {
    return this.#filled() && super.delete(key);
  }
  override clear(): void {
    this.#filled();
    super.clear();
  }
  override forEach(fn: (value: V, key: K, map: Map<K, V>) => void, self?: unknown): void {
    this.#filled();
    super.forEach(fn, self);
  }
  override entries(): MapIterator<[K, V]> {
    return this.#filled() && super.entries();
  }
  override keys(): MapIterator<K> {
    return this.#filled() && super.keys();
  }
  override values(): MapIterator<V> {
    return this.#filled() && super.values();
  }
  override [Symbol.iterator](): MapIterator<[K, V]> {
    return this.#filled() && super[Symbol.iterator]();
  }
}

/** What the parent gives each worker: built once, written as one JSON
 * file the workers read. */
export type SharedState = {
  includeIndex: IncludeIndexState | null;
  componentMembers: MembersState | null;
};

/** A new temporary directory for write_shared's files, which the caller
 * removes. */
export function sharedDirectory(): string {
  return mkdtempSync(nodePath.join(tmpdir(), 'jbcc-setup-'));
}

/** Write state as JSON to directory/name, and return its path. */
export function writeShared(directory: string, name: string, state: unknown): string {
  const path = nodePath.join(directory, name);
  writeFileSync(path, JSON.stringify(state));
  return path;
}

export function readShared<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

export function sharedState(includeIndex: IncludeIndex | null, members: Map<string, OwnedMember> | null): SharedState {
  return {
    includeIndex: includeIndex && includeIndex.toState(),
    componentMembers: members && membersToState(members),
  };
}

export let workerIncludeIndex: IncludeIndex | null = null;
export let workerComponentMembers: Map<string, OwnedMember> | null = null;

let workerRuntimeObjects: runtime_object.RuntimeObjects | null = null;
let workerHeaderNames: Set<string> | null = null;

export function initializeWorker(
  includeIndex: IncludeIndex | null,
  componentMembers: Map<string, OwnedMember> | null,
  runtimeDirectory: string | null = null,
): void {
  workerIncludeIndex = includeIndex;
  workerComponentMembers = componentMembers;
  if (runtimeDirectory) {
    workerRuntimeObjects = new runtime_object.RuntimeObjects(runtimeDirectory, C_CHECK_FLAGS);
  }
}

/** Run cc with data on its stdin: its status and stderr. */
function runCc(command: readonly string[], data: Uint8Array): [number, Buffer] {
  const result = Bun.spawnSync([...command], { stdin: data, stdout: 'pipe', stderr: 'pipe' });
  return [result.exitCode ?? 1, Buffer.from(result.stderr)];
}

/** A unit's generated C: its feature macros, RUNTIME and the unit's
 * own C (program), joined by newlines. Kept in parts, as most checks
 * need only those: the whole text holds the runtime, several MB. */
export class GeneratedC {
  constructor(
    readonly features: string,
    readonly program: string,
  ) {}

  /** The whole text. */
  text(): string {
    return [this.features, RUNTIME, this.program].join('\n');
  }
}

/** encodeUtf8 as a Buffer, without a copy. */
function utf8(text: string): Buffer {
  const data = encodeUtf8(text);
  return Buffer.isBuffer(data) ? data : Buffer.from(data.buffer, data.byteOffset, data.byteLength);
}

/** worker_runtime_objects.split(the encoded text of generated), from its
 * parts (RuntimeObjects.split_joined). */
function splitGenerated(generated: GeneratedC): [Buffer, Buffer] | null {
  if (!workerRuntimeObjects) return null;
  const parts = workerRuntimeObjects.splitJoined(generated.features, RUNTIME, () => generated.program, utf8);
  return parts && [parts[0], parts[1]()];
}

/** cc's result for a unit's generated C. The runtime part, the same for
 * every unit with the same feature macros, is compiled once into an
 * object with a precompiled header (tools/runtime_object.ts), so each
 * unit's check parses only its own code; the runtime gets the same checks
 * there once. */
export function checkC(generated: GeneratedC): [number, string] {
  return checkParts(splitGenerated(generated), generated);
}

/** check_c, given split_generated(generated); generated is needed only
 * when parts is null. */
function checkParts(parts: [Buffer, Buffer] | null, generated: GeneratedC | null): [number, string] {
  let data: Buffer;
  const command = ['cc', ...C_CHECK_FLAGS, '-fsyntax-only', '-x', 'c', '-'];
  if (parts) {
    const [directory, hooks] = workerRuntimeObjects!.forFeatures(parts[0]);
    data = runtime_object.thinProgram(parts[1], hooks);
    command.splice(1, 0, ...runtime_object.includeFlags(directory));
  } else {
    data = utf8(generated!.text());
  }
  const [returncode, stderr] = runCc(command, data);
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
  catalogKind?: string | null;
  stubR07LaParameter?: boolean;
  stubVoidResults?: boolean;
  tafcStrict?: boolean;
  relaxAccess?: boolean;
  excludeLocalRoutines?: boolean;
  excludeTestFramework?: boolean;
  excludeMissingDomains?: boolean;
  t24Tests?: boolean;
  includeIndex?: IncludeIndex | null;
  componentMembers?: Map<string, OwnedMember> | null;
  deferC?: boolean;
};

/** The file's result. With defer_c, a translated unit gives its
 * generated C and a function from cc's (returncode, stderr) to the
 * result instead, so check_chunk can check several units at once. */
export function check(
  relative: string,
  root: string,
  directories: readonly string[],
  sourceEncoding = 'utf-8',
  deferUnassignedReads = false,
  t24SourceFixes = false,
  quietNextWarnings = false,
  collectApis = false,
  {
    catalogKind = null,
    stubR07LaParameter = false,
    stubVoidResults = false,
    tafcStrict = false,
    relaxAccess = false,
    excludeLocalRoutines = false,
    excludeTestFramework = false,
    excludeMissingDomains = false,
    t24Tests = false,
    includeIndex = null,
    componentMembers = null,
    deferC = false,
  }: CheckOptions = {},
): CheckResult | [GeneratedC, Checked] {
  const path = joinPath(root, relative);
  const fixes: Fix[] = [];
  const calls: Call[] = [];
  const stubs: string[] = [];
  const lookups: Lookup[] = [];
  const packageDirectives: Token[] = [];
  if (catalogKind === 'jbc_include' || (catalogKind === null && nodePath.basename(path).startsWith('I_'))) {
    return [relative, 'include fragment', '', [], fixes, 0, calls, stubs, lookups, packageDirectives];
  }
  if (catalogKind === 'c_header') {
    return [relative, 'C header', '', [], fixes, 0, calls, stubs, lookups, packageDirectives];
  }
  if (
    (excludeLocalRoutines && (LOCAL_ROUTINES.get(nodePath.basename(root)) ?? new Map()).has(relative)) ||
    (excludeTestFramework && TEST_FRAMEWORK.test(relative))
  ) {
    return [relative, 'excluded', '', [], fixes, 0, calls, stubs, lookups, packageDirectives];
  }
  if (catalogKind !== null && catalogKind !== (t24Tests ? 'jbc_test' : 'jbc_source')) {
    return [relative, 'other catalog file', '', [], fixes, 0, calls, stubs, lookups, packageDirectives];
  }
  let suppressedNextWarnings = 0;

  const countNextWarning = (_message: string): void => {
    suppressedNextWarnings += 1;
  };

  const filterSource = (sourceText: string, source: string): string => {
    const sourcePath = joinPath(sourceText);
    const name = nodePath.basename(sourcePath);
    if (
      stubR07LaParameter &&
      name === nodePath.basename(R07_LA_PARAMETER_STUB) &&
      resolve(sourcePath) === R07_LA_PARAMETER_STUB &&
      !stubs.length
    ) {
      stubs.push(name);
    }
    if (t24SourceFixes) return fixT24Source(sourcePath, source, { root, fixes });
    return source;
  };

  try {
    if (stubR07LaParameter) directories = [...directories, parentPath(R07_LA_PARAMETER_STUB)];
    const sourceFilter = t24SourceFixes || stubR07LaParameter ? filterSource : null;
    const resolver =
      includeIndex !== null
        ? (p: string, name: string, dirs: readonly string[], token: Token) =>
            includeIndex.resolve(
              joinPath(p),
              name,
              dirs.map((d) => joinPath(d)),
              token,
              lookups,
            )
        : null;
    const unit = compileUnit(path, [...directories], 0, {
      sourceEncoding: sourceEncoding,
      separateExternalArities: true,
      deferUnassignedReads: deferUnassignedReads,
      sourceFilter: sourceFilter,
      includeResolver: resolver,
      packageDirectives: packageDirectives,
      componentMembers: componentMembers,
      // Corpus results reflect the headers given with -I, never
      // jbcc's built-in JBC.h.
      builtinIncludes: false,
      stubVoidResults: stubVoidResults,
      tafcStrict: tafcStrict,
      relaxAccess: relaxAccess,
      // R19, written for TAFJ, may use a word jbccom reserves as a name;
      // the pre-component corpora follow jbccom.
      tafjSyntax: componentMembers !== null,
      nextWarning: quietNextWarnings ? countNextWarning : null,
      apiCall: collectApis ? recordCalls(calls) : null,
    });
    type Kinds = readonly (boolean | null)[];
    const externals = new Map<string, [Kinds, boolean]>();
    const firstSignatures = new Map<string, [number, boolean]>();
    let linkageDiagnostic = '';
    for (let [target, kinds, isFunction] of unit.calls as [Token, Kinds, boolean][]) {
      if (unit.routine && unit.routine.word === target.word) {
        const formals = [...unit.formals.values()];
        if (isFunction !== unit.isFunction || !compatibleCallKinds(kinds, formals)) {
          unit.error('recursive call has incompatible signature', target);
        }
        kinds = formals;
      } else {
        if (!firstSignatures.has(target.word)) firstSignatures.set(target.word, [kinds.length, isFunction]);
        const [firstArity, firstIsFunction] = firstSignatures.get(target.word)!;
        if (isFunction !== firstIsFunction) unit.error('external calls disagree on signature', target);
        if (kinds.length !== firstArity && !linkageDiagnostic) {
          linkageDiagnostic =
            `${target.path}:${target.line}:${target.column}: calls to '${target.word}' ` +
            `use different argument counts (${firstArity} and ${kinds.length})`;
          linkageDiagnostic = linkageDiagnostic.replaceAll(root + '/', '');
        }
      }
      const symbol = unit.callSymbol(target.word, kinds);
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
        for (let i = 0; i < n; i++)
          merged.push(previous[i] === null || previous[i] === undefined ? kinds[i]! : previous[i]!);
        kinds = merged;
      }
      externals.set(symbol, [kinds, isFunction]);
    }
    const prototypes = [...externals].map(
      ([symbol, [kinds, isFunction]]) => routineSignature(symbol, kinds, isFunction) + ';',
    );
    if (unit.routine && (unit.hasIndirectCall || unit.features.callonexit)) prototypes.push(unit.signature() + ';');
    prototypes.push(renderIndirectCalls([unit]));
    prototypes.push(renderUtfTargets([unit]));
    prototypes.push(renderExitCallbacks([unit]));
    prototypes.push(renderSubroutineExists([unit]));
    prototypes.push(
      renderEmptyArguments(
        [unit],
        new Map([...externals].map(([name, [kinds]]) => [name, kinds as readonly boolean[]])),
      ),
    );
    // The unit's C: its feature macros, RUNTIME, the prototypes and the unit.
    const generated = new GeneratedC(runtimeFeatures([unit]), [...prototypes, String(unit.render())].join('\n'));
    // Read now, so that a deferred check does not keep the unit.
    const warnings = unit.warnings.map((warning) => warning.replaceAll(root + '/', ''));

    const checked: Checked = (returncode, stderr) => {
      if (returncode) {
        return [
          relative,
          'C diagnostic',
          firstLine(stderr),
          [],
          fixes,
          suppressedNextWarnings,
          calls,
          stubs,
          lookups,
          packageDirectives,
        ];
      }
      return [
        relative,
        'translated',
        linkageDiagnostic,
        warnings,
        fixes,
        suppressedNextWarnings,
        calls,
        stubs,
        lookups,
        packageDirectives,
      ];
    };

    if (deferC) return [generated, checked];
    return checked(...checkC(generated));
  } catch (error) {
    if (error instanceof Diagnostic) {
      const detail = String(error).replaceAll(root + '/', '');
      const absent = lookups.filter((lookup) => lookup.domain_class === 'absent').map((lookup) => lookup.target);
      if (excludeMissingDomains && absent.length) {
        return [
          relative,
          'excluded',
          `generated insert ${absent[0]} has no .domain class in the dump`,
          [],
          fixes,
          suppressedNextWarnings,
          calls,
          stubs,
          lookups,
          packageDirectives,
        ];
      }
      return [
        relative,
        'rejected',
        detail,
        [],
        fixes,
        suppressedNextWarnings,
        calls,
        stubs,
        lookups,
        packageDirectives,
      ];
    }
    if (error instanceof SourceEncodingError) {
      const detail = String(error).replaceAll(root + '/', '');
      return [
        relative,
        'encoding',
        detail,
        [],
        fixes,
        suppressedNextWarnings,
        calls,
        stubs,
        lookups,
        packageDirectives,
      ];
    }
    if (error instanceof OSError) {
      return [
        relative,
        'I/O error',
        String(error.message),
        [],
        fixes,
        suppressedNextWarnings,
        calls,
        stubs,
        lookups,
        packageDirectives,
      ];
    }
    throw error;
  }
}

/** cc's first line on stderr. */
function firstLine(stderr: string): string {
  if (!stderr) throw new Error('cc rejected the C without a message');
  return stderr.split(/\r\n|[\n\r\v\f\x1c-\x1e\x85\u2028\u2029]/)[0]!;
}

export function withDirectiveMetadata(result: CheckResult, root: string): CheckResult<DirectiveMetadata> {
  const directives = result[9];
  const metadata = directives.map((token) => ({
    kind: token.kind,
    name: token.word,
    line: token.line,
    column: token.column,
    file: displayPath(joinPath(token.path), root),
  }));
  return [...result.slice(0, 9), metadata] as unknown as CheckResult<DirectiveMetadata>;
}

/** What main gives every check. */
export type ScanOptions = {
  root: string;
  directories: string[];
  sourceEncoding: string;
  deferUnassignedReads: boolean;
  t24SourceFixes: boolean;
  quietNextWarnings: boolean;
  collectApis: boolean;
  stubR07LaParameter: boolean;
  stubVoidResults: boolean;
  tafcStrict: boolean;
  relaxAccess: boolean;
  excludeLocalRoutines: boolean;
  excludeTestFramework: boolean;
  excludeMissingDomains: boolean;
  t24Tests: boolean;
};

function checkWith(relative: string, kind: string | null, options: ScanOptions, deferC: boolean) {
  return check(
    relative,
    options.root,
    options.directories,
    options.sourceEncoding,
    options.deferUnassignedReads,
    options.t24SourceFixes,
    options.quietNextWarnings,
    options.collectApis,
    {
      catalogKind: kind,
      stubR07LaParameter: options.stubR07LaParameter,
      stubVoidResults: options.stubVoidResults,
      tafcStrict: options.tafcStrict,
      relaxAccess: options.relaxAccess,
      excludeLocalRoutines: options.excludeLocalRoutines,
      excludeTestFramework: options.excludeTestFramework,
      excludeMissingDomains: options.excludeMissingDomains,
      t24Tests: options.t24Tests,
      includeIndex: workerIncludeIndex,
      componentMembers: workerComponentMembers,
      deferC,
    },
  );
}

export function checkEntry(
  relative: string,
  kind: string | null,
  options: ScanOptions,
): CheckResult<DirectiveMetadata> {
  const result = checkWith(relative, kind, options, false) as CheckResult;
  return withDirectiveMetadata(result, options.root);
}

/** check_entry's results for (relative, kind) entries, and counts of
 * the cc runs they took. The C of up to batch_size units with the same
 * feature macros goes to cc together (tools/c_batch.ts). A batch cc
 * accepts passes its units; one it rejects is checked unit by unit, as
 * is a unit that can't be batched. */
export function checkChunk(
  entries: readonly (readonly [string, string | null])[],
  batchSize: number,
  options: ScanOptions,
): [CheckResult<DirectiveMetadata>[], Map<string, number>] {
  if (workerHeaderNames === null) {
    workerHeaderNames = c_batch.identifiers(readFileSync(nodePath.join(runtime_object.SOURCE_DIRECTORY, 'jbc.h')));
  }
  const results: (CheckResult | null)[] = Array(entries.length).fill(null);
  // A unit's C is kept as its program's bytes, the runtime split off
  // (check_c's parts), rather than the whole generated text.
  type Unit = [index: number, program: Buffer, names: c_batch.Declared, checked: Checked];
  const batches = new Map<string, [Buffer, Unit[]]>(); // feature macros -> units
  const counts = new Map<string, number>();

  const alone = (
    index: number,
    parts: [Buffer, Buffer] | null,
    generated: GeneratedC | null,
    checked: Checked,
  ): void => {
    increment(counts, 'cc runs');
    results[index] = checked(...checkParts(parts, generated));
  };

  const flush = (features: string): void => {
    const [featureBytes, units] = batches.get(features)!;
    batches.delete(features);
    if (units.length > 1) {
      const [directory] = workerRuntimeObjects!.forFeatures(featureBytes);
      const command = [
        'cc',
        ...runtime_object.includeFlags(directory),
        ...C_CHECK_FLAGS,
        '-fsyntax-only',
        '-x',
        'c',
        '-',
      ];
      const data = runtime_object.thinProgram(
        c_batch.join(units.map(([, program, names]) => [program, names] as const)),
      );
      increment(counts, 'cc runs');
      if (!runCc(command, data)[0]) {
        increment(counts, 'units passed in a batch', units.length);
        for (const [index, , , checked] of units) results[index] = checked(0, '');
        return;
      }
      increment(counts, 'batches rejected');
    }
    for (const [index, program, , checked] of units) alone(index, [featureBytes, program], null, checked);
  };

  entries.forEach(([relative, kind], index) => {
    const result = checkWith(relative, kind, options, true);
    if (result.length !== 2) {
      results[index] = result;
      return;
    }
    increment(counts, 'units');
    const [generated, checked] = result;
    const parts = splitGenerated(generated);
    const names = parts && c_batch.declared(parts[1], workerHeaderNames!);
    if (!names) {
      increment(counts, 'units not batchable');
      alone(index, parts, generated, checked);
      return;
    }
    const [features, program] = parts!;
    const key = features.toString('latin1');
    if (!batches.has(key)) batches.set(key, [features, []]);
    batches.get(key)![1].push([index, program, names, checked]);
    if (batches.get(key)![1].length === batchSize) flush(key);
  });
  for (const features of [...batches.keys()]) flush(features);
  const root = options.root;
  return [results.map((result) => withDirectiveMetadata(result!, root)), counts];
}

// ------------------------------------------------------------------- main

/** counts[key] += n */
function increment(counts: Map<string, number>, key: string, n = 1): void {
  counts.set(key, (counts.get(key) ?? 0) + n);
}

/** The entries of counts, the greatest count first; equal counts in the
 * order they were first counted. */
function mostCommon(counts: Map<string, number>): [string, number][] {
  return [...counts].sort((a, b) => b[1] - a[1]);
}

const OPTIONS = {
  I: {
    type: 'string',
    multiple: true,
    value: 'DIR',
    group: 'general',
    help:
      "Search DIR for $INSERT and INCLUDE files, after the corpus root. Repeatable. jbcc's built-in JBC.h " +
      'is never used here, so give the real headers, such as .cache/PB201214/include.',
  },
  j: {
    type: 'integer',
    value: 'JOBS',
    default: 1,
    group: 'general',
    help: 'Check JOBS units at a time (default: 1).',
  },
  'c-batch': {
    type: 'integer',
    value: 'UNITS',
    group: 'general',
    help:
      `Give cc the C of up to UNITS units in one run (default: ${C_BATCH}), each unit's names kept from the ` +
      'others (tools/c_batch.ts). A run cc rejects is repeated unit by unit, so results are those of ' +
      '--c-batch 1, which checks every unit alone. When given, prints the cc runs it took on stderr.',
  },
  'no-runtime-object': {
    type: 'boolean',
    group: 'general',
    help:
      'Check each unit with the whole runtime in its C, instead of against the runtime compiled once ' +
      '(tools/runtime_object.ts).',
  },
  'source-encoding': {
    type: 'string',
    choices: [...SOURCE_ENCODINGS.keys()],
    default: 'utf-8',
    group: 'general',
    help: 'utf-8 (default) decodes sources as UTF-8. bytes keeps every source byte, as the T24 scans need.',
  },
  'defer-unassigned-reads': {
    type: 'boolean',
    group: 'general',
    help:
      'Turn a read that jbcc cannot prove is assigned, including a CONVERT or CHANGE target, into a ' +
      'runtime check and a warnings entry instead of a rejection. T24 relies on COMMON and on ' +
      'assignments in other routines.',
  },
  'quiet-next-warnings': {
    type: 'boolean',
    group: 'general',
    help: 'Print one total on stderr for FOR/NEXT name mismatch warnings.',
  },
  'api-catalogue': {
    type: 'string',
    value: 'SPEC_DIR',
    group: 'general',
    help: 'Add API coverage to the report, using the jbc-language spec directory (see COVERAGE.md).',
  },
  't24-source-fixes': {
    type: 'boolean',
    group: 'T24 source handling',
    help:
      'Apply the known corrections to T24 sources in memory, each bound to one file of one release, ' +
      'and report them as source_fixes.',
  },
  'stub-r07-la-parameter': {
    type: 'boolean',
    group: 'T24 source handling',
    help:
      'Supply a translation-only I_F.LA.PARAMETER, which the R07 dump lacks, and report each use as ' +
      'include_stubs.',
  },
  't24-catalog': {
    type: 'string',
    value: 'SQLITE',
    group: 'T24 selection and exclusion',
    help:
      'Classify files with the t24-extract catalog and scan only the production sources of the release ' +
      'named by the corpus directory.',
  },
  'source-prefix': {
    type: 'string',
    multiple: true,
    value: 'RELATIVE_PATH',
    group: 'T24 selection and exclusion',
    help: 'With --t24-catalog, scan only sources under RELATIVE_PATH (whole path segments). Repeatable.',
  },
  't24-exclude-local-routines': {
    type: 'boolean',
    group: 'T24 selection and exclusion',
    help: "Report routines that are not Temenos code, such as R13's V.PL.B2LIM.NET, as excluded with a reason.",
  },
  't24-exclude-test-framework': {
    type: 'boolean',
    group: 'T24 selection and exclusion',
    help: "Report R19's test framework components, SE/SE_Test*, as excluded with a reason.",
  },
  't24-indexed-includes': {
    type: 'boolean',
    group: 'T24 R19 components',
    help:
      'Resolve includes through the catalog: the including directory, its component, the include ' +
      'paths, then a release-wide index. Report each lookup; identical copies resolve to the first.',
  },
  't24-domain-inserts': {
    type: 'string',
    value: 'DIR',
    group: 'T24 R19 components',
    help:
      'With --t24-indexed-includes, generate the missing I_<Service>_<Class> inserts from catalogued ' +
      '.domain classes into DIR.',
  },
  't24-tests': {
    type: 'boolean',
    group: 'T24 R19 components',
    help:
      'Scan the catalogued unit tests (*.tut, TESTCASE units for the UTF framework) instead of the ' +
      'production sources (TUT.md).',
  },
  't24-exclude-missing-domains': {
    type: 'boolean',
    group: 'T24 R19 components',
    help:
      'With --t24-domain-inserts, report a unit as excluded when it includes an I_<Service>_<Class> ' +
      'insert whose class no catalogued .domain file declares, naming the insert in the reason.',
  },
  't24-component-calls': {
    type: 'boolean',
    group: 'T24 R19 components',
    help:
      'Check Component.member(...) calls against the catalogued .component declarations: visibility, ' +
      'argument count, scalar and matrix positions. Standard operations on undeclared tables and ' +
      'undeclared get/set/clear accessors are accepted with a warning.',
  },
  't24-stub-members': {
    type: 'boolean',
    group: 'T24 testing stubs',
    help:
      'Accept any arguments for the members listed in T24_MEMBER_STUBS, such as the varargs ' +
      'TF.L3Helper.testPublishedMethod.',
  },
  'tafc-strict': {
    type: 'boolean',
    group: 'T24 testing stubs',
    help:
      "Compile with jbcc's --tafc-strict, which refuses what TAFC PB201214's jcompile refuses: a unit of " +
      'a pre-component corpus that only this option rejects points at a rule to review.',
  },
  't24-stub-void-results': {
    type: 'boolean',
    group: 'T24 testing stubs',
    help:
      'Where a method without a result is used as a value, as in AF = EB.SystemTables.setAf(X), make ' +
      'the call and use 0.',
  },
  't24-relax-access': {
    type: 'boolean',
    group: 'T24 testing stubs',
    help: 'Report a call to a private or module member from another package as a warning instead of an error.',
  },
} as const satisfies Record<string, Option>;

const COMMAND: Command<typeof OPTIONS> = {
  name: 'check_corpus.ts',
  usage: 'CORPUS [OPTION ...] > report.json',
  description: 'Translate individual corpus units and ask cc to validate their generated C.',
  options: OPTIONS,
  positionals: {
    name: 'CORPUS',
    min: 1,
    max: 1,
    help:
      'Corpus root. Every file under it is scanned, or with --t24-catalog the catalogued production ' +
      'sources. The report, in JSON, goes to stdout.',
  },
  groups: {
    'T24 testing stubs':
      'These accept code that T24 shipped but the dump cannot explain, so that the rest of each unit ' +
      'is checked. Each use is a warning.',
  },
  epilog: `T24 flags:
  The T24 extracts carry typos, files missing from the dump, generated code
  the dump does not define and inconsistent component exports. The T24 flags
  let a scan use as much of those sources as possible. They affect only this
  checker, never edit the extract, and report every use in the JSON report.
  The README section "T24 corpus flags" describes each one and every source
  fix.

example (full R19 scan with every testing flag):
  bun tools/check_corpus.ts ../t24-extract/201809-R19 \\
    -I .cache/PB201214/include \\
    --t24-catalog ../t24-extract/catalog.sqlite \\
    --t24-indexed-includes \\
    --t24-domain-inserts .cache/domain-inserts/201809-R19 \\
    --t24-component-calls --t24-stub-members \\
    --t24-stub-void-results --t24-relax-access \\
    --source-encoding bytes --defer-unassigned-reads \\
    --quiet-next-warnings --t24-source-fixes -j 8 > report.json`,
};

/** The parsed options, their paths in joinPath's form, as main reads
 * them. */
type Options = OptionValues<typeof OPTIONS> & {
  directory: string;
  includes: string[];
  apiCatalogue: string | null;
  t24Catalog: string | null;
  t24DomainInserts: string | null;
};

function parseOptions(argv: readonly string[]): Options {
  const { values, positionals } = parseCommandLine(COMMAND, argv);
  const path = (value: string | undefined) => (value === undefined ? null : joinPath(value));
  return {
    ...values,
    directory: joinPath(positionals[0]!),
    includes: values.I.map((p) => joinPath(p)),
    apiCatalogue: path(values['api-catalogue']),
    t24Catalog: path(values['t24-catalog']),
    t24DomainInserts: path(values['t24-domain-inserts']),
  };
}

/** What main and each worker build from the options. */
type Setup = {
  root: string;
  cBatchSize: number;
  fileKinds: Map<string, string>;
  includeIndex: IncludeIndex | null;
  componentMembers: Map<string, OwnedMember> | null;
  runtimeDirectory: string | null;
  scan: ScanOptions;
};

function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** The part of main that the workers repeat. The parent builds the
 * include index and component members once; a worker reads them from the
 * parent's shared file (write_shared) instead of building them again. */
function setup(options: Options, collectApis: boolean, shared: string | null = null): Setup {
  const root = resolve(options.directory);
  if (!isDir(root) || options.j < 1) usageError(COMMAND, 'expected a corpus directory and a positive job count');
  let cBatchSize = options['c-batch'];
  if (cBatchSize === undefined) cBatchSize = options['no-runtime-object'] ? 1 : C_BATCH;
  if (cBatchSize < 1 || (cBatchSize > 1 && options['no-runtime-object'])) {
    usageError(COMMAND, '--c-batch needs a positive count and the runtime object');
  }
  if (!Bun.which('cc')) usageError(COMMAND, 'cc is required to check generated C');
  let fileKinds = new Map<string, string>();
  let includeIndex: IncludeIndex | null = null;
  let componentMembers: Map<string, OwnedMember> | null = null;
  if ((options['source-prefix'].length || options['t24-indexed-includes']) && options.t24Catalog === null) {
    usageError(COMMAND, '--source-prefix and --t24-indexed-includes require --t24-catalog');
  }
  if (options.t24DomainInserts !== null && !options['t24-indexed-includes']) {
    usageError(COMMAND, '--t24-domain-inserts requires --t24-indexed-includes');
  }
  if (options['t24-component-calls'] && options.t24Catalog === null) {
    usageError(COMMAND, '--t24-component-calls requires --t24-catalog');
  }
  if (shared !== null) {
    // A worker: the parent has checked the options and built these.
    const state = readShared<SharedState>(shared);
    includeIndex = state.includeIndex && IncludeIndex.fromState(state.includeIndex);
    componentMembers = state.componentMembers && membersFromState(state.componentMembers);
  } else if (options.t24Catalog !== null) {
    try {
      fileKinds = readFileKinds(options.t24Catalog, nodePath.basename(root));
      if (options['t24-indexed-includes']) {
        includeIndex = new IncludeIndex(options.t24Catalog, root, options.t24DomainInserts);
      }
      if (options['t24-component-calls']) {
        componentMembers = readComponentMembers(options.t24Catalog, root);
        if (options['t24-stub-members']) stubComponentMembers(componentMembers);
      }
    } catch (error) {
      if (isInputError(error)) usageError(COMMAND, (error as Error).message);
      throw error;
    }
  }
  const runtimeDirectory = options['no-runtime-object'] ? null : joinPath(ROOT, '.cache/corpus-runtime');
  return {
    root,
    cBatchSize,
    fileKinds,
    includeIndex,
    componentMembers,
    runtimeDirectory,
    scan: {
      root,
      directories: [root, ...options.includes],
      sourceEncoding: options['source-encoding'],
      deferUnassignedReads: options['defer-unassigned-reads'],
      t24SourceFixes: options['t24-source-fixes'],
      quietNextWarnings: options['quiet-next-warnings'],
      collectApis,
      stubR07LaParameter: options['stub-r07-la-parameter'],
      stubVoidResults: options['t24-stub-void-results'],
      tafcStrict: options['tafc-strict'],
      relaxAccess: options['t24-relax-access'],
      excludeLocalRoutines: options['t24-exclude-local-routines'],
      excludeTestFramework: options['t24-exclude-test-framework'],
      excludeMissingDomains: options['t24-exclude-missing-domains'],
      t24Tests: options['t24-tests'],
    },
  };
}

/** An error in what the options name: a catalog, a catalogue or a file
 * that cannot be read. */
function isInputError(error: unknown): boolean {
  return (
    error instanceof SQLiteError ||
    error instanceof OSError ||
    error instanceof CatalogError ||
    error instanceof CatalogueError ||
    error instanceof Utf8DecodeError
  );
}

/** The files under root, not following symbolic links, relative to
 * root. */
function walk(root: string): string[] {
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
  visit(root, '');
  return out;
}

/** A pool task: entries to check, as one check_chunk call or as
 * check_entry over each (chunks of 16). */
type Task = { entries: [string, string | null][] };
type TaskResult = { results: CheckResult<DirectiveMetadata>[]; counts: [string, number][] };

function runTask(task: Task, setup: Setup): TaskResult {
  if (setup.cBatchSize > 1) {
    const [results, counts] = checkChunk(task.entries, setup.cBatchSize, setup.scan);
    return { results, counts: [...counts] };
  }
  return { results: task.entries.map(([relative, kind]) => checkEntry(relative, kind, setup.scan)), counts: [] };
}

/** A result as JSON carries it: the calls' paths as strings. */
function toJson(result: TaskResult): unknown {
  return {
    counts: result.counts,
    results: result.results.map((r) => {
      const copy: unknown[] = [...r];
      copy[6] = r[6].map(([form, p, line, column]) => [form, String(p), line, column]);
      return copy;
    }),
  };
}

/** A worker's JSON line, which to_json wrote. */
function fromJson(value: unknown): TaskResult {
  return value as TaskResult;
}

/** Lines from a stream, as an async iterator. Only each new chunk is
 * searched for newlines, so long lines cost linear time. */
async function* linesOf(stream: ReadableStream<Uint8Array>): AsyncGenerator<string> {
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

/** The tasks' results from JOBS worker processes: each takes the next
 * task when it has answered the last, and the results come back in task
 * order. */
async function runPool(
  tasks: readonly Task[],
  jobs: number,
  argv: readonly string[],
  shared: string,
): Promise<TaskResult[]> {
  const results: TaskResult[] = Array(tasks.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(jobs, tasks.length) }, () =>
    Bun.spawn(
      [
        process.execPath,
        ...(process.env.JBCC_PROF ? ['--cpu-prof', '--cpu-prof-dir', process.env.JBCC_PROF] : []),
        import.meta.path,
        '--worker',
      ],
      { stdin: 'pipe', stdout: 'pipe', stderr: 'inherit' },
    ),
  );
  await Promise.all(
    workers.map(async (worker) => {
      const lines = linesOf(worker.stdout);
      worker.stdin.write(JSON.stringify({ argv, shared }) + '\n');
      while (next < tasks.length) {
        const id = next++;
        worker.stdin.write(JSON.stringify({ id, task: tasks[id] }) + '\n');
        await worker.stdin.flush();
        const line = await lines.next();
        if (line.done) throw new Error(`check_corpus worker exited with ${await worker.exited}`);
        const reply = JSON.parse(line.value);
        results[reply.id] = fromJson(reply.result);
      }
      await worker.stdin.end();
      const code = await worker.exited;
      if (code) throw new Error(`check_corpus worker exited with ${code}`);
    }),
  );
  return results;
}

/** stdout as a sink that waits for the reader instead of spinning. */
const stdoutSink = Bun.stdout.writer();

/** Write all of text to stdout. */
async function writeStdout(text: string): Promise<void> {
  stdoutSink.write(text);
  await stdoutSink.flush();
}

/** A pool worker: the parent's arguments and shared state (write_shared),
 * then tasks, one JSON line each. */
async function workerMain(): Promise<number> {
  let state: Setup | null = null;
  for await (const line of linesOf(Bun.stdin.stream())) {
    const message = JSON.parse(line);
    if (state === null) {
      const options = parseOptions(message.argv);
      state = setup(options, options.apiCatalogue !== null, message.shared);
      initializeWorker(state.includeIndex, state.componentMembers, state.runtimeDirectory);
      continue;
    }
    const result = runTask(message.task, state);
    // A task's units leave more garbage than the collector clears on its
    // own before the next task: collecting it here costs about 2% of the
    // time and keeps a worker some 100 MB smaller (R19 on Linux).
    Bun.gc(true);
    await writeStdout(JSON.stringify({ id: message.id, result: toJson(result) }) + '\n');
  }
  return 0;
}

export async function main(argv: readonly string[]): Promise<number> {
  try {
    return await scanCorpus(argv);
  } catch (error) {
    if (error instanceof CommandLineExit) return error.exitCode;
    throw error;
  }
}

async function scanCorpus(argv: readonly string[]): Promise<number> {
  const options = parseOptions(argv);
  const state = setup(options, options.apiCatalogue !== null);
  let coverage: Coverage | null = null;
  if (options.apiCatalogue !== null) {
    try {
      coverage = new Coverage(readCatalogues(options.apiCatalogue), state.root);
    } catch (error) {
      if (isInputError(error)) usageError(COMMAND, (error as Error).message);
      throw error;
    }
  }
  const { root, cBatchSize, fileKinds } = state;
  const indexedIncludes = state.includeIndex !== null;
  const prefixes = options['source-prefix'].map((prefix) => joinPath(prefix));
  if (prefixes.some((prefix) => prefix.startsWith('/') || prefix.split('/').includes('..'))) {
    usageError(COMMAND, '--source-prefix must be a path inside the corpus');
  }
  let paths: string[];
  if (prefixes.length || indexedIncludes || options['t24-component-calls']) {
    paths = [...fileKinds]
      .filter(
        ([relative, kind]) =>
          kind === (options['t24-tests'] ? 'jbc_test' : 'jbc_source') &&
          (!prefixes.length || prefixes.some((p) => p === '.' || relative === p || relative.startsWith(p + '/'))),
      )
      .map(([relative]) => relative)
      .sort(compareCodePoints);
    if (!paths.length) {
      usageError(
        COMMAND,
        'no catalogued ' + (options['t24-tests'] ? 'unit tests' : 'production sources') + ' match the selection',
      );
    }
  } else {
    paths = walk(root).sort(compareCodePoints);
  }
  const counts = new Map<string, number>();
  const blockers = new Map<string, number>();
  const includeCounts = new Map<string, number>();
  const files = new Map<string, Record<string, unknown>>();
  let suppressedNextWarnings = 0;
  const cCounts = new Map<string, number>();

  let tasks: Task[];
  if (cBatchSize > 1) {
    // Chunks several batches long, so units with rarer feature
    // macros meet others of their kind.
    const pairs: [string, string | null][] = paths.map((p) => [p, fileKinds.get(p) ?? null]);
    const length = 4 * cBatchSize;
    tasks = [];
    for (let at = 0; at < pairs.length; at += length) tasks.push({ entries: pairs.slice(at, at + length) });
  } else {
    tasks = [];
    for (let at = 0; at < paths.length; at += 16) {
      tasks.push({ entries: paths.slice(at, at + 16).map((p) => [p, fileKinds.get(p) ?? null]) });
    }
  }
  let taskResults: TaskResult[];
  if (options.j === 1) {
    initializeWorker(state.includeIndex, state.componentMembers, state.runtimeDirectory);
    taskResults = tasks.map((task) => runTask(task, state));
  } else {
    const directory = sharedDirectory();
    try {
      const shared = writeShared(directory, 'setup.json', sharedState(state.includeIndex, state.componentMembers));
      // The workers read them from that file: the parent needs them no more.
      state.includeIndex = state.componentMembers = null;
      Bun.gc(true);
      taskResults = await runPool(tasks, options.j, argv, shared);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }
  for (const { results, counts: chunkCounts } of taskResults) {
    for (const [key, n] of chunkCounts) increment(cCounts, key, n);
    for (const [
      name,
      status,
      diagnostic_,
      warnings,
      fixes,
      suppressed,
      calls,
      stubs,
      lookups,
      packageDirectives,
    ] of results) {
      let diagnostic = diagnostic_;
      suppressedNextWarnings += suppressed;
      increment(counts, status);
      if (coverage !== null) coverage.addUnit(name, status, calls);
      const file: Record<string, unknown> = { status };
      files.set(name, file);
      if (status === 'excluded') {
        file.reason = diagnostic || excludedReason(nodePath.basename(root), name);
        diagnostic = '';
      }
      if (fixes.length) file.source_fixes = fixes;
      if (stubs.length) file.include_stubs = stubs;
      if (lookups.length) {
        file.include_lookups = lookups;
        for (const lookup of lookups) increment(includeCounts, lookup.status as string);
      }
      if (packageDirectives.length) file.package_directives = packageDirectives;
      if (warnings.length) file.warnings = warnings;
      if (status === 'translated' && diagnostic) {
        file.linkage_diagnostic = diagnostic;
      } else if (diagnostic) {
        file.diagnostic = diagnostic;
        const reason = diagnostic.replace(/^[^\n]*?:\p{Nd}+:\p{Nd}+: /u, '');
        increment(blockers, status === 'rejected' ? group(reason) : status);
      }
    }
  }
  if (options['quiet-next-warnings']) {
    printStderr(`Suppressed ${suppressedNextWarnings} FOR/NEXT name mismatch warnings.`);
  }
  if (options['c-batch'] !== undefined && cBatchSize > 1) {
    const n = (k: string) => cCounts.get(k) ?? 0;
    printStderr(
      `C batches: ${n('cc runs')} cc runs for ${n('units')} units; ` +
        `${n('units passed in a batch')} passed in a batch, ` +
        `${n('units not batchable')} not batchable, ` +
        `${n('batches rejected')} batches rejected.`,
    );
  }
  const report = new Map<string, unknown>([
    ['counts', counts],
    ['first_blockers', new Map(mostCommon(blockers))],
    ['files', files],
  ]);
  if (prefixes.length || indexedIncludes || options['t24-component-calls']) {
    const selection: Record<string, unknown> = {
      source_prefixes: prefixes,
      indexed_includes: indexedIncludes,
    };
    report.set('selection', selection);
    if (options.t24DomainInserts !== null) selection.domain_inserts = true;
    if (options['t24-component-calls']) selection.component_calls = true;
  }
  if (indexedIncludes) report.set('include_lookups', includeCounts);
  if (coverage !== null) {
    const snippets = joinPath(ROOT, 'tests/snippets');
    for (const name of readdirSync(snippets)
      .filter((n) => n.endsWith('.b'))
      .sort(compareCodePoints)) {
      const path = joinPath(snippets, name);
      const calls: Call[] = [];
      const relative = relativeTo(path, ROOT)!;
      try {
        compileUnit(path, [], 0, {
          apiCall: recordCalls(calls),
          // A snippet that tests TAFJ's syntax says so.
          tafjSyntax: readFileSync(path).includes('--tafj-syntax'),
        });
      } catch (error) {
        if (
          error instanceof Diagnostic ||
          error instanceof SourceEncodingError ||
          error instanceof Utf8DecodeError ||
          error instanceof OSError
        ) {
          coverage.fixtureScanFailures.push({ file: relative, diagnostic: String((error as Error).message) });
          continue;
        }
        throw error;
      }
      coverage.addSnippet(relative, calls);
    }
    const scanSettings: Record<string, unknown> = {
      corpus: root,
      includes: options.includes.map((p) => resolve(p)),
      source_encoding: options['source-encoding'],
      defer_unassigned_reads: options['defer-unassigned-reads'],
      t24_source_fixes: options['t24-source-fixes'],
    };
    Object.assign(scanSettings, report.get('selection') ?? {});
    if (options.t24Catalog !== null) scanSettings.t24_catalog = resolve(options.t24Catalog);
    if (options['stub-r07-la-parameter']) scanSettings.stub_r07_la_parameter = true;
    if (options['t24-stub-void-results']) scanSettings.t24_stub_void_results = true;
    if (options['t24-stub-members']) scanSettings.t24_stub_members = true;
    if (options['t24-relax-access']) scanSettings.t24_relax_access = true;
    if (options['t24-exclude-local-routines']) scanSettings.t24_exclude_local_routines = true;
    if (options['t24-exclude-test-framework']) scanSettings.t24_exclude_test_framework = true;
    if (options['t24-exclude-missing-domains']) scanSettings.t24_exclude_missing_domains = true;
    if (options['t24-tests']) scanSettings.t24_tests = true;
    report.set('api_coverage', coverage.report(scanSettings));
  }
  host().writeStdout(JSON.stringify(report, jsonValue, 2) + '\n');
  return 0;
}

/** A JSON.stringify replacer that writes a Map as an object. */
export function jsonValue(_key: string, value: unknown): unknown {
  return value instanceof Map ? Object.fromEntries(value) : value;
}

if (import.meta.main) {
  process.exit(process.argv[2] === '--worker' ? await workerMain() : await main(process.argv.slice(2)));
}
