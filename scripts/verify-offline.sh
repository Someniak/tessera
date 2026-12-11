#!/usr/bin/env bash
#
# Proves the built app works with no route to the internet.
#
# The whole run — preview server, browser, downloads — happens inside a fresh
# Linux network namespace that has only loopback. tcpdump watches every
# interface for the entire Playwright suite, and the run fails if a single
# packet touches a non-loopback address. The proof text and raw pcap are
# written to tmp/offline/ so the claim can be checked after the fact.
#
# Requirements: Linux, Node, curl, tcpdump, iproute2, and the ability to create
# a network namespace (unprivileged user namespaces, or sudo). Run `npm run
# build` first. This complements `npm run verify:ui`, which runs anywhere.
set -euo pipefail

# tcpdump and ip live in /usr/sbin on most distributions.
PATH="$PATH:/usr/sbin:/sbin"

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
OUT="$ROOT/tmp/offline"
PCAP="$OUT/egress.pcap"
PROOF="$OUT/proof.txt"
PORT="${OFFLINE_PORT:-4173}"
URL="http://127.0.0.1:${PORT}/"

require() {
  command -v "$1" >/dev/null 2>&1 || {
    echo "verify:offline needs '$1' on PATH" >&2
    exit 1
  }
}

# ---------- outer: enter a network namespace, then re-run this script ----------
if [[ "${TESSERA_OFFLINE_INNER:-}" != "1" ]]; then
  require unshare
  require node
  require curl
  require tcpdump
  [[ -f "$ROOT/dist/index.html" ]] || {
    echo "dist/index.html is missing; run 'npm run build' first" >&2
    exit 1
  }

  # Playwright looks under $HOME by default. sudo drops HOME (and -E is not
  # permitted on GitHub runners), so resolve the cache here and pass it in.
  browsers="${PLAYWRIGHT_BROWSERS_PATH:-$HOME/.cache/ms-playwright}"

  # Prefer a rootless user+net namespace: same uid mapping, no sudo prompt,
  # and Playwright's browser cache stays reachable.
  if unshare -Urn true 2>/dev/null; then
    exec env \
      TESSERA_OFFLINE_INNER=1 \
      PLAYWRIGHT_BROWSERS_PATH="$browsers" \
      unshare -Urn --fork -- bash "$ROOT/scripts/verify-offline.sh" "$@"
  fi

  # Fall back to real root when unprivileged user namespaces are restricted.
  if sudo -n true 2>/dev/null; then
    exec sudo -n env \
      TESSERA_OFFLINE_INNER=1 \
      HOME="$HOME" \
      PATH="$PATH" \
      PLAYWRIGHT_BROWSERS_PATH="$browsers" \
      unshare -n --fork -- bash "$ROOT/scripts/verify-offline.sh" "$@"
  fi

  echo "cannot create a network namespace: enable unprivileged user namespaces or run with sudo" >&2
  exit 1
fi

# ---------- inner: we are in a namespace whose only interface is loopback ----------
cd "$ROOT"
mkdir -p "$OUT"
: > "$PROOF"

ip link set lo up

{
  echo "== offline proof =="
  echo "date:         $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "namespace:    $(readlink /proc/self/ns/net)"
  echo "kernel:       $(uname -sr)"
  echo
  echo "-- interfaces --"
  ip -brief address
  echo
  echo "-- routes --"
  ip route
  echo
  echo "-- neighbours --"
  ip neigh
  echo
} | tee -a "$PROOF"

# The namespace is the guarantee: no other interface, no default route.
if ip -o link show | awk -F': ' '$2 != "lo" { print $2 }' | grep -q .; then
  echo "unexpected non-loopback interface in proof namespace" >&2
  exit 1
fi
if ip route show default | grep -q .; then
  echo "unexpected default route in proof namespace" >&2
  exit 1
fi

TCPDUMP_PID=""
PREVIEW_PID=""
cleanup() {
  [[ -n "$TCPDUMP_PID" ]] && kill -INT "$TCPDUMP_PID" 2>/dev/null || true
  [[ -n "$PREVIEW_PID" ]] && kill "$PREVIEW_PID" 2>/dev/null || true
}
trap cleanup EXIT

# Capture everything, on every interface, for the whole run. -Z root keeps the
# capture process privileged inside this throwaway namespace (tcpdump otherwise
# tries to chown the pcap to an unmapped user and exits).
tcpdump -i any -p -nn -U -Z root -w "$PCAP" >"$OUT/tcpdump.log" 2>&1 &
TCPDUMP_PID=$!
sleep 1
if ! kill -0 "$TCPDUMP_PID" 2>/dev/null; then
  echo "tcpdump failed to start:" >&2
  cat "$OUT/tcpdump.log" >&2
  exit 1
fi

# Serve the bundle on loopback only (the namespace has nothing else).
"$ROOT/node_modules/.bin/vite" preview --host 127.0.0.1 --port "$PORT" --strictPort \
  >"$OUT/preview.log" 2>&1 &
PREVIEW_PID=$!
for _ in $(seq 1 60); do
  curl -sf -o /dev/null "$URL" && break
  sleep 0.5
done
curl -sf -o /dev/null "$URL" || {
  echo "preview server did not start" >&2
  cat "$OUT/preview.log" >&2
  exit 1
}

PREVIEW_URL="$URL" node "$ROOT/scripts/verify.mjs" 2>&1 | tee "$OUT/verify.log"

# Give trailing packets time to land, then close the capture cleanly.
sleep 1
kill -INT "$TCPDUMP_PID" 2>/dev/null || true
wait "$TCPDUMP_PID" 2>/dev/null || true
TCPDUMP_PID=""

PACKETS=$(tcpdump -nn -Z root -r "$PCAP" 2>/dev/null | grep -cE ' (IP|IP6) ' || true)
{
  echo
  echo "-- egress capture --"
  echo "packets:      ${PACKETS}"
  echo "pcap:         ${PCAP}"
  echo "verify log:   ${OUT}/verify.log"
} | tee -a "$PROOF"

# Every captured packet must be loopback. There is nowhere else to send one in
# this namespace; the check catches a regression that adds an interface/route
# and records what actually crossed the wire.
if tcpdump -nn -Z root -r "$PCAP" 2>/dev/null | grep -E ' (IP|IP6) ' \
  | grep -vE ' (IP 127\.|IP6 ::1[.:])' | grep -q .; then
  echo "non-loopback traffic was captured:" >&2
  tcpdump -nn -Z root -r "$PCAP" 2>/dev/null | grep -E ' (IP|IP6) ' \
    | grep -vE ' (IP 127\.|IP6 ::1[.:])' >&2
  exit 1
fi
if [[ "${PACKETS}" -eq 0 ]]; then
  echo "tcpdump captured no packets; the suite cannot have run" >&2
  exit 1
fi

echo
echo "OFFLINE PROOF PASSED: ${PACKETS} packets, all loopback, no external interface or route."
