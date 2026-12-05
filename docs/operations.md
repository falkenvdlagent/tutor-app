# Running it for real

This is the operator side of milestone 1: what the captain and the teacher do,
and what still has to be true before real families are served. The plan's gate
before milestone 2 is repeated at the end.

## What the assistant needs

`WHATSAPP_ROUTE` picks how the assistant reaches WhatsApp, and it has no
default: `baileys` links the tutor's own number, `cloud-api` uses Meta's Cloud
API.

On `baileys` (the route chosen for the classes):

1. The tutor's phone, linked once as a device (below). No Meta account, no
   webhook address and no tunnel.
2. A private folder for the session keys, `WHATSAPP_AUTH_DIR`, which compose
   gives the named volume `whatsapp-auth`.
3. PostgreSQL beside the assistant, from `docker compose`, or any managed
   PostgreSQL in the EU.

On `cloud-api` (kept as the way back, for example after the business verifies
with Meta):

1. A Meta developer account and a WhatsApp Business app. Four values come from
   the app dashboard: `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN`,
   `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`.
2. A stable HTTPS address for `POST /webhook`. On the mini PC, a Cloudflare
   Tunnel on one subdomain of the existing domain gives it while opening no
   port and hiding a changing mobile address. The tunnel token goes into the
   host's secret store or the encrypted environment file, never the repository.
3. PostgreSQL, as above.

The database, the engine, the delivery ledger and the erase rules are the same
on both routes.

## The tutor's WhatsApp, linked to the assistant

The assistant joins the tutor's WhatsApp as a linked device, the way WhatsApp
Web does, and only answers the chats the settings allow. It needs no web page
and no QR code.

### Link the phone

With the assistant stopped, run the link command where the assistant runs:

```bash
# on the box, through the container image
docker compose run --rm app node dist/cli/whatsapp-link.js +34600000000
# from a checkout
npm run build && npm run whatsapp:link -- +34600000000
```

It prints a pairing code. On the tutor's phone open WhatsApp, then Linked
devices, Link a device, Link with phone number instead, and type the code
within three minutes. The command refuses to run when a session already
exists: unlink first rather than replace a working link without noticing.

### Keep it

The keys live in `WHATSAPP_AUTH_DIR`. In compose that is the named volume
`whatsapp-auth`, at `/app/whatsapp-auth`, owned by the `node` user with folder
mode 700. Every write goes to a temporary file, is flushed to disk and renamed
into place, so a power cut cannot leave a half-written key that quietly breaks
the link.

The keys are the whole of the tutor's WhatsApp. They are not in git and not in
the nightly backup: after a restore the tutor links again, which takes about a
minute.

WhatsApp logs linked devices out after 14 days without the phone being used.
The tutor should open WhatsApp on the phone at least once a fortnight; the
heartbeat below catches the day it does not.

### Unlink

With the assistant stopped, run:

```bash
docker compose run --rm app node dist/cli/whatsapp-unlink.js
# or: npm run whatsapp:unlink
```

It logs the device out on WhatsApp's side and wipes the local keys. When
WhatsApp cannot be reached it still wipes the keys, and says to remove the
device on the phone: WhatsApp, Linked devices, Log out. The tutor can also log
the device out from the phone at any time.

### What a dead link does

- Logged out by WhatsApp (code 401): the assistant wipes the keys, stops
  reconnecting and `GET /healthz` answers 503, so the heartbeat emails.
- Another session took the connection over (code 440): it stops reconnecting
  and stays unhealthy until it is restarted; the new session is the live one.
- Any other drop: it reconnects with a growing wait, at most 60 seconds.
- A link down for more than five minutes also answers 503.

### Which chats it answers

The rule for this project is: answer only the numbers listed here. In live
mode the assistant serves the numbers in `chats.numbers` and `teacherPhones`,
and nothing else. Any other chat is left alone: a family's named-number chat is
refused before it is decrypted, a hidden-number chat is looked up once to learn
its number and then refused, and whatever the tutor types in any chat is
decrypted and then dropped unless the chat is served; nothing is stored,
nothing is logged with its number and no read receipt is sent. Add a new family
to `chats.numbers` and restart.

