/** Aggregate API observations from the corpus checker and render COVERAGE.md.
 * A port of tools/api_coverage.py.
 *
 * Python's tuple keys, (kind, name) for a catalogue entry and (kind, name,
 * arity, variant) for a form, are Map keys made with key(); the tuple is
 * kept beside its value where it is read back. */

import { createHash } from 'node:crypto';
import path from 'node:path';

import { decodeUtf8, host, PyUnicodeDecodeError, readText, setHost, type Token } from '../src/core.ts';
import { ArgumentParser, CliExit } from '../src/cli.ts';
import { nodeHost } from '../src/node-host.ts';
import { PyPath } from './py_path.ts';
import { at, isdigit, PyOSError, pyInt, sorted, split, strip } from './py_compat.ts';
import { fill, Re, splitlines } from './corpus_py.ts';

setHost(nodeHost);

export const CATALOGUES: ReadonlyMap<string, string> = new Map([
  ['expression', 'functions.md'],
  ['defc', 'header-functions.md'],
]);
export const BACKENDS: ReadonlySet<string> = new Set([
  'DYNTOXML',
  'XMLTOXML',
  'XMLTODYN',
  'ITYPE',
  'INDICES',
  'JBASECOREDUMP',
  'VALIDATE_PRODUCT_LICENSE',
]);

/** A form: (kind, name, arity, variant). */
export type FormKey = readonly [string, string, number, string | null];
/** A catalogue entry: (kind, name). */
export type EntryKey = readonly [string, string];

/** The Map key of a Python tuple key. */
export function key(tuple: readonly unknown[]): string {
  return JSON.stringify(tuple);
}

