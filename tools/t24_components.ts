/** Read the component declarations used by the R19 corpus checker.
 * A port of tools/t24_components.py.
 *
 * Python dicts are Maps here and tuples arrays. Each pattern keeps its
 * Python source in a comment; the translations use the Unicode classes of
 * tools/corpus_py.ts (Python's \s, \w, re.MULTILINE's ^ and $, and \b as
 * a lookaround on \w). Sources are read as Path.read_text(encoding="utf-8",
 * errors="surrogateescape") reads them, universal newlines included. */

import { Database } from 'bun:sqlite';
import * as nodePath from 'node:path';

import { host, setHost } from '../src/core.ts';
import { nodeHost } from '../src/node-host.ts';
import { casefold, lstrip, pyEquals, pyInt, rsplit, strip } from './py_compat.ts';
import { BOL, Counter, EOL, NS, Re, S, W, readTextSurrogateescape } from './corpus_py.ts';

setHost(nodeHost);

/** A component member: (access, kind, signature or constant value). */
// any: the third element is a tuple of booleans, a constant's text, or None
export type Member = readonly [string, string, any];
/** A member with its owner, as component_members holds it. */
export type OwnedMember = readonly [string, string, any, string]; // any: as Member

/** Path.read_text(encoding="utf-8", errors="surrogateescape") */
function read_text(path: string): string {
  return readTextSurrogateescape(host().readBytes(path));
}

/** sqlite3.connect(catalogue.resolve().as_uri() + "?mode=ro", uri=True) */
function connect(catalogue: string): Database {
  return new Database(host().resolve(catalogue), { readonly: true });
}

/** re.sub(r"/\*.*?\*\/", "", source, flags=re.S) */
function without_comments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '');
}

