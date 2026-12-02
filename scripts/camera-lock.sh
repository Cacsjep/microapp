#!/bin/bash
# One camera, several people or agents: whoever installs and tests on the camera holds this lock.
#   scripts/camera-lock.sh acquire <who>    waits until the camera is free (up to 30 minutes), then takes it
#   scripts/camera-lock.sh release <who>    gives it back (only the holder can)
#   scripts/camera-lock.sh status
# Hold it only for install + test (a few minutes), and always release it, also after a failure.
# A lock older than 20 minutes is taken to be forgotten and may be replaced.
LOCK=/g/microapp/build/camera.lock
mkdir -p /g/microapp/build
case "${1:-}" in
  acquire)
    who=${2:?who}
    for _ in $(seq 1 360); do
      if mkdir "$LOCK" 2>/dev/null; then
        echo "$who" > "$LOCK/holder"
        echo "camera lock taken by $who"
        exit 0
      fi
      if [ -n "$(find "$LOCK" -maxdepth 0 -mmin +20 2>/dev/null)" ]; then
        echo "replacing a forgotten lock of $(cat "$LOCK/holder" 2>/dev/null)"
        # Moved aside first: of two waiters only one move succeeds, so nobody removes a fresh lock.
        mv "$LOCK" "$LOCK.stale.$$" 2>/dev/null && rm -rf "$LOCK.stale.$$"
        continue
      fi
      sleep 5
    done
    echo "camera still locked by $(cat "$LOCK/holder" 2>/dev/null)" >&2
    exit 1
    ;;
  release)
    who=${2:?who}
    if [ "$(cat "$LOCK/holder" 2>/dev/null)" = "$who" ]; then
      rm -rf "$LOCK"
      echo "camera lock released by $who"
    else
      echo "not held by $who (holder: $(cat "$LOCK/holder" 2>/dev/null || echo nobody))" >&2
      exit 1
    fi
    ;;
  status)
    [ -d "$LOCK" ] && echo "held by $(cat "$LOCK/holder" 2>/dev/null)" || echo free
    ;;
  *)
    echo "usage: $0 acquire|release <who> | status" >&2
    exit 2
    ;;
esac
