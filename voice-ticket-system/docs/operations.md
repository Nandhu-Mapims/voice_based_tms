# Operations: staging deployment, backup and restore, secrets

All commands run from `voice-ticket-system/` on the server, using `compose.staging.yaml`. To keep them short, define a shell alias first:

```sh
alias dc='docker compose -f compose.staging.yaml'
```

## Deploy or update

1. Copy `.env.example` to `.env` and fill in every value. Generate passwords and `JWT_SECRET` as random hex, because characters such as `@` or `:` break the MongoDB URI. The file must be readable only by the deployment account (`chmod 600 .env`).
2. Choose TLS with `CADDY_TLS`:
   - `internal`: Caddy's own CA, which browsers warn about.
   - An email address: Let's Encrypt, which needs public DNS for `SITE_ADDRESS` and inbound ports 80/443.
   - `/certs/cert.pem /certs/key.pem`: the hospital's certificate, placed in `deploy/certs/`.
3. Take a backup if the database already holds data (see below).
4. Start the stack with `dc up -d --build`. The `migrate` service applies pending migrations and exits, and the API starts only if it succeeded. Check with `dc ps` and `dc logs migrate server`.
5. On the very first deployment, create the admin. Run this in a shell that has `BOOTSTRAP_ADMIN_ID` and `BOOTSTRAP_ADMIN_PASSWORD` set, then clear them:

   ```sh
   dc run --rm --no-deps -e BOOTSTRAP_ADMIN_ID -e BOOTSTRAP_ADMIN_PASSWORD server node src/bootstrap-admin.js
   ```

6. Apply reviewed master data, if any. Place the file in `server/seeds/` before building, then:

   ```sh
   dc run --rm --no-deps server node src/seed.js seeds/<file>.json
   ```

**Notes**

- **Ports:** only Caddy publishes ports (`HTTP_PORT`, `HTTPS_PORT`). MongoDB is on an internal network with no route to the host or the internet. `/health/live` and `/health/ready` are not routed by Caddy; the container health checks use them.
- **Redirect:** if `HTTPS_PORT` is not 443, Caddy's HTTP→HTTPS redirect still points to 443. Open the HTTPS port directly, or put the stack behind the server's existing reverse proxy.
- **Log rotation:** logs are JSON on stdout (`dc logs -f server`). Configure Docker log rotation on the host (`max-size` and `max-file` in `/etc/docker/daemon.json`).

## HR employee import

Run imports from the admin **HR import** tab. Every committed run is kept with its file checksum, column mapping, counts and who committed it.

1. Take a backup before the first import and before any import that deactivates employees.
2. Upload the HR export as .xlsx or .csv. Check the suggested column mapping; the Employee ID column must be formatted as text in Excel so leading zeros survive.
3. Read the preview, especially rows with problems, deactivations, HoDs leaving and open tickets that will move. Download the problem rows for HR to correct at the source.
4. Tick “Deactivate employees missing from this file” only for a complete staff export, never a partial one.
5. Commit. If anything changed after the preview, the commit is refused with a fresh preview to review.
6. Afterwards, open **Exceptions** and fix any service department left without a HoD or backup.

A failed commit can be previewed and committed again, because each step is matched on employee ID or department code.

## Account activation and password resets

Imported employees have no password until they activate their account.

1. After an import, open **Activation codes**, choose a home department and issue codes. Print the slips straight away: codes are stored only as hashes and are not shown again. Issuing again replaces unused codes.
2. Hand each slip to the employee in person. They open the helpdesk, choose “Set a password with a code”, and enter their employee ID, the code and a new password.
3. Codes expire after `ACCESS_CODE_TTL_HOURS` (72 by default) and stop working after five wrong tries. Issue a new one from the employee's page.
4. For a forgotten password, check the person's identity first, then issue a reset code from their page. Using it ends their other sessions.
5. A locked account (too many wrong passwords) unlocks by itself after `LOGIN_LOCKOUT_MINUTES`, or from the employee's page with a reason.

Every code issued, activation, reset, lock and unlock is recorded in the employee's history.

## Backup

The dump runs inside the MongoDB container as root, using the credentials the container already holds, so no password appears on the host command line. It streams a compressed archive to the host:

```sh
mkdir -p backups
dc exec -T mongo sh -c 'mongodump --quiet --archive --gzip --db "$MONGO_APP_DB" -u "$MONGO_INITDB_ROOT_USERNAME" -p "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin' \
  > "backups/voice_tickets-$(date +%Y%m%d-%H%M).archive.gz"
```

Copy backups off the server, keep them encrypted with restricted access, and follow the retention period agreed under Phase 9 of the plan. Scheduling, for example with cron, is set up with IT during Phase 9. The archive includes ticket attachments (GridFS collections `attachments.files` and `attachments.chunks`). Also back up the `caddy_data` volume, which holds certificates and Caddy's internal CA.

