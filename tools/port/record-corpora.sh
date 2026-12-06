#!/bin/sh
# Record the reference jobs of every local corpus scan into .cache/port/.
#
#   tools/port/record-corpora.sh [CORPUS...]
#
# CORPUS is r07, r10, r12, r13, r19 or r13-strict; the default is all of
# them. Each scan runs tools/check_corpus.py with the options README.md
# documents for it, with recording on, and keeps the JSON report beside
# the store so the TypeScript tools can be compared with it later.
set -eu

root=$(cd "$(dirname "$0")/../.." && pwd)
cd "$root"
extract=../t24-extract
catalog=$extract/catalog.sqlite
spec=../jbc-language/spec
jobs=${JOBS:-8}
common="--source-encoding bytes --defer-unassigned-reads --quiet-next-warnings --t24-source-fixes -j $jobs"

scan() {
    name=$1
    shift
    store=.cache/port/$name
    rm -rf "$store"
    mkdir -p "$store"
    echo "recording $name" >&2
    start=$(date +%s)
    JBCC_RECORD=$root/$store PYTHONPATH=$root/tools/port/site \
        python3 tools/check_corpus.py "$@" > "$store/report.json"
    echo "$name: $(ls "$store/jobs" | wc -l | tr -d ' ') jobs in $(($(date +%s) - start)) s" >&2
}

corpus() {
    case $1 in
    r07)
        scan r07 $extract/200707-R07 \
            -I $extract/200707-R07/GLOBUS.BP -I $extract/200707-R07/SENSITIVE.BP \
            --t24-catalog $catalog $common --stub-r07-la-parameter --api-catalogue $spec
        ;;
    r10)
        scan r10 $extract/201001-R10 -I .cache/PB201214/include $common
        ;;
    r12)
        scan r12 $extract/201201-R12 -I .cache/PB201214/include \
            -I $extract/201201-R12/BP --t24-catalog $catalog $common
        ;;
    r13)
        scan r13 $extract/201307-R13 -I .cache/PB201214/include \
            -I $extract/201307-R13/T24.BP -I $extract/201307-R13/SENSITIVE.BP \
            --t24-catalog $catalog $common --t24-exclude-local-routines --api-catalogue $spec
        ;;
    r13-strict)
        scan r13-strict $extract/201307-R13 -I .cache/PB201214/include \
            -I $extract/201307-R13/T24.BP -I $extract/201307-R13/SENSITIVE.BP \
            --t24-catalog $catalog $common --t24-exclude-local-routines --tafc-strict
        ;;
    r19)
        scan r19 $extract/201809-R19 -I .cache/PB201214/include \
            --t24-catalog $catalog --t24-indexed-includes \
            --t24-domain-inserts .cache/domain-inserts/201809-R19 --t24-exclude-missing-domains \
            --t24-component-calls --t24-stub-members --t24-stub-void-results --t24-relax-access \
            $common
        ;;
    *)
        echo "unknown corpus $1" >&2
        exit 2
        ;;
    esac
}

if [ $# -eq 0 ]; then
    set -- r07 r10 r12 r13 r13-strict r19
fi
for name in "$@"; do
    corpus "$name"
done
