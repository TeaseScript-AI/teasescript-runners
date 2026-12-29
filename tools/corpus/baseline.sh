#!/bin/bash
# tools/corpus/baseline.sh status <commit or built tree>     one line: what the baseline of its tree holds
# tools/corpus/baseline.sh seed <built tree> <its full SHA> <out>
# tools/corpus/baseline.sh compute <built tree> <seed baseline> <area> <i>/<N> <out>
# tools/corpus/baseline.sh submit <SHA> <baseline name> [<seed job id> <shards.tsv>] [--dry]
#
# The stored baseline (owner, 2026-10-30, #1541): the corpus runner's runs of one tree, stored under its name
# (`baseline-key.mjs identityOf`: the key of the files `tests/families/baseline-inputs.txt` lists, or in a tree without
# that list its `src/` tree, `git rev-parse <commit>:src`; below <name>),
# so that a pull request runs only its head against them (`run.mjs <area> <head> --baseline <baseline>/<area>`).
# tests/families/baselines.mjs reads and writes every baseline, ~/work/baselines/<name>/: its MANIFEST (what its runs
# depend on, the commits stored there, each area's PLAN), shards that count only once verified, and `state`. Nothing
# removes a baseline. Builders store with `run.mjs <area> <tree> --store ~/work/baselines --shard i/N` (N the area's PLAN
# count: `copies` 64 where a baseline first plans it, every other area 16; #1826), under
# `sx-sandbox --write ~/work/baselines/<name> --write <scratch>` (below). `status` prints `state --read-only` of the
# commit's shared tree (`sx-tree` builds it once where it is missing) as one line, and exits as it does: 0 only when
# every area is complete, 2 where the baseline is not this tool's or holds runs of other inputs.
#
# A fill on any worker into a central store (#1590), each step a central-queue job (`submit`), each shard imported into
# the central store by `baselines.mjs import` alone:
# - `seed` makes <out>/<name>/ a new baseline of the tree (`baselines.mjs seed`: as `state` makes it, named by the
#   tree's build of the compiler, `compiled <dist/src/ tree>`, with the PLAN of every area and no shard) and
#   <out>/shards.tsv, one line per shard to store (`<area>\t<i>\t<N>`).
# - `compute` stores one shard from the seed baseline into <out> (an existing folder, the job's $SX_OUT), from a new
#   copy of the seed in its scratch (`import`, `compiled`, then the tree's runner at the seed PLAN's limits, its unit
#   multiple and safety net, with `--work`, and `--capped` where the seed is a capped store's (`baselines.mjs seed
#   --capped`), under sx-sandbox where it is found, only the scratch and <out> writable). A
#   stall is a run over the unit limit (or out of memory), the same on every machine (#1647), so it is stored once, with
#   no run alone (#1612's reruns at twice a time limit are gone; `baselines.mjs` still reads a baseline stored before).
#   Then <out>/<name>/ is that copy's MANIFEST, PLANs and shard (`import`), <out>/stalls.json lists each stall
#   (`baselines.mjs stalls`), as `import` requires, and <out>/<area>.<i>of<N>.work.jsonl is the store's record of each
#   source's units, allowance and time. A seed before #1647 (a plan 1 PLAN) is computed by its own tree's script.
#   Its scratch is a new folder in $SX_SCRATCH (the central queue's, removed with the job), else in TMPDIR.
# - `submit` prints (`--dry`) or submits the fill's jobs, one line each: the seed's, or with the seed's job id and its
#   shards.tsv one per shard (`sx-job submit … -- bash -c '…'`; #1590's lines, whose command runs without a shell).
#
# The sandbox (#1542; `sx-sandbox`, bubblewrap): a store writes into its tree's baseline,
# ~/work/baselines/<name>/, and nothing else, its locks and temporary files and the
# MANIFEST it makes there included; a process may also write its TMPDIR scratch, and its own `--out` and `--work`
# records (`compute` makes its <out> writable for the latter). A write anywhere else fails with EROFS. Reads are not
# limited. BASELINE_SANDBOX (sx-sandbox) overrides the sandbox `compute` finds.
set -uo pipefail
root=$HOME/work/baselines

