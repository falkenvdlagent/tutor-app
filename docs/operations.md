# Running it for real

This is the operator side of milestone 1: what the captain and the teacher do,
and what still has to be true before real families are served. The plan's gate
before milestone 2 is repeated at the end.

## What the assistant needs

1. A Meta developer account and a WhatsApp Business app (the free test number
   is enough for milestone 1). Four values come from the app dashboard:
   `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_ACCESS_TOKEN`,
   `WHATSAPP_PHONE_NUMBER_ID`.
2. A stable HTTPS address for `POST /webhook`. On the mini PC, a Cloudflare
   Tunnel on one subdomain of the existing domain gives it while opening no
   port and hiding a changing mobile address. The tunnel token goes into the
   host's secret store or the encrypted environment file, never the repository.
3. PostgreSQL beside the assistant, from `docker compose`, or any managed
   PostgreSQL in the EU.

## First local check, with invented data

```bash
cp .env.example .env
# invented values are fine here; keep the app secret to sign your test calls
npm install
npm run dev    # loads .env and, with DATABASE_URL empty in test mode, uses PGlite
```

Set `mode` in `settings/assistant.es.json` to `test` and list the invented
numbers in `allowedTestNumbers`. Numbers outside that list are ignored and
never stored.

## When a send fails

Meta retries a webhook delivery for up to 7 days. The assistant claims each
delivery, stores the message, and only marks it finished after the handler
succeeds. If a send fails, the next delivery of the same message is handled
again instead of being dropped; the stored row is the chat log, not the
payload. Deleting a family also marks its unfinished deliveries as finished in
the same statement, so a late redelivery cannot recreate the family that asked
to be erased.

## The teacher's daily loop

- The teacher's phone numbers live in `teacherPhones`. Each new enquiry goes to
  every one of them.
- Inside 24 hours of the teacher's last message the summary is a normal
  message. Outside it, the assistant sends the approved utility template if
  `teacherTemplate` is set, otherwise it holds the summary until the teacher
  writes.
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
2. Full-disk encryption, with a documented choice about unlocking after a power
   cut.
3. A nightly encrypted backup to EU storage away from home.
4. Automatic restart after a power cut, and an alert when the assistant goes
   offline.
5. Automatic security updates, on a machine nobody else uses.

Put the mini PC on the separate 4G link as decided: its own SIM and data plan,
Wi-Fi off, and no cable or Wi-Fi path to the home network. Only the mini PC is
cabled to the router, and nothing is cabled to the home router.

The same Docker files run unchanged on an EU VPS; moving means restoring a
backup and pointing the tunnel at the new host.

## Gate before real families

- The owner (who legally runs the classes) is decided; that person is the data
  controller and holds the Meta account.
- The agent number exists, is not on a personal WhatsApp account, and parents
  are told which number to message.
- A Spanish adviser has reviewed the privacy notice and the register of
  processing (AEPD's FACILITA_RGPD tool is free), including the archive review
  period and the legal retention period for invoices if payments are ever
  stored.
- The privacy checklist in the plan is done: consent, processors, where the
  data lives, rights, breach plan.

Milestone 1 itself stores no payments and no invoices.
