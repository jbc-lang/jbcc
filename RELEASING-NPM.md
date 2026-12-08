# Releasing @jbcc/c on npm

The TypeScript jbcc is published to npm as
[`@jbcc/c`](https://www.npmjs.com/package/@jbcc/c), under the `jbcc` npm
org, from the `port/harness` branch. The Python jbcc on PyPI keeps its own
release (RELEASING.md, `v*` tags on `main`).

## The package

The repository's `package.json` is the private development package; its
`version` is the release's. `tools/npm/build.ts` builds the published
package in `build/npm`:

- `lib/jbcc.js`: `bin/jbcc.ts` bundled for Node 20 or later (Bun runs it
  too), the `jbcc` command;
- `lib/jbcc/`: the C runtime the compiler reads (`jbc.c`, `jbc.h`,
  `include/JBC.h`), from `src/jbcc`;
- `README.md` (from `README-NPM.md`), `LICENSE` and
  `THIRD-PARTY-NOTICES.md`, and a generated `package.json`.

`just npm-package` builds it, packs it and runs `tools/npm/smoke.sh`, which
installs the tarball into an empty project and translates, builds and runs
`tests/programs/hello.b` with it.

## Release

1. Set the version in `package.json` on `port/harness`.
2. Run `just ts-gate` (or the gate on hpz) and `just npm-package`, and push.
3. Tag and push: `git tag c-vX.Y.Z && git push origin c-vX.Y.Z`.

The **Publish @jbcc/c** workflow (`.github/workflows/publish-npm.yml`)
checks that the tag matches `package.json` and that the commit is on
`port/harness`, runs `tsc` and `bun test` with Clang as `cc`, builds and
packs the package and runs the smoke test under Node 20. The npm job then
publishes that same tarball with npm trusted publishing and provenance; the
repository holds no npm token.

## One-time setup

Done on 2026-12-08: the placeholder is `0.0.0-stage`, and the trusted
publisher allows publish and stage publish. Recorded here in case it has to
be redone.

1. The GitHub environment `npm` in jbc-lang/jbcc, limited to `c-v*`
   tags. Add required reviewers to it to gate the npm job.
2. Publish a placeholder by hand, with your one-time password: npm sets
   up a trusted publisher only for a package that exists. From a folder
   holding only a `package.json` (name `@jbcc/c`) and a README:

   ```sh
   npm publish --access public
   ```

3. Add the trusted publisher, also with your one-time password:

   ```sh
   npm trust github @jbcc/c --file publish-npm.yml \
     --repository jbc-lang/jbcc --environment npm --allow-publish
   ```

4. On npmjs.com, set the package's publishing access to require 2FA and
   disallow tokens, so only the trusted publisher can publish (done).
5. Deprecate the placeholders:

   ```sh
   npm deprecate '@jbcc/c@<0.19.0' "placeholder; use 0.19.0 or later"
   ```
