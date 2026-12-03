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
cp /jf/ops.b .
jbccom ops.b </dev/null >&2
jcompile -o ops ops.c </dev/null >build.log 2>&1 || { cat build.log >&2; exit 2; }
: >none.ops

by_tafc() { LD_PRELOAD=$build/faketime.so "$build/ops" "$@"; }
by_jbcc() { JBCC_FILE_TIME=1800000000 /jf/jbcc-ops "$@"; }

# TAFC writes memory it never set into two scenarios' files when a process
# starts with a record body of less than a frame that goes out of its
# group (J3-JP-FORMAT.md in jbc-internals, "TAFC defects"). So its own
# files differ from run to run, and J3's can come out damaged. For these
# only jbcc's file is checked, by both listings.
unstable=" J3-secondary-0 JP-secondary-0 "
shopt -s nullglob
failed=0
total=0
for type in J4 JR J3 JP; do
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
        checked="tafc jbcc mixed turned"
        [[ $unstable == *" $type-$name "* ]] && checked=jbcc
        for file in $checked; do
            cmp -s tafc "$file" || [[ $checked == jbcc ]] || problems+=" $file:bytes"
        done
        for file in $checked; do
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

# Two runs of one program, by TAFC and by jbcc, each in its own folder:
# they must print the same and leave the same files. TAFC's output and the
# list of its files go to /jf/out, for --record.
compare_runs() {
    local name=$1 label=$2
    shift 2
    cp "/jf/$name.b" . && jbccom "$name.b" </dev/null >&2
    jcompile -o "$name" "$name.c" </dev/null >build.log 2>&1 || { cat build.log >&2; exit 2; }
    mkdir "$name-tafc" "$name-jbcc"
    (cd "$name-tafc" && LD_PRELOAD=$build/faketime.so "$build/$name" "$@" >"../$name.tafc.stdout" 2>/dev/null)
    (cd "$name-jbcc" && JBCC_FILE_TIME=1800000000 "/jf/jbcc-$name" "$@" >"../$name.jbcc.stdout")
    (cd "$name-tafc" && find . -type f | sort | while read -r file; do
        echo "$(sha256sum <"$file" | cut -d' ' -f1) $(stat -c %s "$file") ${file#./}"
    done) >"$name.tafc.files"
    cp "$name.tafc.stdout" "$name.tafc.files" /jf/out/
    total=$((total + 1))
    if cmp -s "$name.tafc.stdout" "$name.jbcc.stdout" && diff -r "$name-tafc" "$name-jbcc" >"$name.diff"; then
        echo "ok   $label ($(wc -l <"$name.tafc.files") files)"
    else
        failed=$((failed + 1))
        echo "FAIL $label"
        diff "$name.tafc.stdout" "$name.jbcc.stdout" | head -20
        head -20 "$name.diff"
        cp -r "$name-tafc" "$name-jbcc" /jf/out/
    fi
}
# CREATE-FILE, CLEAR-FILE and DELETE-FILE, and then the record statements
# on a UD file.
compare_runs create "file commands" /jf/create.commands
compare_runs ud "UD files"
chmod -R a+rwX /jf/out 2>/dev/null
echo "$failed of $total failed"
[[ $failed == 0 ]]