// These are assertions in the native suite. A fixture reference alone does
// not establish that the call executed or that its result was asserted.
const RUNTIME_EVIDENCE_ITEMS: [FormKey, [string, string]][] = [
  [
    ['expression', 'BITOR', 2, null],
    ['Unsigned 32-bit output checked against TAFC', 'tests/snippets/bitor.b'],
  ],
  [
    ['expression', 'BITAND', 2, null],
    ['Unsigned 32-bit output checked against TAFC', 'tests/snippets/bitand.b'],
  ],
  [
    ['expression', 'BITNOT', 1, null],
    ['Unsigned 32-bit output checked', 'tests/snippets/bitand.b'],
  ],
  [
    ['expression', 'ISALNUM', 1, null],
    ['ASCII letters and digits checked', 'tests/snippets/character-class-predicates.b'],
  ],
  [
    ['expression', 'ISUPPER', 1, null],
    ['ASCII upper-case letters checked', 'tests/snippets/character-class-predicates.b'],
  ],
  [
    ['expression', 'ISLOWER', 1, null],
    ['ASCII lower-case letters checked', 'tests/snippets/character-class-predicates.b'],
  ],
  [
    ['expression', 'ISSPACE', 1, null],
    ['ASCII white space checked', 'tests/snippets/character-class-predicates.b'],
  ],
  [
    ['expression', 'MAKETIMESTAMP', 3, null],
    ['UTC and fixed-offset zone values checked', 'tests/snippets/timestamps.b'],
  ],
  [
    ['expression', 'LOCALDATE', 2, null],
    ['UTC and zone dates checked', 'tests/snippets/timestamps.b'],
  ],
  [
    ['expression', 'LOCALTIME', 2, null],
    ['UTC and zone times checked', 'tests/snippets/timestamps.b'],
  ],
  [
    ['expression', 'TIMEDIFF', 3, null],
    ['Masks 0 and 1 with signs checked', 'tests/snippets/timestamps.b'],
  ],
  [
    ['expression', 'NOTS', 1, null],
    ['Element complements and marks checked', 'tests/snippets/element-functions.b'],
  ],
  [
    ['expression', 'LENS', 1, null],
    ['Element lengths and marks checked', 'tests/snippets/element-functions.b'],
  ],
  [
    ['expression', 'FSUB', 2, null],
    ['Rounding to PRECISION checked', 'tests/snippets/element-functions.b'],
  ],
  [
    ['expression', 'TAN', 1, null],
    ['Degrees and the guide example checked', 'tests/snippets/trigonometry-inverse.b'],
  ],
  [
    ['expression', 'ASIN', 1, null],
    ['Degrees returned (provisional) checked', 'tests/snippets/trigonometry-inverse.b'],
  ],
  [
    ['expression', 'ACOS', 1, null],
    ['Degrees returned (provisional) checked', 'tests/snippets/trigonometry-inverse.b'],
  ],
  [
    ['expression', 'ATAN', 1, null],
    ['Degrees returned (provisional) checked', 'tests/snippets/trigonometry-inverse.b'],
  ],
  [
    ['expression', 'FADD', 2, null],
    ['Guide example at PRECISION 7 checked', 'tests/snippets/float-arithmetic.b'],
  ],
  [
    ['expression', 'FMUL', 2, null],
    ['Guide example checked', 'tests/snippets/float-arithmetic.b'],
  ],
  [
    ['expression', 'FDIV', 2, null],
    ['Guide example checked', 'tests/snippets/float-arithmetic.b'],
  ],
  [
    ['expression', 'FCMP', 2, null],
    ['Ordering (provisional) checked', 'tests/snippets/float-arithmetic.b'],
  ],
  [
    ['expression', 'SADD', 2, null],
    ['Guide examples checked', 'tests/snippets/string-arithmetic.b'],
  ],
  [
    ['expression', 'SSUB', 2, null],
    ['Exact difference checked', 'tests/snippets/string-arithmetic.b'],
  ],
  [
    ['expression', 'SCMP', 2, null],
    ['Ordering (provisional) checked', 'tests/snippets/string-arithmetic.b'],
  ],
  [
    ['expression', 'BITSET', 1, null],
    ['Guide example and whole table checked', 'tests/snippets/bit-table.b'],
  ],
  [
    ['expression', 'BITRESET', 1, null],
    ['Guide example and whole table checked', 'tests/snippets/bit-table.b'],
  ],
  [
    ['expression', 'BITCHANGE', 1, null],
    ['Guide example checked', 'tests/snippets/bit-table.b'],
  ],
  [
    ['expression', 'BITCHECK', 1, null],
    ['Table bits checked', 'tests/snippets/bit-table.b'],
  ],
  [
    ['expression', 'BITLOAD', 0, null],
    ['Hexadecimal table checked', 'tests/snippets/bit-table.b'],
  ],
  [
    ['expression', 'BITLOAD', 1, null],
    ['Guide example load checked', 'tests/snippets/bit-table.b'],
  ],
  [
    ['expression', 'ISCNTRL', 1, null],
    ['Guide example with @FM checked', 'tests/snippets/character-class-extended.b'],
  ],
  [
    ['expression', 'ISGRAPH', 1, null],
    ['ASCII graphic bytes checked', 'tests/snippets/character-class-extended.b'],
  ],
  [
    ['expression', 'ISPRINT', 1, null],
    ['Guide note with @FM checked', 'tests/snippets/character-class-extended.b'],
  ],
  [
    ['expression', 'ISPUNCT', 1, null],
    ['ASCII punctuation checked', 'tests/snippets/character-class-extended.b'],
  ],
  [
    ['expression', 'ISXDIGIT', 1, null],
    ['Hexadecimal digits checked', 'tests/snippets/character-class-extended.b'],
  ],
  [
    ['expression', 'ANDS', 2, null],
    ['Guide example and nulls checked', 'tests/snippets/logical-arrays.b'],
  ],
  [
    ['expression', 'ORS', 2, null],
    ['Guide example and nulls checked', 'tests/snippets/logical-arrays.b'],
  ],
  [
    ['expression', 'MODS', 2, null],
    ['Guide example and nulls checked', 'tests/snippets/logical-arrays.b'],
  ],
  [
    ['expression', 'IFS', 3, null],
    ['Guide TAFC output checked', 'tests/snippets/logical-arrays.b'],
  ],
  [
    ['expression', 'SEQS', 1, null],
    ['Guide example checked', 'tests/snippets/array-character-functions.b'],
  ],
  [
    ['expression', 'CHARS', 1, null],
    ['Guide example checked', 'tests/snippets/array-character-functions.b'],
  ],
  [
    ['expression', 'STRS', 2, null],
    ['Guide example checked', 'tests/snippets/array-character-functions.b'],
  ],
  [
    ['expression', 'LENSDP', 1, null],
    ['Element lengths checked', 'tests/snippets/array-character-functions.b'],
  ],
  [
    ['expression', 'SOUNDEX', 1, null],
    ['Guide code table checked', 'tests/snippets/soundex.b'],
  ],
  [
    ['expression', 'REGEXP', 2, null],
    ['Guide examples checked', 'tests/snippets/regexp.b'],
  ],
  [
    ['expression', 'CHANGETIMESTAMP', 2, null],
    ['Guide examples checked', 'tests/snippets/changetimestamp.b'],
  ],
  [
    ['expression', 'DELENV', 1, null],
    ['Removal and absent names checked', 'tests/test_session.py'],
  ],
  [
    ['expression', 'DIR', 1, null],
    ['File, directory and missing path checked', 'tests/test_session.py'],
  ],
  [
    ['expression', 'GETUSERNAME', 1, null],
    ['Login name checked', 'tests/test_session.py'],
  ],
  [
    ['expression', 'GETUSERGROUP', 1, null],
    ['Primary group number checked', 'tests/test_session.py'],
  ],
  [
    ['defc', 'CachePut', 3, null],
    ['Guide example checked', 'tests/snippets/cache.b'],
  ],
  [
    ['defc', 'CacheGet', 2, null],
    ['Guide example checked', 'tests/snippets/cache.b'],
  ],
  [
    ['defc', 'CacheDelete', 2, null],
    ['Guide example checked', 'tests/snippets/cache.b'],
  ],
  [
    ['defc', 'CacheExists', 2, null],
    ['Guide example checked', 'tests/snippets/cache.b'],
  ],
  [
    ['defc', 'CacheClear', 1, null],
    ['Guide example checked', 'tests/snippets/cache.b'],
  ],
  [
    ['defc', 'CacheClearAll', 0, null],
    ['Guide example checked', 'tests/snippets/cache.b'],
  ],
  [
    ['defc', 'CacheKeyList', 2, null],
    ['Guide example checked', 'tests/snippets/cache.b'],
  ],
  [
    ['defc', 'CacheBucketList', 1, null],
    ['Guide example checked', 'tests/snippets/cache.b'],
  ],
  [
    ['defc', 'CacheStats', 2, null],
    ['Guide example checked', 'tests/snippets/cache.b'],
  ],
  [
    ['defc', 'CacheClearStats', 1, null],
    ['Guide example checked', 'tests/snippets/cache.b'],
  ],
  [
    ['defc', 'CacheSetOption', 3, null],
    ['Guide example checked', 'tests/snippets/cache.b'],
  ],
  [
    ['defc', 'CacheGetOption', 2, null],
    ['Guide example checked', 'tests/snippets/cache.b'],
  ],
  [
    ['expression', 'GETCWD', 1, null],
    ['Working directory after CHDIR checked', 'tests/io/chdir.b'],
  ],
  [
    ['expression', 'CHDIR', 1, null],
    ['Directory change and failure checked', 'tests/io/chdir.b'],
  ],
  [
    ['expression', 'DATE', 0, null],
    ['Local date and epoch checked', 'tests/test_terminal.py'],
  ],
  [
    ['expression', 'TIME', 0, null],
    ['Local clock checked', 'tests/test_terminal.py'],
  ],
  [
    ['expression', 'TIMEDATE', 0, null],
    ['Local midnight rollover checked', 'tests/test_terminal.py'],
  ],
  [
    ['expression', 'GETENV', 1, null],
    ['Environment lookup checked', 'tests/io/getenv.b'],
  ],
  [
    ['expression', 'GETENV', 2, null],
    ['Environment lookup and output parameter checked', 'tests/io/getenv.b'],
  ],
  [
    ['expression', 'PUTENV', 1, null],
    ['Environment updates checked', 'tests/io/putenv.b'],
  ],
  [
    ['expression', 'FILEINFO', 2, null],
    ['Handle status and pathname checked', 'tests/test_io.py'],
  ],
  [
    ['expression', 'INMAT', 0, null],
    ['Latest matrix load count checked', 'tests/io/inmat.b'],
  ],
  [
    ['expression', 'INMAT', 1, null],
    ['Matrix bounds checked', 'tests/io/inmat.b'],
  ],
  [
    ['expression', 'IOCTL', 3, null],
    ['Filename query and output parameter checked', 'tests/test_io.py'],
  ],
  [
    ['expression', 'ENCRYPT', 3, 'method 1'],
    ['ROT13 output checked', 'tests/snippets/rot13.b'],
  ],
  [
    ['expression', 'DECRYPT', 3, 'method 1'],
    ['ROT13 output checked', 'tests/snippets/rot13.b'],
  ],
  [
    ['expression', 'ENCRYPT', 3, 'method 4'],
    ['Missing-backend diagnostic checked', 'tests/test_diagnostics.py'],
  ],
  [
    ['expression', 'DECRYPT', 3, 'method 4'],
    ['Missing-backend diagnostic checked', 'tests/test_diagnostics.py'],
  ],
  [
    ['expression', 'DYNTOXML', 2, null],
    ['Missing-backend diagnostic checked', 'tests/test_corpus.py'],
  ],
  [
    ['expression', 'DYNTOXML', 3, null],
    ['Missing-backend diagnostic checked', 'tests/test_corpus.py'],
  ],
  [
    ['expression', 'XMLTODYN', 2, null],
    ['Missing-backend diagnostic checked', 'tests/test_corpus.py'],
  ],
  [
    ['expression', 'XMLTODYN', 3, null],
    ['Missing-backend diagnostic checked', 'tests/test_corpus.py'],
  ],
  [
    ['expression', 'XMLTOXML', 3, null],
    ['Missing-backend diagnostic checked', 'tests/test_corpus.py'],
  ],
  [
    ['expression', 'INDICES', 1, null],
    ['Missing-backend diagnostic checked', 'tests/test_corpus.py'],
  ],
  [
    ['expression', 'INDICES', 2, null],
    ['Missing-backend diagnostic checked', 'tests/test_corpus.py'],
  ],
  [
    ['expression', 'ITYPE', 1, null],
    ['Missing-backend diagnostic checked', 'tests/test_corpus.py'],
  ],
  [
    ['expression', 'JBASECOREDUMP', 2, null],
    ['Missing-backend diagnostic checked', 'tests/test_corpus.py'],
  ],
  [
    ['expression', 'VALIDATE_PRODUCT_LICENSE', 1, null],
    ['Missing-backend diagnostic checked', 'tests/test_corpus.py'],
  ],
];
export const RUNTIME_EVIDENCE: ReadonlyMap<string, { key: FormKey; value: [string, string] }> = new Map(
  RUNTIME_EVIDENCE_ITEMS.map(([k, value]) => [key(k), { key: k, value }]),
);

