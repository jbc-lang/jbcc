#!/bin/bash
# Runs inside a jbc-internals TAFC image: tafc-106034, with TAFC baked in
# at /opt/TAFC (../jbc-internals/docker-106034), or the older runner, which
# unpacks the tarball mounted at /input/tafc.tar.gz (../jbc-internals/docker).
# Compiles and runs every /probes/*.b with TAFC and writes, for each NAME:
#   NAME.clog (jcompile output), NAME.crc (jcompile status),
#   NAME.out, NAME.err and NAME.rc (program stdout, stderr and status,
#   present only when jcompile produced an executable)
# into /output. Environment: JOBS (parallel programs, default 2),
# EMU (JBCEMULATE, default prime), RUN_SECONDS (default 10).
set -eu
unset JBCNOLICENSE LD_PRELOAD

if [ -x /opt/TAFC/bin/jcompile ] && [ ! -f /input/tafc.tar.gz ]; then
    # Baked in: its release is licensed, so take a licence from jnolicense5.
    release=$(readlink -f /opt/TAFC)
    JBCNOLICENSE=$(jnolicense5)
    export JBCNOLICENSE
else
    unpacked=/tmp/tafc
    mkdir -p "$unpacked"
    tar -xzf /input/tafc.tar.gz -C "$unpacked"
    release=
    for candidate in "$unpacked" "$unpacked"/*/; do
        if [ -x "$candidate/bin/jbccom" ] && [ -x "$candidate/bin/jcompile" ]; then
            release=${candidate%/}
        fi
    done
    if [ -z "$release" ]; then
        echo 'No TAFC installation with bin/jbccom and bin/jcompile in the archive' >&2
        exit 1
    fi
    # Generated C refers to /opt/TAFC.
    ln -sfn "$release" /opt/TAFC
fi
export JBCRELEASEDIR=$release
export JBCGLOBALDIR=$release
export JBCOBJECTLIST=$release/lib
export JBCEMULATE=${EMU:-prime}
export TERM=vt100
export HOME=/tmp/home
mkdir -p "$HOME"

compat=/tmp/compat
mkdir -p "$compat"
# libTAFCjcf.so (CREATE-FILE, COUNT, LIST and other jBASE commands) links
# libssl.so.10 only for remote sockets; without the real one (tafc-106034
# has it), a stub library lets it load.
if [ ! -e /usr/local/lib/libssl.so.10 ]; then
    printf '%s\n' 'void abort(void);' \
        'int SSL_get_error(void) { abort(); return 0; }' \
        'int SSL_clear(void) { abort(); return 0; }' \
        'int SSL_shutdown(void) { abort(); return 0; }' > "$compat/ssl.c"
    cc -shared -fPIC -Wl,-soname,libssl.so.10 -o "$compat/libssl.so.10" "$compat/ssl.c"
fi
# jcompile links with plain cc; generated C needs sys/types.h first.
printf '%s\n' '#!/bin/sh' 'exec /usr/bin/cc -include sys/types.h -no-pie "$@"' > "$compat/cc"
chmod +x "$compat/cc"
# EXECUTE runs shell commands through /bin/ksh.
[ -e /bin/ksh ] || ln -s /bin/bash /bin/ksh

export PATH="$compat:$release/bin:$PATH"
export LD_LIBRARY_PATH="$release/lib:/usr/local/lib:$compat"
export LIBRARY_PATH=/usr/local/lib/tafc-build

run_one() {
    source=$1
    name=$(basename "$source" .b)
    work=/tmp/work/$name
    mkdir -p "$work"
    cd "$work"
    # Lines "* tafc-program: NAME" start other programs the probe EXECUTEs;
    # each is written to NAME.b and compiled before the main program.
    # Lines "* tafc-subroutine: NAME" start subroutines the probe CALLs;
    # they are built into one shared library on JBCOBJECTLIST.
    # Lines "* tafc-include: NAME" start files they $INSERT, written as NAME.
    awk -v main="$name.b" '
        /^\*[ \t]*tafc-program:[ \t]*[A-Za-z0-9_]+[ \t]*$/ {
            out = $NF ".b"; print out > "companions"; next
        }
        /^\*[ \t]*tafc-subroutine:[ \t]*[A-Za-z0-9_.]+[ \t]*$/ {
            out = $NF ".b"; print out > "subroutines"; next
        }
        /^\*[ \t]*tafc-include:[ \t]*[A-Za-z0-9_.]+[ \t]*$/ {
            out = $NF; next
        }
        { print > (out ? out : main) }
    ' "$source"
    # "* tafc-stdin-hex: 610A" gives the program those bytes on stdin.
    hex=$(sed -n 's/^\*[ \t]*tafc-stdin-hex:[ \t]*\([0-9A-Fa-f]*\).*/\1/p' "$source" | head -n 1)
    if [ -n "$hex" ]; then
        printf "$(printf '%s' "$hex" | sed 's/../\\x&/g')" >stdin.bin
    else
        cp /dev/null stdin.bin
    fi
    # Each program gets its own directory for jBASE files and OS files.
    export JEDIFILEPATH=$work
    set +e
    : >"/output/$name.clog"
    status=0
    if [ -f subroutines ]; then
        export JBCOBJECTLIST="$work:$release/lib"
        # shellcheck disable=SC2046
        timeout -k 10 120 jcompile -I. -I"$JBCRELEASEDIR/include" -s "lib$name.so" $(cat subroutines) </dev/null >>"/output/$name.clog" 2>&1 || status=$?
    fi
    if [ "$status" = 0 ] && [ -f companions ]; then
        while read -r companion; do
            timeout -k 10 120 jcompile -I. -I"$JBCRELEASEDIR/include" "$companion" </dev/null >>"/output/$name.clog" 2>&1 || status=$?
        done <companions
    fi
    if [ "$status" = 0 ]; then
        timeout -k 10 120 jcompile -I. -I"$JBCRELEASEDIR/include" "$name.b" </dev/null >>"/output/$name.clog" 2>&1
        status=$?
    fi
    echo $status >"/output/$name.crc"
    if [ -x "./$name" ]; then
        # Concurrent jBASE start-ups sometimes fail to create the licensing
        # semaphore or attach shared memory; run such a program again.
        for attempt in 1 2 3 4 5; do
            timeout -k 5 "${RUN_SECONDS:-10}" "./$name" <stdin.bin >"/output/$name.out" 2>"/output/$name.err"
            status=$?
            grep -q 'while initiating jBASE' "/output/$name.err" || break
            sleep "$attempt"
        done
        echo "$status" >"/output/$name.rc"
    fi
}
export -f run_one

find /probes -maxdepth 1 -name '*.b' -print0 | xargs -0 -r -P "${JOBS:-2}" -I{} bash -c 'run_one "$1"' _ {}
