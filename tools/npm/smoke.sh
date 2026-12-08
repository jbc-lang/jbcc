#!/bin/bash
# Check a packed @jbcc/c outside the checkout: install the tarball into an
# empty project and, under Node, translate a program, build it and run it.
#   tools/npm/smoke.sh PACKAGE.tgz
set -euo pipefail
tarball=$(realpath "$1")
root=$(cd "$(dirname "$0")/../.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cp "$root/tests/programs/hello.b" "$work/"
cd "$work"
npm init -y >/dev/null
npm install --no-audit --no-fund "$tarball" >/dev/null
printf 'Hello, jBC!\n' > expected.stdout
node node_modules/.bin/jbcc --run hello.b > actual.stdout
diff -u expected.stdout actual.stdout
npx --no-install jbcc hello.b -o hello.c
grep -q 'int main' hello.c
version=$(node -p 'require("./node_modules/@jbcc/c/package.json").version')
test "$(npx --no-install jbcc --version)" = "jbcc $version"
echo "smoke: $(basename "$tarball") translates, builds and runs hello.b under Node $(node --version)"