// MEMBER = r"^[ \t]*(public|module|private)[ \t]+"
export const MEMBER = `${BOL}[ \\t]*(public|module|private)[ \\t]+`;
// NAME = r"[A-Za-z][A-Za-z0-9_]*"
export const NAME = '[A-Za-z][A-Za-z0-9_]*';
// R19 writes the result type after the parameters or before them
// (setException : string (...)), may add "implements <interface>", and
// declares service methods as "external" and Java-facing API members as
// "published" (EB.EnquiryHook), both public.
// rf"^[ \t]*(?P<access>public|module|private|external|published)[ \t]+method[ \t]+(?P<name>{NAME})"
// r"(?:[ \t]+implements[ \t]+[\w.]+)?"
// r"\s*(?::\s*(?P<before>\w+)\s*)?\((?P<parameters>(?:[^(){}]|\(\))*)\)"
// r"\s*(?::\s*(?P<after>\w+))?(?:\s*\{|[ \t]*$)", re.M
export const METHOD = new Re(
  `${BOL}[ \\t]*(?<access>public|module|private|external|published)[ \\t]+method[ \\t]+(?<name>${NAME})` +
    `(?:[ \\t]+implements[ \\t]+[${W.slice(1, -1)}.]+)?` +
    `${S}*(?::${S}*(?<before>${W}+)${S}*)?\\((?<parameters>(?:[^(){}]|\\(\\))*)\\)` +
    `${S}*(?::${S}*(?<after>${W}+))?(?:${S}*\\{|[ \\t]*${EOL})`,
  'u',
);
// Hook components declare interfaces: no body, and a result type such as
// list<string> or records.PAYMENTORDER:PaymentOrderRecord before the
// parameters. Every R19 call passes the implementing method's name first,
// then the declared parameters (all 32 calls of the 42 declarations).
// rf"^[ \t]*(?P<access>public|module|private|external|published)[ \t]+interface[ \t]+(?P<name>{NAME})"
// r"\s*(?::\s*(?P<result>[^(){}\n]+?)\s*)?\((?P<parameters>(?:[^(){}]|\(\))*)\)", re.M
export const INTERFACE = new Re(
  `${BOL}[ \\t]*(?<access>public|module|private|external|published)[ \\t]+interface[ \\t]+(?<name>${NAME})` +
    `${S}*(?::${S}*(?<result>[^(){}\\n]+?)${S}*)?\\((?<parameters>(?:[^(){}]|\\(\\))*)\\)`,
  'u',
);
// A parameter has an optional direction, a name and a type, which may be a
// domain class (CustomerDomain:Parent) with a multiplicity ([0..1]) or a
// list (list<string>, list<ST.StatementHook:ProductDetail>). A
// matrix parameter is marked with () after the name or the type.
// r"(?:(?:INOUT|IN|OUT)\s+)?[A-Za-z][A-Za-z0-9._$%]*(\(\))?"
// r"\s+(?:list<[\w.:]+>|[A-Za-z][\w.]*(?::[\w.]+)?)(\(\))?\s*(?:\[[^\]]*\])?"
const WC = W.slice(1, -1); // the inside of Python's \w class
export const PARAMETER = new Re(
  `(?:(?:INOUT|IN|OUT)${S}+)?[A-Za-z][A-Za-z0-9._$%]*(\\(\\))?` +
    `${S}+(?:list<[${WC}.:]+>|[A-Za-z][${WC}.]*(?::[${WC}.]+)?)(\\(\\))?${S}*(?:\\[[^\\]]*\\])?`,
  'u',
);
// MEMBER + rf"property[ \t]+(readonly|readwrite|writeonly)[ \t]+({NAME})"
// r"(?:\s*:\s*string\s*\{([^{}]*)\}|[ \t]*$)", re.M
export const PROPERTY = new Re(
  MEMBER +
    `property[ \\t]+(readonly|readwrite|writeonly)[ \\t]+(${NAME})` +
    `(?:${S}*:${S}*string${S}*\\{([^{}]*)\\}|[ \\t]*${EOL})`,
  'u',
);
// A matrix-backed property binds a COMMON matrix: ->R.NEW() or, with its
// rank, ->MAT.LEG(2). In all 116 numbered R19 bindings the number is the
// rank of the matrix in its insert, and every call passes that many indices.
// r"\bjBC:[^\n]*->\s*[\w.$%]+\((?P<rank>[0-9]*)\)[ \t]*$", re.M
export const MATRIX_PROPERTY = new Re(
  `(?<!${W})jBC:[^\\n]*->${S}*[${WC}.$%]+\\((?<rank>[0-9]*)\\)[ \\t]*${EOL}`,
  'u',
);
// A constant may name a domain class field (FileDataObject.messageFormat)
// and may leave out the EQU it binds (PaymentResponse.returnCode = 1).
// MEMBER + rf"constant[ \t]+({NAME}(?:\.{NAME})*)[ \t]*(?:\([^()\r\n]+\)[ \t]*)?=[ \t]*(.*)$", re.M
export const CONSTANT = new Re(
  MEMBER + `constant[ \\t]+(${NAME}(?:\\.${NAME})*)[ \\t]*(?:\\([^()\\r\\n]+\\)[ \\t]*)?=[ \\t]*([^\\n]*)${EOL}`,
  'u',
);
// A constant's value is a number, a quoted string or bare text such as
// ALL.IDS, SWIFT or </tag>, which the bound EQU gives as a string
// (EB.DataAccess DasAllIds = ALL.IDS, I_DAS.COMMON EQU DAS$ALL.IDS TO
// 'ALL.IDS'). A value with parentheses, as R.NEW(5), is an expression.
// r"""[+-]?[0-9]+(?:\.[0-9]+)?|"[^"]*"|'[^']*'|[^\s()'"]+"""
export const LITERAL = new Re(`[+-]?[0-9]+(?:\\.[0-9]+)?|"[^"]*"|'[^']*'|${NS.slice(0, -1)}()'"]+`, 'u');
// MEMBER + rf"table[ \t]+({NAME})\s*\{{((?:[^{{}}]|\{{[^{{}}]*\}})*)\}}", re.M
export const TABLE = new Re(MEMBER + `table[ \\t]+(${NAME})${S}*\\{((?:[^{}]|\\{[^{}]*\\})*)\\}`, 'u');
// r"^[ \t]*t24:[ \t]*[\w.$%]+[ \t]*$", re.M
export const TABLE_BINDING = new Re(`${BOL}[ \\t]*t24:[ \\t]*[${WC}.$%]+[ \\t]*${EOL}`, 'u');
// r"^[ \t]*fields\s*:\s*\{([^{}]*)\}", re.M
export const TABLE_FIELDS = new Re(`${BOL}[ \\t]*fields${S}*:${S}*\\{([^{}]*)\\}`, 'u');
// rf"^[ \t]*({NAME})[ \t]*\([^()\r\n]+\)[ \t]*=[ \t]*([0-9]+)[ \t]*$", re.M
export const TABLE_FIELD = new Re(
  `${BOL}[ \\t]*(${NAME})[ \\t]*\\([^()\\r\\n]+\\)[ \\t]*=[ \\t]*([0-9]+)[ \\t]*${EOL}`,
  'u',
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
    .map((p) => strip(p))
    .filter((p) => p);
}

