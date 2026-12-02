# WhatsApp tutoring assistant

A Spanish-speaking WhatsApp assistant for a private after-school tutoring
business. Parents ask for hours and rates and leave their student's details;
the teacher gets a summary on WhatsApp and replies `LISTO` when the family has
been contacted. Parents can leave, and choose to keep a read-only copy of their
data or have everything deleted.

This repository is milestone 1 of the plan: one thin end-to-end slice on Meta's
free test number with invented data. Booking, reminders, payments, AI and
personalised content are later milestones and are not here.

User-facing messages are in Spanish. Code, comments, documentation and commit
messages are in English.

## What it does

- A parent sends any message and gets a Spanish welcome with three buttons:
  Horarios, Tarifas, Inscribir.
- Horarios and Tarifas come from `settings/assistant.es.json`, which the
  teacher edits. Nothing is hard-coded.
- Inscribir asks for the parent's name, the student's first name, school year,
  subject and preferred times, shows the privacy notice and asks for consent.
  A refusal is recorded and the student and enquiry are not stored.
- Every allow-listed teacher phone gets a Spanish summary of the enquiry. Inside
  WhatsApp's 24-hour window it is a normal message; outside it the assistant
  sends the configured utility template, or holds the summary until the teacher
  writes. `LISTO` marks the newest open enquiry as handled.
- `STOP` records an opt-out and still answers direct replies. `BAJA` asks once
  whether to keep a read-only copy (Guardar copia) or delete everything (Borrar
  todo). A daily job deletes families that left and never answered within
  `leaveChoiceDays` (30 by default).
- A wrong `X-Hub-Signature-256` is rejected before anything is processed, and
  every incoming message is stored before it is processed. A delivery that
  fails is handled again when Meta sends the message again; the stored row is
  the chat log, not the payload. A delivery that finished is never answered
  twice. Questions are sent before the conversation step is saved, so a failed
  send leaves the parent on the question they can answer again.
- Logs carry no message text and no full phone numbers.
- All WhatsApp sending sits behind `src/whatsapp/sender.ts`; the Cloud API
  implementation is one module.

## Run it locally

Node 22.9 or later and npm are enough; no database server and no Docker are
needed for a first run in test mode, because the assistant falls back to PGlite
(PostgreSQL compiled to WebAssembly) when `DATABASE_URL` is empty. In live mode
an empty `DATABASE_URL` stops start-up instead of writing family data to a
local store.

```bash
npm install
cp .env.example .env          # fill in the four WHATSAPP_* values
npm run dev                   # loads .env, including test mode with PGlite
```

Use invented values for a local check; the webhook only accepts messages with
the matching signature, which you can produce with the same app secret.

```bash
npm run check      # typecheck and the whole test suite
```

`npm test` uses PGlite in memory and a stand-in sender, and needs no network,
no Meta account and no database server. The tests at
`tests/delete-family-cli.test.ts` run the real operator script.

### Point the webhook at it

Meta posts to `https://<your-address>/webhook` and verifies it with
`GET /webhook?hub.mode=subscribe&hub.verify_token=...&hub.challenge=...`. The
subscription uses the same `X-Hub-Signature-256` scheme, checked against the raw
body with `WHATSAPP_APP_SECRET`.

## Settings the teacher edits

`settings/assistant.es.json` holds the business name, hours, rates, the privacy
notice and its version, the teacher phone numbers and, in test mode, the
allow-listed invented numbers. It is validated on start-up; an invalid file
stops the assistant with a message naming the field.

`mode` is `test` until go-live: every number outside `allowedTestNumbers` is
ignored and never stored. In `live` mode every parent is served. Teacher numbers
are always served, in either mode.

`teacherTemplate` is `null` until a Spanish utility template is approved on the
Meta test account. Set it to `{"name": "...", "language": "es_ES"}` to use it.
The template body takes five single-line parameters: parent name, student first
name, school year, subject and preferred times, for example
"Nueva consulta de {{1}} sobre {{2}} ({{3}}, {{4}}). Prefiere {{5}}."

## Database

PostgreSQL in production, via `DATABASE_URL`. The schema is created at start-up
from `src/db/migrations.ts`. Tables: `parent`, `student`, `enquiry`,
`consent_event`, `conversation_state`, `message_log`, `teacher_notification`
and `processed_message` (a hash of each message id and when it finished, so a
re-delivered webhook stays ignored even after a family's rows are deleted,
and the table keeps no phone number).

The student table deliberately has only first name, school year and subjects.
There is no column for a surname, school, health or learning notes, and no
payment data.

## Operator commands

Build first (`npm run build`), then run the compiled commands. Inside the
container use `docker compose run --rm app node dist/cli/<command>.js`.

```bash
npm run family:delete -- --phone +34600000000   # delete one family completely
npm run job:purge                               # purge and prune the delivery ledger
npm run db:migrate
```

The purge command needs the production `DATABASE_URL`; with it empty it refuses
to run outside test mode.

## Deployment

`docker compose up -d --build` runs PostgreSQL and the assistant. Add
`--profile tunnel` to start a Cloudflare Tunnel container, which gives Meta a
stable HTTPS address on a subdomain of a domain you already own, with no port
opened on the router and no dependence on a changing IP address.

Before real families use it, the plan's gate still applies: the owner (the
person legally running the classes) is decided, the agent number exists, the
privacy notice has been reviewed by a Spanish adviser, and the document with
the privacy checklist and the five hosting conditions is signed off. See
`docs/operations.md`.

## What is not built

Booking, reminders, message templates beyond the optional teacher summary,
payments, AI, personalised content, and a web admin page. The assistant does
not read or store media, and it never messages a student directly.
