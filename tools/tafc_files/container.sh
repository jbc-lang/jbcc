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

# The programs of the checks below, as TAFC builds them.
for name in hold locked wait busy failures status deleted; do
    cp "/jf/$name.b" . && jbccom "$name.b" </dev/null >&2
    jcompile -o "$name" "$name.c" </dev/null >build.log 2>&1 || { cat build.log >&2; exit 2; }
done
# run tafc|jbcc program arguments
run() {
    local by=$1 name=$2
    shift 2
    if [[ $by == tafc ]]; then "$build/$name" "$@" 2>/dev/null; else "/jf/jbcc-$name" "$@"; fi
}
report() {
    total=$((total + 1))
    if [[ -z $2 ]]; then echo "ok   $1"; else failed=$((failed + 1)); echo "FAIL $1:$2"; fi
}
sizes() { case $1 in J4) echo 3 ;; J3) echo 3,4 ;; JP) echo 3 ;; esac; }

# Locks between a TAFC process and a jbcc process, each way round, and
# between two processes of one runtime. One process holds a record of a
# file (U: READU, L: READL) or the file (F: FILELOCK) for some seconds.
# The other gets LOCKED arms and RECORDLOCKED values (locked.b), which must
# be tests/hashed/locked.*.stdout, and a statement without LOCKED must
# wait for the holder (wait.b). The types run side by side.
locks_of() {
    local type=$1 problems holder other mode pair started took
    mkdir "$build/locks-$type" && cd "$build/locks-$type" || exit 2
    for holder in tafc jbcc; do
        for other in tafc jbcc; do
            problems=
            for mode in U L F; do
                rm -f F && CREATE-FILE DATA F $(sizes "$type") TYPE="$type" >/dev/null
                (sleep 2; echo) | run "$holder" hold "$mode" F >held 2>&1 &
                sleep 0.7
                run "$other" locked F >seen 2>&1
                wait
                cmp -s seen "/jf/locked.$mode.stdout" || problems+=" $mode:locked"
                case $mode in U) expected="holding 2 0" ;; L) expected="holding 1 0" ;; F) expected="holding 3 3" ;; esac
                [[ $(tr -d '?\r' <held | head -1) == "$expected" && $(tail -1 held) == "released 0" ]] || problems+=" $mode:holder"
                [[ -n $problems ]] && cp seen "/jf/out/locked-$type-$holder-$other-$mode" && cp held "/jf/out/held-$type-$holder-$other-$mode"
            done
            # holder's lock, then the waiter's statement
            for pair in UU LU FU UF FF FW; do
                rm -f F && CREATE-FILE DATA F $(sizes "$type") TYPE="$type" >/dev/null
                run "$holder" wait W F >/dev/null 2>&1
                (sleep 2; echo) | run "$holder" hold "${pair:0:1}" F >/dev/null 2>&1 &
                sleep 0.7
                started=$(date +%s%N)
                run "$other" wait "${pair:1:1}" F >seen 2>&1
                took=$(( ($(date +%s%N) - started) / 1000000 ))
                wait
                case ${pair:1:1} in U) expected="done 2" ;; F) expected="done 3" ;; W) expected="done 0" ;; esac
                [[ $(tail -1 seen) == "$expected" && $took -ge 900 ]] || problems+=" $pair:waited-${took}ms"
            done
            echo "$type $holder holds, $other meets it:$problems"
        done
    done >"$build/locks-$type.log" 2>&1
}
for type in J4 JR J3 JP; do locks_of "$type" & done
wait
cd "$build" || exit 2
for type in J4 JR J3 JP; do
    while IFS=: read -r label problems; do report "locks $label" "$problems"; done <"$build/locks-$type.log"
done

