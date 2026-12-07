/** Read the component declarations used by the R19 corpus checker and
 * the unit test runner: the members each .component file declares, the
 * fields of the .domain classes, and the inserts and routines properties,
 * tables and methods are bound to.
 *
 * The patterns use jBC's Unicode white space and word classes
 * (src/jbc-text.ts) where a definition may hold any text, and match lines
 * by \n only: a .component file's line ends are \n once read. */

import { Database } from 'bun:sqlite';
import * as nodePath from 'node:path';

import { host, setHost } from '../src/core.ts';
import { JBC_SPACE, JBC_WORD, trimSpace } from '../src/jbc-text.ts';
import { nodeHost } from '../src/node-host.ts';

setHost(nodeHost);

/** A constant's value, or a method's scalar (false) and matrix (true)
 * parameters. */
export type MemberDetail = string | readonly boolean[] | null;
/** A component member: (access, kind, signature or constant value). */
export type Member = readonly [access: string, kind: string, detail: MemberDetail];
/** A member with its owner, as component_members holds it. */
export type OwnedMember = readonly [access: string, kind: string, detail: MemberDetail, owner: string];

/** A definition file's text: UTF-8 (an invalid byte becomes U+FFFD), with
 * \r\n and \r line ends read as \n. */
function read_text(path: string): string {
  return new TextDecoder('utf-8', { ignoreBOM: true }).decode(host().readBytes(path)).replace(/\r\n?/g, '\n');
}

function connect(catalogue: string): Database {
  return new Database(host().resolve(catalogue), { readonly: true });
}

/** The folder part of a catalog path ('' for a bare name). */
function folderOf(relative: string): string {
  const slash = relative.lastIndexOf('/');
  return slash < 0 ? relative : relative.slice(0, slash);
}

function without_comments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '');
}

/** Is two members' declarations the same? */
function same_member(a: Member, b: Member): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

// White space, non-space and word characters, as character classes.
const S = `[${JBC_SPACE}]`;
const W = `[${JBC_WORD}]`;
const WC = JBC_WORD;
/** The start of a line (not after \r, U+2028 or U+2029 as with the m
 * flag), and its end. */
const BOL = '(?<=^|\\n)';
const EOL = '(?=\\n|$)';

/** A pattern over the whole text: flags g and u. */
function pattern(source: string): RegExp {
  return new RegExp(source, 'gu');
}

/** Every match's groups, '' for a group that took no part. */
function groupsOf(regex: RegExp, text: string): string[][] {
  return [...text.matchAll(regex)].map((match) => match.slice(1).map((group) => group ?? ''));
}

/** The first match of a g pattern, or null. */
function search(regex: RegExp, text: string): RegExpExecArray | null {
  regex.lastIndex = 0;
  return regex.exec(text);
}

