#!/usr/bin/env bash
# Checks that this VPS can run a mail server that lands in the inbox.
# Usage: sudo ./preflight.sh mail.example.edu.np
set -u
HOST="${1:-}"
[ -z "$HOST" ] && { echo "Usage: $0 <mail hostname, e.g. mail.example.edu.np>"; exit 1; }
ok()   { printf '  [ OK ] %s\n' "$*"; }
bad()  { printf '  [FAIL] %s\n' "$*"; FAILS=$((FAILS+1)); }
warn() { printf '  [WARN] %s\n' "$*"; }
FAILS=0

echo "== Hardware"
MEM_MB=$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)
[ "$MEM_MB" -ge 1800 ] && ok "RAM ${MEM_MB} MB" || bad "RAM ${MEM_MB} MB (want 2 GB or more)"
if [ "$(uname -m)" = "x86_64" ]; then
  MISSING=""
  for F in cx16 lahf_lm popcnt sse3 ssse3 sse4_1 sse4_2; do   # x86-64-v2 feature set (sse3 shows as "pni")
    [ "$F" = sse3 ] && F=pni
    grep -qw "$F" /proc/cpuinfo || MISSING="$MISSING $F"
  done
  if [ -z "$MISSING" ]; then
    ok "CPU supports x86-64-v2"
  else
    bad "CPU lacks x86-64-v2 (missing:$MISSING): use the -alpine image tag or ask the provider for a 'host' CPU type"
  fi
fi
DISK_GB=$(df -BG --output=avail . | tail -1 | tr -dc 0-9)
[ "$DISK_GB" -ge 20 ] && ok "Free disk ${DISK_GB} GB" || warn "Free disk ${DISK_GB} GB (mail grows; 20 GB+ recommended)"

echo "== Outbound port 25 (most common blocker)"
if timeout 8 bash -c 'exec 3<>/dev/tcp/gmail-smtp-in.l.google.com/25' 2>/dev/null; then
  ok "Can reach Gmail on port 25"
else
  bad "Port 25 outbound is blocked: ask your VPS provider to unblock it"
fi

echo "== DNS"
# DNS lookups use getent (always present) so no extra packages are needed.
lookup_a()   { getent ahostsv4 "$1" 2>/dev/null | awk '{print $1; exit}'; }
lookup_ptr() { getent hosts "$1" 2>/dev/null | awk '{print $2; exit}'; }
PUB_IP=$(curl -4 -fsS https://api.ipify.org 2>/dev/null || true)
A_IP=$(lookup_a "$HOST")
echo "  Public IP of this VPS: ${PUB_IP:-unknown}"
[ -n "$A_IP" ] && [ "$A_IP" = "$PUB_IP" ] && ok "A record $HOST -> $A_IP" || bad "A record for $HOST is '${A_IP:-missing}', should be $PUB_IP"
if [ -n "$PUB_IP" ]; then
  PTR=$(lookup_ptr "$PUB_IP")
  [ "$PTR" = "$HOST" ] && ok "Reverse DNS (PTR) $PUB_IP -> $PTR" || bad "Reverse DNS is '${PTR:-missing}', set it to $HOST in your VPS provider's panel"
fi

echo "== Blocklists"
if [ -n "$PUB_IP" ]; then
  REV=$(echo "$PUB_IP" | awk -F. '{print $4"."$3"."$2"."$1}')
  for BL in zen.spamhaus.org bl.spamcop.net b.barracudacentral.org; do
    R=$(lookup_a "$REV.$BL")
    case "$R" in
      127.255.255.*|"") ok "Not listed on $BL" ;;   # 127.255.255.x = query refused (public resolver), not a listing
      *) bad "IP is listed on $BL ($R): request delisting or ask for a different IP" ;;
    esac
  done
fi

echo "== Local ports free"
for P in 25 80 443 465 587 993 4190 8080; do
  HEX=$(printf ':%04X' "$P")
  # State 0A = LISTEN in /proc/net/tcp{,6}; works without ss/netstat installed.
  if awk -v h="$HEX" '$2 ~ h"$" && $4 == "0A" {f=1} END {exit !f}' $(ls /proc/net/tcp /proc/net/tcp6 2>/dev/null); then bad "Port $P already in use (stop the other service, e.g. postfix/apache)"; else ok "Port $P free"; fi
done

echo
[ "$FAILS" -eq 0 ] && echo "All checks passed. Continue with the README." || echo "$FAILS check(s) failed. Fix them before installing."
