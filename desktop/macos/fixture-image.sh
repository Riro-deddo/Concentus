#!/bin/bash
# Disk Arbitration can briefly hold the fixture after the previous run.
# Retry only this setup step on EBUSY, always with a fresh destination.
create_fixture_image() {
  local dir=$1 attempt image log
  for attempt in 1 2 3; do
    image="$dir/broken-$attempt.dmg"
    log="$dir/fixture-create-$attempt.log"
    if LC_ALL=C hdiutil create -volname Broken -srcfolder "$dir/Broken" -fs HFS+ -format UDZO "$image" >"$log" 2>&1; then
      cat "$log" >&2
      [[ -s "$image" ]] || return 1
      printf '%s\n' "$image"
      return 0
    fi
    cat "$log" >&2
    if [[ $attempt == 3 ]] || ! grep -Fxq 'hdiutil: create failed - Resource busy' "$log"; then return 1; fi
    echo "Test disk image resource busy on attempt $attempt, retrying." >&2
    sleep $((attempt * 2)) || return 1
  done
}
