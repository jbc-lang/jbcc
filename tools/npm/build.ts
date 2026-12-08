// Build the @jbcc/c npm package in build/npm: the jbcc command bundled for
// Node (lib/jbcc.js), the C runtime it reads beside it (lib/jbcc/), the
// package.json, README-NPM.md as README.md, the licence and the notices.
// The repository's own package.json stays private; the version comes from
// it.
//
//   bun tools/npm/build.ts [OUT]       (default build/npm)

import { chmodSync, copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dir, '../..');
const out = path.resolve(process.argv[2] ?? path.join(ROOT, 'build/npm'));
const { version } = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as { version: string };

rmSync(out, { recursive: true, force: true });
const built = await Bun.build({
  entrypoints: [path.join(ROOT, 'bin/jbcc.ts')],
  target: 'node',
  format: 'esm',
  outdir: path.join(out, 'lib'),
  naming: 'jbcc.js',
});
if (!built.success) {
  for (const message of built.logs) console.error(message);
  process.exit(1);
}
chmodSync(path.join(out, 'lib/jbcc.js'), 0o755);

// src/node-host.ts finds the runtime at ./jbcc beside the running module.
const runtime = path.join(out, 'lib/jbcc');
mkdirSync(path.join(runtime, 'include'), { recursive: true });
for (const file of ['jbc.c', 'jbc.h', 'include/JBC.h']) {
  copyFileSync(path.join(ROOT, 'src/jbcc', file), path.join(runtime, file));
}

copyFileSync(path.join(ROOT, 'README-NPM.md'), path.join(out, 'README.md'));
copyFileSync(path.join(ROOT, 'LICENSE'), path.join(out, 'LICENSE'));
copyFileSync(path.join(ROOT, 'THIRD-PARTY-NOTICES.md'), path.join(out, 'THIRD-PARTY-NOTICES.md'));

const manifest = {
  name: '@jbcc/c',
  version,
  description: 'jbcc, an experimental compiler from jBC (jBASE BASIC, TAFC, T24) to standalone C99.',
  keywords: ['jbc', 'jbase', 'basic', 't24', 'tafc', 'compiler', 'c99'],
  homepage: 'https://github.com/jbc-lang/jbcc',
  bugs: 'https://github.com/jbc-lang/jbcc/issues',
  repository: { type: 'git', url: 'git+https://github.com/jbc-lang/jbcc.git' },
  license: 'MIT',
  type: 'module',
  bin: { jbcc: 'lib/jbcc.js' },
  files: ['lib', 'THIRD-PARTY-NOTICES.md'],
  engines: { node: '>=20' },
};
writeFileSync(path.join(out, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log(`built @jbcc/c ${version} in ${path.relative(ROOT, out) || '.'}`);