export function* declarations(source: string): Generator<[string, Member]> {
  source = without_comments(source);
  for (const method of METHOD.finditer(source)) {
    // Parameters are separated by commas or, in some definitions, newlines.
    const parts = parameter_parts(method.groups!.parameters!);
    const matches = parts.map((part) => PARAMETER.fullmatch(part));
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
  for (const iface of INTERFACE.finditer(source)) {
    const parts = parameter_parts(iface.groups!.parameters!);
    const matches = parts.map((part) => PARAMETER.fullmatch(part));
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
  for (const [access, mode, name, binding] of PROPERTY.findall(source) as string[][]) {
    const matrix = MATRIX_PROPERTY.search(binding!);
    const index: boolean[] = matrix ? Array(matrix.groups!.rank ? pyInt(matrix.groups!.rank) : 1).fill(false) : [];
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
  for (let [access, name, value] of CONSTANT.findall(source) as string[][]) {
    value = strip(value!);
    if (LITERAL.fullmatch(value)) {
      yield [name!, [access!, 'constant', `"'`.includes(value[0]!) ? value.slice(1, -1) : value]];
    }
  }
  for (const [access, table, body] of TABLE.findall(source) as string[][]) {
    if (!TABLE_BINDING.search(body!)) continue;
    for (const [method, [kind, signature]] of TABLE_METHODS) {
      yield [`${table}.${method}`, [access!, kind, signature]];
    }
    // The component-level read table<Name>(id, error), as in
    // AC.AccountOpening.tableAccount: 1,622 R19 calls, all with two arguments.
    yield [`table${table}`, [access!, 'function', [false, false]]];
    const fields = TABLE_FIELDS.search(body!);
    if (fields) {
      for (const [name, number] of TABLE_FIELD.findall(fields[1]!) as string[][]) {
        // R19 source references field numbers across private table boundaries.
        yield [`${table}.${name}`, ['public', 'constant', lstrip(number!, '0') || '0']];
      }
    }
  }
}

// r"^\s*Domain[ \t]+(\w+)", re.M
export const DOMAIN_NAME = new Re(`${BOL}${S}*Domain[ \\t]+(${W}+)`, 'u');
// r"^[ \t]*(\w+)[ \t]*\r?\n?[ \t]*\{([^{}]*)\}", re.M
export const DOMAIN_CLASS = new Re(`${BOL}[ \\t]*(${W}+)[ \\t]*\\r?\\n?[ \\t]*\\{([^{}]*)\\}`, 'u');
// r"^[ \t]*(\w+)[ \t]*(?::|->)", re.M
export const DOMAIN_FIELD = new Re(`${BOL}[ \\t]*(${W}+)[ \\t]*(?::|->)`, 'u');
// r"\b(\w+):\w+"
export const DOMAIN_REFERENCE = new Re(`(?<!${W})(${W}+):${W}+`, 'u');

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
    const name = DOMAIN_NAME.search(source);
    const start = source.indexOf('Classes');
    if (!name || start < 0) continue;
    if (!domains.has(name[1]!)) domains.set(name[1]!, new Map([['', rsplit(relative, '/', 1)[0]!]]));
    const classes = domains.get(name[1]!)!;
    for (const [cls, body] of DOMAIN_CLASS.findall(source.slice(start + 'Classes'.length)) as string[][]) {
      if (!classes.has(cls!)) classes.set(cls!, DOMAIN_FIELD.findall(body!) as string[]);
    }
  }
  return domains;
}

/** Component (casefolded) -> {class.field: position}. R19 code names a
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
      ...(by_folder.get(rsplit(relative, '/', 1)[0]!) ?? []),
      ...(DOMAIN_REFERENCE.findall(source) as string[]).filter((name) => domains.has(name)),
    ];
    const key = casefold(component);
    if (!fields.has(key)) fields.set(key, new Map());
    const owned = fields.get(key)!;
    for (const name of names) {
      for (const [cls, members] of domains.get(name)!) {
        if (!cls) continue;
        (members as string[]).forEach((field, i) => {
          const member = casefold(`${cls}.${field}`);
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
    throw new ValueError(`no component definitions for extract '${nodePath.basename(root)}' in ${catalogue}`);
  }
  const by_component = new Map<string, Map<string, Member>>();
  const conflicts = new Map<string, Set<string>>();
  for (const [component, relative] of components) {
    const owner = casefold(component);
    const source = read_text(nodePath.join(root, relative));
    const declared = [...declarations(source)].map(([name, member]) => [casefold(name), member] as const);
    const names = new Counter();
    names.update(declared.map(([name]) => name));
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
        if (previous.has(name) && !pyEquals(previous.get(name), member)) clashes.add(name);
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
      members.set(`${owner}.*.${casefold(method)}`, ['public', kind, signature, owner]);
    }
  }
  return members;
}

/** Python's ValueError, as read_component_members raises it. */
export class ValueError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ValueError';
  }
}

