#!/bin/bash
# Runs inside the tafc-106034 image (../jbc-internals/docker-106034), with
# TAFC baked in at /opt/TAFC. Compiles, without linking or running, every
# /probes/NAME/NAME.b with `jcompile -c` in a copy of its directory, so the
# include files next to it resolve, and writes NAME.clog (jcompile output)
# and NAME.crc (its status) into /output. Environment: JOBS (parallel
# compiles, default 2), EMU (JBCEMULATE, default prime).
set -eu
unset JBCNOLICENSE LD_PRELOAD

release=$(readlink -f /opt/TAFC)
JBCNOLICENSE=$(jnolicense5)
export JBCNOLICENSE
export JBCRELEASEDIR=$release
export JBCGLOBALDIR=$release
export JBCOBJECTLIST=$release/lib
export JBCEMULATE=${EMU:-prime}
export HOME=/tmp/home
mkdir -p "$HOME"

compat=/tmp/compat
mkdir -p "$compat"
# jcompile compiles with plain cc; generated C needs sys/types.h first.
printf '%s\n' '#!/bin/sh' 'exec /usr/bin/cc -include sys/types.h -no-pie "$@"' > "$compat/cc"
chmod +x "$compat/cc"
export PATH="$compat:$release/bin:$PATH"
export LD_LIBRARY_PATH="$release/lib:/usr/local/lib:$compat"

compile_one() {
    directory=$1
    name=$(basename "$directory")
    work=/tmp/work/$name
    mkdir -p "$work"
    cp -R "$directory"/. "$work"
    cd "$work"
    set +e
    timeout -k 10 120 jcompile -c -I. -I"$JBCRELEASEDIR/include" "$name.b" </dev/null >"/output/$name.clog" 2>&1
    echo $? >"/output/$name.crc"
}
export -f compile_one

find /probes -mindepth 1 -maxdepth 1 -type d -print0 | xargs -0 -r -P "${JOBS:-2}" -I{} bash -c 'compile_one "$1"' _ {}
