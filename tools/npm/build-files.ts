// Build the @jbcc/files npm package in build/npm-files: the jfiles command
// bundled for Node (lib/jfiles.js), the library (lib/index.js) with its type
// declarations (types/), the package.json, jfiles/README-NPM.md as
// README.md and the licence. The version comes from jfiles/package.json,
// which stays private.
//
//   bun tools/npm/build-files.ts [OUT]       (default build/npm-files)

import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dir, '../..');
const JFILES = path.join(ROOT, 'jfiles');
const out = path.resolve(process.argv[2] ?? path.join(ROOT, 'build/npm-files'));
const { version } = JSON.parse(readFileSync(path.join(JFILES, 'package.json'), 'utf8')) as { version: string };

rmSync(out, { recursive: true, force: true });
for (const [entry, name] of [
  ['bin/jfiles.ts', 'jfiles.js'],
  ['src/index.ts', 'index.js'],
]) {
  const built = await Bun.build({
    entrypoints: [path.join(JFILES, entry!)],
    target: 'node',
    format: 'esm',
    outdir: path.join(out, 'lib'),
    naming: name!,
  });
  if (!built.success) {
    for (const message of built.logs) console.error(message);
    process.exit(1);
  }
}
chmodSync(path.join(out, 'lib/jfiles.js'), 0o755);

// Declarations for the library. The sources import each other as `./x.ts`;
// the declarations sit beside each other as `x.d.ts`, so they say `./x.js`.
const types = path.join(out, 'types');
const tsconfig = path.join(out, 'tsconfig.json');
writeFileSync(
  tsconfig,
  JSON.stringify({
    compilerOptions: {
      target: 'ES2022',
      lib: ['ES2023'],
      module: 'ESNext',
      moduleResolution: 'bundler',
      allowImportingTsExtensions: true,
      strict: true,
      skipLibCheck: true,
      types: ['node'],
      typeRoots: [path.join(ROOT, 'node_modules/@types')],
      declaration: true,
      emitDeclarationOnly: true,
      rootDir: path.join(JFILES, 'src'),
      outDir: types,
    },
    files: [path.join(JFILES, 'src/index.ts')],
  }),
);
const tsc = spawnSync('bunx', ['tsc', '-p', tsconfig], { stdio: 'inherit' });
rmSync(tsconfig);
if (tsc.status !== 0) process.exit(1);
for (const name of readdirSync(types)) {
  const file = path.join(types, name);
  writeFileSync(file, readFileSync(file, 'utf8').replace(/(from '\.\/[\w-]+)\.ts'/g, "$1.js'"));
}

copyFileSync(path.join(JFILES, 'README-NPM.md'), path.join(out, 'README.md'));
copyFileSync(path.join(JFILES, 'LICENSE'), path.join(out, 'LICENSE'));

const manifest = {
  name: '@jbcc/files',
  version,
  description: 'Read jBASE hashed files (J3, J4, JP and JR) without jBASE.',
  keywords: ['jbase', 'jbc', 't24', 'tafc', 'hashed-file', 'j4', 'jr'],
  homepage: 'https://github.com/jbc-lang/jbcc',
  bugs: 'https://github.com/jbc-lang/jbcc/issues',
  repository: { type: 'git', url: 'git+https://github.com/jbc-lang/jbcc.git', directory: 'jfiles' },
  license: 'MIT',
  type: 'module',
  bin: { jfiles: 'lib/jfiles.js' },
  exports: { '.': { types: './types/index.d.ts', default: './lib/index.js' } },
  types: './types/index.d.ts',
  files: ['lib', 'types'],
  engines: { node: '>=20' },
};
writeFileSync(path.join(out, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log(`built @jbcc/files ${version} in ${path.relative(ROOT, out) || '.'}`);
