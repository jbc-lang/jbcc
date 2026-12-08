#!/bin/bash
# Check a packed @jbcc/files outside the checkout: install the tarball into
# an empty project and, under Node, read a TAFC fixture with the command and
# with the library, and type-check a use of the library.
#   tools/npm/smoke-files.sh PACKAGE.tgz
set -euo pipefail
tarball=$(realpath "$1")
root=$(cd "$(dirname "$0")/../.." && pwd)
fixture="$root/jfiles/tests/fixtures/jr/threshold"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cd "$work"
npm init -y >/dev/null
npm pkg set type=module >/dev/null
npm install --no-audit --no-fund "$tarball" >/dev/null
cut -d' ' -f1 "$fixture.list" > expected.keys
npx --no-install jfiles keys "$fixture" > actual.keys
diff -u expected.keys actual.keys
npx --no-install jfiles stat "$fixture" | grep -q '^type=JR frame=4096 '
cat > read.mjs <<EOF
import { kind, open } from '@jbcc/files';
const file = open('$fixture');
console.log(kind('$fixture'), file.keys().length);
file.close();
EOF
test "$(node read.mjs)" = "JR $(wc -l < expected.keys | tr -d ' ')"
cat > check.ts <<'EOF'
import { open, type HashedFile } from '@jbcc/files';
const file: HashedFile = open('FILE');
const body: Uint8Array | null = file.read(new Uint8Array([49]));
EOF
printf '%s\n' '{ "compilerOptions": { "strict": true, "noEmit": true, "module": "nodenext", "types": [] }, "files": ["check.ts"] }' > tsconfig.json
"$root/node_modules/.bin/tsc" -p tsconfig.json
echo "smoke: $(basename "$tarball") reads a JR file with the command and the library under Node $(node --version)"
