# MAPIMS Voice-Based Ticket Management System

Employee service desk: an employee records or types an issue, reviews the transcript, and submits it. The ticket is routed to the responsible department's HoD, or to admin triage when the owner is unclear. The full plan is in `../Voice_Ticket_Management_Development_Plan.md`.

## Flow

Employee records or types issue → Sarvam transcription → employee reviews text → rule-based routing (versioned keywords and phrases) → department HoD, or admin triage with the reason and candidates → HoD updates ticket → employee closes.

## Layout

An npm workspace with one lockfile:

| Folder    | What it is                                                                                  |
| --------- | ------------------------------------------------------------------------------------------- |
| `server/` | Express API, migrations, seed files, admin scripts                                          |
| `client/` | React app (Vite)                                                                            |
| `worker/` | Background process: alerts and WhatsApp, SLA jobs, retention, queue heartbeat               |
| `shared/` | Configuration loading/validation and the structured logger, used by server and worker       |
| `e2e/`    | Browser tests (Playwright) against the real API and client, with a stand-in for Sarvam      |
| `deploy/` | Caddy config, the MongoDB first-start script, backup and restore-test scripts               |
| `docs/`   | Operations runbook, security review, deployment checklist, UAT, pilot and go-live, evidence |

## Local development

Requires Node 22+ and Docker (for MongoDB).

```sh
npm install                       # once, at this folder; installs every workspace

cp .env.example .env              # set MONGO_ROOT_PASSWORD and MONGO_APP_PASSWORD
docker compose up -d              # MongoDB on 127.0.0.1:27017, with a limited app user

cp server/.env.example server/.env
# In server/.env set:
#   MONGO_URI=mongodb://vts_app:<MONGO_APP_PASSWORD>@localhost:27017/voice_tickets
#   JWT_SECRET=<32+ random characters>
#   SARVAM_API_KEY=<key>          (optional; text tickets work without it)

npm run migrate -w server         # create indexes
npm run seed -w server -- seeds/example.json   # optional example departments/categories
```

Create the first admin once. In PowerShell:

```powershell
$env:BOOTSTRAP_ADMIN_ID = "ADMIN001"; $env:BOOTSTRAP_ADMIN_PASSWORD = "<unique 12+ characters>"
npm run bootstrap-admin -w server
Remove-Item Env:BOOTSTRAP_ADMIN_ID, Env:BOOTSTRAP_ADMIN_PASSWORD
```

Then run the API and client in two terminals:

```sh
npm run dev:server                # http://localhost:2005
npm run dev:client                # http://localhost:5173 (proxies /api to the server)
```

## Employee screens

- **Sign-in:** employee ID and password. Imported employees have no password: an admin gives them a one-time code (Employees page, or **Activation codes** for a printed batch per department), and they choose a password under “Set a password with a code”. A forgotten password works the same way.
- **Locking:** `LOGIN_LOCKOUT_THRESHOLD` wrong passwords or codes in a row lock the account for `LOGIN_LOCKOUT_MINUTES`; an admin can unlock it sooner. Sessions last `SESSION_HOURS` (8).
- **Two-step sign-in:** a 6-digit code from an authenticator app after the password. Admins must use it (`ADMIN_MFA_REQUIRED`, on by default in production) and see only the setup page until it is on; anyone else may turn it on under My account. Another admin resets it for a lost phone.
- **Patient details:** the form warns while typing when the text looks like a patient name or record number (UHID, IP/OP number), and the ticket carries a warning for staff.
- **Report an issue:** record up to 28 seconds (Tamil, English, mixed, or detect automatically) or type. The transcript is editable, and the employee is asked to check names, room numbers and technical words. Guided questions (what, where, when, is the service stopped), an optional photo or PDF, a likely-department hint, and a draft kept on the device until it is sent or the employee signs out.
- **Duplicate taps** return the same ticket: each draft carries a request ID that the server deduplicates.
- **Receipt, My tickets, ticket detail** with the department's updates and history. The employee answers questions from the department, adds information, confirms the fix (with an optional 1–5 rating and comment, which the department sees) or reopens the ticket with a reason (also within the reopen window after closing), and can cancel an unfinished ticket.
- English and Tamil labels (switch at the top). The Tamil wording needs review by staff before the pilot.