Test mode keeps the older rule: only `allowedTestNumbers` and `teacherPhones`
are served, whatever the route.

When the tutor types in a family's chat by hand, the assistant goes quiet there
for twelve hours and stores only the fact that the tutor wrote, never the text.
In the tutor's own chat with themselves, `LISTO` marks the open enquiry handled
and their other notes are left alone.

## First local check, with invented data

```bash
cp .env.example .env
# invented values are fine here; keep the app secret to sign your test calls
npm install
npm run dev    # loads .env and, with DATABASE_URL empty in test mode, uses PGlite
```

`.env.example` ships `WHATSAPP_ROUTE=baileys`; set it to `cloud-api` to run the
webhook instead. On `baileys` the app starts without a link, keeps trying to
connect, and turns `/healthz` into 503 after five minutes without one, which is
what a first run before linking the phone shows.

Set `mode` in `settings/assistant.es.json` to `test` and list the invented
numbers in `allowedTestNumbers`. Numbers outside that list are ignored and
never stored.

## When a send fails

The assistant claims each delivery, stores the message, and only marks it
finished after the handler succeeds; the stored row is the chat log, not the
payload. Deleting a family also marks its unfinished deliveries as finished in
the same statement, so a late redelivery cannot recreate the family that asked
to be erased.

Meta retries a webhook delivery for up to 7 days, so on `cloud-api` a failed
send is repaired by the next delivery of the same message. A linked device
delivers each message once and nothing resends it, so on `baileys` a message
that reached WhatsApp while the link was down is handled when the link returns
(the device sends those late, and the assistant treats a late batch like a live
one, the tutor's own messages in it first) and the assistant also replays the
deliveries that are stored but unfinished, oldest first, every time the link
opens: each send waits up to 60 seconds for the link, and a message left
unanswered because the link was down is answered when it returns within a day.
Older unfinished deliveries are left alone, because the family has long since
moved on.

## The teacher's daily loop

- The teacher's phone numbers live in `teacherPhones`. Each new enquiry goes to
  every one of them.
- On `baileys` the summary is always a normal text message, sent at once: the
  24-hour window belongs to the Cloud API, not to a linked device.
- On `cloud-api`, inside 24 hours of the teacher's last message the summary is
  a normal message. Outside it, the assistant sends the approved utility
  template if `teacherTemplate` is set, otherwise it holds the summary until
  the teacher writes.
- Families answer a numbered list: on `baileys` the choices arrive as `1.`,
  `2.`, `3.` and the reply can be the number or the whole word, whatever its
  case or accents. The teacher gets plain summaries and answers `LISTO`, never a
  list.
- The template body has five single-line parameters: parent name, student first
  name, school year, subject and preferred times. Approve a body such as
  "Nueva consulta de {{1}} sobre {{2}} ({{3}}, {{4}}). Prefiere {{5}}." WhatsApp
  rejects line breaks inside parameters, so the fields are flattened to spaces.
- The teacher replies `LISTO` to mark the newest open enquiry handled.
- The teacher edits hours, rates and the privacy notice in
  `settings/assistant.es.json` and restarts the assistant.

## Leaving and deletion

- `STOP` stops proactive messages and confirms; direct replies still work.
- `BAJA` asks once: Guardar copia or Borrar todo.
- Guardar copia archives the family read-only in the EU database and records
  the wording consent. Borrar todo deletes parent, students, enquiries, consent
  records, conversation state and chat text in one step.
- A parent can delete an archive at any time by writing `BORRAR`.
- A daily job deletes families that left and did not answer within
  `leaveChoiceDays`. Silence is not a clear yes to keeping a child's data.

Run the purge from the host scheduler as the account that runs the assistant.
It deletes families that left unanswered and prunes delivery ids older than
Meta's 7-day retry window. A systemd timer on the mini PC:

```ini
# /etc/systemd/system/tutoring-purge.service
[Unit]
Description=Delete families that left without answering

[Service]
Type=oneshot
WorkingDirectory=/srv/tutoring-assistant
ExecStart=/usr/bin/docker compose run --rm app node dist/cli/purge-left-families.js
```

```ini
# /etc/systemd/system/tutoring-purge.timer
[Unit]
Description=Daily tutoring purge

[Timer]
OnCalendar=*-*-* 03:30:00
Persistent=true

[Install]
WantedBy=timers.target
```

`systemctl enable --now tutoring-purge.timer` starts it.

## Hosting on the mini PC: five conditions before real families

1. No open ports: the tunnel only dials out.
2. Full-disk encryption, unlocked by the TPM after a power cut, with the
   installer passphrase kept on paper (steps below).
3. A nightly encrypted backup to EU storage away from home (timer below).
4. Automatic restart after a power cut, and an alert when the assistant goes
   offline (firmware setting and heartbeat timer below).
5. Automatic security updates, on a machine nobody else uses.

Put the mini PC on the separate 4G link as decided: its own SIM and data plan,
Wi-Fi off, and no cable or Wi-Fi path to the home network. Only the mini PC is
cabled to the router, and nothing is cabled to the home router.

The same Docker files run unchanged on an EU VPS; moving means restoring a
backup and pointing the tunnel at the new host.

## Setting up the mini PC: Debian 13 with Docker

One operating system, one Docker Engine and the compose files in this
repository. The box runs this app and nothing else, so there is no hypervisor
layer to patch and no second system to keep current. Run these steps at the
mini PC's own keyboard and screen as root; the box is never reached over the
network.

### 1. Firmware settings

Before installing anything, in the firmware setup:

- Switch on power-on after AC power returns, so the box starts itself after a
  cut.
- Secure Boot on, and an administrator password on the firmware.
- The TPM on, if the firmware has a setting for it.
- Boot from the internal disk only: no USB or network boot.
- Wi-Fi and Bluetooth off.

### 2. Install Debian 13

Use the netinst image. In the installer:

- Guided partitioning, "use entire disk and set up encrypted LVM". The
  passphrase typed here is the first key slot; write it on paper and keep the
  paper away from the box. It is the way back in whenever the TPM cannot
  unlock the disk.
- At the software step tick only "standard system utilities". No desktop and
  no SSH server: the box then has no remote way in at all, and needs none.

### 3. Let the TPM unlock the encrypted disk

This is the choice recorded for condition 2: the chip unlocks the disk by
itself, so a security fix that needs a reboot reboots without anyone present,
and a power cut recovers alone. What it gives up is protection against someone
who takes the whole box and knows how to start another signed system and ask
the chip for the key; the firmware password and internal-disk-only boot make
that harder, not impossible.

```bash
apt install clevis clevis-luks clevis-tpm2 clevis-initramfs
lsblk --fs   # the partition typed crypto_LUKS, e.g. nvme0n1p3
clevis luks bind -d /dev/nvme0n1p3 tpm2 '{"pcr_ids":"7"}'
update-initramfs -u -k all
clevis luks list -d /dev/nvme0n1p3
```

Then shut the box down and start it again from cold: it should reach the login
prompt without asking for anything. A plain reboot does not prove it; the chip
is only used on a real power cycle.

PCR 7 measures the Secure Boot state, so leaving Secure Boot on is what keeps
the binding valid. Turning it off, or a firmware update that changes the
signing keys, makes the chip refuse and the box asks for the paper passphrase
instead; `clevis luks list` shows the slot number, and
`clevis luks regen -d /dev/nvme0n1p3 -s <slot>` binds it again after such a
change.

Clevis rather than `systemd-cryptenroll`: the latter needs dracut on Debian,
and a Debian bug report from May 2026, seen only in a search summary and not
reproduced here, describes encrypted systems set up that way that would not
boot after an upgrade. If Clevis fails on the box, `systemd-cryptenroll` is the
alternative to try, with the paper passphrase as the second key slot already in
place.

### 4. Docker Engine and the compose plugin

From Docker's own Debian repository, not Debian's older packages:

```bash
apt install ca-certificates curl
install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/debian/gpg -o /etc/apt/keyrings/docker.asc
chmod a+r /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] \
https://download.docker.com/linux/debian $(. /etc/os-release && echo "$VERSION_CODENAME") stable" \
  > /etc/apt/sources.list.d/docker.list
apt update
apt-cache policy docker-ce   # a candidate must come from download.docker.com
apt install docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
docker compose version      # must print v2
```

Do not add any user to the `docker` group: belonging to it is equal to root.
The timers below run Docker as root through systemd.

### 5. Automatic security updates and a closed firewall

```bash
apt install unattended-upgrades nftables
dpkg-reconfigure -plow unattended-upgrades
```

In `/etc/apt/apt.conf.d/20auto-upgrades`:

```
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
APT::Periodic::AutocleanInterval "7";
```

In `/etc/apt/apt.conf.d/50unattended-upgrades`, install Docker's own packages
too and reboot at a quiet hour when a fix needs it:

```
Unattended-Upgrade::Origins-Pattern {
        "origin=Debian,codename=${distro_codename},label=Debian-Security";
        "origin=Debian,codename=${distro_codename}-security,label=Debian-Security";
        "origin=Docker";
};
Unattended-Upgrade::Automatic-Reboot "true";
Unattended-Upgrade::Automatic-Reboot-Time "04:00";
```

The TPM unlock from step 3 is what makes that reboot unattended. The containers
are not covered by this and get their own weekly timer below.

`/etc/nftables.conf`:

```
#!/usr/sbin/nft -f
flush ruleset

table inet filter {
	chain input {
		type filter hook input priority filter; policy drop;
		iifname "lo" accept
		ct state established,related accept
		ip protocol icmp accept
		ip6 nexthdr ipv6-icmp accept
	}

	chain forward {
		type filter hook forward priority filter; policy accept;
	}
}
```

```bash
systemctl enable --now nftables
```

Forwarding is left to Docker, which writes its own rules for the container
networks; the box publishes no port, so nothing outside can start a
conversation. `flush ruleset` is harmless at boot, where it runs before Docker
starts. Reloading this file while containers run deletes the tables Docker
made, so run `systemctl restart docker` after any edit.

### 6. Put the project on the box

```bash
apt install git
ssh-keygen -t ed25519 -C tutoring-mini-pc -f /root/.ssh/tutoring_deploy -N ''
cat /root/.ssh/tutoring_deploy.pub   # add as a read-only deploy key
git clone git@github.com:<owner>/<repository>.git /srv/tutoring-assistant
cd /srv/tutoring-assistant
cp .env.example .env
chown root:root .env
chmod 600 .env
# fill in WHATSAPP_ROUTE and POSTGRES_PASSWORD; on cloud-api also TUNNEL_TOKEN
# and the four Meta values
docker compose up -d --build                      # WHATSAPP_ROUTE=baileys
docker compose --profile tunnel up -d --build     # WHATSAPP_ROUTE=cloud-api
```

A read-only deploy key lets the box fetch new commits and never push. The
environment file holds the Meta app secret and the tunnel token, so it stays
root-owned and mode 600; nothing secret goes into the repository.

### 7. Publish one path and guard the two accounts

On `baileys` skip this step: the assistant dials out to WhatsApp and nothing
dials in, so the box needs no tunnel and no public address. Link the phone as
described above instead.

On `cloud-api`, in Cloudflare route only the `/webhook` path of the subdomain to
the tunnel. Nothing else on the box is reachable through it. Put two-step
sign-in with a security key on the Cloudflare account and on the Meta account:
whoever holds the Cloudflare account can re-route the tunnel.

### 8. Check it

```bash
ss -tulpn      # nothing listening on an outside address
docker compose ps      # db and app up, plus cloudflared on cloud-api; app reports healthy
docker compose exec -T app node -e "fetch('http://127.0.0.1:3000/healthz').then(r=>r.text()).then(console.log)"
curl -sS -o /dev/null -w '%{http_code}\n' https://<subdomain>/webhook
```

`/healthz` answers `{"status":"ok"}`, or 503 with a reason when the linked
device is logged out or down. The `/webhook` request without the
verification parameters answers 403, which is also the proof that a request
arriving through the tunnel is reaching the assistant.

## What the compose file stops

`docker-compose.yml` puts the services on two networks:

- `edge` reaches the internet. The tunnel (`cloudflared`) and the assistant are
  on it, and the tunnel can reach the assistant on port 3000.
- `data` is marked `internal`, so it has no internet at all. The database and
  the assistant are on it, and the assistant reaches the database on 5432.

The tunnel is not on `data`. Before this change all three services shared one
network, so the tunnel container could reach the database as well; now a broken
or taken-over tunnel cannot. The assistant is the only service that sees both
networks, which it needs to answer a message and store it.

The containers are also limited: `no-new-privileges` on all three; a read-only
root filesystem, an in-memory `/tmp` and every Linux capability dropped on the
assistant and the tunnel; the assistant already runs as the non-root `node`
user. The database keeps a writable filesystem because PostgreSQL must write
its data directory and socket, and it keeps its volume.

If a hardened container later refuses to start, `docker compose logs <service>`
names the path it could not write. Give that one path a tmpfs in
`docker-compose.yml` rather than dropping `read_only` from the service.

## Keeping the box current: images, backups, heartbeat

Three systemd timers on the box. Each unit and timer goes in
`/etc/systemd/system/`; `systemctl daemon-reload` after writing them, then:

```bash
systemctl enable --now tutoring-update.timer tutoring-backup.timer \
  tutoring-heartbeat.timer
```

### A weekly rebuild and pull

Container images do not update with the host. `node:22-bookworm-slim`,
`postgres:17-alpine` and `cloudflared` only pick up fixes when the image is
pulled or rebuilt, so this runs every week and recreates what changed.

```ini
# /etc/systemd/system/tutoring-update.service
[Unit]
Description=Rebuild and pull the tutoring assistant images
Wants=network-online.target
After=network-online.target docker.service

[Service]
Type=oneshot
WorkingDirectory=/srv/tutoring-assistant
# On cloud-api add --profile tunnel to each line; on baileys the tunnel service
# is not used, and naming the profile there stops at an empty TUNNEL_TOKEN.
ExecStart=/usr/bin/docker compose build --pull
ExecStart=/usr/bin/docker compose pull --ignore-buildable
ExecStart=/usr/bin/docker compose up -d
```

```ini
# /etc/systemd/system/tutoring-update.timer
[Unit]
Description=Weekly tutoring image update

[Timer]
OnCalendar=Sun *-*-* 04:30:00
Persistent=true

[Install]
WantedBy=timers.target
```

`--ignore-buildable` skips the assistant, which is built rather than pulled; a
compose plugin too old for that flag refuses the whole `pull`, and on such a
box keep only the `build --pull` and `up -d` lines.

### A nightly encrypted backup to EU storage, 14 days

`pg_dump` streams into restic, which encrypts before anything leaves the box,
and restic keeps 14 daily snapshots as the plan says. Only the database is
backed up: the WhatsApp session keys are left out on purpose, and the tutor
links the phone again after a restore. The storage company sees
ciphertext only, and goes on the privacy register as a processor.

```bash
apt install restic
install -d -m 0700 /etc/tutoring
printf '%s' '<a long random password>' > /etc/tutoring/restic-password
chmod 600 /etc/tutoring/restic-password
# copy that password onto paper now: without it the backups cannot be read
```

`/etc/tutoring/backup.env`, root-owned and mode 600, holds the EU object-store
endpoint and its key, and points at the password file:

```
RESTIC_REPOSITORY=s3:https://<eu-endpoint>/<bucket>
RESTIC_PASSWORD_FILE=/etc/tutoring/restic-password
AWS_ACCESS_KEY_ID=<key id>
AWS_SECRET_ACCESS_KEY=<secret>
```

Create the repository once:

```bash
set -a; . /etc/tutoring/backup.env; set +a
restic init
```

```ini
# /etc/systemd/system/tutoring-backup.service
[Unit]
Description=Nightly encrypted backup of the tutoring database
Wants=network-online.target
After=network-online.target docker.service

[Service]
Type=oneshot
WorkingDirectory=/srv/tutoring-assistant
EnvironmentFile=/etc/tutoring/backup.env
# The pipe is why this line runs through sh: systemd starts no pipeline itself.
ExecStart=/bin/sh -c '/usr/bin/docker compose exec -T db pg_dump -U tutoring -d tutoring | /usr/bin/restic backup --stdin --stdin-filename tutoring.sql --tag nightly'
ExecStart=/usr/bin/restic forget --keep-daily 14 --prune --tag nightly
```

```ini
# /etc/systemd/system/tutoring-backup.timer
[Unit]
Description=Nightly tutoring backup

[Timer]
OnCalendar=*-*-* 02:30:00
Persistent=true

[Install]
WantedBy=timers.target
```

A backup nobody has restored is a guess. Once, and again after any change to
the service, restore into a scratch database and count the rows:

```bash
set -a; . /etc/tutoring/backup.env; set +a
restic restore latest --target /tmp/restore --include /tutoring.sql
docker compose exec -T db createdb -U tutoring restore_check
docker compose exec -T db psql -U tutoring -d restore_check < /tmp/restore/tutoring.sql
docker compose exec -T db psql -U tutoring -d restore_check -c 'select count(*) from parent'
docker compose exec -T db dropdb -U tutoring restore_check
rm -rf /tmp/restore
```

### A heartbeat when the assistant stops

The traffic comes from the assistant's own health check: while the app
container reports healthy, a ping goes out every five minutes, and the
heartbeat service emails when the pings stop. That covers the cases nobody
sees: a dead box, a full disk, a container that will not start. The service
learns only that the box is alive, never any family data; its price and where
it is hosted were not checked, so read them before creating the account, and
put it on the privacy register if it is outside the EU.

```ini
# /etc/systemd/system/tutoring-heartbeat.service
[Unit]
Description=Tell the heartbeat service the assistant is alive

[Service]
Type=oneshot
WorkingDirectory=/srv/tutoring-assistant
EnvironmentFile=/etc/tutoring/heartbeat.env
# Silent when the container is not healthy, which is what raises the alert.
ExecCondition=/bin/sh -c 'test "$(/usr/bin/docker inspect -f "{{.State.Health.Status}}" $(/usr/bin/docker compose ps -q app))" = healthy'
ExecStart=/usr/bin/curl -fsS --max-time 10 --retry 2 "$HEARTBEAT_URL"
```

```ini
# /etc/systemd/system/tutoring-heartbeat.timer
[Unit]
Description=Five-minute tutoring heartbeat

[Timer]
OnBootSec=2min
OnUnitActiveSec=5min

[Install]
WantedBy=timers.target
```

`/etc/tutoring/heartbeat.env` holds one line, `HEARTBEAT_URL=<the ping address
the service gives you>`, and stays root-owned and mode 600.

### The timers together

- 02:30 daily: encrypted database backup, 14 days kept.
- 03:30 daily: the purge of families that left unanswered, from the timer
  under "Leaving and deletion".
- 04:00: the reboot from a security update, if one needs it, unlocked by the
  TPM.
- 04:30 Sunday: rebuild and pull container images.
- every five minutes: heartbeat, only while the assistant is healthy.

A missed run is caught up at the next boot, because every timer is persistent.

## Gate before real families

- The owner (who legally runs the classes) is decided; that person is the data
  controller and holds the Meta account.
- The number parents are told to message is the tutor's own, linked to the
  assistant as a device, and the tutor knows that WhatsApp may ban a number
  used this way; the assistant only replies, never sends first or in bulk, and
  never shows the account as online.
- A Spanish adviser has reviewed the privacy notice and the register of
  processing (AEPD's FACILITA_RGPD tool is free), including the archive review
  period and the legal retention period for invoices if payments are ever
  stored.
- The privacy checklist in the plan is done: consent, processors, where the
  data lives, rights, breach plan.

Milestone 1 itself stores no payments and no invoices.