## Restore test (into an isolated stack)

Prove each backup can be restored without touching the live stack. Use a separate project name and its own `.env`, for example a copy with different passwords:

```sh
docker compose -p vts-restore-test --env-file restore-test.env -f compose.staging.yaml up -d mongo
docker compose -p vts-restore-test --env-file restore-test.env -f compose.staging.yaml exec -T mongo \
  sh -c 'mongorestore --quiet --archive --gzip --drop -u "$MONGO_INITDB_ROOT_USERNAME" -p "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin' \
  < backups/<file>.archive.gz
docker compose -p vts-restore-test --env-file restore-test.env -f compose.staging.yaml exec -T mongo \
  sh -c 'mongosh --quiet -u "$MONGO_INITDB_ROOT_USERNAME" -p "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin "$MONGO_APP_DB" --eval "db.getCollectionNames().forEach(c => print(c, db[c].countDocuments()))"'
docker compose -p vts-restore-test --env-file restore-test.env -f compose.staging.yaml down -v
```

Compare the counts with the live database, and record the date and result.

To restore over the live database, stop the API first (`dc stop server web`). Then run the same `mongorestore` through `dc exec`, followed by `dc up -d`. Restore is also the only way to roll back a migration.

## Rotating secrets

| Secret                               | How                                                                                                                                                                                                                                                                                                                               |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `JWT_SECRET`                         | Change it in `.env`, then `dc up -d server`. Everyone is signed out.                                                                                                                                                                                                                                                              |
| `MONGO_APP_PASSWORD`                 | The init script only runs on an empty volume, so change it in MongoDB first: `dc exec mongo sh -c 'mongosh -u "$MONGO_INITDB_ROOT_USERNAME" -p "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin'`, then `db.getSiblingDB("voice_tickets").changeUserPassword("vts_app", "<new>")`. Then update `.env` and `dc up -d`. |
| `MONGO_ROOT_PASSWORD`                | Same, with `db.getSiblingDB("admin").changeUserPassword("<root user>", "<new>")`. Then update `.env` and `dc up -d mongo`.                                                                                                                                                                                                        |
| `SARVAM_API_KEY`                     | Change it in `.env`, then `dc up -d server`.                                                                                                                                                                                                                                                                                      |
| `WATI_API_TOKEN`                     | Generate a new token in WATI (API Docs), change it in `.env`, then `dc up -d server worker`.                                                                                                                                                                                                                                      |
| `WATI_WEBHOOK_TOKEN`                 | Change it in `.env`, `dc up -d server`, then update the webhook URL in WATI at once: reports sent to the old URL are refused (404).                                                                                                                                                                                               |
| An account password (admin included) | `dc run --rm --no-deps -e SET_PASSWORD_EMPLOYEE_ID -e SET_PASSWORD server node src/set-password.js`. That account's existing sessions end.                                                                                                                                                                                        |

## Voice input (Sarvam)

- **Alerts:** an invalid key or exhausted credits write one log line with `"alert":"sarvam"` (level error) and pause voice for everyone for `SARVAM_PAUSE_MINUTES`; staff are asked to type. Point log monitoring at that field. Check `dc logs server | grep '"alert":"sarvam"'` until monitoring exists.
- **After fixing:** rotate the key (table below) or add credits in the Sarvam dashboard, then press **Resume voice input now** on the admin Voice page, or wait for the pause to end.
- **Cost:** the Voice page estimates cost from billed audio minutes at `SARVAM_COST_PER_MINUTE_INR` (₹0.49 pay-as-you-go, 2026-12). Compare it with the Sarvam invoice each month and update the rate if the plan changes.
- **Test set:** before the pilot and after changing keyterms or the model, run the staff test set (`server/speech-samples/README.md`) and keep the reviewed results with the pilot records. The recordings are personal data: keep them only on the machine that runs the script and delete them after the review.
- **Retention:** this application never stores audio. Sarvam's own retention of submitted audio must be confirmed with the vendor and recorded with the Phase 9 privacy decisions.

## Routing

- **Starting point:** routing runs in "suggest only" mode: every ticket waits in triage with the rules' suggestion, and admins accept or change it. Each decision is added to the test corpus.
- **Switching on automatic routing:** load real (de-identified) examples into the corpus, score them on the admin Routing page, have the pilot owners review a sample of triaged tickets, and agree the acceptable wrong-owner rate with them. Then switch the mode with a reason; the change is audited and published as a new rules version. Keep categories such as payroll on "always triage".
- **Changing keywords or thresholds:** check the draft against the corpus first ("Check these settings against the corpus"). Seed files also publish a new version the next time a ticket is routed.
- **Monitoring:** a routing failure keeps the ticket in triage and writes a log line with `"alert":"routing"`. Watch the Routing page metrics weekly during the pilot: tickets waiting in triage, overrides and the wrong-owner rate.

