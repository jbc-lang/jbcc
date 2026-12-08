# Releasing @jbcc/c on npm

The TypeScript jbcc is published to npm as
[`@jbcc/c`](https://www.npmjs.com/package/@jbcc/c), under the `jbcc` npm
org, from the `port/harness` branch. The Python jbcc on PyPI keeps its own
release (RELEASING.md, `v*` tags on `main`).

## Release

1. Set the version in `package.json` on `port/harness`.
2. Run `just ts-gate` (or the gate on hpz) and push.
3. Tag and push: `git tag c-vX.Y.Z && git push origin c-vX.Y.Z`.

The **Publish @jbcc/c** workflow (`.github/workflows/publish-npm.yml`)
checks that the tag matches `package.json`, that the commit is on
`port/harness` and that the package is no longer private, runs `tsc` and
`bun test`, then publishes with npm trusted publishing and provenance. The
repository holds no npm token.

Until phase 8 of TS-REWRITE.md gives the package its build, its `bin` and
its file list, `package.json` stays `"private": true` and the workflow
stops at the check.

## One-time setup

Done on 2026-12-08: the placeholder is `0.0.0-stage`, and the trusted
publisher allows publish and stage publish. Recorded here in case it has to
be redone.

1. The GitHub environment `npm` in jbc-lang/jbcc, limited to `c-v*`
   tags. Add required reviewers to it to gate the npm job.
2. Publish a placeholder by hand, with your one-time password: npm sets
   up a trusted publisher only for a package that exists. From a folder
   holding only a `package.json` (name `@jbcc/c`, version `0.0.1`) and a
   README:

   ```sh
   npm publish --access public
   ```

3. Add the trusted publisher, also with your one-time password:

   ```sh
   npm trust github @jbcc/c --file publish-npm.yml \
     --repository jbc-lang/jbcc --environment npm --allow-publish
   ```

4. Optionally, set the package on npmjs.com to disallow publishing with
   tokens.