export const MEMBER = `${BOL}[ \\t]*(public|module|private)[ \\t]+`;
export const NAME = '[A-Za-z][A-Za-z0-9_]*';
// R19 writes the result type after the parameters or before them
// (setException : string (...)), may add "implements <interface>", and
// declares service methods as "external" and Java-facing API members as
// "published" (EB.EnquiryHook), both public.
export const METHOD = pattern(
  `${BOL}[ \\t]*(?<access>public|module|private|external|published)[ \\t]+method[ \\t]+(?<name>${NAME})` +
    `(?:[ \\t]+implements[ \\t]+[${WC}.]+)?` +
    `${S}*(?::${S}*(?<before>${W}+)${S}*)?\\((?<parameters>(?:[^(){}]|\\(\\))*)\\)` +
    `${S}*(?::${S}*(?<after>${W}+))?(?:${S}*\\{|[ \\t]*${EOL})`,
);
// Hook components declare interfaces: no body, and a result type such as
// list<string> or records.PAYMENTORDER:PaymentOrderRecord before the
// parameters. Every R19 call passes the implementing method's name first,
// then the declared parameters (all 32 calls of the 42 declarations).
export const INTERFACE = pattern(
  `${BOL}[ \\t]*(?<access>public|module|private|external|published)[ \\t]+interface[ \\t]+(?<name>${NAME})` +
    `${S}*(?::${S}*(?<result>[^(){}\\n]+?)${S}*)?\\((?<parameters>(?:[^(){}]|\\(\\))*)\\)`,
);
// A parameter has an optional direction, a name and a type, which may be a
// domain class (CustomerDomain:Parent) with a multiplicity ([0..1]) or a
// list (list<string>, list<ST.StatementHook:ProductDetail>). A
// matrix parameter is marked with () after the name or the type.
export const PARAMETER = new RegExp(
  `^(?:(?:INOUT|IN|OUT)${S}+)?[A-Za-z][A-Za-z0-9._$%]*(\\(\\))?` +
    `${S}+(?:list<[${WC}.:]+>|[A-Za-z][${WC}.]*(?::[${WC}.]+)?)(\\(\\))?${S}*(?:\\[[^\\]]*\\])?$`,
  'u',
);
export const PROPERTY = pattern(
  MEMBER +
    `property[ \\t]+(readonly|readwrite|writeonly)[ \\t]+(${NAME})` +
    `(?:${S}*:${S}*string${S}*\\{([^{}]*)\\}|[ \\t]*${EOL})`,
);
// A matrix-backed property binds a COMMON matrix: ->R.NEW() or, with its
// rank, ->MAT.LEG(2). In all 116 numbered R19 bindings the number is the
// rank of the matrix in its insert, and every call passes that many indices.
export const MATRIX_PROPERTY = pattern(`(?<!${W})jBC:[^\\n]*->${S}*[${WC}.$%]+\\((?<rank>[0-9]*)\\)[ \\t]*${EOL}`);
// A constant may name a domain class field (FileDataObject.messageFormat)
// and may leave out the EQU it binds (PaymentResponse.returnCode = 1).
export const CONSTANT = pattern(
  MEMBER + `constant[ \\t]+(${NAME}(?:\\.${NAME})*)[ \\t]*(?:\\([^()\\r\\n]+\\)[ \\t]*)?=[ \\t]*([^\\n]*)${EOL}`,
);
// A constant's value is a number, a quoted string or bare text such as
// ALL.IDS, SWIFT or </tag>, which the bound EQU gives as a string
// (EB.DataAccess DasAllIds = ALL.IDS, I_DAS.COMMON EQU DAS$ALL.IDS TO
// 'ALL.IDS'). A value with parentheses, as R.NEW(5), is an expression.
export const LITERAL = new RegExp(`^(?:[+-]?[0-9]+(?:\\.[0-9]+)?|"[^"]*"|'[^']*'|[^${JBC_SPACE}()'"]+)$`, 'u');
export const TABLE = pattern(MEMBER + `table[ \\t]+(${NAME})${S}*\\{((?:[^{}]|\\{[^{}]*\\})*)\\}`);
export const TABLE_BINDING = pattern(`${BOL}[ \\t]*t24:[ \\t]*[${WC}.$%]+[ \\t]*${EOL}`);
export const TABLE_FIELDS = pattern(`${BOL}[ \\t]*fields${S}*:${S}*\\{([^{}]*)\\}`);
export const TABLE_FIELD = pattern(
  `${BOL}[ \\t]*(${NAME})[ \\t]*\\([^()\\r\\n]+\\)[ \\t]*=[ \\t]*([0-9]+)[ \\t]*${EOL}`,
);
// Operations generated for each t24: table, with the arities observed in
// every R19 call: reads take (id, error), locking reads add a retry argument,
// writes take (id, record) and deletes take (id).
export const TABLE_METHODS: ReadonlyMap<string, readonly [string, readonly boolean[]]> = new Map<
  string,
  readonly [string, readonly boolean[]]
>([
  ['Read', ['function', [false, false]]],
  ['CacheRead', ['function', [false, false]]],
  ['ReadNau', ['function', [false, false]]],
  ['ReadHis', ['function', [false, false]]],
  ['ReadU', ['function', [false, false, false]]],
  ['ReadUNau', ['function', [false, false, false]]],
  ['ReadUHis', ['function', [false, false, false]]],
  ['Write', ['subroutine', [false, false]]],
  ['WriteNau', ['subroutine', [false, false]]],
  ['WriteHis', ['subroutine', [false, false]]],
  ['Delete', ['subroutine', [false]]],
  ['DeleteNau', ['subroutine', [false]]],
  ['DeleteHis', ['subroutine', [false]]],
]);

function parameter_parts(parameters: string): string[] {
  return parameters
    .split(/[,\n]/)
    .map((p) => trimSpace(p))
    .filter((p) => p);
}