// r"jBC\s*:\s*(?P<insert>[\w.$%]+)\s*->\s*(?P<variable>[\w.$%]+)"
// r"(?:\((?P<rank>[0-9]*)\))?"
export const BINDING = new Re(
  `jBC${S}*:${S}*(?<insert>[${WC}.$%]+)${S}*->${S}*(?<variable>[${WC}.$%]+)` + `(?:\\((?<rank>[0-9]*)\\))?`,
  'u',
);

/** A property accessor's binding: (operation, insert, variable, rank). */
export type Binding = readonly [string, string, string, number];

/** (accessor name, (operation, insert, variable, rank)) for each
 * accessor of a property bound to an insert's variable, as
 * `jBC: I_COMMON ->R.NEW()`. operation is get, set, clear,
 * getDynArrayFrom or setDynArrayTo; rank is 0 for a scalar. */
export function* property_bindings(source: string): Generator<[string, Binding]> {
  source = without_comments(source);
  for (const [, mode, name, binding] of PROPERTY.findall(source) as string[][]) {
    const bound = BINDING.search(binding || '');
    if (!bound) continue;
    const rank_text = bound.groups!.rank;
    const rank = rank_text === undefined ? 0 : rank_text ? pyInt(rank_text) : 1;
    const operations: string[] = [];
    if (mode !== 'writeonly') operations.push('get', ...(rank ? ['getDynArrayFrom'] : []));
    if (mode !== 'readonly') operations.push('set', 'clear', ...(rank ? ['setDynArrayTo'] : []));
    for (const operation of operations) {
      yield [operation + name, [operation, bound.groups!.insert!, bound.groups!.variable!, rank]];
    }
  }
}

/** Accessor member (casefolded, as component calls name it) ->
 * (operation, insert, variable, rank), for every catalogued component. */
export function read_component_properties(catalogue: string, root: string): Map<string, Binding> {
  const components = catalogued_components(catalogue, root);
  const accessors = new Map<string, Binding>();
  for (const [component, relative] of components) {
    const source = read_text(nodePath.join(root, relative));
    for (const [name, binding] of property_bindings(source)) {
      const key = casefold(`${component}.${name}`);
      if (!accessors.has(key)) accessors.set(key, binding);
    }
  }
  return accessors;
}

// r"^[ \t]*t24:[ \t]*([\w.$%]+)[ \t]*$", re.M
export const TABLE_FILE = new Re(`${BOL}[ \\t]*t24:[ \\t]*([${WC}.$%]+)[ \\t]*${EOL}`, 'u');

/** Component table (casefolded, as component calls name it, such as
 * ac.accountopening.account) -> the T24 file it binds (ACCOUNT). */
export function read_component_tables(catalogue: string, root: string): Map<string, string> {
  const components = catalogued_components(catalogue, root);
  const tables = new Map<string, string>();
  for (const [component, relative] of components) {
    const source = without_comments(read_text(nodePath.join(root, relative)));
    for (const [, table, body] of TABLE.findall(source) as string[][]) {
      const bound = TABLE_FILE.search(body!);
      if (bound) {
        const key = casefold(`${component}.${table}`);
        if (!tables.has(key)) tables.set(key, bound[1]!);
      }
    }
  }
  return tables;
}

// r"\{\s*jBC:[ \t]*([\w.$%]+)[ \t]*\r?\n?\s*\}"
export const METHOD_ROUTINE = new Re(`\\{${S}*jBC:[ \\t]*([${WC}.$%]+)[ \\t]*\\r?\\n?${S}*\\}`, 'u');

/** Component method (component.method, as calls name it) -> the jBC
 * routine that implements it. The catalog's method table leaves out
 * `module method` (4,693 in R19), so this reads the definitions; a
 * method bound to `jBC: variable` has no fixed routine. */
export function read_component_methods(catalogue: string, root: string): Map<string, string> {
  const components = catalogued_components(catalogue, root);
  const methods = new Map<string, string>();
  for (const [component, relative] of components) {
    const source = without_comments(read_text(nodePath.join(root, relative)));
    for (const match of METHOD.finditer(source)) {
      const match_end = match.index + match[0].length;
      const body = METHOD_ROUTINE.match(source, source[match_end - 1] === '{' ? match_end - 1 : match_end);
      if (body && body[1] !== 'variable') {
        const key = `${component}.${match.groups!.name}`;
        if (!methods.has(key)) methods.set(key, body[1]!);
      }
    }
  }
  return methods;
}

export { NS };
