#!/bin/bash
# Runs inside the tafc-106034 container (tools/tafc_files/crosscheck.py).
# For every scenario in /jf/in/TYPE it makes four files with TAFC's
# CREATE-FILE and applies the scenario's chunks of operations to them:
#   tafc   every chunk by TAFC
#   jbcc   every chunk by jbcc
#   mixed  TAFC and jbcc in turn, TAFC first
#   turned TAFC and jbcc in turn, jbcc first
# Every chunk is a new process. The four files must be the same bytes, and
# TAFC and jbcc must both list each of them as the scenario's listing.
set -uo pipefail
build=$(mktemp -d)
cd "$build" || exit 2
/usr/bin/cc -shared -fPIC -o faketime.so /jf/faketime.c || exit 2
cp /jf/ops.b /jf/create.b .
jbccom ops.b </dev/null >&2
jcompile -o ops ops.c </dev/null >build.log 2>&1 || { cat build.log >&2; exit 2; }
: >none.ops

by_tafc() { LD_PRELOAD=$build/faketime.so "$build/ops" "$@"; }
by_jbcc() { JBCC_FILE_TIME=1800000000 /jf/jbcc-ops "$@"; }

failed=0
total=0
for type in J4 JR; do
    hash_byte=31
    [[ $type == J4 ]] && hash_byte=35
    for scenario in /jf/in/"$type"/*.ops; do
        name=$(basename "$scenario" .ops)
        work=$build/$type-$name
        mkdir "$work" && cd "$work" || exit 2
        read -r _ params hash <"$scenario"
        # The parameters are CREATE-FILE words joined by `;`, or `-` for none.
        [[ $params == - ]] && params=
        # shellcheck disable=SC2086
        LD_PRELOAD=$build/faketime.so CREATE-FILE DATA tafc ${params//;/ } TYPE="$type" >/dev/null
        if [[ $hash != - ]]; then
            printf "\\x$(printf %02x "$hash")" | dd of=tafc bs=1 seek="$hash_byte" conv=notrunc status=none
        fi
        cp tafc jbcc
        cp tafc mixed
        cp tafc turned
        turn=0
        for chunk in "/jf/in/$type/$name.chunks"/*.ops; do
            by_tafc tafc "$chunk" >/dev/null
            by_jbcc jbcc "$chunk" >/dev/null
            if ((turn % 2 == 0)); then
                by_tafc mixed "$chunk" >/dev/null
                by_jbcc turned "$chunk" >/dev/null
            else
                by_jbcc mixed "$chunk" >/dev/null
                by_tafc turned "$chunk" >/dev/null
            fi
            turn=$((turn + 1))
        done
        problems=
        for file in jbcc mixed turned; do
            cmp -s tafc "$file" || problems+=" $file:bytes"
        done
        for file in tafc jbcc mixed turned; do
            by_tafc "$file" "$build/none.ops" | cmp -s - "/jf/in/$type/$name.list" || problems+=" $file:tafc-listing"
            by_jbcc "$file" "$build/none.ops" | cmp -s - "/jf/in/$type/$name.list" || problems+=" $file:jbcc-listing"
        done
        total=$((total + 1))
        if [[ -n $problems ]]; then
            failed=$((failed + 1))
            echo "FAIL $type $name:$problems"
            mkdir -p "/jf/out/$type-$name" && cp tafc jbcc mixed turned "/jf/out/$type-$name/"
        else
            echo "ok   $type $name ($turn chunks)"
        fi
        cd "$build" || exit 2
    done
done

# CREATE-FILE: TAFC and jbcc run the same commands in two folders, which
# must then hold the same files, after the same output.
jbccom create.b </dev/null >&2
jcompile -o create create.c </dev/null >build.log 2>&1 || { cat build.log >&2; exit 2; }
mkdir created-tafc created-jbcc
(cd created-tafc && LD_PRELOAD=$build/faketime.so "$build/create" /jf/create.commands >../create.tafc.stdout 2>/dev/null)
(cd created-jbcc && JBCC_FILE_TIME=1800000000 /jf/jbcc-create /jf/create.commands >../create.jbcc.stdout)
(cd created-tafc && find . -type f | sort | while read -r file; do
    echo "$(sha256sum <"$file" | cut -d' ' -f1) $(stat -c %s "$file") ${file#./}"
done) >create.tafc.files
cp create.tafc.stdout create.tafc.files /jf/out/
total=$((total + 1))
if cmp -s create.tafc.stdout create.jbcc.stdout && diff -r created-tafc created-jbcc >create.diff; then
    echo "ok   CREATE-FILE ($(wc -l <create.tafc.files) files)"
else
    failed=$((failed + 1))
    echo "FAIL CREATE-FILE"
    diff create.tafc.stdout create.jbcc.stdout | head -20
    head -20 create.diff
    cp -r created-tafc created-jbcc /jf/out/
fi
chmod -R a+rwX /jf/out 2>/dev/null
echo "$failed of $total failed"
[[ $failed == 0 ]]