export function* declarations(source: string): Generator<[string, Member]> {
  source = without_comments(source);
  for (const method of source.matchAll(METHOD)) {
    // Parameters are separated by commas or, in some definitions, newlines.
    const parts = parameter_parts(method.groups!.parameters!);
    const matches = parts.map((part) => PARAMETER.exec(part));
    if (matches.every((match) => match)) {
      const access = method.groups!.access!;
      yield [
        method.groups!.name!,
        [
          ['external', 'published'].includes(access) ? 'public' : access,
          method.groups!.before || method.groups!.after ? 'function' : 'subroutine',
          matches.map((match) => Boolean(match![1] || match![2])),
        ],
      ];
    }
  }
  for (const iface of source.matchAll(INTERFACE)) {
    const parts = parameter_parts(iface.groups!.parameters!);
    const matches = parts.map((part) => PARAMETER.exec(part));
    if (matches.every((match) => match)) {
      const access = iface.groups!.access!;
      yield [
        iface.groups!.name!,
        [
          ['external', 'published'].includes(access) ? 'public' : access,
          iface.groups!.result ? 'function' : 'subroutine',
          [false, ...matches.map((match) => Boolean(match![1] || match![2]))],
        ],
      ];
    }
  }
  for (const [access, mode, name, binding] of groupsOf(PROPERTY, source)) {
    const matrix = search(MATRIX_PROPERTY, binding!);
    const index: boolean[] = matrix ? Array(matrix.groups!.rank ? Number(matrix.groups!.rank) : 1).fill(false) : [];
    if (mode !== 'writeonly') {
      yield ['get' + name, [access!, 'function', index]];
      if (matrix) yield ['getDynArrayFrom' + name, [access!, 'function', []]];
    }
    if (mode !== 'readonly') {
      yield ['set' + name, [access!, 'subroutine', [...index, false]]];
      // R19 sources call clear<Name>() with no arguments on scalar and
      // matrix-backed properties alike (5,023 calls).
      yield ['clear' + name, [access!, 'subroutine', []]];
      if (matrix) yield ['setDynArrayTo' + name, [access!, 'subroutine', [false]]];
    }
  }
  for (let [access, name, value] of groupsOf(CONSTANT, source)) {
    value = trimSpace(value!);
    if (LITERAL.test(value)) {
      yield [name!, [access!, 'constant', `"'`.includes(value[0]!) ? value.slice(1, -1) : value]];
    }
  }
  for (const [access, table, body] of groupsOf(TABLE, source)) {
    if (!search(TABLE_BINDING, body!)) continue;
    for (const [method, [kind, signature]] of TABLE_METHODS) {
      yield [`${table}.${method}`, [access!, kind, signature]];
    }
    // The component-level read table<Name>(id, error), as in
    // AC.AccountOpening.tableAccount: 1,622 R19 calls, all with two arguments.
    yield [`table${table}`, [access!, 'function', [false, false]]];
    const fields = search(TABLE_FIELDS, body!);
    if (fields) {
      for (const [name, number] of groupsOf(TABLE_FIELD, fields[1]!)) {
        // R19 source references field numbers across private table boundaries.
        yield [`${table}.${name}`, ['public', 'constant', number!.replace(/^0+/, '') || '0']];
      }
    }
  }
}

export const DOMAIN_NAME = pattern(`${BOL}${S}*Domain[ \\t]+(${W}+)`);
export const DOMAIN_CLASS = pattern(`${BOL}[ \\t]*(${W}+)[ \\t]*\\r?\\n?[ \\t]*\\{([^{}]*)\\}`);
export const DOMAIN_FIELD = pattern(`${BOL}[ \\t]*(${W}+)[ \\t]*(?::|->)`);
export const DOMAIN_REFERENCE = pattern(`(?<!${W})(${W}+):${W}+`);

/** A domain's classes: "" -> the folder of its .domain file, and each
 * class -> its fields. */
export type DomainClasses = Map<string, string | string[]>;

/** Domain name -> {class: [field, ...]} from the R19 .domain files. */
export function read_domains(catalogue: string, root: string): Map<string, DomainClasses> {
  const db = connect(catalogue);
  let rows: [string][];
  try {
    rows = db
      .query("SELECT rel FROM file_path WHERE extract = ? AND kind = 'domain' ORDER BY rel")
      .values(nodePath.basename(root)) as [string][];
  } finally {
    db.close();
  }
  const domains = new Map<string, DomainClasses>();
  for (const [relative] of rows) {
    const source = read_text(nodePath.join(root, relative));
    const name = search(DOMAIN_NAME, source);
    const start = source.indexOf('Classes');
    if (!name || start < 0) continue;
    if (!domains.has(name[1]!)) domains.set(name[1]!, new Map([['', folderOf(relative)]]));
    const classes = domains.get(name[1]!)!;
    for (const [cls, body] of groupsOf(DOMAIN_CLASS, source.slice(start + 'Classes'.length))) {
      if (!classes.has(cls!))
        classes.set(
          cls!,
          groupsOf(DOMAIN_FIELD, body!).map(([field]) => field!),
        );
    }
  }
  return domains;
}