# Two TAFC processes and two jbcc processes write, delete, read and select
# one file at the same time, each with its own keys (busy.b). Both runtimes
# must then find every record as it has to be.
for type in J4 JR J3 JP; do
    for size in small default; do
        mkdir "$build/busy-$type-$size" && cd "$build/busy-$type-$size" || exit 2
        params=
        [[ $size == small ]] && params=$(sizes "$type")
        [[ $size == default && $type != JR ]] && params=11
        CREATE-FILE DATA F $params TYPE="$type" >/dev/null
        run tafc busy F a 150 >a.out 2>&1 &
        run jbcc busy F b 150 >b.out 2>&1 &
        run tafc busy F c 150 >c.out 2>&1 &
        run jbcc busy F d 150 >d.out 2>&1 &
        wait
        problems=
        for name in a b c d; do [[ $(cat $name.out) == "finished $name" ]] || problems+=" $name:$(head -c 80 $name.out | tr '\n' ' ')"; done
        expected="checked 480 selected 480 bad 0"
        [[ $(run tafc busy F CHECK 150) == "$expected" ]] || problems+=" tafc-check:$(run tafc busy F CHECK 150)"
        [[ $(run jbcc busy F CHECK 150) == "$expected" ]] || problems+=" jbcc-check:$(run jbcc busy F CHECK 150)"
        report "shared $type $size" "$problems"
        [[ -n $problems ]] && mkdir -p "/jf/out/busy-$type-$size" && cp F ./*.out "/jf/out/busy-$type-$size/"
        cd "$build" || exit 2
    done
done

# What WRITE and READ get from a damaged file (failures.b): a file that
# ends in its second frame, and a group whose first key has lost its end.
# SELECT is left out: TAFC fails in READNEXT, and jbcc in SELECT.
mkdir "$build/damaged" && cd "$build/damaged" || exit 2
cat >fill.ops <<'OPS'
W 1 65 10
W 2 65 10
OPS
for type in J4 JR J3 JP; do
    problems=
    frame=4096
    [[ $type == J3 ]] && frame=1024
    CREATE-FILE DATA "$type" $(sizes "$type") TYPE="$type" >/dev/null
    by_tafc "$type" fill.ops >/dev/null
    cp "$type" "$type.cut" && truncate -s $((frame + 100)) "$type.cut"
    cp "$type" "$type.key" && perl -0777 -pi -e 's/1\xffAAAAAAAAAA/1AAAAAAAAAAA/' "$type.key"
    for damage in cut key; do
        # JR: TAFC reports a damaged group on the terminal and stops.
        [[ $type == JR && $damage == key ]] && continue
        cp "$type.$damage" t && cp "$type.$damage" j
        run tafc failures t | head -2 >t.out
        run jbcc failures j | head -2 >j.out
        cmp -s t.out j.out || problems+=" $damage:$(tr '\n' ';' <t.out)|$(tr '\n' ';' <j.out)"
    done
    report "damaged $type" "$problems"
done
cd "$build" || exit 2

# STATUS of the files of a folder (status.b), DELETE-FILE under an open
# descriptor and OPENPATH (deleted.b).
mkdir "$build/status-files" && cd "$build/status-files" || exit 2
CREATE-FILE DATA J4 7,2 >/dev/null
CREATE-FILE DATA JR TYPE=JR >/dev/null
CREATE-FILE DATA J3 5 TYPE=J3 >/dev/null
CREATE-FILE DATA JP 5 TYPE=JP >/dev/null
CREATE-FILE DATA UD TYPE=UD >/dev/null
run tafc status >t.out
run jbcc status >j.out
report "STATUS" "$(cmp -s t.out j.out || echo " $(diff t.out j.out | head -6 | tr '\n' ';')")"
cd "$build" || exit 2
for type in J4 JR J3 JP; do
    for by in tafc jbcc; do
        mkdir "$build/deleted-$type-$by" && cd "$build/deleted-$type-$by" || exit 2
        CREATE-FILE GONE $(sizes "$type") $(sizes "$type") TYPE="$type" >/dev/null
        run "$by" deleted >"../deleted-$type-$by.out"
        cd "$build" || exit 2
    done
    report "deleted $type" "$(cmp -s "deleted-$type-tafc.out" "deleted-$type-jbcc.out" || echo " $(diff "deleted-$type-tafc.out" "deleted-$type-jbcc.out" | head -6 | tr '\n' ';')")"
done
chmod -R a+rwX /jf/out 2>/dev/null
echo "$failed of $total failed"
[[ $failed == 0 ]]