/** A catalogue entry, as the report writes it. */
export type Entry = {
  kind: string;
  name: string;
  declaration: string | null;
  guide_call: string | null;
  guide: string | null;
  header_line?: number;
  nominal_arity?: number;
};

export type Catalogue = [entries: Map<string, Entry>, fingerprints: Map<string, string>];

/** Python's ValueError, as read_catalogues raises it. */
export class ValueError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ValueError';
  }
}

// r"\]\((https?://[^)]+)\)"
const GUIDE = new Re('\\]\\((https?://[^)]+)\\)');
// r"FUNC_PARM([0-3])"
const NOMINAL_ARITY = new Re('FUNC_PARM([0-3])');

export function read_catalogues(directory: PyPath): Catalogue {
  const entries = new Map<string, Entry>();
  const fingerprints = new Map<string, string>();
  for (const [kind, filename] of CATALOGUES) {
    const raw = host().readBytes(String(directory.join(filename)));
    fingerprints.set(filename, createHash('sha256').update(raw).digest('hex'));
    let count = 0;
    for (const line of splitlines(decodeUtf8(raw))) {
      if (!line.startsWith('|')) continue;
      const cells = line
        .split('|')
        .slice(1, -1)
        .map((cell) => strip(cell));
      let name: string;
      let declaration: string;
      let guide_call: string | null;
      if (cells.length === 3 && cells[0]!.startsWith('`') && kind === 'expression') {
        name = strip(cells[0]!, '`');
        declaration = strip(cells[1]!, '`');
        guide_call = null;
      } else if (cells.length === 4 && isdigit(cells[0]!) && kind === 'defc') {
        declaration = strip(cells[1]!, '`');
        name = at(split(split(declaration, '(', 1)[0]!), -1);
        guide_call = cells[2] !== '—' ? strip(cells[2]!, '`') : null;
      } else {
        continue;
      }
      const guide = GUIDE.search(at(cells, -1));
      const entry: Entry = {
        kind,
        name,
        declaration,
        guide_call,
        guide: guide ? guide[1]! : null,
      };
      entries.set(key([kind, name]), entry);
      if (kind === 'defc') entry.header_line = pyInt(cells[0]!);
      const nominal_arity = NOMINAL_ARITY.fullmatch(declaration);
      if (nominal_arity) entry.nominal_arity = pyInt(nominal_arity[1]!);
      count += 1;
    }
    if (!count) throw new ValueError(`no ${kind} entries in ${directory.join(filename)}`);
  }
  return [entries, fingerprints];
}