/** Component (lower-cased) -> {class.field: position}. R19 code names a
 * field of a domain class by its position in the record, as
 * iClrRequest<PP.LocalClearingService.ClrRequest.companyID> (field 1 of
 * LocalClearingDomain's ClrRequest), and a unit test expects the record
 * built that way. A component sees the domains its definition names in
 * types (LocalClearingDomain:ClrRequest) and those in its folder. */
export function domain_fields(
  catalogue: string,
  root: string,
  components: readonly (readonly [string, string])[],
): Map<string, Map<string, number>> {
  const domains = read_domains(catalogue, root);
  const by_folder = new Map<string, string[]>();
  for (const [name, classes] of domains) {
    const folder = classes.get('') as string;
    if (!by_folder.has(folder)) by_folder.set(folder, []);
    by_folder.get(folder)!.push(name);
  }
  const fields = new Map<string, Map<string, number>>();
  for (const [component, relative] of components) {
    const source = read_text(nodePath.join(root, relative));
    const names = [
      ...(by_folder.get(folderOf(relative)) ?? []),
      ...groupsOf(DOMAIN_REFERENCE, source)
        .map(([name]) => name!)
        .filter((name) => domains.has(name)),
    ];
    const key = component.toLowerCase();
    if (!fields.has(key)) fields.set(key, new Map());
    const owned = fields.get(key)!;
    for (const name of names) {
      for (const [cls, members] of domains.get(name)!) {
        if (!cls) continue;
        (members as string[]).forEach((field, i) => {
          const member = `${cls}.${field}`.toLowerCase();
          if (!owned.has(member)) owned.set(member, i + 1);
        });
      }
    }
  }
  return fields;
}

function catalogued_components(catalogue: string, root: string): [string, string][] {
  const db = connect(catalogue);
  try {
    return db
      .query(
        'SELECT component_name, rel FROM file_path ' +
          "WHERE extract = ? AND kind = 'component' AND component_name IS NOT NULL ORDER BY rel",
      )
      .values(nodePath.basename(root)) as [string, string][];
  } finally {
    db.close();
  }
}

export function read_component_members(catalogue: string, root: string): Map<string, OwnedMember> {
  const components = catalogued_components(catalogue, root);
  if (!components.length) {
    throw new CatalogError(`no component definitions for extract '${nodePath.basename(root)}' in ${catalogue}`);
  }
  const by_component = new Map<string, Map<string, Member>>();
  const conflicts = new Map<string, Set<string>>();
  for (const [component, relative] of components) {
    const owner = component.toLowerCase();
    const source = read_text(nodePath.join(root, relative));
    const declared = [...declarations(source)].map(([name, member]) => [name.toLowerCase(), member] as const);
    const names = new Map<string, number>();
    for (const [name] of declared) names.set(name, (names.get(name) ?? 0) + 1);
    let current = new Map<string, Member>();
    for (const [name, member] of declared) if (names.get(name) === 1) current.set(name, member);
    if (by_component.has(owner)) {
      // Duplicate definitions are partial exports of one component, as
      // OB_AFW/TF.ErrorHandling.component lacks consumeException. Keep
      // a member declared in any of them; drop one they declare
      // differently.
      const previous = by_component.get(owner)!;
      if (!conflicts.has(owner)) conflicts.set(owner, new Set());
      const clashes = conflicts.get(owner)!;
      for (const [name, member] of current) {
        if (previous.has(name) && !same_member(previous.get(name)!, member)) clashes.add(name);
      }
      current = new Map([...previous, ...current]);
      for (const name of clashes) current.delete(name);
    }
    by_component.set(owner, current);
  }
  const members = new Map<string, OwnedMember>();
  for (const [owner, declared] of by_component) {
    for (const [name, member] of declared) members.set(`${owner}.${name}`, [...member, owner]);
  }
  for (const [owner, fields] of domain_fields(catalogue, root, components)) {
    for (const [name, position] of fields) {
      const key = `${owner}.${name}`;
      if (!members.has(key)) members.set(key, ['public', 'constant', String(position), owner]);
    }
  }
  // The export leaves out some tables that R19 sources read through a
  // known component, such as PP.SODEODGUI.PptSodeodjoblist.Read. A call
  // <component>.<table>.<operation> to an undeclared table falls back to
  // these entries: the standard operation signatures, with public access.
  // Members the definitions declare differently stay unresolved; mark them
  // so the compiler's fallbacks do not treat them as undeclared.
  for (const [owner, names] of conflicts) {
    for (const name of names) members.set(`${owner}.!${name}`, ['conflict', 'conflict', [], owner]);
  }
  for (const owner of by_component.keys()) {
    for (const [method, [kind, signature]] of TABLE_METHODS) {
      members.set(`${owner}.*.${method.toLowerCase()}`, ['public', kind, signature, owner]);
    }
  }
  return members;
}

