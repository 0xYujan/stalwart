# Local test run

Runs the whole stack on one machine with test certificates (no real domain,
DNS or Let's Encrypt). From `deploy/college-mail/`:

```sh
cp .env.example .env
sed -i 's/example.edu.np/example.test/g' .env
mkdir -p data/stalwart/etc data/stalwart/lib data/signup data/roundcube/db data/caddy
sudo chown -R 2000:2000 data/stalwart && sudo chown -R 1000:1000 data/signup
printf 'STU-1\nSTU-2\n' > data/signup/allowed-ids.txt

export COMPOSE="docker compose -f docker-compose.yml -f test/docker-compose.test.yml"
$COMPOSE up -d stalwart
BOOTSTRAP_EXTRA='"requestTlsCertificate":false' ./setup.sh
$COMPOSE up -d --build

# Browser test: signs up two users, logs into webmail, sends and receives a message.
# Needs Node and Playwright (npm i playwright && npx playwright install chromium).
node test/e2e.js /tmp
```

`test/` only loosens TLS checks for this local run. Never use these files on the real server.