/** A recorded call: (form, path, line, column). */
export type Call = readonly [FormKey, string, number, number];

export function record_calls(calls: Call[]) {
  return function record(token: Token, arity: number, kind: string, form: string | null): void {
    calls.push([[kind, token.word, arity, form], token.path, token.line, token.column]);
  };
}

/** path.relative_to(root) (lexical), or null where Python raises
 * ValueError. */
export function relative_to(p: PyPath, root: PyPath): PyPath | null {
  if (p.root !== root.root || p.parts.length < root.parts.length) return null;
  for (let i = 0; i < root.parts.length; i++) if (p.parts[i] !== root.parts[i]) return null;
  return new PyPath(p.parts.slice(root.parts.length).join('/'));
}

export function source_location(path: string, root: PyPath): string {
  const p = new PyPath(host().resolve(path));
  const relative = relative_to(p, root);
  return relative === null ? String(p) : String(relative);
}

type Example = { unit: string; file: string; line: number; column: number };

/** A form's report entry. */
export type Form = {
  arity: number;
  variant: string | null;
  jbcc_support: string;
  occurrences: number;
  units: number;
  c99_checked_units: number;
  example: Example | null;
  example_c99_checked: Example | null;
  snippet_references: string[];
  runtime_evidence: { result: string; test: string } | null;
};