/** A catalog without the definitions the options need. */
export class CatalogError extends Error {}

export const BINDING = pattern(
  `jBC${S}*:${S}*(?<insert>[${WC}.$%]+)${S}*->${S}*(?<variable>[${WC}.$%]+)(?:\\((?<rank>[0-9]*)\\))?`,
);

/** A property accessor's binding: (operation, insert, variable, rank). */
export type Binding = readonly [string, string, string, number];

/** (accessor name, (operation, insert, variable, rank)) for each
 * accessor of a property bound to an insert's variable, as
 * `jBC: I_COMMON ->R.NEW()`. operation is get, set, clear,
 * getDynArrayFrom or setDynArrayTo; rank is 0 for a scalar. */
export function* property_bindings(source: string): Generator<[string, Binding]> {
  source = without_comments(source);
  for (const [, mode, name, binding] of groupsOf(PROPERTY, source)) {
    const bound = search(BINDING, binding!);
    if (!bound) continue;
    const rank_text = bound.groups!.rank;
    const rank = rank_text === undefined ? 0 : rank_text ? Number(rank_text) : 1;
    const operations: string[] = [];
    if (mode !== 'writeonly') operations.push('get', ...(rank ? ['getDynArrayFrom'] : []));
    if (mode !== 'readonly') operations.push('set', 'clear', ...(rank ? ['setDynArrayTo'] : []));
    for (const operation of operations) {
      yield [operation + name, [operation, bound.groups!.insert!, bound.groups!.variable!, rank]];
    }
  }
}

/** Accessor member (lower-cased, as component calls name it) ->
 * (operation, insert, variable, rank), for every catalogued component. */
export function read_component_properties(catalogue: string, root: string): Map<string, Binding> {
  const components = catalogued_components(catalogue, root);
  const accessors = new Map<string, Binding>();
  for (const [component, relative] of components) {
    const source = read_text(nodePath.join(root, relative));
    for (const [name, binding] of property_bindings(source)) {
      const key = `${component}.${name}`.toLowerCase();
      if (!accessors.has(key)) accessors.set(key, binding);
    }
  }
  return accessors;
}

export const TABLE_FILE = pattern(`${BOL}[ \\t]*t24:[ \\t]*([${WC}.$%]+)[ \\t]*${EOL}`);

/** Component table (lower-cased, as component calls name it, such as
 * ac.accountopening.account) -> the T24 file it binds (ACCOUNT). */
export function read_component_tables(catalogue: string, root: string): Map<string, string> {
  const components = catalogued_components(catalogue, root);
  const tables = new Map<string, string>();
  for (const [component, relative] of components) {
    const source = without_comments(read_text(nodePath.join(root, relative)));
    for (const [, table, body] of groupsOf(TABLE, source)) {
      const bound = search(TABLE_FILE, body!);
      if (bound) {
        const key = `${component}.${table}`.toLowerCase();
        if (!tables.has(key)) tables.set(key, bound[1]!);
      }
    }
  }
  return tables;
}

/** A method's body that names its routine; matched where the method's
 * declaration ends (flag y). */
export const METHOD_ROUTINE = new RegExp(`\\{${S}*jBC:[ \\t]*([${WC}.$%]+)[ \\t]*\\r?\\n?${S}*\\}`, 'uy');

/** Component method (component.method, as calls name it) -> the jBC
 * routine that implements it. The catalog's method table leaves out
 * `module method` (4,693 in R19), so this reads the definitions; a
 * method bound to `jBC: variable` has no fixed routine. */
export function read_component_methods(catalogue: string, root: string): Map<string, string> {
  const components = catalogued_components(catalogue, root);
  const methods = new Map<string, string>();
  for (const [component, relative] of components) {
    const source = without_comments(read_text(nodePath.join(root, relative)));
    for (const match of source.matchAll(METHOD)) {
      const match_end = match.index + match[0].length;
      METHOD_ROUTINE.lastIndex = source[match_end - 1] === '{' ? match_end - 1 : match_end;
      const body = METHOD_ROUTINE.exec(source);
      if (body && body[1] !== 'variable') {
        const key = `${component}.${match.groups!.name}`;
        if (!methods.has(key)) methods.set(key, body[1]!);
      }
    }
  }
  return methods;
}