if [ "${1:-}" = status ]; then
  if [ $# -ne 2 ]; then
    echo "usage: $0 status <commit or built tree>" >&2
    exit 2
  fi
  if [ -f "$2/.sha" ]; then tree=$2; elif ! tree=$(sx-tree "$2"); then exit 2; fi
  if [ ! -e "$tree/tests/families/baselines.mjs" ]; then
    echo "baseline $2: its runner predates the src/-tree baselines (#1541)" >&2
    exit 2
  fi
  lines=$(node "$tree/tests/families/baselines.mjs" state "$tree" "$root" --read-only)
  status=$?
  [ -n "$lines" ] || exit 2
  jq -rs --arg of "$2" '
    (map(select(.area))) as $areas | (map(select(.baseline)) | .[0]) as $baseline |
    if $baseline.refused then "baseline \($of): \($baseline.refused)"
    else "baseline \($of): name \($baseline.src), \($baseline.baseline): " + (
      if $baseline.complete then "complete: " + ([$areas[].area] | join(" "))
      else "incomplete: " + (
        ([$areas[] | select(.state == "complete") | .area] | if length > 0 then [join(" ") + " complete"] else [] end)
        + [$areas[] | select(.state != "complete")
            | .area + " " + .state + (if .shards then " \(.verified)/\(.shards)" else "" end)]
        | join("; "))
      end)
    end' <<< "$lines"
  exit "$status"
fi

if [ "${1:-}" = seed ]; then
  if [ $# -ne 4 ] || ! [[ $3 =~ ^[0-9a-f]{40}$ ]]; then
    echo "usage: $0 seed <built tree> <its full SHA> <out>" >&2
    exit 2
  fi
  if [ "$(cat "$2/.sha" 2> /dev/null)" != "$3" ] || [ ! -d "$2/dist" ]; then
    echo "baseline $3: $2 is no built tree of it" >&2
    exit 2
  fi
  node "$2/tests/families/baselines.mjs" seed "$2" "$4"
  exit
fi

if [ "${1:-}" = compute ]; then
  if [ $# -ne 6 ] || ! [[ $5 =~ ^(0|[1-9][0-9]*)/([1-9][0-9]*)$ ]] || [ "${5%/*}" -ge "${5#*/}" ]; then
    echo "usage: $0 compute <built tree> <seed baseline> <area> <i>/<N> <out>" >&2
    exit 2
  fi
  tree=$2 seed=${3%/} area=$4 i=${5%/*} n=${5#*/} out=$6
  # (<out> an existing folder, as the queue's $SX_OUT is, where the store writes its --work record: #1647)
  if [ ! -d "$out" ]; then
    echo "baseline compute: $out is no folder (the job output folder, \$SX_OUT)" >&2
    exit 2
  fi
  src=${seed##*/} state=$tree/tests/families/baselines.mjs runner=$tree/tests/families/run.mjs
  folder=$tree/tests/families/$area
  [ "$area" != fixture ] || folder=$tree/tools/corpus/fixture
  if [ ! -f "$tree/.sha" ] || [ ! -d "$tree/dist" ] || [ ! -d "$folder" ] || [ ! -f "$seed/MANIFEST" ]; then
    echo "baseline compute: $tree is no built tree with the area $area, or $seed no seed baseline" >&2
    exit 2
  fi
  work=$(mktemp -d "${SX_SCRATCH:-${TMPDIR:-/tmp}}/baseline-compute.XXXXXX") || exit 2
  fail() {
    echo "baseline ${src:0:9} $area $i/$n: $*" >&2
    exit 1
  }
  # the seed PLAN's limits, which every store of this shard runs at: the unit multiple and the safety net (#1647)
  limits=$(sed -n 's/^limits \([0-9][0-9]*\) x allowance units, \([0-9][0-9]*\) s safety net, [0-9][0-9]* MB$/\1 \2/p' \
    "$seed/$area/PLAN")
  [ -n "$limits" ] || fail "its seed PLAN $seed/$area/PLAN has no unit limits line (a seed before #1647?)"
  read -r units limit <<< "$limits"
  capped=()
  if sed -n 6p "$seed/MANIFEST" | grep -q '^capped '; then capped=(--capped); fi
  # the shard stored into a new copy of the seed baseline, named by this tree's build, under sx-sandbox where it is
  # found (only the scratch and <out>, where the runner writes its record, writable): whether it then counts
  copy() {
    local sandbox=("${BASELINE_SANDBOX:-sx-sandbox}" --write "$work" --write "$out" --) ended
    command -v "${sandbox[0]}" > /dev/null || sandbox=()
    node "$state" import "$1" "${seed%/*}" >&2 && node "$state" compiled "$tree" "$1" >&2 || return 1
    ended=$("${sandbox[@]}" env TMPDIR="$work" FAMILIES_UNITS="$units" FAMILIES_TIMEOUT="$limit" \
      ${FAMILIES_READY:+FAMILIES_READY="$FAMILIES_READY"} node "$runner" \
      "$folder" "$tree" --store "$1" --shard "$i/$n" --work "$out/$area.${i}of${n}.work.jsonl" "${capped[@]}" | tee /dev/stderr |
      tail -n 1)
    grep -q '"verified":true' <<< "$ended" && [ -f "$1/$src/$area/${i}of${n}.runs.jsonl" ]
  }
  take=$work/first
  copy "$take" || fail "the shard could not be stored from the seed $seed"
  node "$state" import "$out" "$take" >&2 &&
    node "$state" stalls "$take/$src/$area/${i}of${n}.runs.jsonl" "$area" "$i/$n" "$out/stalls.json" >&2 &&
    node "$state" import "$out" "$take" "$area" "$i/$n" "$out/stalls.json"
  exit
fi

if [ "${1:-}" = submit ]; then
  dry=false named=()
  for arg in "${@:2}"; do
    if [ "$arg" = --dry ]; then dry=true; else named+=("$arg"); fi
  done
  set -- "${named[@]}"
  if ! { [ $# -eq 2 ] || { [ $# -eq 4 ] && [[ $3 =~ ^[0-9a-z]+$ ]] && [ -f "$4" ]; }; } ||
    ! [[ $1 =~ ^[0-9a-f]{40}$ && $2 =~ ^[0-9a-f]{40}$ ]]; then
    echo "usage: $0 submit <SHA> <baseline name> [<seed job id> <shards.tsv>] [--dry]" >&2
    exit 2
  fi
  sha=$1 src=$2 fill=fill-${2:0:9}
  # one job of the fill: its command line printed (`--dry`), else submitted and its name and id printed
  job() {
    local program=$1 id
    shift
    if $dry; then
      printf "sx-job submit %s -- bash -c '%s'\n" "$*" "$program"
    elif id=$(sx-job submit "$@" -- bash -c "$program"); then
      echo "$4 $id" # (its name, the fourth option word, and its id)
    else
      return 1
    fi
  }
  script='bash "$SX_TREE/tools/corpus/baseline.sh"'
  if [ $# -eq 2 ]; then
    job "$script seed \"\$SX_TREE\" $sha \"\$SX_OUT\"" --owner baseline --name "$fill-seed" --priority background \
      --commit "$sha"
    exit
  fi
  unsubmitted=0
  while IFS=$'\t' read -r area i n; do
    if ! [[ $area =~ ^[A-Za-z0-9._-]+$ && $i =~ ^[0-9]+$ && $n =~ ^[0-9]+$ ]] || [ "$i" -ge "$n" ]; then
      echo "baseline submit: $4 holds a line that is no shard: $area $i $n" >&2
      exit 2
    fi
    job "$script compute \"\$SX_TREE\" \"\$SX_IN/seed/out/$src\" $area $i/$n \"\$SX_OUT\"" --owner baseline \
      --name "$fill-$area-$i" --priority background --campaign "$fill" --commit "$sha" --in-result "seed=$3" ||
      unsubmitted=$((unsubmitted + 1))
  done < "$4"
  [ "$unsubmitted" -eq 0 ] || { echo "baseline submit: $unsubmitted jobs not submitted" >&2; exit 1; }
  exit 0
fi

echo "usage: $0 status|seed|compute|submit …, as the header says" >&2
exit 2
