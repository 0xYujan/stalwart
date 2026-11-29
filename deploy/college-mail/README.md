# College mail server

A self-hosted, Gmail-style mail service for a college. Students and staff sign
up with their college ID, then read and send mail in the browser or any mail
app. This folder holds the deployment files only; the server code in the rest
of this repository is not modified.

| Part | What it is | Where |
|------|------------|-------|
| [Stalwart](https://stalw.art) | The mail server (SMTP, IMAP, spam filter, DKIM) | `mail.example.edu.np` |
| [Roundcube](https://roundcube.net) | Gmail-style webmail | `https://webmail.example.edu.np` |
| `signup/` | College-only sign-up page (small Node app, no dependencies) | `https://webmail.example.edu.np/signup` |
| [Caddy](https://caddyserver.com) | HTTPS for all of the above, certificates automatic | ports 80/443 |

Plan:

1. **VPS check** (`preflight.sh`)
2. **Install and set up deliverability** (sections 2a to 2d)
3. **Webmail and college-only sign-up** (section 3)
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
| CNAME | `webmail` | `mail.example.edu.np` | Webmail and sign-up page |

At your **VPS provider** (not the DNS provider), set the **reverse DNS / PTR**
of `203.0.113.10` to `mail.example.edu.np`. Gmail and Outlook reject or
spam-folder mail from servers without a matching PTR.

If you have an AAAA (IPv6) record, give it a matching PTR as well, or remove it.
Gmail is strict about IPv6 senders.

## 2b. Start the server

```sh
cp .env.example .env && nano .env      # fill in COLLEGE_NAME, MAIL_DOMAIN, MAIL_HOSTNAME, WEBMAIL_HOSTNAME
mkdir -p data/stalwart/etc data/stalwart/lib data/signup data/roundcube/db data/caddy
sudo chown -R 2000:2000 data/stalwart  # the Stalwart image runs as uid 2000
sudo chown -R 1000:1000 data/signup    # the sign-up app runs as uid 1000
docker compose up -d stalwart
./setup.sh
```

`setup.sh` does the first-time setup for you (no web UI needed): it creates
the domain, the admin account and DKIM keys, turns on Let's Encrypt, and
configures Stalwart to run behind Caddy. It prints the admin password and saves
it in `.env` as `SIGNUP_ADMIN_CREDENTIALS`, which the sign-up page uses to
create accounts. Keep `.env` private.

Then start everything else:

```sh
docker compose up -d --build
```

The web admin is now at `https://mail.example.edu.np/admin`. In it:

- Check that the Let's Encrypt provider uses the **HTTP-01** challenge
  (`setup.sh` sets this, because Caddy owns port 443) and that a certificate
  has been issued for `mail.example.edu.np`. Webmail can't log in until it has.
- Create the `postmaster@` and `abuse@` addresses (big providers expect them),
  for example as aliases of the admin account.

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

## 3. Webmail and college-only sign-up

**Webmail** is at `https://webmail.example.edu.np`. Users sign in with their
full address and password. It works like Gmail: inbox, folders, search,
attachments, drafts, spam button. Phone and desktop apps (Gmail app, Outlook,
Apple Mail, Thunderbird) also work and usually find the settings by
themselves; the manual settings are IMAP `mail.example.edu.np` port 993 and
SMTP port 465, both SSL/TLS.

**Sign-up** is at `https://webmail.example.edu.np/signup`. People choose their
own address (`name@example.edu.np`) and password. To keep outsiders and
spammers out, which protects the server's reputation with Gmail and Outlook,
sign-up is restricted by `SIGNUP_MODE` in `.env`:

| Mode | Who can sign up |
|------|-----------------|
| `id` (default) | Anyone whose college ID is in `data/signup/allowed-ids.txt`. Each ID can create one address. |
| `code` | Anyone who knows `SIGNUP_CODE` (for example, given out in class). |
| `both` | Must have a listed ID **and** know the code. |

Add IDs by pasting a list or a CSV export (first column = ID) into
`data/signup/allowed-ids.txt`; see `signup/allowed-ids.example.txt`. Changes
apply immediately. IDs that have been used, and the address each one created,
are recorded in `data/signup/used-ids.json`.

Other safeguards built in: reserved names (`admin`, `postmaster`, `abuse`
and so on) can't be taken, passwords must be at least 10 characters, an IP
that enters 30 wrong IDs or codes is blocked for 15 minutes (successful
sign-ups never count, so a whole campus on one IP is fine), and the form is protected against CSRF. Each
mailbox gets `QUOTA_MB` of storage (2 GB by default).

To remove or reset an account, use the web admin (`https://mail.example.edu.np/admin`).
If someone's account is deleted and they need to sign up again, remove their ID
from `data/signup/used-ids.json`.
