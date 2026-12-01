#!/bin/bash
# Parallel scenebench A/B: every run of every dist is its own single-run
# scenebench process, all started together, so a 4-run A/B of two dists
# takes one scenario length (~2.5 min for bobby at 30 s) instead of eight.
#
#   tools/bench/parbench.sh <scenario> <distA,distB,...> [runs per dist] [measure s]
#
# Prints each dist's sorted cpu values (METRIC=vratio, fps, ... picks another
# scenebench number), the median and the underruns.
# Under the contention the absolute cpu reads higher than a lone run
# (~1.0 instead of ~0.8 cores for bobby on a 32-core host), but the legs
# share it, so they compare; noise is about +-1 %, so repeat a marginal
# result with the dists swapped.  Twelve or more browsers saturate the host
# (underruns appear): keep runs x dists at 8 or so.
sc=$1; dists=$2; n=${3:-3}; m=${4:-30}
metric=${METRIC:-cpu}
if [ -z "$sc" ] || [ -z "$dists" ]; then
  echo "usage: $0 <scenario> <distA,distB,...> [runs per dist] [measure s]" >&2
  exit 2
fi
cd "$(dirname "$0")/../.."
export PLAYWRIGHT_BROWSERS_PATH=${PLAYWRIGHT_BROWSERS_PATH:-$PWD/tools/chrome}
out=$(mktemp -d "${TMPDIR:-/tmp}/parbench.XXXX")
# the runs are background jobs: a signal stops them as well, and the script
# exits 128+n
runs=()
stop_runs() {
  trap - HUP INT TERM
  kill -"$1" "${runs[@]}" 2>/dev/null
  wait
  exit $((128 + $2))
}
trap 'stop_runs HUP 1' HUP
trap 'stop_runs INT 2' INT
trap 'stop_runs TERM 15' TERM
i=0
IFS=, read -ra D <<< "$dists"
for r in $(seq 1 "$n"); do
  for d in "${D[@]}"; do
    i=$((i+1))
    node tools/bench/scenebench.mjs "$sc" "$d" --runs 1 --measure "$m" > "$out/$i.log" 2>&1 &
    runs+=($!)
    echo "$i $d" >> "$out/runs"
    sleep 1.1
  done
done
wait
# a dist listed twice ran twice as many runs; report it once
mapfile -t U < <(printf '%s\n' "${D[@]}" | awk '!seen[$0]++')
for d in "${U[@]}"; do
  lines=$(grep -h "SCENEBENCH $sc $d median" "$out"/*.log)
  vals=$(echo "$lines" | sed -nE "s/.* $metric=([0-9.]+).*/\\1/p" | sort -n | tr '\n' ' ')
  # a run that died before its median line counts as failed too
  logs=$(awk -v d="$d" -v o="$out" '$2 == d { printf "%s/%s.log ", o, $1 }' "$out/runs")
  want=$(awk -v d="$d" '$2 == d' "$out/runs" | wc -l)
  done_=$(grep -l "SCENEBENCH $sc $d median" $logs 2>/dev/null | wc -l)
  fails=$(( $(echo "$lines" | grep -c "ok=0") + want - done_ ))
  # an even count takes the mean of the two middle values (tools/lib/stats.mjs)
  med=$(echo $vals | awk '{n=split($0,a," "); if(n%2) print a[(n+1)/2]; else if(n) printf "%g\n", (a[n/2]+a[n/2+1])/2}')
  und=$(echo "$lines" | sed -nE 's/.*underruns=([0-9]+).*/\1/p' | tr '\n' ' ')
  echo "PAR $sc $d $metric=[$vals] median=$med underruns=[$und] fails=$fails"
done
echo "logs: $out"
