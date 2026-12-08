# Releasing on npm

Two packages go to npm under the `jbcc` npm org, from the `port/harness`
branch, each with its own tag and workflow:

| Package | Tag | Workflow | Version in |
| --- | --- | --- | --- |
| [`@jbcc/c`](https://www.npmjs.com/package/@jbcc/c), the compiler | `c-vX.Y.Z` | `publish-npm.yml` | `package.json` |
| [`@jbcc/files`](https://www.npmjs.com/package/@jbcc/files), jfiles | `files-vX.Y.Z` | `publish-npm-files.yml` | `jfiles/package.json` |

The Python jbcc and jfiles on PyPI keep their own releases (RELEASING.md,
`v*` and `jfiles-v*` tags on `main`).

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

## @jbcc/files

`jfiles/package.json` is private and holds the version; it continues the
Python jfiles line (0.2.0 on PyPI, so 0.3.0 first). `tools/npm/build-files.ts`
builds the package in `build/npm-files`:

- `lib/jfiles.js`: `jfiles/bin/jfiles.ts` bundled for Node 20 or later, the
  `jfiles` command;
- `lib/index.js` and `types/`: the library (`open`, `kind`, the four
  models) and its declarations;
- `README.md` (from `jfiles/README-NPM.md`), `LICENSE` and a generated
  `package.json`.

`just npm-files-package` builds it, packs it and runs
`tools/npm/smoke-files.sh`, which installs the tarball into an empty project,
reads a TAFC fixture with the command and the library under Node and
type-checks a use of the library.

Release: set the version in `jfiles/package.json`, run `just ts-gate` and
`just npm-files-package`, push, then
`git tag files-vX.Y.Z && git push origin files-vX.Y.Z`. The workflow is
the same as `@jbcc/c`'s, with this package's build and smoke test.

One-time setup, as for `@jbcc/c` above (steps 1, 2, 3 and 5 done on
2026-12-08; 0.3.0 was the first release):

1. Allow `files-v*` tags in the GitHub environment `npm`, beside `c-v*`.
2. Publish a placeholder `@jbcc/files` by hand (a folder holding only a
   `package.json` with version `0.0.0-stage` and a README):
   `npm publish --access public`.
3. `npm trust github @jbcc/files --file publish-npm-files.yml --repository jbc-lang/jbcc --environment npm --allow-publish`.
4. On npmjs.com, require 2FA and disallow tokens for `@jbcc/files`.
5. After the first release, deprecate the placeholder:
   `npm deprecate '@jbcc/files@<0.3.0' "placeholder; use 0.3.0 or later"`
   (done).
