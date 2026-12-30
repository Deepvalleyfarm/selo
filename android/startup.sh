#!/usr/bin/env bash
# Start-up speed on a connected phone or emulator (Android 14+ to record). Uses the "benchmark" build: release code, debug key.
# It has the same app id as the Play version, so uninstall that from the test phone first.
#   ./startup.sh measure [runs]   cold starts of the installed build: median and every run
#   ./startup.sh record           adds to app/src/main/baseline-prof.txt (install a -PprofileRun build first, see below)
# JOURNEY=<command> runs after each start while recording, e.g. taps that log in.
# Build + install: ./gradlew assembleBenchmark && adb install -r app/build/outputs/apk/benchmark/app-benchmark.apk
# For "record" build with: ./gradlew assembleBenchmark -PprofileRun
set -euo pipefail
cd "$(dirname "$0")"
ADB=${ADB:-adb}; P=selo.Nachipa01
start() { "$ADB" shell am force-stop $P; sleep 1; "$ADB" shell am start -W -n $P/.MainActivity | awk '/TotalTime/{print $2}'; }
case "${1:-measure}" in
  measure)
    start >/dev/null   # first start after an install does one-off work
    r=(); for _ in $(seq "${2:-7}"); do r+=("$(start)"); done
    printf 'runs (ms): %s\n' "${r[*]}"
    printf '%s\n' "${r[@]}" | sort -n | awk '{a[NR]=$1} END{print "median (ms): " (NR%2 ? a[(NR+1)/2] : (a[NR/2]+a[NR/2+1])/2)}' ;;
  record)
    "$ADB" shell cmd package compile -r cmdline-test -m verify -f $P >/dev/null 2>&1 || "$ADB" shell cmd package compile -m verify -f $P
    start >/dev/null; sleep 12   # lets the libraries' own bundled rules install, so they can be cleared and only what really ran is recorded
    "$ADB" shell am force-stop $P; "$ADB" shell pm art clear-app-profiles $P >/dev/null
    for _ in 1 2; do start; ${JOURNEY:-true}; sleep "${SETTLE:-6}"; "$ADB" shell am broadcast -a androidx.profileinstaller.action.SAVE_PROFILE $P/androidx.profileinstaller.ProfileInstallReceiver >/dev/null; sleep 2; done
    "$ADB" shell pm dump-profiles --dump-classes-and-methods $P
    out=$("$ADB" shell ls "/data/misc/profman/$P*.txt" | tr -d '\r' | head -1)
    "$ADB" shell cat "$out" | tr -d '\r' > app/build/profile-raw.txt
    # Synthetic lambda numbers change on every build, so only stable names are kept.
    grep -E '^[HSP]*L' app/build/profile-raw.txt | grep -v 'ExternalSyntheticLambda' | sort -u > app/build/profile-new.txt
    # Adds to the saved rules, so several journeys (log in, a -PdemoMode=true build opened at home) can be recorded in turn.
    # Delete the file first to start again.
    touch app/src/main/baseline-prof.txt; sort -u app/build/profile-new.txt app/src/main/baseline-prof.txt -o app/src/main/baseline-prof.txt
    wc -l app/src/main/baseline-prof.txt ;;
  *) echo "measure or record"; exit 2 ;;
esac