export class Coverage {
  entries: Map<string, Entry>;
  fingerprints: Map<string, string>;
  /** key(form key) -> [form key, form] */
  forms = new Map<string, [FormKey, Form]>();
  fixture_scan_failures: { file: string; diagnostic: string }[] = [];

  constructor(
    catalogue: Catalogue,
    readonly root: PyPath,
  ) {
    [this.entries, this.fingerprints] = catalogue;
  }

  form(form_key: FormKey): Form {
    const k = key(form_key);
    if (!this.forms.has(k)) {
      let [kind, name, arity, variant] = form_key;
      if (!this.entries.has(key([kind, name]))) {
        this.entries.set(key([kind, name]), { kind, name, declaration: null, guide_call: null, guide: null });
      }
      let support =
        (kind === 'defc' && !name.startsWith('Cache')) || BACKENDS.has(name) ? 'backend required' : 'call translates';
      if (name === 'ENCRYPT' || name === 'DECRYPT') {
        support =
          variant === 'method 1'
            ? 'ROT13 implemented'
            : variant === 'computed method'
              ? 'runtime support depends on method'
              : 'backend required';
      }
      const evidence = RUNTIME_EVIDENCE.get(k)?.value;
      if (arity === 3 && (name === 'ENCRYPT' || name === 'DECRYPT')) {
        if (variant === 'method 1') variant = 'method 1 (ROT13)';
        else if (variant === 'method 4') variant = 'method 4 (Base64)';
      }
      this.forms.set(k, [
        form_key,
        {
          arity,
          variant,
          jbcc_support: support,
          occurrences: 0,
          units: 0,
          c99_checked_units: 0,
          example: null,
          example_c99_checked: null,
          snippet_references: [],
          runtime_evidence: evidence ? { result: evidence[0], test: evidence[1] } : null,
        },
      ]);
    }
    return this.forms.get(k)![1];
  }

  add_unit(unit: string, status: string, calls: readonly Call[]): void {
    const seen = new Set<string>();
    for (const [form_key, p, line, column] of calls) {
      const form = this.form(form_key);
      form.occurrences += 1;
      const c99_example = status === 'translated' && form.example_c99_checked === null;
      if (form.example === null || c99_example) {
        const example = { unit, file: source_location(p, this.root), line, column };
        if (form.example === null) form.example = example;
        if (c99_example) form.example_c99_checked = example;
      }
      if (!seen.has(key(form_key))) {
        form.units += 1;
        form.c99_checked_units += status === 'translated' ? 1 : 0;
        seen.add(key(form_key));
      }
    }
  }

