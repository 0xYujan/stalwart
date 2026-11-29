# College mail server

A self-hosted, Gmail-style mail service for a college, built on the official
[Stalwart](https://stalw.art) Docker image. This folder holds the deployment
files only; the server code in the rest of this repository is not modified.

Plan:

1. **VPS check** (`preflight.sh`)
2. **Install and set up deliverability** (this README)
3. Web inbox and college-only sign-up (to come)
4. IP warm-up, inbox testing, backups and admin guide (to come)

Throughout, replace `example.edu.np` with your domain and `203.0.113.10`
with your VPS's public IP.

## 1. Check the VPS

Requirements: 2 GB RAM or more, 20 GB+ disk, Docker, and **outbound port 25
open** (many providers block it until you open a support ticket).

```sh
git clone https://github.com/0xYujan/stalwart && cd stalwart/deploy/college-mail
sudo ./preflight.sh mail.example.edu.np
```

Fix every `[FAIL]` before continuing. The A record and reverse DNS checks will
pass once you finish step 2a below.

## 2a. DNS records (part one)

Add these at your domain's DNS provider:

| Type | Name | Value | Why |
|------|------|-------|-----|
| A | `mail` | `203.0.113.10` | The server's address |
| MX | `@` | `10 mail.example.edu.np` | Where other servers deliver your mail |
| TXT | `@` | `v=spf1 mx -all` | SPF: only this server may send for your domain |
| TXT | `_dmarc` | `v=DMARC1; p=quarantine; adkim=s; aspf=s; rua=mailto:postmaster@example.edu.np` | DMARC: tells Gmail/Outlook what to do with forged mail |
| CNAME | `autoconfig` | `mail.example.edu.np` | Mail apps find settings automatically |
| CNAME | `autodiscover` | `mail.example.edu.np` | Same, for Outlook |
| CNAME | `mta-sts` | `mail.example.edu.np` | MTA-STS policy host |

At your **VPS provider** (not the DNS provider), set the **reverse DNS / PTR**
of `203.0.113.10` to `mail.example.edu.np`. Gmail and Outlook reject or
spam-folder mail from servers without a matching PTR.

If you have an AAAA (IPv6) record, give it a matching PTR as well, or remove it.
Gmail is strict about IPv6 senders.

## 2b. Start the server

```sh
cp .env.example .env && nano .env        # set MAIL_HOSTNAME and MAIL_DOMAIN
mkdir -p data/etc data/lib && sudo chown -R 2000:2000 data   # the image runs as uid 2000
docker compose up -d
docker compose logs stalwart | grep -A8 'bootstrap mode'     # temporary admin password
```

The setup screen listens only on localhost for safety. From your own computer,
open a tunnel and browse to http://localhost:8080/admin:

```sh
ssh -L 8080:127.0.0.1:8080 user@203.0.113.10
```

In the setup screen:

- Set the server hostname to `mail.example.edu.np`.
- Add the domain `example.edu.np`.
- Enable automatic TLS certificates (ACME / Let's Encrypt) for
  `mail.example.edu.np`, `autoconfig`, `autodiscover` and `mta-sts`.
- Create the `postmaster@` and `abuse@` addresses (big providers expect them).
- Change the admin password.

## 2c. DNS records (part two: DKIM and the rest)

Stalwart generates DKIM signing keys for the domain and shows the full list of
DNS records it wants on the domain's page in the web admin. Copy across the
ones not already added, in particular:

- the **DKIM** TXT records (`<selector>._domainkey`)
- the **MTA-STS** `_mta-sts` TXT record
- the **TLS reporting** `_smtp._tls` TXT record

## 2d. Verify

1. Create a test account, log in, and send a message to the address shown on
   [mail-tester.com](https://www.mail-tester.com). Aim for **10/10**; the page
   explains anything that is missing.
2. Send to a Gmail address, open it, choose *Show original*, and check that
   SPF, DKIM and DMARC all say **PASS**.
3. Register the domain in [Google Postmaster Tools](https://postmaster.google.com)
   and the IP in [Microsoft SNDS](https://sendersupport.olc.protection.outlook.com/snds/)
   to watch your reputation.

A brand-new IP has no reputation yet, so even with perfect settings, send
low volumes for the first few weeks. Step 4 covers the warm-up.