## Work queue and SLA

- **Before the pilot:** each service department agrees its response and resolution targets and its working hours. Enter them on the SLA page (targets per priority, with a reason) and on Departments & HoDs (working hours); category targets go on the Categories page. Mark HR, payroll and similar categories as restricted.
- **Worker:** the `worker` service runs the SLA sweep every minute (and the notification jobs every 15 seconds). Run one instance only. If it stops, nothing is escalated or auto-closed, but tickets keep working; a failed sweep writes a log line with `"alert":"sla"`. Check it with `dc logs worker`.
- **Escalation:** a missed response target raises the ticket to level 1 (backup HoD), a missed resolution target to level 2 (administrators), each once, as an internal event. The owner and the backup HoD or admins are alerted; a warning is also sent when most of the resolution time has gone (`warnAtPercent` on the SLA page, 80% by default).
- **Automatic closure** of resolved tickets stays off until management approves the number of days. Record the approval reference in the reason when switching it on.
- **Changing a target** applies to tickets as departments receive them, or when their priority or department changes; due times already set are not moved.

## Notifications and WhatsApp (WATI)

- **In-app alerts** need nothing to set up. The API writes them straight after each ticket save; the worker (every 15 seconds) writes any that were missed. A failure writes a log line with `"alert":"notifications"`.
- **Setting up WhatsApp:**
  1. In WATI, create utility templates for the alerts you want (for example the receipt, assignment, question for the employee and resolution). Each may use only the parameters `{{ticket_number}}`, `{{department}}` and `{{link}}`; never the issue text, names of patients or HR details. Wait until Meta approves them.
  2. Set `WATI_API_URL` (the tenant's API endpoint from WATI's API Docs page, including the tenant number if WATI shows one), `WATI_API_TOKEN` and `APP_PUBLIC_URL` (the helpdesk's HTTPS address, used for the link) in `.env`, and `dc up -d server worker`. Both need the WATI settings: the API decides who gets a WhatsApp message, the worker sends it.
  3. Set `WATI_WEBHOOK_TOKEN` to 32+ random characters (`openssl rand -hex 24`) and configure WATI's webhook for the message status events (sent, delivered, read, failed) to `https://<helpdesk host>/api/webhooks/wati/<WATI_WEBHOOK_TOKEN>`. The token is the only protection (WATI does not sign webhooks) and is removed from request logs.
  4. On the admin **Notifications** page, name each approved template, switch WhatsApp on and give a reason (audited).
  5. Ask HoDs and backups to confirm their number on **My account**, or confirm it with them and tick "Number verified" on the Employees page. The Contact health table shows who is still missing.
- **Monitoring:** WhatsApp problems write log lines with `"alert":"wati"`: a refused token (sending pauses 10 minutes; rotate the token), rejected messages (wrong template name or parameters, or an invalid number) and reports for unknown messages. Check the Notifications page weekly: failed deliveries (fix the cause, then **Send again**), messages accepted but never reported (check the webhook), and contact health.
- **Limits:** WATI's API answer means "accepted", not "delivered"; only the webhook reports delivery. A request that timed out is resent after 15 minutes without a report, so a rare duplicate message is possible. Webhook deduplication records are kept 30 days.
- **If WATI is down:** nothing to do. Submission, the queue and in-app alerts keep working; messages wait and are retried, and fail after `WATI_MAX_ATTEMPTS` attempts, when they appear as failed deliveries.

## Reports, exports and audit

- **Access:** HoDs see their own departments; admins see all departments except restricted categories of departments they do not head. Grant report access only through HoD posts or the admin role.
- **Exports** are recorded in the Audit log (`REPORT_EXPORTED`, `AUDIT_EXPORTED`) with the filters and row count. Review them monthly. An exported file leaves the system's access control: store it on the hospital's file server, not on personal devices.
- **Retention:** set on the admin Settings page (a reason is required and versioned). The worker deletes old transcription records and alert/delivery records hourly and logs the counts. Tickets, attachments and the audit log are not deleted.
- **Settings history:** every saved version of the routing settings, SLA policy, notification settings, voice keyterms and retention is on the Settings page. To undo a change, re-enter the earlier values with a reason; nothing is rolled back automatically.

## Rolling back a release

Images are rebuilt from the checked-out commit. To roll back, check out the previous tag and run `dc up -d --build`. Migrations only run forward, so a release whose migration changed data needs the backup taken before deploying.