  add_snippet(name: string, calls: readonly Call[]): void {
    const keys = new Map<string, FormKey>();
    for (const [form_key] of calls) keys.set(key(form_key), form_key);
    for (const form_key of sorted(keys.values(), form_order)) {
      if (this.entries.has(key(form_key.slice(0, 2)))) this.form(form_key).snippet_references.push(name);
    }
  }

  report(options: unknown): Map<string, unknown> {
    for (const { key: form_key } of RUNTIME_EVIDENCE.values()) {
      if (this.entries.has(key(form_key.slice(0, 2)))) this.form(form_key);
    }
    const rows = new Map<string, [EntryKey, Entry & { forms: Form[] }]>();
    for (const [k, entry] of this.entries) rows.set(k, [[entry.kind, entry.name], { ...entry, forms: [] }]);
    for (const [form_key, form] of sorted(this.forms.values(), ([form_key]) => form_order(form_key))) {
      rows.get(key(form_key.slice(0, 2)))![1].forms.push(form);
      void form_key;
    }
    return new Map<string, unknown>([
      ['catalogues_sha256', this.fingerprints],
      ['scan', options],
      ['fixture_scan_failures', this.fixture_scan_failures],
      ['apis', sorted(rows.values(), ([entry_key]) => entry_key).map(([, row]) => row)],
    ]);
  }
}

export function form_order(form_key: FormKey): unknown[] {
  return [...form_key.slice(0, 3), form_key[3] || ''];
}

// any: a form as json.loads gives it back
export function form_label(form: any): string {
  const arity = form.arity;
  return form.variant || `${arity} ${arity === 1 ? 'argument' : 'arguments'}`;
}