## Work queue (HoDs, delegated staff, admins)

- **Views with counts:** new, overdue, in progress, waiting for the employee, resolved, delegated, transfers, escalated (admins also triage), plus all open, closed and all. Admins can filter by department. Staff who are not HoDs see the queue while work is delegated to them.
- **On a ticket:** acknowledge and start; reply to the employee; internal notes and internal files the employee never sees; ask the employee a question (the resolution clock pauses); resolve with a summary; delegate to a member of the department's staff; change the priority with a reason; ask another department to take the ticket.
- **Transfers** wait for the receiving HoD, who accepts or declines with a reason. A disagreement is settled by an admin routing the ticket. Accepted transfers go into the routing test corpus.
- **SLA clocks:** response and resolution targets per priority (SLA page), optionally per category, counted in the department's working hours (or the policy default) in India time. The response clock stops at the first acknowledgement, reply or question; the resolution clock pauses while the ticket waits for the employee. Due times are recalculated when the priority or department changes. The worker escalates a missed response to level 1 (backup HoD) and a missed resolution to level 2 (administrators), once each.
- **Closure:** a resolved ticket closes when the employee confirms. Automatic closure after a number of days is off until management sets it on the SLA page. Admins can cancel and reopen tickets.
- **Restricted categories** (for example payroll): only the receiving department reads the ticket. Other HoDs get "not found"; an admin who is not involved sees the routing data but not the text, messages or files, and can still route it. Restricted tickets stay out of the routing review and corpus.
- **Every step is an event** with who, when, old and new value and the reason; two people acting at once get "reload and try again" instead of overwriting each other.

## Notifications

