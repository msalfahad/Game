#!/usr/bin/env bash
# Run the whole QA harness against a running game server and print one summary.
#   QA_BASE=http://localhost:3016/ scripts/qa/all.sh            # everything (~20-30 min)
#   scripts/qa/all.sh quick                                      # flows only, no 33-game sweep (~6 min)
# Exit code 0 only if every script passed.
cd "$(dirname "$0")/../.." || exit 2
export QA_OUT="${QA_OUT:-${TMPDIR:-/tmp}/bash-arena-qa}"
mkdir -p "$QA_OUT"
steps=(unused flow-back flow-storage flow-input flow-online flow-misc flow-sw layout)
[ "$1" = quick ] || steps+=(sweep)
fail=0
for s in "${steps[@]}"; do
  echo "=== $s"
  if node "scripts/qa/$s.mjs" > "$QA_OUT/$s.log" 2>&1; then r=PASS; else r=FAIL; fail=1; fi
  grep -E "^FAIL" "$QA_OUT/$s.log" | head -20
  echo "$r  $(tail -n 3 "$QA_OUT/$s.log" | grep -E "passed|dist/" | tail -n 1 | sed -E 's/^(PASS|FAIL) +//')"
done
echo
[ $fail = 0 ] && echo "ALL QA SCRIPTS PASSED (logs + screenshots in $QA_OUT)" || echo "SOME QA SCRIPTS FAILED (logs in $QA_OUT)"
exit $fail
