#!/usr/bin/env bash
# First-time setup of Stalwart without the web UI.
# Run once, after `docker compose up -d stalwart`, from this folder:
#   ./setup.sh
# It creates the domain, the admin account, DKIM keys and the Let's Encrypt
# settings, configures Stalwart to sit behind Caddy, and saves the admin login
# into .env for the sign-up page.
set -euo pipefail
cd "$(dirname "$0")"

API="${API:-http://127.0.0.1:8080}"
COMPOSE="${COMPOSE:-docker compose}"
LOGS_CMD="${LOGS_CMD:-$COMPOSE logs --no-color stalwart}"
RESTART_CMD="${RESTART_CMD:-$COMPOSE restart stalwart}"
# BOOTSTRAP_EXTRA: optional extra JSON properties for the setup call (testing / custom stores).

[ -f .env ] || { echo "Missing .env: run 'cp .env.example .env' and fill it in first."; exit 1; }
set -a; . ./.env; set +a
: "${MAIL_HOSTNAME:?set MAIL_HOSTNAME in .env}" "${MAIL_DOMAIN:?set MAIL_DOMAIN in .env}"
command -v python3 >/dev/null || { echo "python3 is required"; exit 1; }

wait_up() {
  for _ in $(seq 1 60); do
    curl -fsS "$API/healthz/live" >/dev/null 2>&1 && return 0
    sleep 2
  done
  echo "Stalwart did not answer on $API. Check: $COMPOSE logs stalwart"; exit 1
}

# jmap USER:PASS JSON_METHOD_CALLS -> prints the response
jmap() {
  curl -fsS -u "$1" "$API/jmap/" -H 'Content-Type: application/json' \
    -d "{\"using\":[\"urn:ietf:params:jmap:core\",\"urn:stalwart:jmap\"],\"methodCalls\":$2}"
}

# py EXPRESSION_ON_d < json  -> prints the expression's value
py() { python3 -c "import json,sys; d=json.load(sys.stdin); print($1)"; }

set_env() {  # set_env KEY VALUE  (replaces or appends in .env)
  python3 - "$1" "$2" <<'EOF'
import sys, re
key, val = sys.argv[1], sys.argv[2]
lines = open('.env').read().splitlines()
out, done = [], False
for l in lines:
    if re.match(rf'^\s*{re.escape(key)}=', l):
        out.append(f'{key}={val}'); done = True
    else:
        out.append(l)
if not done: out.append(f'{key}={val}')
open('.env', 'w').write('\n'.join(out) + '\n')
EOF
}

echo "== Waiting for Stalwart"
wait_up

if [ -n "${STALWART_RECOVERY_ADMIN:-}" ]; then
  BOOT_CRED="$STALWART_RECOVERY_ADMIN"
else
  BOOT_PASS=$($LOGS_CMD 2>&1 | sed -n 's/.*password: *\([A-Za-z0-9]*\).*/\1/p' | tail -1)
  BOOT_CRED="admin:${BOOT_PASS}"
fi

MODE=$(jmap "$BOOT_CRED" '[["x:Bootstrap/get",{"accountId":"a","ids":null},"0"]]' 2>/dev/null \
  | py "'bootstrap' if d['methodResponses'][0][1].get('list') else 'done'" || echo done)

if [ "$MODE" = bootstrap ]; then
  echo "== Running first-time setup for $MAIL_DOMAIN ($MAIL_HOSTNAME)"
  RESP=$(jmap "$BOOT_CRED" "[[\"x:Bootstrap/set\",{\"accountId\":\"a\",\"update\":{\"singleton\":{
    \"defaultHostname\":\"$MAIL_HOSTNAME\",
    \"defaultDomain\":\"$MAIL_DOMAIN\",
    \"requestTlsCertificate\":true,
    \"generateDkimKeys\":true,
    \"tracer\":{\"@type\":\"Stdout\",\"level\":\"info\"}${BOOTSTRAP_EXTRA:+,$BOOTSTRAP_EXTRA}
  }}},\"0\"]]")
  ADMIN_USER=$(echo "$RESP" | py "d['methodResponses'][0][1].get('updated',{}).get('singleton',{}).get('username','')")
  ADMIN_PASS=$(echo "$RESP" | py "d['methodResponses'][0][1].get('updated',{}).get('singleton',{}).get('secret','')")
  if [ -z "$ADMIN_USER" ] || [ -z "$ADMIN_PASS" ]; then
    echo "Setup failed. Server response:"; echo "$RESP"; exit 1
  fi
  set_env SIGNUP_ADMIN_CREDENTIALS "$ADMIN_USER:$ADMIN_PASS"
  echo "   Admin account: $ADMIN_USER"
  echo "   Admin password: $ADMIN_PASS   (also saved in .env as SIGNUP_ADMIN_CREDENTIALS)"
  echo "== Restarting Stalwart with the new configuration"
  $RESTART_CMD >/dev/null
  sleep 3
  wait_up
else
  echo "== Server already set up, applying settings only"
  set -a; . ./.env; set +a
  ADMIN_USER="${SIGNUP_ADMIN_CREDENTIALS%%:*}"; ADMIN_PASS="${SIGNUP_ADMIN_CREDENTIALS#*:}"
fi
CRED="$ADMIN_USER:$ADMIN_PASS"

echo "== Trusting Caddy for client IPs, and switching Let's Encrypt to the HTTP challenge"
ACME_IDS=$(jmap "$CRED" '[["x:AcmeProvider/get",{"accountId":"a","ids":null,"properties":["id"]},"0"]]' \
  | py "' '.join(o['id'] for o in d['methodResponses'][0][1]['list'])")
UPDATES=""
for ID in $ACME_IDS; do UPDATES="$UPDATES\"$ID\":{\"challengeType\":\"Http01\"},"; done
RESP=$(jmap "$CRED" "[
  [\"x:Http/set\",{\"accountId\":\"a\",\"update\":{\"singleton\":{\"clientIpSource\":\"xForwardedFor\",\"forwardedHops\":1}}},\"0\"],
  [\"x:AcmeProvider/set\",{\"accountId\":\"a\",\"update\":{${UPDATES%,}}},\"1\"]
]")
echo "$RESP" | py "'   ok' if all('notUpdated' not in r[1] and r[0]!='error' for r in d['methodResponses']) else 'Some settings failed: ' + json.dumps(d)"
[ -z "$ACME_IDS" ] && echo "   Note: no Let's Encrypt provider found; add one in the web admin (challenge type HTTP-01)."

echo "== Restarting Stalwart"
$RESTART_CMD >/dev/null
sleep 3
wait_up

cat <<EOF

Done. Next steps:
  1. docker compose up -d --build        (starts webmail, sign-up page and HTTPS)
  2. Web admin: https://$MAIL_HOSTNAME/admin   (log in as $ADMIN_USER)
     Copy the DKIM, MTA-STS and TLS-RPT records it lists for $MAIL_DOMAIN into your DNS (README 2c).
  3. Put your college IDs in data/signup/allowed-ids.txt (README 3).
EOF