/** f"{n:,}" */
function thousands(n: number): string {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

// any: the report as json.loads gives it back
export function render_markdown(report: any): string {
  const coverage = report.api_coverage;
  const apis: any[] = coverage.apis; // any: as above

  const observed = (api: any): boolean => api.forms.some((form: any) => form.occurrences); // any: as above

  const lines: string[] = [
    '# API coverage',
    '',
    'This snapshot covers expression calls and the direct `DEFC` declarations',
    "in the documentation repo's catalogues. The full JSON includes guide",
    'links, arities, recognized forms, occurrence and translation-unit',
    'counts, and example source locations. See the [scan command](README.md#api-coverage)',
    'to reproduce it.',
    '',
    `The \`${new PyPath(coverage.scan.corpus).name}\` corpus scan passed strict C99 checking ` +
      `for ${thousands(report.counts.translated ?? 0)} units.`,
    '',
    '| Catalogue | Entries | Recognized in T24 | No recognized call in T24 |',
    '|---|---:|---:|---:|',
  ];
  for (const [kind, title] of [
    ['expression', 'Expression calls'],
    ['defc', '`JBC.h` declarations'],
  ] as const) {
    const entries = apis.filter((api) => api.kind === kind && api.declaration !== null);
    const found = entries.filter(observed).length;
    lines.push(`| ${title} | ${entries.length} | ${found} | ${entries.length - found} |`);
  }
  const cited = apis.filter((api) => api.forms.some((form: any) => form.runtime_evidence)).length; // any: as above
  const fixture_references = apis.filter(
    (api) => api.forms.some((form: any) => form.snippet_references.length), // any: as above
  ).length;
  lines.push(
    '',
    `Reviewed runtime assertions are linked for ${cited} APIs. Repo snippets`,
    `reference ${fixture_references} APIs and are indexed in JSON.`,
    '',
    '## Runtime evidence by form',
    '',
    '| API | Form | Guide | T24 units | jbcc support | Runtime evidence |',
    '|---|---|---|---:|---|---|',
  );
  for (const api of apis) {
    for (const form of api.forms) {
      const evidence = form.runtime_evidence;
      if (!evidence && !(form.occurrences && form.jbcc_support !== 'call translates')) continue;
      const label = form_label(form);
      const result = evidence ? `[${evidence.result}](${evidence.test})` : 'Unreviewed';
      const guide = api.guide ? `[Guide](${api.guide})` : '—';
      lines.push(`| \`${api.name}\` | ${label} | ${guide} | ${form.units} | ${form.jbcc_support} | ${result} |`);
    }
  }

  const gaps: [string, any][] = []; // any: as above
  for (const api of apis) {
    for (const form of api.forms) {
      if (form.units && !form.runtime_evidence && !form.snippet_references.length) gaps.push([api.name, form]);
    }
  }
  if (gaps.length) {
    lines.push(
      '',
      '## Frequent T24 forms without a linked test',
      '',
      `The JSON contains ${gaps.length} observed forms with neither a reviewed runtime`,
      'assertion nor a snippet reference. The table shows up to ten forms,',
      'ordered by the number of translation units.',
      '',
      '| API | Form | T24 units |',
      '|---|---|---:|',
    );
    for (const [name, form] of sorted(gaps, (item) => -item[1].units).slice(0, 10)) {
      lines.push(`| \`${name}\` | ${form_label(form)} | ${form.units} |`);
    }
  }

  lines.push('', '## Catalogue entries by corpus observation');
  for (const [kind, title] of [
    ['expression', 'Expression calls'],
    ['defc', 'JBC.h declarations'],
  ] as const) {
    const entries = apis.filter((api) => api.kind === kind && api.declaration !== null);
    for (const [found, label] of [
      [true, 'recognized in T24'],
      [false, 'with no recognized call in T24'],
    ] as const) {
      const names = entries.filter((api) => observed(api) === found).map((api) => `\`${api.name}\``);
      lines.push('', `### ${title} ${label}`, '', fill(names.join(', ') || 'None.', 88));
    }
  }
  const outside = apis
    .filter((api) => api.declaration === null && observed(api))
    .map((api) => `\`${api.name}\` (${api.kind})`);
  if (outside.length) {
    lines.push('', '### Recognized calls outside the catalogues', '', fill(outside.join(', '), 88));
  }
  lines.push(
    '',
    'Counts reflect calls recognized by jbcc after include and equate expansion.',
    'A call in a shared include can contribute to several units. A zero count',
    'means this scan found no recognized call. Rejected units can contribute',
    'observations up to the first compiler diagnostic. The scan covers',
    'expression calls and declared external C calls. Statically referenced',
    'snippets are recorded in JSON as leads for test review. The runtime table',
    'links to reviewed assertions. Other runtime evidence is unreviewed.',
    '',
  );
  return lines.join('\n');
}

const DESCRIPTION = 'Aggregate API observations from the corpus checker and render COVERAGE.md.';

/** argparse with its default HelpFormatter, for this parser's two
 * actions: the invocations padded to the longest, help beside them. */
class Parser extends ArgumentParser {
  override formatHelp(): string {
    const rows = (actions: readonly { optionStrings: string[]; dest: string; help?: string }[]) => {
      const invocation = (a: (typeof actions)[number]) =>
        a.optionStrings.length ? a.optionStrings.join(', ') : a.dest;
      const width = Math.max(...this.actions.map(invocation).map((s) => s.length));
      return actions.map((a) => `  ${invocation(a).padEnd(width)}  ${a.help ?? ''}`).join('\n');
    };
    return (
      [
        this.formatUsage().trimEnd(),
        this.description,
        `positional arguments:\n${rows(this.groups[0]!.actions)}`,
        `options:\n${rows(this.groups[1]!.actions)}`,
      ].join('\n\n') + '\n'
    );
  }
}

function main(argv: readonly string[]): number {
  const parser = new Parser(path.basename(process.argv[1] ?? 'api_coverage.ts'), DESCRIPTION, '');
  parser.addArgument(null, {
    optionStrings: [],
    dest: 'report',
    nargs: null,
    kind: 'store',
    type: 'path',
    required: true,
    help: 'JSON report from check_corpus.py --api-catalogue',
  });
  let args: Record<string, unknown>;
  try {
    args = parser.parseArgs(argv);
  } catch (error) {
    if (error instanceof CliExit) return error.exitCode;
    throw error;
  }
  host().writeStdout(render_markdown(JSON.parse(readText(String(args.report), 'utf-8'))));
  return 0;
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));

export { PyOSError, PyUnicodeDecodeError };
