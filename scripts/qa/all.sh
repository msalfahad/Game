#!/usr/bin/env bash
# Run the QA harness against a running game server and print one summary.
#   QA_BASE=http://localhost:3016/ scripts/qa/all.sh merged   # after every merge: everything below in < 15 min
#   scripts/qa/all.sh quick                                   # menu / input / online / party flows + layout + fit (~25 min)
#   scripts/qa/all.sh                                         # full: merged + the faithful sweep + fresh-start HUD (~25 min)
#   scripts/qa/all.sh perf                                    # only the per-game frame budget + HUD pass (~4 min)
# Not part of any mode (information, ~5 min): node scripts/qa/phone.mjs — CPU frame times on an emulated mid-range phone.
# Exit code 0 only if every script passed.
cd "$(dirname "$0")/../.." || exit 2
export QA_OUT="${QA_OUT:-${TMPDIR:-/tmp}/bash-arena-qa}"
mkdir -p "$QA_OUT"
flows=(unused flow-back flow-storage flow-input flow-online flow-party flow-misc flow-sw flow-phone flow-img flow-joincode layout fit sideways)
case "${1:-full}" in
  quick)  steps=("${flows[@]}") ;;
  perf)   steps=(games) ;;
  merged) steps=(unused size gpu-leak games "sweep all 420 --fast" "${flows[@]:1}") ;;
  full)   steps=(unused size gpu-leak "games all --fresh" sweep "${flows[@]:1}") ;;
  *) echo "usage: all.sh [merged|quick|perf|full]"; exit 2 ;;
esac
fail=0
t_all=$(date +%s)
for step in "${steps[@]}"; do
  set -- $step
  s=$1; shift
  echo "=== $s $*"
  t0=$(date +%s)
  if node "scripts/qa/$s.mjs" "$@" > "$QA_OUT/$s.log" 2>&1; then r=PASS; else r=FAIL; fail=1; fi
  grep -E "^FAIL" "$QA_OUT/$s.log" | head -20
  # Indented detail lines of failing games, new HUD problems and balance information.
  grep -E "^ +(FRAME BUDGET|PAGE ERROR|HTTP |CONSOLE |REQUEST FAILED|LEFTOVER|NEW  |SPREAD|did not|HARNESS)" "$QA_OUT/$s.log" | head -30
  grep -E "^\(balance" "$QA_OUT/$s.log"
  echo "$r  $(grep -E "checks passed|games passed|dist/" "$QA_OUT/$s.log" | tail -n 1 | sed -E 's/^(PASS|FAIL) +//')  [$(( $(date +%s) - t0 )) s]"
done
echo
echo "total: $(( ($(date +%s) - t_all) / 60 )) min $(( ($(date +%s) - t_all) % 60 )) s"
[ $fail = 0 ] && echo "ALL QA SCRIPTS PASSED (logs + screenshots in $QA_OUT)" || echo "SOME QA SCRIPTS FAILED (logs in $QA_OUT)"
exit $fail