- **In-app alerts for everyone:** an **Alerts** tab with the unread count (refreshed each minute and on every page change). HoDs hear about new and reassigned tickets, transfer requests, information added, reopened tickets, SLA warnings and escalations; employees about their ticket reaching a department, questions, replies, work started, resolution and closure; delegated staff about delegations. Nobody is alerted about their own action.
- **The outbox:** each notifying event or message is marked `PENDING` in the same ticket save. The API writes the alerts straight after the save, and the worker catches anything missed, so an alert is not lost if the API stops in between. Every alert has a unique dedupe key, so a second run writes nothing.
- **WhatsApp (optional, through WATI):** an admin switches it on and names the approved template for each kind of alert on the **Notifications** page (with a reason, audited). Messages carry only the ticket number, the department ("Helpdesk" for restricted tickets) and a link, never the issue text. They go only to numbers the employee confirmed on **My account** (or an admin marked verified), and not to people who opted out; anyone else is recorded as "not sent" with the reason.
- **Delivery:** the worker sends with retries (1, 5, 15, 60 minutes; WATI's `Retry-After` is honoured). A timeout or server error is "outcome unknown" and is resent only if WATI reports nothing within 15 minutes. A refused token pauses sending for 10 minutes. WATI's delivery webhooks move a message to sent, delivered, read or failed; repeats are ignored and a late report never moves a message back. Reports never change a ticket.
- **Admin view:** WhatsApp messages by status, reasons for not sending, in-app read rate, messages accepted but never reported, unknown reports, failed deliveries with **Send again**, and contact health (HoDs and backups without a usable number).
- A WATI outage only delays WhatsApp messages: submission, the queue and in-app alerts do not depend on it.

## Reports (HoDs and admins)

- **Who sees what:** a HoD sees the departments they head (primary or backup), restricted categories included. An admin sees every department, but tickets in restricted categories (payroll, HR) only for departments the admin also heads; they are left out of every figure, filter list, ticket list and export otherwise.
- **Filters:** dates (India time, up to 366 days; the last 30 by default), department, category, owner (HoD), priority, status, SLA (met, missed, response or resolution missed, overdue now), source (voice or typed) and location.
- **Figures:** opened, closed, open now with its age, median first response and resolution (elapsed hours from the department receiving the ticket), SLA missed, reopen rate, transfer rate, routing overrides, top categories, a per-department table and a daily opened/closed chart with a table view. "How these figures are counted" on the page gives the definitions.
- **Reconciles by construction:** the figures, the ticket list under them and the export all use the same filter, so the counts match the tickets listed.
- **Exports:** CSV or Excel, at most 5,000 tickets, with ticket number, dates, department, category, priority, status, owner and SLA results. Never the issue text, messages, requester, phone numbers, passwords or audio. Cells that could run as spreadsheet formulas are neutralised. Every export is audited, and each person may export 20 times in 10 minutes.

## Master data (admin)

Admins get extra tabs in the app:

- **HR import:** upload the HR export (.xlsx or .csv), map its columns, review the preview, then commit.
- **Employees:** search, edit contact details, change role, deactivate, issue codes, unlock, reset two-step sign-in.
- **Departments & HoDs:** mark service departments, assign the HoD and backup, set working hours for SLA clocks, view post history.
- **Categories:** routing keywords and phrases per service department, whether a clear match may be assigned automatically, a starting priority, whether it is restricted, and optional SLA targets.
- **SLA:** targets per priority, default working hours, automatic closure (off by default) and the reopen window. Changes need a reason and are audited.
- **Routing:** the routing mode (suggest only, the default, or automatic), thresholds, place words, urgent words and spelling variants; a box to try any text; metrics (share assigned automatically, wrong-owner rate, overrides, agreement with suggestions, time to first assignment); a review sample; and the test corpus with CSV import/export and scoring. Every change publishes a numbered rules version, and each ticket records the version that routed it.
- **Exceptions:** anything that leaves tickets without an owner: departments without an active HoD or backup, categories without an owner or pointing at an inactive department, inactive HoDs still named, employees without numbers, a stale HR import and rows the last HR file could not use (including duplicate employee IDs). **Tickets nobody is working on** lists triage tickets older than 4 hours and open tickets with no owner, a deactivated owner or delegate, or a transfer to a department with no HoD (the pilot gate).
- **Audit:** every master-data, settings and export event with who, when, the changes and the reason, filtered by date, action and record type; CSV or Excel export (audited, with mobile numbers and emails masked).
- **Settings:** system status (worker heartbeat, alert outbox, WhatsApp queue, and which security features are on); retention for transcription records (default 365 days) and alert/delivery records (default 180 days), which the worker applies hourly; and the version history of the routing settings, SLA policy, notification settings, voice keyterms and retention, each version with its editor, reason and value.
- **Notifications:** besides WhatsApp templates, the escalation contacts who hear about missed resolution targets (all admins when none are named).
- **Voice:** Sarvam status, recordings, audio minutes, estimated cost, failures, detected languages, how much staff corrected transcripts, and the keyterms sent to Sarvam.

## Voice input

- The browser stops recording at 28 seconds. The server checks the real format and length of every recording (Sarvam accepts 30 seconds at most) before sending it.
- Sarvam failures are retried only when they are temporary (busy, 5xx, timeouts), within a fixed time. Every failure tells the employee to type instead.
- An invalid API key or exhausted credits pause voice input for everyone for `SARVAM_PAUSE_MINUTES` and write an error log line with `"alert":"sarvam"`. The form then offers typing only; admins can resume from the Voice page once fixed.
- Audio is held in memory for the Sarvam call only: never stored or logged. The usage log keeps metadata (length, outcome, time taken), not text.
- The ticket records the language Sarvam detected in the employee's own recordings.
- Real-language testing: see [server/speech-samples/README.md](server/speech-samples/README.md) and `npm run speech-eval -w server`.

**How the data behaves**

- **Departments:** home departments from the HR file and service departments are one list. Only departments marked _receives tickets_ can have HoDs and categories.
- **Who gets a ticket:** the HoD if active, otherwise the backup HoD if active, otherwise triage.
- **HoD changes** take effect immediately. The previous holder's open tickets move to the new owner, or to triage if there is none, and the move is recorded on each ticket.
- **Imports:**
  - Employees are matched on employee ID. Imports never change role, password or sessions, and a blank cell never erases a value.
  - Imported employees cannot sign in until they activate their account with a code.
  - Rows with problems are skipped and can be downloaded as a CSV.
  - Employees missing from the file are deactivated only when the admin ticks that option, and only if they came from an earlier HR import.
- **Deactivation** blocks sign-in at once, ends existing sessions, and moves the person's open tickets to the backup or to triage. Their past tickets are kept.
- **Audit:** every change is recorded with who made it, when, and why. Each import run is kept with its file checksum and counts.

Main admin endpoints, all `ADMIN` only:

- `/api/imports/employees` followed by `/api/imports/:id/{preview,commit,discard,issues.csv}`
- `/api/employees`, plus `POST /api/employees/:id/access-code`, `POST /api/employees/access-codes` (batch, optional `department`) and `POST /api/employees/:id/unlock` with a `reason`
- `/api/departments`, plus `PUT /api/departments/:id/hod` with `{ "role": "PRIMARY" | "BACKUP", "employee": "<_id>" | null, "reason": "..." }`
- `/api/categories`
- `/api/masters/exceptions`
- `/api/audit`
- `/api/voice/usage?days=7|30|90`, `/api/voice/settings` (keyterms), `POST /api/voice/resume`
- `/api/sla/policy` (GET, and PUT with `{ policy, reason }`)

Ticket work goes through `POST /api/tickets/:id/actions` with `{ action, text?, assigneeId?, priority?, departmentId?, categoryId? }`; the ticket detail lists the `actions` the caller may take now.

For development data without an HR file, use `npm run seed -w server -- seeds/example.json` and set HoDs on the Departments tab.

## Checks

```sh
npm run check                     # lint, format check, tests, client build (what CI runs)
npm run lint
npm run format                    # rewrite files with Prettier
npm test                          # all workspaces
npm test -w server
node --test test/app.test.js      # one file (run inside server/)
node --test --test-name-pattern="rate limited" test/app.test.js
```

Database tests (`server/test/*.integration.test.js`) are skipped unless `TEST_MONGO_URI` points at a MongoDB account that can create and drop databases (CI uses a throwaway service). With the dev container you can use the root account: `mongodb://vts_root:<MONGO_ROOT_PASSWORD>@localhost:27017/?authSource=admin`.

Browser tests (not part of `npm test`; CI runs them in their own job):

```sh
npx playwright install chromium   # once; or E2E_CHANNEL=msedge / chrome to use an installed browser
E2E_MONGO_URI=mongodb://127.0.0.1:27117/vts_e2e npm run e2e   # database name must contain "e2e"; it is dropped
npm run e2e:report -w e2e        # open the last HTML report
```

They start the API (port 2199), the Vite client (5199) and a Sarvam stand-in (2198) themselves, with a fake microphone. A throwaway MongoDB: `docker run -d --rm --name vts-verify -p 127.0.0.1:27117:27017 mongo:8`.

Recovery drill (MongoDB restart during traffic, worker restart, alert backlog). It restarts the named container, which must publish the URI's port:

```sh
RECOVERY_MONGO_URI=mongodb://127.0.0.1:27117/vts_recovery RECOVERY_MONGO_CONTAINER=vts-verify npm run recovery-drill -w server
```

## Configuration

Every variable is documented in `server/.env.example` (API and scripts), `worker/.env.example`, `client/.env.example`, and `.env.example` (Docker Compose). The API refuses to start with a missing or example `JWT_SECRET` and reports every invalid setting at once.

## Database changes

- Indexes and data changes go in `server/migrations/NNN-description.js`. Each exports `description` and `async up(db)`.
- Run them with `npm run migrate -w server`, and see what has run with `npm run migrate:status -w server`.
- Migrations only run forward and must be safe to run twice. Never edit one that has already run; add a new one.
- Development builds indexes from the Mongoose models automatically. Production uses the migrations only, so keep `server/src/models.js` and the migrations in step.

## Staging

`compose.staging.yaml` runs MongoDB, a one-off migration job, the API, the worker and Caddy, which provides HTTPS and serves the client. Containers have CPU, memory and process limits, and the API and worker run read-only and without capabilities. A `scan` profile adds ClamAV for attachments.

- [docs/operations.md](docs/operations.md): deployment, encrypted backups and restore tests, two-step resets, stuck queues, redaction and secret rotation
- [docs/deployment-checklist.md](docs/deployment-checklist.md): the go-live checklist
- [docs/security.md](docs/security.md): threat review, CSRF design, retention and the open privacy decisions
- [docs/phase9-evidence.md](docs/phase9-evidence.md): access test report, backup and restore, load test, stuck-queue drill
- [docs/uat.md](docs/uat.md), [docs/pilot.md](docs/pilot.md), [docs/defect-log.md](docs/defect-log.md), [docs/go-live-decision.md](docs/go-live-decision.md): UAT scenarios and sign-off, pilot plan with the daily misroute review, defect log, go-live gates
- [docs/phase10-evidence.md](docs/phase10-evidence.md): test coverage matrix for every plan test layer, browser tests, recovery drill

Server scripts (all audited where they change data): `ops-status` (queue health, exit 2 when stuck), `reset-mfa`, `redact-ticket`, `set-password`, `pilot-report` (Markdown pilot and routing evaluation for a period; exit 2 when a ticket is unowned), and `load-test` and `recovery-drill` (throwaway databases only).

## Milestone boundaries

- Routing is deterministic: keywords and phrases with variants, scored and explained. Anything uncertain (no match, a close call, two problems, sensitive categories, no HoD) reaches the admin triage queue with the reason. New installations start in "suggest only" mode: switch to automatic routing only after the pilot owners have reviewed a sample and agreed the figures. No AI classifier is connected; the adapter interface only suggests.
- WhatsApp needs the hospital's WATI account, Meta-approved templates using the parameters `ticket_number`, `department` and `link`, and confirmed numbers. Mobile numbers from HR are stored as unverified. Delivery reports need the webhook configured in WATI; WATI does not sign webhooks, so the URL carries a secret token.
- HR import does not read old `.xls` files; save them as `.xlsx` first. The column mapping must be confirmed against the real HR export.
- Account activation and password reset use admin-issued one-time codes; there is no SSO, email or SMS reset yet, and no public self-registration.
- SLA targets are placeholders until each service department agrees real ones. Public holidays are not modelled in working hours.
- Escalations and SLA warnings are alerted in the app (and on WhatsApp when templates exist). The WhatsApp pause after a refused token is held in memory by the single worker.
- Voice needs HTTPS (or localhost). Recordings longer than 30 seconds would need Sarvam's Batch API, which is not used.
- Voice audio is passed to Sarvam for transcription and is not stored by this application. Sarvam's documentation does not state how long it keeps audio; confirm with the vendor before the pilot. Staff can edit the transcript before submitting.
- Not yet done: SSO. Tickets, attachments and the audit log are kept indefinitely until the retention periods proposed in docs/security.md are approved; other open decisions are listed there. Tamil, English and mixed recognition, `codemix` and keyterms still need the staff test set run and reviewed.
